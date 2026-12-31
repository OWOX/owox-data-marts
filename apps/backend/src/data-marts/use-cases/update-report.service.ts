import { Repository } from 'typeorm';
import { Transactional } from 'typeorm-transactional';
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Report } from '../entities/report.entity';
import { DataDestination } from '../entities/data-destination.entity';
import { ReportMapper } from '../mappers/report.mapper';
import { UpdateReportCommand } from '../dto/domain/update-report.command';
import { ReportDto } from '../dto/domain/report.dto';
import { DataDestinationAccessValidatorFacade } from '../data-destination-types/facades/data-destination-access-validator.facade';
import { isSameGoogleSheet } from '../data-destination-types/data-destination-config.guards';
import { DataDestinationService } from '../services/data-destination.service';
import { UserProjectionsFetcherService } from '../services/user-projections-fetcher.service';
import { ReportOwner } from '../entities/report-owner.entity';
import { resolveOwnerUsers } from '../utils/resolve-owner-users';
import { syncOwners } from '../utils/sync-owners';
import { IdpProjectionsFacade } from '../../idp/facades/idp-projections.facade';
import { AccessDecisionService, EntityType, Action } from '../services/access-decision';
import { ReportAccessService } from '../services/report-access.service';
import { ReportService } from '../services/report.service';
import { ReportDataCacheService } from '../services/report-data-cache.service';
import { OutputControlsValidatorService } from '../services/output-controls-validator.service';
import {
  foldEmptyUniqueCountConfig,
  normalizeUniqueCountSources,
} from '../dto/schemas/unique-count-sources';
import {
  foldEmptyAutoAggregationOptOut,
  selectedAutoAggregationOptOut,
} from '../dto/schemas/auto-aggregation-opt-out.schema';
import { AdvancedSearchIndexSyncService } from '../services/advanced-search-index-sync.service';
import { SearchableEntityType } from '../../common/search/search.facade';
import { assertRunAfterConnectorRunAllowed } from '../utils/assert-run-after-connector-run-allowed';
import { DataDestinationCredentialsResolver } from '../data-destination-types/data-destination-credentials-resolver.service';
import { DestinationCredentialBindingService } from '../data-destination-types/destination-credential-binding.service';

@Injectable()
export class UpdateReportService {
  constructor(
    @InjectRepository(Report)
    private readonly reportRepository: Repository<Report>,
    private readonly dataDestinationService: DataDestinationService,
    private readonly dataDestinationAccessValidationFacade: DataDestinationAccessValidatorFacade,
    private readonly mapper: ReportMapper,
    private readonly userProjectionsFetcherService: UserProjectionsFetcherService,
    private readonly idpProjectionsFacade: IdpProjectionsFacade,
    @InjectRepository(ReportOwner)
    private readonly reportOwnerRepository: Repository<ReportOwner>,
    private readonly reportAccessService: ReportAccessService,
    private readonly reportDataCacheService: ReportDataCacheService,
    private readonly outputControlsValidator: OutputControlsValidatorService,
    private readonly accessDecisionService: AccessDecisionService,
    private readonly credentialsResolver: DataDestinationCredentialsResolver,
    private readonly destinationCredentials: DestinationCredentialBindingService,
    private readonly reportService: ReportService,
    private readonly advancedSearchIndexSync?: AdvancedSearchIndexSyncService
  ) {}

  @Transactional()
  async run(command: UpdateReportCommand): Promise<ReportDto> {
    // Find the existing report
    const report = await this.reportRepository.findOne({
      where: {
        id: command.id,
        dataMart: {
          projectId: command.projectId,
        },
      },
      relations: ['dataMart', 'dataDestination', 'owners'],
    });

    if (!report) {
      throw new NotFoundException(`Report with ID ${command.id} not found`);
    }

    await this.reportAccessService.checkMutateAccess(
      command.userId,
      command.roles,
      command.id,
      command.projectId
    );

    const loadedTarget = {
      id: report.id,
      destinationId: report.dataDestination.id,
      destinationConfig: report.destinationConfig,
    };

    // Get the data destination if it's being changed and verify caller can USE it
    let dataDestination: DataDestination = report.dataDestination;
    const destinationIsChanging = command.dataDestinationId !== dataDestination.id;
    if (destinationIsChanging) {
      dataDestination = await this.dataDestinationService.getByIdAndProjectId(
        command.dataDestinationId,
        command.projectId
      );

      // Permissions Model: caller must have USE on the new destination
      if (command.userId) {
        const canUseNewDest = await this.accessDecisionService.canAccess(
          command.userId,
          command.roles,
          EntityType.DESTINATION,
          dataDestination.id,
          Action.USE,
          command.projectId
        );
        if (!canUseNewDest) {
          throw new ForbiddenException('You do not have access to the Destination for this report');
        }
      }
    }

    // Validate access to the data destination
    // The member is checked only when they move the report, so an old one stays editable
    const targetIsChanging =
      destinationIsChanging ||
      !isSameGoogleSheet(report.destinationConfig, command.destinationConfig);
    const checkedCredentialId = await this.destinationCredentials.boundCredentialIdOfDestination(
      command.projectId,
      dataDestination.id
    );
    await this.dataDestinationAccessValidationFacade.checkAccess(
      dataDestination.type,
      command.destinationConfig,
      dataDestination,
      targetIsChanging
        ? {
            projectId: command.projectId,
            userId: command.userId,
            roles: command.roles,
            email: command.userEmail,
            reportId: command.id,
          }
        : undefined
    );

    // Validate owners BEFORE mutating
    if (command.ownerIds !== undefined) {
      for (const ownerId of command.ownerIds) {
        const canOwn = await this.reportAccessService.canBeOwner(
          ownerId,
          report,
          command.projectId
        );
        if (!canOwn) {
          throw new BadRequestException(
            `User ${ownerId} cannot be added as report owner — not a valid project member or lacks required access.`
          );
        }
      }
    }

    const previousUniqueCountConfig = foldEmptyUniqueCountConfig(report.uniqueCountConfig);
    const nextUniqueCountConfig = foldEmptyUniqueCountConfig(command.uniqueCountConfig);
    // Compared NORMALIZED: a report storing the legacy `true` comes back from the web as `['']`,
    // and comparing the raw shapes would read that as a config change on a title-only save —
    // invalidating the cached data and re-billing a warehouse query for an identical config.
    const uniqueCountChanged =
      JSON.stringify(normalizeUniqueCountSources(previousUniqueCountConfig)) !==
      JSON.stringify(normalizeUniqueCountSources(nextUniqueCountConfig));

    await this.outputControlsValidator.validateForReport({
      storageType: report.dataMart.storage.type,
      dataMartId: report.dataMart.id,
      projectId: report.dataMart.projectId,
      columnConfig: command.columnConfig ?? null,
      filterConfig: command.filterConfig ?? null,
      sortConfig: command.sortConfig ?? null,
      limitConfig: command.limitConfig ?? null,
      aggregationConfig: command.aggregationConfig ?? null,
      dateTruncConfig: command.dateTruncConfig ?? null,
      uniqueCountConfig: nextUniqueCountConfig,
      accessor: { userId: command.userId, roles: command.roles },
      dataMartSchemaFields: report.dataMart.schema?.fields,
      // Only a CHANGED selection is a fresh assertion by the caller. Re-sending the stored one —
      // what MCP update_report and every GET→PUT client do — must not turn a source going stale
      // into a permanent 400 on renaming the report.
      rejectUnavailableUniqueCountSources: uniqueCountChanged,
    });

    // Column order is part of the report output, so a serialized compare is intentional —
    // reordering alone must rebuild the cached reader.
    const previousColumnConfig = report.columnConfig ?? null;
    const nextColumnConfig = command.columnConfig ?? null;
    const columnConfigChanged =
      JSON.stringify(previousColumnConfig) !== JSON.stringify(nextColumnConfig);

    const previousFilterConfig = report.filterConfig ?? null;
    const nextFilterConfig = command.filterConfig ?? null;
    const filterChanged = JSON.stringify(previousFilterConfig) !== JSON.stringify(nextFilterConfig);

    const previousSortConfig = report.sortConfig ?? null;
    const nextSortConfig = command.sortConfig ?? null;
    const sortChanged = JSON.stringify(previousSortConfig) !== JSON.stringify(nextSortConfig);

    const previousLimitConfig = report.limitConfig ?? null;
    const nextLimitConfig = command.limitConfig ?? null;
    const limitChanged = previousLimitConfig !== nextLimitConfig;

    const previousAggregationConfig = report.aggregationConfig ?? null;
    const nextAggregationConfig = command.aggregationConfig ?? null;
    const aggregationChanged =
      JSON.stringify(previousAggregationConfig) !== JSON.stringify(nextAggregationConfig);

    const previousDateTruncConfig = report.dateTruncConfig ?? null;
    const nextDateTruncConfig = command.dateTruncConfig ?? null;
    const dateTruncChanged =
      JSON.stringify(previousDateTruncConfig) !== JSON.stringify(nextDateTruncConfig);

    // Absent means "not sent", not "cleared": an extension build or API client that predates the
    // field would otherwise wipe the analyst's opt-out on every save.
    const previousAutoAggregationOptOut = foldEmptyAutoAggregationOptOut(
      report.autoAggregationOptOut
    );
    const nextAutoAggregationOptOut = selectedAutoAggregationOptOut(
      command.autoAggregationOptOut === undefined
        ? previousAutoAggregationOptOut
        : command.autoAggregationOptOut,
      nextColumnConfig
    );
    const autoAggregationOptOutChanged =
      JSON.stringify(previousAutoAggregationOptOut) !== JSON.stringify(nextAutoAggregationOptOut);

    const wasRunAfterConnectorRun = !!report.runAfterConnectorRunById;
    const nextRunAfterConnectorRun =
      command.runAfterConnectorRun === undefined
        ? wasRunAfterConnectorRun
        : command.runAfterConnectorRun;
    if (nextRunAfterConnectorRun) {
      assertRunAfterConnectorRunAllowed(
        dataDestination.type,
        report.dataMart.definitionType,
        command.userId
      );
    }

    report.title = command.title;
    report.dataDestination = dataDestination;
    report.destinationConfig = command.destinationConfig;
    report.columnConfig = nextColumnConfig;
    report.filterConfig = nextFilterConfig;
    report.sortConfig = nextSortConfig;
    report.limitConfig = nextLimitConfig;
    report.aggregationConfig = nextAggregationConfig;
    report.dateTruncConfig = nextDateTruncConfig;
    report.uniqueCountConfig = nextUniqueCountConfig;
    report.autoAggregationOptOut = nextAutoAggregationOptOut;

    if (!nextRunAfterConnectorRun) {
      report.runAfterConnectorRunById = null;
    } else if (!wasRunAfterConnectorRun || destinationIsChanging) {
      if (!wasRunAfterConnectorRun) {
        await this.reportAccessService.checkOperateAccessForReport(
          command.userId,
          command.roles,
          report,
          command.projectId
        );
      }
      report.runAfterConnectorRunById = command.userId;
    }

    if (targetIsChanging) {
      await this.destinationCredentials.assertStillBound(
        command.projectId,
        dataDestination.id,
        checkedCredentialId
      );
      await this.reportService.assertSameTarget(loadedTarget);
    }
    const updatedReport = await this.reportRepository.save(report);
    await this.advancedSearchIndexSync?.scheduleReindex(
      SearchableEntityType.REPORT,
      updatedReport.id,
      command.projectId
    );

    if (command.ownerIds !== undefined) {
      await syncOwners(
        this.reportOwnerRepository,
        'reportId',
        updatedReport.id,
        report.dataMart.projectId,
        command.ownerIds,
        this.idpProjectionsFacade,
        userId => {
          const o = new ReportOwner();
          o.reportId = updatedReport.id;
          o.userId = userId;
          return o;
        }
      );
    }

    if (
      columnConfigChanged ||
      filterChanged ||
      sortChanged ||
      limitChanged ||
      aggregationChanged ||
      dateTruncChanged ||
      uniqueCountChanged ||
      autoAggregationOptOutChanged
    ) {
      await this.reportDataCacheService.invalidateByReportId(updatedReport.id);
    }

    // Reload to get fresh owners
    const fresh = await this.reportRepository.findOne({
      where: { id: updatedReport.id },
      relations: ['dataMart', 'dataDestination', 'owners'],
    });

    if (!fresh) {
      throw new NotFoundException(`Report with ID ${updatedReport.id} not found`);
    }

    const allUserIds = [...(fresh.createdById ? [fresh.createdById] : []), ...fresh.ownerIds];
    const userProjections =
      await this.userProjectionsFetcherService.fetchUserProjectionsList(allUserIds);
    const createdByUser = fresh.createdById
      ? (userProjections.getByUserId(fresh.createdById) ?? null)
      : null;

    const capabilities = await this.reportAccessService.computeCapabilitiesForReport(
      command.userId,
      command.roles,
      fresh,
      command.projectId
    );
    const destinationSummaries = await this.credentialsResolver.summarize(
      command.projectId,
      command.userId,
      command.roles,
      [fresh.dataDestination]
    );

    return this.mapper.toDomainDto(
      fresh,
      createdByUser,
      resolveOwnerUsers(fresh.ownerIds, userProjections),
      capabilities,
      destinationSummaries
    );
  }
}
