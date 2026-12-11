import { Injectable } from '@nestjs/common';
import { BatchDataMartHealthStatusResponseDto } from '../dto/domain/batch-data-mart-health-status-response.dto';
import { BatchDataMartHealthStatusCommand } from '../dto/domain/batch-data-mart-health-status.command';
import { RoleScope } from '../enums/role-scope.enum';
import { DataMartMapper } from '../mappers/data-mart.mapper';
import { ContextAccessService } from '../services/context/context-access.service';
import { DataMartRunService } from '../services/data-mart-run.service';
import { DataMartService } from '../services/data-mart.service';
import { UserProjectionsFetcherService } from '../services/user-projections-fetcher.service';

@Injectable()
export class BatchDataMartHealthStatusService {
  constructor(
    private readonly dataMartRunService: DataMartRunService,
    private readonly userProjectionsFetcherService: UserProjectionsFetcherService,
    private readonly mapper: DataMartMapper,
    private readonly dataMartService: DataMartService,
    private readonly contextAccessService: ContextAccessService
  ) {}

  async run(
    command: BatchDataMartHealthStatusCommand
  ): Promise<BatchDataMartHealthStatusResponseDto> {
    if (!command.ids.length) {
      return new BatchDataMartHealthStatusResponseDto([]);
    }

    // Same visibility rule as the Data Marts list: one role scope, one query.
    const roleScope: RoleScope = command.roles.includes('admin')
      ? RoleScope.ENTIRE_PROJECT
      : await this.contextAccessService.getRoleScope(command.userId, command.projectId);
    const visibleSet = new Set(
      await this.dataMartService.findVisibleIdsByProjectIdAndIds(command.projectId, command.ids, {
        userId: command.userId,
        roles: command.roles,
        roleScope,
      })
    );
    // The query has no ORDER BY; the response must follow the request order, without duplicates.
    const visibleIds = [...new Set(command.ids)].filter(id => visibleSet.has(id));
    if (!visibleIds.length) {
      return new BatchDataMartHealthStatusResponseDto([]);
    }

    // Fetch the latest runs by type for the visible data marts, filtering by project id
    const latestRuns = await this.dataMartRunService.getLatestRunsByTypeForDataMarts(
      visibleIds,
      command.projectId
    );

    // Fetch user projections (if runs exist)
    const userProjections =
      await this.userProjectionsFetcherService.fetchRelevantUserProjections(latestRuns);

    // Map them to domain DTOs
    return this.mapper.toBatchHealthStatusDomainResponse(visibleIds, latestRuns, userProjections);
  }
}
