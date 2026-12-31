const commitCallbacks: Array<() => unknown> = [];
jest.mock('typeorm-transactional', () => ({
  Transactional: () => (_target: unknown, _key: string, descriptor: PropertyDescriptor) =>
    descriptor,
  runOnTransactionCommit: jest.fn((fn: () => unknown) => commitCallbacks.push(fn)),
}));

jest.mock('../services/user-projections-fetcher.service', () => ({
  UserProjectionsFetcherService: jest.fn(),
}));

jest.mock('../../idp/facades/idp-projections.facade', () => ({
  IdpProjectionsFacade: jest.fn(),
}));

jest.mock('../data-destination-types/facades/data-destination-access-validator.facade', () => ({
  DataDestinationAccessValidatorFacade: jest.fn(),
}));

jest.mock('../utils/sync-owners', () => ({
  syncOwners: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../utils/resolve-owner-users', () => ({
  resolveOwnerUsers: jest.fn().mockReturnValue([]),
}));

import { BadRequestException, Logger } from '@nestjs/common';
import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';
import { CreateReportService } from './create-report.service';
import { CreateReportCommand } from '../dto/domain/create-report.command';
import { DataMartStatus } from '../enums/data-mart-status.enum';
import { DataStorageType } from '../data-storage-types/enums/data-storage-type.enum';
import { syncOwners } from '../utils/sync-owners';
import { SearchableEntityType } from '../../common/search/search.facade';

describe('CreateReportService', () => {
  // The schema is what carries `dataMartSchemaFields` into the validator, and that argument is
  // what enables every calculated-field refusal at report save. Without it here the assertion
  // below compares `undefined` against an absent key — which Jest treats as equal, so deleting the
  // line that passes it left the whole suite green and the refusals silently off.
  const schemaFields = [
    { name: 'clicks', type: 'INTEGER' },
    { name: 'ctr', type: 'FLOAT', calculated: { formula: 'SUM(clicks)', level: 'metric' } },
  ];
  const dataMart = {
    id: 'dm-1',
    status: DataMartStatus.PUBLISHED,
    projectId: 'proj-1',
    storage: { type: DataStorageType.GOOGLE_BIGQUERY },
    schema: { type: 'bigquery-data-mart-schema', fields: schemaFields },
  };
  const dataDestination = { id: 'dest-1', type: 'LOOKER_STUDIO' };
  const savedReport = { id: 'report-1', createdById: 'user-0', owners: [], ownerIds: [] };

  const createService = (
    outputControlsValidatorOverride?: Partial<{ validateForReport: jest.Mock }>
  ) => {
    const reportRepository = {
      create: jest.fn().mockReturnValue(savedReport),
      save: jest.fn().mockResolvedValue(savedReport),
    };
    const reportOwnerRepository = {};
    const lookerStudioReportService = {
      restoreIfDeleted: jest.fn().mockResolvedValue(null),
    };
    const dataMartService = {
      getByIdAndProjectId: jest.fn().mockResolvedValue(dataMart),
    };
    const dataDestinationService = {
      getByIdAndProjectId: jest.fn().mockResolvedValue(dataDestination),
    };
    const destinationCredentials = {
      boundCredentialIdOfDestination: jest.fn().mockResolvedValue('cred-1'),
      assertStillBound: jest.fn().mockResolvedValue(undefined),
    };
    const dataDestinationAccessValidationFacade = {
      checkAccess: jest.fn().mockResolvedValue(undefined),
    };
    const mapper = {
      toDomainDto: jest
        .fn()
        .mockImplementation(
          (
            _entity: unknown,
            _createdByUser: unknown,
            _ownerUsers: unknown,
            capabilities?: { canRun: boolean; canManageTriggers: boolean; canEditConfig: boolean }
          ) => ({
            id: 'report-1',
            canRun: capabilities?.canRun ?? false,
            canManageTriggers: capabilities?.canManageTriggers ?? false,
            canEditConfig: capabilities?.canEditConfig ?? false,
          })
        ),
    };
    const userProjectionsFetcherService = {
      fetchUserProjectionsList: jest.fn().mockResolvedValue({
        getByUserId: jest.fn().mockReturnValue(null),
      }),
    };
    const idpProjectionsFacade = {};
    const eventDispatcher = {
      publishOnCommit: jest.fn().mockResolvedValue(undefined),
    };
    const accessDecisionService = {
      canAccess: jest.fn().mockResolvedValue(true),
    };
    const outputControlsValidator = {
      validateForReport: jest.fn().mockResolvedValue(undefined),
      ...outputControlsValidatorOverride,
    };
    const reportAccessService = {
      canOperate: jest.fn().mockResolvedValue(true),
      canMutate: jest.fn().mockResolvedValue(true),
      computeCapabilitiesForReport: jest.fn().mockResolvedValue({
        canRun: true,
        canManageTriggers: true,
        canEditConfig: true,
      }),
    };
    const advancedSearchIndexSync = { scheduleReindex: jest.fn().mockResolvedValue(undefined) };
    const connectorLoadReports = {
      enqueueIfAlreadyLoaded: jest.fn().mockResolvedValue(undefined),
    };

    const service = new CreateReportService(
      reportRepository as never,
      reportOwnerRepository as never,
      dataMartService as never,
      dataDestinationService as never,
      dataDestinationAccessValidationFacade as never,
      mapper as never,
      userProjectionsFetcherService as never,
      idpProjectionsFacade as never,
      accessDecisionService as never,
      eventDispatcher as never,
      outputControlsValidator as never,
      reportAccessService as never,
      lookerStudioReportService as never,
      { summarize: jest.fn().mockResolvedValue(new Map()) } as never,
      destinationCredentials as never,
      connectorLoadReports as never,
      advancedSearchIndexSync as never
    );

    return {
      service,
      dataMartService,
      destinationCredentials,
      dataDestinationService,
      dataDestinationAccessValidationFacade,
      reportRepository,
      outputControlsValidator,
      reportAccessService,
      advancedSearchIndexSync,
      lookerStudioReportService,
      connectorLoadReports,
    };
  };

  beforeEach(() => {
    jest.clearAllMocks();
    commitCallbacks.length = 0;
  });

  it.each([false, true])(
    'schedules a search reindex for the report (restored: %s)',
    async restored => {
      const { service, advancedSearchIndexSync, lookerStudioReportService } = createService();
      if (restored) lookerStudioReportService.restoreIfDeleted.mockResolvedValue(savedReport);

      await service.run(
        new CreateReportCommand('proj-1', 'user-1', 'Report', 'dm-1', 'dest-1', {} as never)
      );

      expect(advancedSearchIndexSync.scheduleReindex).toHaveBeenCalledWith(
        SearchableEntityType.REPORT,
        'report-1',
        'proj-1'
      );
    }
  );

  it('rejects invalid output controls before restoring a deleted Looker report', async () => {
    const { service, reportRepository, lookerStudioReportService } = createService({
      validateForReport: jest.fn().mockRejectedValue(new BadRequestException('Invalid columns')),
    });
    const command = new CreateReportCommand('proj-1', 'user-0', 'Test', 'dm-1', 'dest-1', {
      type: 'looker-studio-config',
      cacheLifetime: 300,
    } as never);

    await expect(service.run(command)).rejects.toThrow(BadRequestException);
    expect(lookerStudioReportService.restoreIfDeleted).not.toHaveBeenCalled();
    expect(reportRepository.save).not.toHaveBeenCalled();
  });

  describe('the target of the report', () => {
    const config = { type: 'google-sheets-config', spreadsheetId: 'ss-1', sheetId: 0 } as never;
    const command: CreateReportCommand = {
      ...new CreateReportCommand('proj-1', 'user-1', 'Report', 'dm-1', 'dest-1', config),
      roles: ['viewer'],
      userEmail: 'ann@owox.com',
    };

    it('is checked for the member who creates the report', async () => {
      const { service, dataDestinationAccessValidationFacade } = createService();

      await service.run(command);

      expect(dataDestinationAccessValidationFacade.checkAccess).toHaveBeenCalledWith(
        dataDestination.type,
        config,
        dataDestination,
        { projectId: 'proj-1', userId: 'user-1', roles: ['viewer'], email: 'ann@owox.com' }
      );
    });

    it('is saved only for the Credential that it was checked with', async () => {
      const { service, destinationCredentials, dataDestinationAccessValidationFacade, ...built } =
        createService();
      destinationCredentials.assertStillBound.mockRejectedValue(new Error('has just changed'));

      await expect(service.run(command)).rejects.toThrow('has just changed');
      expect(destinationCredentials.assertStillBound).toHaveBeenCalledWith(
        'proj-1',
        'dest-1',
        'cred-1'
      );
      const [read, check, compare] = [
        destinationCredentials.boundCredentialIdOfDestination,
        dataDestinationAccessValidationFacade.checkAccess,
        destinationCredentials.assertStillBound,
      ].map(step => step.mock.invocationCallOrder[0]);
      expect(read).toBeLessThan(check);
      expect(check).toBeLessThan(compare);
      expect(built.lookerStudioReportService.restoreIfDeleted).not.toHaveBeenCalled();
      expect(built.reportRepository.save).not.toHaveBeenCalled();
    });

    it('is not checked for the member again when OWOX has just made the sheet for them', async () => {
      const { service, dataDestinationAccessValidationFacade } = createService();

      await service.run({ ...command, sheetMadeForUser: true });

      expect(dataDestinationAccessValidationFacade.checkAccess).toHaveBeenCalledWith(
        dataDestination.type,
        config,
        dataDestination,
        undefined
      );
    });

    it('saves nothing when it is refused', async () => {
      const { service, dataDestinationAccessValidationFacade, reportRepository } = createService();
      dataDestinationAccessValidationFacade.checkAccess.mockRejectedValue(new Error('refused'));

      await expect(service.run(command)).rejects.toThrow('refused');
      expect(reportRepository.save).not.toHaveBeenCalled();
    });
  });

  it('should call syncOwners with creator userId when ownerIds not provided', async () => {
    const { service } = createService();
    const command = new CreateReportCommand('proj-1', 'user-0', 'Test', 'dm-1', 'dest-1', {
      type: 'looker-studio-config',
      cacheLifetime: 3600,
    } as never);

    await service.run(command);

    expect(syncOwners).toHaveBeenCalledWith(
      expect.anything(),
      'reportId',
      'report-1',
      'proj-1',
      ['user-0'],
      expect.anything(),
      expect.any(Function)
    );
  });

  it('should call syncOwners with provided ownerIds', async () => {
    const { service } = createService();
    const command = new CreateReportCommand(
      'proj-1',
      'user-0',
      'Test',
      'dm-1',
      'dest-1',
      { type: 'looker-studio-config', cacheLifetime: 3600 } as never,
      ['user-1', 'user-2']
    );

    await service.run(command);

    expect(syncOwners).toHaveBeenCalledWith(
      expect.anything(),
      'reportId',
      'report-1',
      'proj-1',
      ['user-1', 'user-2'],
      expect.anything(),
      expect.any(Function)
    );
  });

  it('should call outputControlsValidator.validateForReport before create', async () => {
    const { service, outputControlsValidator } = createService();
    const command = new CreateReportCommand(
      'proj-1',
      'user-0',
      'Test',
      'dm-1',
      'dest-1',
      { type: 'looker-studio-config', cacheLifetime: 3600 } as never,
      undefined,
      [],
      undefined,
      [{ column: 'name', operator: 'eq', value: 'X' }],
      [{ column: 'name', direction: 'asc' }],
      100
    );

    await service.run(command);

    expect(outputControlsValidator.validateForReport).toHaveBeenCalledWith({
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      dataMartId: 'dm-1',
      projectId: 'proj-1',
      columnConfig: null,
      filterConfig: [{ column: 'name', operator: 'eq', value: 'X' }],
      sortConfig: [{ column: 'name', direction: 'asc' }],
      limitConfig: 100,
      aggregationConfig: null,
      dateTruncConfig: null,
      uniqueCountConfig: null,
      accessor: { userId: 'user-0', roles: [] },
      // A save is where a joined Unique Count source that can never emit its column is refused;
      // the run path re-validates the same config and must keep degrading instead.
      rejectUnavailableUniqueCountSources: true,
      // Named explicitly: this is the argument every calculated-field refusal at save depends on.
      dataMartSchemaFields: schemaFields,
    });
  });

  it('should propagate BadRequestException from outputControlsValidator', async () => {
    const validateForReport = jest
      .fn()
      .mockRejectedValue(new BadRequestException('Output controls validation failed'));
    const { service } = createService({ validateForReport });

    const command = new CreateReportCommand(
      'proj-1',
      'user-0',
      'Test',
      'dm-1',
      'dest-1',
      { type: 'looker-studio-config', cacheLifetime: 3600 } as never,
      undefined,
      [],
      undefined,
      [{ column: 'missing', operator: 'eq', value: 'X' }]
    );

    await expect(service.run(command)).rejects.toThrow(BadRequestException);
  });

  it('should pass new output control fields to reportRepository.create', async () => {
    const { service, reportRepository } = createService();
    const command = new CreateReportCommand(
      'proj-1',
      'user-0',
      'Test',
      'dm-1',
      'dest-1',
      { type: 'looker-studio-config', cacheLifetime: 3600 } as never,
      undefined,
      [],
      undefined,
      [{ column: 'name', operator: 'eq', value: 'X' }],
      [{ column: 'name', direction: 'asc' }],
      50
    );

    await service.run(command);

    expect(reportRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        filterConfig: [{ column: 'name', operator: 'eq', value: 'X' }],
        sortConfig: [{ column: 'name', direction: 'asc' }],
        limitConfig: 50,
      })
    );
  });

  it('should pass aggregationConfig to outputControlsValidator.validateForReport', async () => {
    const { service, outputControlsValidator } = createService();
    const command = new CreateReportCommand(
      'proj-1',
      'user-0',
      'Test',
      'dm-1',
      'dest-1',
      { type: 'looker-studio-config', cacheLifetime: 3600 } as never,
      undefined,
      [],
      undefined,
      null,
      null,
      null,
      [{ column: 'amount', function: 'SUM' }]
    );

    await service.run(command);

    expect(outputControlsValidator.validateForReport).toHaveBeenCalledWith(
      expect.objectContaining({
        aggregationConfig: [{ column: 'amount', function: 'SUM' }],
      })
    );
  });

  it('should pass aggregationConfig to reportRepository.create', async () => {
    const { service, reportRepository } = createService();
    const command = new CreateReportCommand(
      'proj-1',
      'user-0',
      'Test',
      'dm-1',
      'dest-1',
      { type: 'looker-studio-config', cacheLifetime: 3600 } as never,
      undefined,
      [],
      undefined,
      null,
      null,
      null,
      [{ column: 'amount', function: 'SUM' }]
    );

    await service.run(command);

    expect(reportRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        aggregationConfig: [{ column: 'amount', function: 'SUM' }],
      })
    );
  });

  it('should return DTO carrying capabilities computed for the creator', async () => {
    const { service } = createService();
    const command = new CreateReportCommand('proj-1', 'user-0', 'Test', 'dm-1', 'dest-1', {
      type: 'looker-studio-config',
      cacheLifetime: 3600,
    } as never);

    const result = await service.run(command);

    expect(result).toMatchObject({
      canRun: true,
      canManageTriggers: true,
      canEditConfig: true,
    });
  });

  describe('runAfterConnectorRun', () => {
    const command = (flag: boolean | undefined, userId = 'user-1') =>
      new CreateReportCommand(
        'proj-1',
        userId,
        'Test',
        'dm-1',
        'dest-1',
        {} as never,
        undefined,
        [],
        undefined,
        null,
        null,
        null,
        null,
        null,
        undefined,
        undefined,
        flag
      );

    const setup = (definitionType: string, destinationType: string) => {
      const ctx = createService();
      ctx.dataMartService.getByIdAndProjectId.mockResolvedValue({ ...dataMart, definitionType });
      ctx.dataDestinationService.getByIdAndProjectId.mockResolvedValue({
        ...dataDestination,
        type: destinationType,
      });
      return ctx;
    };

    it('true stores the caller', async () => {
      const { service, reportRepository } = setup('CONNECTOR', 'GOOGLE_SHEETS');

      await service.run(command(true));

      expect(reportRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ runAfterConnectorRunById: 'user-1' })
      );
    });

    it.each([false, undefined])('%s stores no id', async flag => {
      const { service, reportRepository } = setup('CONNECTOR', 'GOOGLE_SHEETS');

      await service.run(command(flag));

      expect(reportRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ runAfterConnectorRunById: null })
      );
    });

    it.each([
      ['LOOKER_STUDIO destination', 'CONNECTOR', 'LOOKER_STUDIO', 'user-1'],
      ['EXCEL destination', 'CONNECTOR', 'EXCEL', 'user-1'],
      ['non-connector Data Mart', 'SQL', 'GOOGLE_SHEETS', 'user-1'],
      ['missing caller id', 'CONNECTOR', 'GOOGLE_SHEETS', ''],
    ])('true with %s is a business violation', async (_name, definitionType, type, userId) => {
      const { service, reportRepository } = setup(definitionType, type);

      await expect(service.run(command(true, userId))).rejects.toThrow(BusinessViolationException);
      expect(reportRepository.save).not.toHaveBeenCalled();
    });

    const commit = () => Promise.all(commitCallbacks.map(callback => callback()));

    it('true enqueues the report as the caller once the transaction commits', async () => {
      const { service, connectorLoadReports } = setup('CONNECTOR', 'GOOGLE_SHEETS');

      await service.run(command(true));

      expect(connectorLoadReports.enqueueIfAlreadyLoaded).not.toHaveBeenCalled();
      await commit();
      expect(connectorLoadReports.enqueueIfAlreadyLoaded).toHaveBeenCalledTimes(1);
      expect(connectorLoadReports.enqueueIfAlreadyLoaded).toHaveBeenCalledWith(
        savedReport,
        'user-1'
      );
    });

    it('a create that rolls back enqueues nothing', async () => {
      const { service, connectorLoadReports, reportAccessService } = setup(
        'CONNECTOR',
        'GOOGLE_SHEETS'
      );
      reportAccessService.computeCapabilitiesForReport.mockRejectedValue(new Error('rollback'));

      await expect(service.run(command(true))).rejects.toThrow('rollback');

      // A rolled-back transaction never fires its commit callbacks.
      expect(connectorLoadReports.enqueueIfAlreadyLoaded).not.toHaveBeenCalled();
    });

    it('a failing enqueue keeps the created report and is logged', async () => {
      const { service, connectorLoadReports } = setup('CONNECTOR', 'GOOGLE_SHEETS');
      connectorLoadReports.enqueueIfAlreadyLoaded.mockRejectedValue(new Error('enqueue failed'));
      const logError = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

      await expect(service.run(command(true))).resolves.toEqual(
        expect.objectContaining({ id: 'report-1' })
      );
      await expect(commit()).resolves.toBeDefined();

      expect(logError).toHaveBeenCalled();
      logError.mockRestore();
    });

    it.each([false, undefined])('%s does not enqueue', async flag => {
      const { service, connectorLoadReports } = setup('CONNECTOR', 'GOOGLE_SHEETS');

      await service.run(command(flag));
      await commit();

      expect(connectorLoadReports.enqueueIfAlreadyLoaded).not.toHaveBeenCalled();
    });
  });
});
