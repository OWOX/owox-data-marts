import { BatchDataMartHealthStatusResponseDto } from '../dto/domain/batch-data-mart-health-status-response.dto';
import { BatchDataMartHealthStatusCommand } from '../dto/domain/batch-data-mart-health-status.command';
import { RoleScope } from '../enums/role-scope.enum';
import { DataMartMapper } from '../mappers/data-mart.mapper';
import { ContextAccessService } from '../services/context/context-access.service';
import { DataMartRunService } from '../services/data-mart-run.service';
import { DataMartService } from '../services/data-mart.service';
import { UserProjectionsFetcherService } from '../services/user-projections-fetcher.service';
import { BatchDataMartHealthStatusService } from './batch-data-mart-health-status.service';

describe('BatchDataMartHealthStatusService', () => {
  const dataMartRunService = { getLatestRunsByTypeForDataMarts: jest.fn() };
  const userProjectionsFetcherService = { fetchRelevantUserProjections: jest.fn() };
  const mapper = { toBatchHealthStatusDomainResponse: jest.fn() };
  const dataMartService = { findVisibleIdsByProjectIdAndIds: jest.fn() };
  const contextAccessService = { getRoleScope: jest.fn() };

  const service = new BatchDataMartHealthStatusService(
    dataMartRunService as unknown as DataMartRunService,
    userProjectionsFetcherService as unknown as UserProjectionsFetcherService,
    mapper as unknown as DataMartMapper,
    dataMartService as unknown as DataMartService,
    contextAccessService as unknown as ContextAccessService
  );

  beforeEach(() => {
    jest.clearAllMocks();
    dataMartRunService.getLatestRunsByTypeForDataMarts.mockResolvedValue([]);
    userProjectionsFetcherService.fetchRelevantUserProjections.mockResolvedValue(undefined);
    mapper.toBatchHealthStatusDomainResponse.mockReturnValue(
      new BatchDataMartHealthStatusResponseDto([])
    );
    dataMartService.findVisibleIdsByProjectIdAndIds.mockResolvedValue(['visible']);
  });

  it('passes the member role scope to the visibility query and fetches runs only for visible IDs', async () => {
    contextAccessService.getRoleScope.mockResolvedValue(RoleScope.SELECTED_CONTEXTS);

    await service.run(
      new BatchDataMartHealthStatusCommand('project-1', ['visible', 'hidden'], 'user-1', ['viewer'])
    );

    expect(contextAccessService.getRoleScope).toHaveBeenCalledWith('user-1', 'project-1');
    expect(dataMartService.findVisibleIdsByProjectIdAndIds).toHaveBeenCalledWith(
      'project-1',
      ['visible', 'hidden'],
      { userId: 'user-1', roles: ['viewer'], roleScope: RoleScope.SELECTED_CONTEXTS }
    );
    expect(dataMartRunService.getLatestRunsByTypeForDataMarts).toHaveBeenCalledWith(
      ['visible'],
      'project-1'
    );
    expect(mapper.toBatchHealthStatusDomainResponse.mock.calls[0][0]).toEqual(['visible']);
  });

  it('keeps the request order whatever order the visibility query returns', async () => {
    dataMartService.findVisibleIdsByProjectIdAndIds.mockResolvedValue(['a', 'b']);
    contextAccessService.getRoleScope.mockResolvedValue(RoleScope.SELECTED_CONTEXTS);

    await service.run(
      new BatchDataMartHealthStatusCommand('project-1', ['b', 'a'], 'user-1', ['viewer'])
    );

    expect(dataMartRunService.getLatestRunsByTypeForDataMarts).toHaveBeenCalledWith(
      ['b', 'a'],
      'project-1'
    );
    expect(mapper.toBatchHealthStatusDomainResponse.mock.calls[0][0]).toEqual(['b', 'a']);
  });

  it('gives an admin the whole project without reading a role scope', async () => {
    await service.run(
      new BatchDataMartHealthStatusCommand('project-1', ['visible', 'hidden'], 'user-0', ['admin'])
    );

    expect(contextAccessService.getRoleScope).not.toHaveBeenCalled();
    expect(dataMartService.findVisibleIdsByProjectIdAndIds).toHaveBeenCalledWith(
      'project-1',
      ['visible', 'hidden'],
      { userId: 'user-0', roles: ['admin'], roleScope: RoleScope.ENTIRE_PROJECT }
    );
  });

  it('returns an empty response and reads no runs when no ID is visible', async () => {
    dataMartService.findVisibleIdsByProjectIdAndIds.mockResolvedValue([]);
    contextAccessService.getRoleScope.mockResolvedValue(RoleScope.SELECTED_CONTEXTS);

    const result = await service.run(
      new BatchDataMartHealthStatusCommand('project-1', ['hidden'], 'user-1', ['viewer'])
    );

    expect(result.items).toEqual([]);
    expect(dataMartRunService.getLatestRunsByTypeForDataMarts).not.toHaveBeenCalled();
  });
});
