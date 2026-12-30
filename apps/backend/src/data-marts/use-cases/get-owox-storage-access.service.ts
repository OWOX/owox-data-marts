import { Injectable } from '@nestjs/common';
import { IdpProjectionsFacade } from '../../idp/facades/idp-projections.facade';
import { GetOwoxStorageAccessCommand } from '../dto/domain/get-owox-storage-access.command';
import { ManagedStorageService } from '../owox-storage/managed-storage.service';
import { AccessDecisionService, Action, EntityType } from '../services/access-decision';

export interface OwoxStorageAccess {
  hasOwoxStorage: boolean;
  fullAccessUserIds: string[];
}

@Injectable()
export class GetOwoxStorageAccessService {
  constructor(
    private readonly managedStorages: ManagedStorageService,
    private readonly idpProjectionsFacade: IdpProjectionsFacade,
    private readonly accessDecisionService: AccessDecisionService
  ) {}

  async run(command: GetOwoxStorageAccessCommand): Promise<OwoxStorageAccess> {
    const storages = await this.managedStorages.findByProject(command.projectId);
    if (storages.length === 0) return { hasOwoxStorage: false, fullAccessUserIds: [] };

    const storageIds = storages.map(storage => storage.storageId);
    const requestedIds = new Set(command.userIds);
    // Strict read: with no member list at all, the caller must get an error, not an empty answer.
    const members = await this.idpProjectionsFacade.getProjectMembersOrThrow(command.projectId);

    const fullAccessUserIds: string[] = [];
    for (const member of members.filter(m => !m.isOutbound && requestedIds.has(m.userId))) {
      const canEdit = await this.accessDecisionService.canAccessMany(
        member.userId,
        [member.role],
        EntityType.STORAGE,
        storageIds,
        Action.EDIT,
        command.projectId
      );
      if (storageIds.every(id => canEdit.get(id))) fullAccessUserIds.push(member.userId);
    }

    return { hasOwoxStorage: true, fullAccessUserIds };
  }
}
