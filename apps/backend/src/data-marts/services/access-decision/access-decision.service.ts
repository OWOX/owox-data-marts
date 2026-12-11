import { Injectable, Logger, Inject, forwardRef, Optional } from '@nestjs/common';
import type { WrapperType } from '../../../common/utils/wrapper-type';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { DataMart } from '../../entities/data-mart.entity';
import { DataStorage } from '../../entities/data-storage.entity';
import { DataDestination } from '../../entities/data-destination.entity';
import { DataMartTechnicalOwner } from '../../entities/data-mart-technical-owner.entity';
import { DataMartBusinessOwner } from '../../entities/data-mart-business-owner.entity';
import { StorageOwner } from '../../entities/storage-owner.entity';
import { DestinationOwner } from '../../entities/destination-owner.entity';
import { ReportOwner } from '../../entities/report-owner.entity';
import { Report } from '../../entities/report.entity';
import { ACCESS_MATRIX } from './access-matrix.config';
import {
  EntityType,
  Action,
  Role,
  OwnerStatus,
  SharingState,
  DataMartAccessReason,
  type DataMartAccessExplanation,
  type DataMartAccessFacts,
} from './access-decision.types';
import { ContextAccessService } from '../context/context-access.service';
import { RoleScope } from '../../enums/role-scope.enum';
import { Credential } from '../../credentials/entities/credential.entity';
import { CredentialOwner } from '../../credentials/entities/credential-owner.entity';

/** The sharing states a Data Mart can be in once shared; SHARED_FOR_USE belongs to Storages. */
const DATA_MART_SHARED_STATES = [
  SharingState.SHARED_FOR_REPORTING,
  SharingState.SHARED_FOR_MAINTENANCE,
  SharingState.SHARED_FOR_BOTH,
] as const;

@Injectable()
export class AccessDecisionService {
  private readonly logger = new Logger(AccessDecisionService.name);

  // Pre-indexed lookup map for O(1) access decisions
  private readonly matrixMap: Map<string, boolean>;

  constructor(
    @InjectRepository(DataMart)
    private readonly dataMartRepository: Repository<DataMart>,
    @InjectRepository(DataStorage)
    private readonly dataStorageRepository: Repository<DataStorage>,
    @InjectRepository(DataDestination)
    private readonly dataDestinationRepository: Repository<DataDestination>,
    @InjectRepository(DataMartTechnicalOwner)
    private readonly dataMartTechnicalOwnerRepository: Repository<DataMartTechnicalOwner>,
    @InjectRepository(DataMartBusinessOwner)
    private readonly dataMartBusinessOwnerRepository: Repository<DataMartBusinessOwner>,
    @InjectRepository(StorageOwner)
    private readonly storageOwnerRepository: Repository<StorageOwner>,
    @InjectRepository(DestinationOwner)
    private readonly destinationOwnerRepository: Repository<DestinationOwner>,
    @InjectRepository(ReportOwner)
    private readonly reportOwnerRepository: Repository<ReportOwner>,
    @InjectRepository(Report)
    private readonly reportRepository: Repository<Report>,
    @Inject(forwardRef(() => ContextAccessService))
    private readonly contextAccessService: WrapperType<ContextAccessService>,
    @Optional()
    @InjectRepository(Credential)
    private readonly credentialRepository?: Repository<Credential>,
    @Optional()
    @InjectRepository(CredentialOwner)
    private readonly credentialOwnerRepository?: Repository<CredentialOwner>
  ) {
    this.matrixMap = new Map();
    for (const rule of ACCESS_MATRIX) {
      const key = this.buildKey(
        rule.entityType,
        rule.action,
        rule.role,
        rule.ownershipStatus,
        rule.sharingState
      );
      this.matrixMap.set(key, rule.result);
    }
  }

  private buildKey(
    entityType: EntityType,
    action: Action,
    role: Role,
    ownerStatus: OwnerStatus,
    sharingState: SharingState
  ): string {
    return `${entityType}|${action}|${role}|${ownerStatus}|${sharingState}`;
  }

  /**
   * Core access decision method. Returns whether the user can perform the action on the entity.
   */
  async canAccess(
    userId: string,
    roles: string[],
    entityType: EntityType,
    entityId: string,
    action: Action,
    projectId?: string
  ): Promise<boolean> {
    if (projectId) {
      const inProject = await this.findIdsInProject(entityType, [entityId], projectId);
      if (!inProject.has(entityId)) return false;
    }
    return this.decide(userId, roles, entityType, entityId, action, projectId);
  }

  private async decide(
    userId: string,
    roles: string[],
    entityType: EntityType,
    entityId: string,
    action: Action,
    projectId?: string
  ): Promise<boolean> {
    const role = this.resolveRole(roles);

    // Admin shortcut — bypass everything including contexts
    if (role === Role.ADMIN) {
      return this.lookupMatrix(
        entityType,
        action,
        Role.ADMIN,
        OwnerStatus.ADMIN,
        SharingState.NOT_SHARED
      );
    }

    const [ownerStatus, sharingState] = await Promise.all([
      this.getOwnerStatus(userId, entityType, entityId),
      this.getSharingState(entityType, entityId),
    ]);

    // Path 1 — Ownership path. The matrix row for the user's actual owner status
    // describes the ownership floor (e.g. Business Owner guarantees See + Use). This
    // path bypasses the context gate; ownership of a resource implies visibility of it.
    const isOwner = ownerStatus !== OwnerStatus.NON_OWNER;
    if (isOwner) {
      const ownershipResult = this.lookupMatrix(
        entityType,
        action,
        role,
        ownerStatus,
        sharingState
      );
      if (ownershipResult) {
        return true;
      }
    }

    // Path 2 — Non-owner sharing path. Anything the user could do as a non-owner of
    // their role given the resource's availability. Applies to actual non-owners and,
    // as a union, to owners whose ownership floor did not already grant the action.
    // This path is gated by role scope / contexts — being an owner does not bypass
    // the context gate for permissions granted through the sharing path.
    const nonOwnerResult = this.lookupMatrix(
      entityType,
      action,
      role,
      OwnerStatus.NON_OWNER,
      sharingState
    );
    if (!nonOwnerResult) {
      this.logger.debug(
        `Access denied (matrix): user=${userId} entity=${entityType}/${entityId} action=${action} role=${role} owner=${ownerStatus} sharing=${sharingState}`
      );
      return false;
    }

    if (projectId) {
      const roleScope = await this.contextAccessService.getRoleScope(userId, projectId);
      if (roleScope === RoleScope.SELECTED_CONTEXTS) {
        const hasOverlap = await this.contextAccessService.hasContextOverlap(
          userId,
          entityType,
          entityId,
          projectId
        );
        if (!hasOverlap) {
          this.logger.debug(
            `Access denied (context): user=${userId} entity=${entityType}/${entityId} no context overlap`
          );
          return false;
        }
      }
    }

    return true;
  }

  async canAccessMany(
    userId: string,
    roles: string[],
    entityType: EntityType,
    entityIds: readonly string[],
    action: Action,
    projectId?: string
  ): Promise<Map<string, boolean>> {
    const uniqueIds = Array.from(new Set(entityIds));
    const inProject = projectId
      ? await this.findIdsInProject(entityType, uniqueIds, projectId)
      : undefined;
    const results = await Promise.all(
      uniqueIds.map(id =>
        inProject && !inProject.has(id)
          ? false
          : this.decide(userId, roles, entityType, id, action, projectId)
      )
    );
    return new Map(uniqueIds.map((id, index) => [id, results[index]]));
  }

  /** Fails closed (empty set) for entity types it cannot scope to a project. */
  private async findIdsInProject(
    entityType: EntityType,
    ids: readonly string[],
    projectId: string
  ): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const id = In([...ids]);
    let rows: { id: string }[];
    switch (entityType) {
      case EntityType.DATA_MART:
        rows = await this.dataMartRepository.find({
          where: { id, projectId },
          select: ['id'],
          loadEagerRelations: false,
        });
        break;
      case EntityType.STORAGE:
        rows = await this.dataStorageRepository.find({
          where: { id, projectId },
          select: ['id'],
          loadEagerRelations: false,
        });
        break;
      case EntityType.DESTINATION:
        rows = await this.dataDestinationRepository.find({
          where: { id, projectId },
          select: ['id'],
          loadEagerRelations: false,
        });
        break;
      case EntityType.CREDENTIAL:
        if (!this.credentialRepository) return new Set();
        rows = await this.credentialRepository.find({
          where: { id, projectId },
          select: ['id'],
          loadEagerRelations: false,
        });
        break;
      case EntityType.REPORT:
        rows = await this.reportRepository.find({
          where: { id, dataMart: { projectId } },
          select: ['id'],
          loadEagerRelations: false,
        });
        break;
      default:
        return new Set();
    }
    return new Set(rows.map(row => row.id));
  }

  /**
   * Explains whether one member can take an action on a Data Mart, from facts the caller already
   * loaded, so a whole member list costs no query per member. Takes the same steps as
   * {@link canAccess} — admin, ownership, sharing, then the context gate — and names the step that
   * settled it. A refusal at the sharing step also says whether Sharing, owning the Data Mart, or
   * only another role could grant the action.
   */
  explainDataMartAccess(facts: DataMartAccessFacts, action: Action): DataMartAccessExplanation {
    const role = this.resolveRole(facts.roles);
    const allows = (asRole: Role, ownerStatus: OwnerStatus, sharingState: SharingState) =>
      this.lookupMatrix(EntityType.DATA_MART, action, asRole, ownerStatus, sharingState);

    if (role === Role.ADMIN) {
      return {
        granted: allows(Role.ADMIN, OwnerStatus.ADMIN, SharingState.NOT_SHARED),
        reason: DataMartAccessReason.PROJECT_ADMIN,
      };
    }

    const sharingState = this.resolveReportingMaintenanceSharing(
      facts.availableForReporting,
      facts.availableForMaintenance
    );

    if (
      facts.ownerStatus !== OwnerStatus.NON_OWNER &&
      allows(role, facts.ownerStatus, sharingState)
    ) {
      return { granted: true, reason: DataMartAccessReason.OWNER };
    }

    if (!allows(role, OwnerStatus.NON_OWNER, sharingState)) {
      let reason = DataMartAccessReason.ROLE_REQUIRED;
      if (DATA_MART_SHARED_STATES.some(state => allows(role, OwnerStatus.NON_OWNER, state))) {
        reason = DataMartAccessReason.NOT_SHARED;
      } else if (allows(role, OwnerStatus.TECH_OWNER, sharingState)) {
        reason = DataMartAccessReason.OWNER_REQUIRED;
      }
      return { granted: false, reason };
    }

    if (facts.roleScope !== RoleScope.SELECTED_CONTEXTS) {
      return { granted: true, reason: DataMartAccessReason.PROJECT_WIDE_ACCESS };
    }

    if (facts.dataMartContextIds.length === 0) {
      return { granted: false, reason: DataMartAccessReason.DATA_MART_HAS_NO_CONTEXT };
    }

    const dataMartContextIds = new Set(facts.dataMartContextIds);
    const sharesContext = facts.memberContextIds.some(id => dataMartContextIds.has(id));
    return sharesContext
      ? { granted: true, reason: DataMartAccessReason.SHARED_CONTEXT }
      : { granted: false, reason: DataMartAccessReason.NO_SHARED_CONTEXT };
  }

  private lookupMatrix(
    entityType: EntityType,
    action: Action,
    role: Role,
    ownerStatus: OwnerStatus,
    sharingState: SharingState
  ): boolean {
    const key = this.buildKey(entityType, action, role, ownerStatus, sharingState);
    const result = this.matrixMap.get(key);
    if (result === undefined) {
      this.logger.warn(`No access rule found for: ${key}. Denying by default.`);
      return false;
    }
    return result;
  }

  private resolveRole(roles: string[]): Role {
    if (roles.includes('admin')) return Role.ADMIN;
    if (roles.includes('editor')) return Role.EDITOR;
    return Role.VIEWER;
  }

  async getOwnerStatus(
    userId: string,
    entityType: EntityType,
    entityId: string
  ): Promise<OwnerStatus> {
    switch (entityType) {
      case EntityType.STORAGE: {
        const count = await this.storageOwnerRepository.count({
          where: { storageId: entityId, userId },
        });
        return count > 0 ? OwnerStatus.OWNER : OwnerStatus.NON_OWNER;
      }
      case EntityType.DATA_MART: {
        const techCount = await this.dataMartTechnicalOwnerRepository.count({
          where: { dataMartId: entityId, userId },
        });
        if (techCount > 0) return OwnerStatus.TECH_OWNER;

        const bizCount = await this.dataMartBusinessOwnerRepository.count({
          where: { dataMartId: entityId, userId },
        });
        if (bizCount > 0) return OwnerStatus.BIZ_OWNER;

        return OwnerStatus.NON_OWNER;
      }
      case EntityType.DESTINATION: {
        const count = await this.destinationOwnerRepository.count({
          where: { destinationId: entityId, userId },
        });
        return count > 0 ? OwnerStatus.OWNER : OwnerStatus.NON_OWNER;
      }
      case EntityType.CREDENTIAL: {
        if (!this.credentialOwnerRepository) return OwnerStatus.NON_OWNER;
        const count = await this.credentialOwnerRepository.count({
          where: { credentialId: entityId, userId },
        });
        return count > 0 ? OwnerStatus.OWNER : OwnerStatus.NON_OWNER;
      }
      case EntityType.REPORT: {
        const count = await this.reportOwnerRepository.count({
          where: { reportId: entityId, userId },
        });
        return count > 0 ? OwnerStatus.OWNER : OwnerStatus.NON_OWNER;
      }
      default:
        return OwnerStatus.NON_OWNER;
    }
  }

  async getSharingState(entityType: EntityType, entityId: string): Promise<SharingState> {
    switch (entityType) {
      case EntityType.STORAGE: {
        const storage = await this.dataStorageRepository.findOne({
          where: { id: entityId },
          select: ['id', 'availableForUse', 'availableForMaintenance'],
        });
        if (!storage) return SharingState.NOT_SHARED;
        return this.resolveUseMaintenanceSharing(
          storage.availableForUse,
          storage.availableForMaintenance
        );
      }
      case EntityType.DATA_MART: {
        const dm = await this.dataMartRepository.findOne({
          where: { id: entityId },
          select: ['id', 'availableForReporting', 'availableForMaintenance'],
        });
        if (!dm) return SharingState.NOT_SHARED;
        return this.resolveReportingMaintenanceSharing(
          dm.availableForReporting,
          dm.availableForMaintenance
        );
      }
      case EntityType.DESTINATION: {
        const dest = await this.dataDestinationRepository.findOne({
          where: { id: entityId },
          select: ['id', 'availableForUse', 'availableForMaintenance'],
        });
        if (!dest) return SharingState.NOT_SHARED;
        return this.resolveUseMaintenanceSharing(
          dest.availableForUse,
          dest.availableForMaintenance
        );
      }
      case EntityType.CREDENTIAL: {
        if (!this.credentialRepository) return SharingState.NOT_SHARED;
        const credential = await this.credentialRepository.findOne({
          where: { id: entityId },
          select: ['id', 'availableForUse', 'availableForMaintenance'],
        });
        if (!credential) return SharingState.NOT_SHARED;
        return this.resolveUseMaintenanceSharing(
          credential.availableForUse,
          credential.availableForMaintenance
        );
      }
      default:
        return SharingState.NOT_SHARED;
    }
  }

  /**
   * DM Trigger access — inherited from parent DataMart.
   * SEE trigger = SEE parent DM.
   * MANAGE_TRIGGERS = DM maintenance access (EDIT on DM).
   */
  async canAccessDmTrigger(
    userId: string,
    roles: string[],
    _triggerId: string,
    dataMartId: string,
    action: Action,
    projectId: string
  ): Promise<boolean> {
    const role = this.resolveRole(roles);
    if (role === Role.ADMIN) {
      const inProject = await this.findIdsInProject(EntityType.DATA_MART, [dataMartId], projectId);
      return inProject.has(dataMartId);
    }

    if (action === Action.SEE) {
      return this.canAccess(userId, roles, EntityType.DATA_MART, dataMartId, Action.SEE, projectId);
    }
    // MANAGE_TRIGGERS, EDIT, DELETE → requires DM maintenance (mapped to MANAGE_TRIGGERS on DM)
    return this.canAccess(
      userId,
      roles,
      EntityType.DATA_MART,
      dataMartId,
      Action.MANAGE_TRIGGERS,
      projectId
    );
  }

  /**
   * Report access — DM visibility boundary + ownership.
   * SEE report = SEE parent DM.
   * EDIT/DELETE/RUN = DM maintenance (EDIT on DM) OR Report ownership.
   */
  async canAccessReport(
    userId: string,
    roles: string[],
    reportId: string,
    dataMartId: string,
    action: Action,
    projectId: string
  ): Promise<boolean> {
    const role = this.resolveRole(roles);
    if (role === Role.ADMIN) {
      const inProject = await this.findIdsInProject(EntityType.DATA_MART, [dataMartId], projectId);
      return inProject.has(dataMartId);
    }

    // DM must be visible
    const canSeeDm = await this.canAccess(
      userId,
      roles,
      EntityType.DATA_MART,
      dataMartId,
      Action.SEE,
      projectId
    );
    if (!canSeeDm) return false;

    if (action === Action.SEE) return true;

    // EDIT/DELETE/RUN: DM maintenance access = full report mutation
    const hasDmMaintenance = await this.canAccess(
      userId,
      roles,
      EntityType.DATA_MART,
      dataMartId,
      Action.EDIT,
      projectId
    );
    if (hasDmMaintenance) return true;

    // Or: report ownership
    const ownerCount = await this.reportOwnerRepository.count({
      where: { reportId, userId },
    });
    return ownerCount > 0;
  }

  private resolveUseMaintenanceSharing(
    availableForUse: boolean,
    availableForMaintenance: boolean
  ): SharingState {
    if (availableForUse && availableForMaintenance) return SharingState.SHARED_FOR_BOTH;
    if (availableForUse) return SharingState.SHARED_FOR_USE;
    if (availableForMaintenance) return SharingState.SHARED_FOR_MAINTENANCE;
    return SharingState.NOT_SHARED;
  }

  private resolveReportingMaintenanceSharing(
    availableForReporting: boolean,
    availableForMaintenance: boolean
  ): SharingState {
    if (availableForReporting && availableForMaintenance) return SharingState.SHARED_FOR_BOTH;
    if (availableForReporting) return SharingState.SHARED_FOR_REPORTING;
    if (availableForMaintenance) return SharingState.SHARED_FOR_MAINTENANCE;
    return SharingState.NOT_SHARED;
  }
}
