jest.mock('typeorm-transactional', () => ({
  Transactional: () => (_target: unknown, _key: string, descriptor: PropertyDescriptor) =>
    descriptor,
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

import { ForbiddenException, BadRequestException } from '@nestjs/common';
import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';
import { UpdateReportService } from './update-report.service';
import { UpdateReportCommand } from '../dto/domain/update-report.command';
import { DataStorageType } from '../data-storage-types/enums/data-storage-type.enum';
import { SearchableEntityType } from '../../common/search/search.facade';

describe('UpdateReportService', () => {
  const SCHEMA_FIELDS = [
    { name: 'clicks', type: 'INTEGER' },
    { name: 'ctr', type: 'FLOAT', calculated: { formula: 'SUM(clicks)', level: 'metric' } },
  ];
  const makeReport = () => ({
    id: 'report-1',
    title: 'Old Title',
    dataMart: {
      id: 'dm-1',
      projectId: 'proj-1',
      storage: { type: DataStorageType.GOOGLE_BIGQUERY },
      // Carries `dataMartSchemaFields` into the validator — the argument every calculated-field
      // refusal at save depends on. Absent, the assertion below compares `undefined` against a
      // missing key, which Jest treats as equal.
      schema: { type: 'bigquery-data-mart-schema', fields: SCHEMA_FIELDS },
    },
    dataDestination: { id: 'dest-1', type: 'LOOKER_STUDIO' },
    destinationConfig: {},
    columnConfig: null,
    filterConfig: null,
    sortConfig: null,
    limitConfig: null,
    owners: [],
    ownerIds: [],
    createdById: 'user-0',
  });

  const createService = (
    outputControlsValidatorOverride?: Partial<{ validateForReport: jest.Mock }>
  ) => {
    const report = makeReport();
    const reportRepository = {
      findOne: jest.fn().mockResolvedValue(report),
      save: jest.fn().mockResolvedValue(report),
    };
    const dataDestinationService = {
      getByIdAndProjectId: jest.fn().mockResolvedValue(report.dataDestination),
    };
    const destinationCredentials = {
      boundCredentialIdOfDestination: jest.fn().mockResolvedValue('cred-1'),
      assertStillBound: jest.fn().mockResolvedValue(undefined),
    };
    const reportService = { assertSameTarget: jest.fn().mockResolvedValue(undefined) };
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
    const reportOwnerRepository = {};
    const reportAccessService = {
      checkMutateAccess: jest.fn().mockResolvedValue(undefined),
      canBeOwner: jest.fn().mockResolvedValue(true),
      canOperate: jest.fn().mockResolvedValue(true),
      canMutate: jest.fn().mockResolvedValue(true),
      checkOperateAccessForReport: jest.fn().mockResolvedValue(undefined),
      computeCapabilitiesForReport: jest.fn().mockResolvedValue({
        canRun: true,
        canManageTriggers: true,
        canEditConfig: true,
      }),
    };
    const accessDecisionService = {
      canAccess: jest.fn().mockResolvedValue(true),
    };
    const reportDataCacheService = {
      invalidateByReportId: jest.fn().mockResolvedValue(undefined),
    };
    const outputControlsValidator = {
      validateForReport: jest.fn().mockResolvedValue(undefined),
      ...outputControlsValidatorOverride,
    };
    const advancedSearchIndexSync = { scheduleReindex: jest.fn().mockResolvedValue(undefined) };

    const service = new UpdateReportService(
      reportRepository as never,
      dataDestinationService as never,
      dataDestinationAccessValidationFacade as never,
      mapper as never,
      userProjectionsFetcherService as never,
      idpProjectionsFacade as never,
      reportOwnerRepository as never,
      reportAccessService as never,
      reportDataCacheService as never,
      outputControlsValidator as never,
      accessDecisionService as never,
      { summarize: jest.fn().mockResolvedValue(new Map()) } as never,
      destinationCredentials as never,
      reportService as never,
      advancedSearchIndexSync as never
    );

    return {
      service,
      destinationCredentials,
      reportService,
      dataDestinationService,
      dataDestinationAccessValidationFacade,
      advancedSearchIndexSync,
      reportAccessService,
      accessDecisionService,
      reportRepository,
      reportDataCacheService,
      outputControlsValidator,
    };
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should throw ForbiddenException when access check fails', async () => {
    const { service, reportAccessService } = createService();
    reportAccessService.checkMutateAccess.mockRejectedValue(
      new ForbiddenException('You are not an owner')
    );

    const command = new UpdateReportCommand(
      'report-1',
      'proj-1',
      'user-1',
      ['viewer'],
      'New Title',
      'dest-1',
      {} as never
    );

    await expect(service.run(command)).rejects.toThrow(ForbiddenException);
  });

  it('should call checkMutateAccess with correct args', async () => {
    const { service, reportAccessService } = createService();

    const command = new UpdateReportCommand(
      'report-1',
      'proj-1',
      'user-1',
      ['editor'],
      'New Title',
      'dest-1',
      {} as never
    );

    await service.run(command);

    expect(reportAccessService.checkMutateAccess).toHaveBeenCalledWith(
      'user-1',
      ['editor'],
      'report-1',
      'proj-1'
    );
  });

  it('should call canBeOwner for each new owner when ownerIds provided', async () => {
    const { service, reportAccessService, reportRepository } = createService();
    const localReport = makeReport();
    reportRepository.findOne
      .mockResolvedValueOnce(localReport)
      .mockResolvedValueOnce({ ...localReport, ownerIds: ['user-2', 'user-3'] });

    const command = new UpdateReportCommand(
      'report-1',
      'proj-1',
      'user-1',
      ['editor'],
      'New Title',
      'dest-1',
      {} as never,
      ['user-2', 'user-3']
    );

    await service.run(command);

    expect(reportAccessService.canBeOwner).toHaveBeenCalledTimes(2);
    expect(reportAccessService.canBeOwner).toHaveBeenCalledWith('user-2', localReport, 'proj-1');
    expect(reportAccessService.canBeOwner).toHaveBeenCalledWith('user-3', localReport, 'proj-1');
  });

  it('should throw BadRequestException when canBeOwner returns false', async () => {
    const { service, reportAccessService } = createService();
    reportAccessService.canBeOwner.mockResolvedValue(false);

    const command = new UpdateReportCommand(
      'report-1',
      'proj-1',
      'user-1',
      ['editor'],
      'New Title',
      'dest-1',
      {} as never,
      ['user-2']
    );

    await expect(service.run(command)).rejects.toThrow(BadRequestException);
  });

  it('should call outputControlsValidator.validateForReport with correct args', async () => {
    const { service, outputControlsValidator } = createService();

    const command = new UpdateReportCommand(
      'report-1',
      'proj-1',
      'user-1',
      ['editor'],
      'New Title',
      'dest-1',
      {} as never,
      undefined,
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
      accessor: { userId: 'user-1', roles: ['editor'] },
      // A save is where a joined Unique Count source that can never emit its column is refused;
      // the run path re-validates the same config and must keep degrading instead. Gated on the
      // selection actually changing — see the two tests below.
      rejectUnavailableUniqueCountSources: false,
      // Named explicitly: this is the argument every calculated-field refusal at save depends on.
      dataMartSchemaFields: SCHEMA_FIELDS,
    });
  });

  it('does not re-assert an unchanged joined Unique Count selection', async () => {
    const { service, outputControlsValidator, reportRepository } = createService();
    // A caller that round-trips the stored selection (MCP update_report, or any GET→PUT client)
    // asserts nothing new; rejecting would trap every later edit behind a source going stale.
    const stored = { ...makeReport(), uniqueCountConfig: ['orders'] };
    reportRepository.findOne.mockResolvedValue(stored);
    reportRepository.save.mockResolvedValue(stored);

    const command = new UpdateReportCommand(
      'report-1',
      'proj-1',
      'user-1',
      ['editor'],
      'Renamed',
      'dest-1',
      {} as never,
      undefined,
      undefined,
      null,
      null,
      null,
      null,
      null,
      ['orders']
    );

    await service.run(command);

    expect(outputControlsValidator.validateForReport).toHaveBeenCalledWith(
      expect.objectContaining({
        uniqueCountConfig: ['orders'],
        rejectUnavailableUniqueCountSources: false,
      })
    );
  });

  it('rejects an unavailable source when the joined Unique Count selection changes', async () => {
    const { service, outputControlsValidator, reportRepository } = createService();
    const stored = { ...makeReport(), uniqueCountConfig: ['orders'] };
    reportRepository.findOne.mockResolvedValue(stored);
    reportRepository.save.mockResolvedValue(stored);

    const command = new UpdateReportCommand(
      'report-1',
      'proj-1',
      'user-1',
      ['editor'],
      'New Title',
      'dest-1',
      {} as never,
      undefined,
      undefined,
      null,
      null,
      null,
      null,
      null,
      ['orders', 'orders.items']
    );

    await service.run(command);

    expect(outputControlsValidator.validateForReport).toHaveBeenCalledWith(
      expect.objectContaining({
        uniqueCountConfig: ['orders', 'orders.items'],
        rejectUnavailableUniqueCountSources: true,
        // Named explicitly: this is the argument every calculated-field refusal at save depends on.
        dataMartSchemaFields: SCHEMA_FIELDS,
      })
    );
  });

  it('should propagate BadRequestException from outputControlsValidator', async () => {
    const validateForReport = jest
      .fn()
      .mockRejectedValue(new BadRequestException('Output controls validation failed'));
    const { service } = createService({ validateForReport });

    const command = new UpdateReportCommand(
      'report-1',
      'proj-1',
      'user-1',
      ['editor'],
      'New Title',
      'dest-1',
      {} as never,
      undefined,
      undefined,
      [{ column: 'missing', operator: 'eq', value: 'X' }]
    );

    await expect(service.run(command)).rejects.toThrow(BadRequestException);
  });

  it('should invalidate cache when filterConfig changes', async () => {
    const { service, reportDataCacheService } = createService();

    const command = new UpdateReportCommand(
      'report-1',
      'proj-1',
      'user-1',
      ['editor'],
      'New Title',
      'dest-1',
      {} as never,
      undefined,
      undefined,
      [{ column: 'name', operator: 'eq', value: 'X' }]
    );

    await service.run(command);

    expect(reportDataCacheService.invalidateByReportId).toHaveBeenCalledWith('report-1');
  });

  it('should invalidate cache when sortConfig changes', async () => {
    const { service, reportDataCacheService } = createService();

    const command = new UpdateReportCommand(
      'report-1',
      'proj-1',
      'user-1',
      ['editor'],
      'New Title',
      'dest-1',
      {} as never,
      undefined,
      undefined,
      null,
      [{ column: 'name', direction: 'asc' }]
    );

    await service.run(command);

    expect(reportDataCacheService.invalidateByReportId).toHaveBeenCalledWith('report-1');
  });

  it('should invalidate cache when limitConfig changes', async () => {
    const { service, reportDataCacheService } = createService();

    const command = new UpdateReportCommand(
      'report-1',
      'proj-1',
      'user-1',
      ['editor'],
      'New Title',
      'dest-1',
      {} as never,
      undefined,
      undefined,
      null,
      null,
      50
    );

    await service.run(command);

    expect(reportDataCacheService.invalidateByReportId).toHaveBeenCalledWith('report-1');
  });

  it('schedules a search reindex for the updated report', async () => {
    const { service, advancedSearchIndexSync } = createService();

    await service.run(
      new UpdateReportCommand(
        'report-1',
        'proj-1',
        'user-1',
        ['editor'],
        'New Title',
        'dest-1',
        {} as never,
        undefined,
        undefined,
        null,
        null,
        null
      )
    );

    expect(advancedSearchIndexSync.scheduleReindex).toHaveBeenCalledWith(
      SearchableEntityType.REPORT,
      'report-1',
      'proj-1'
    );
  });

  const optOutCommand = (
    autoAggregationOptOut?: string[] | null,
    columnConfig: string[] = ['review_id', 'rating']
  ) =>
    new UpdateReportCommand(
      'report-1',
      'proj-1',
      'user-1',
      ['editor'],
      'New Title',
      'dest-1',
      {} as never,
      undefined,
      columnConfig,
      null,
      null,
      null,
      null,
      null,
      undefined,
      autoAggregationOptOut
    );

  it('stores the auto-aggregation opt-out and invalidates the cache', async () => {
    const { service, reportDataCacheService, reportRepository } = createService();

    await service.run(optOutCommand(['review_id', 'review_id']));

    expect(reportRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ autoAggregationOptOut: ['review_id'] })
    );
    expect(reportDataCacheService.invalidateByReportId).toHaveBeenCalledWith('report-1');
  });

  it('keeps the stored opt-out when a client does not send the field', async () => {
    const { service, reportDataCacheService, reportRepository } = createService();
    const stored = {
      ...makeReport(),
      columnConfig: ['review_id', 'rating'],
      autoAggregationOptOut: ['review_id'],
    };
    reportRepository.findOne.mockResolvedValue(stored);
    reportRepository.save.mockResolvedValue(stored);

    await service.run(optOutCommand(undefined));

    expect(reportRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ autoAggregationOptOut: ['review_id'] })
    );
    expect(reportDataCacheService.invalidateByReportId).not.toHaveBeenCalled();
  });

  it('clears the stored opt-out when a client sends an empty list', async () => {
    const { service, reportRepository } = createService();
    const stored = {
      ...makeReport(),
      columnConfig: ['review_id', 'rating'],
      autoAggregationOptOut: ['review_id'],
    };
    reportRepository.findOne.mockResolvedValue(stored);
    reportRepository.save.mockResolvedValue(stored);

    await service.run(optOutCommand([]));

    expect(reportRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ autoAggregationOptOut: null })
    );
  });

  it('drops the opt-out of a column the update takes out of the report', async () => {
    const { service, reportRepository } = createService();
    const stored = {
      ...makeReport(),
      columnConfig: ['review_id', 'rating'],
      autoAggregationOptOut: ['rating'],
    };
    reportRepository.findOne.mockResolvedValue(stored);
    reportRepository.save.mockResolvedValue(stored);

    // Sent without the field, as MCP update_report and older clients do.
    await service.run(optOutCommand(undefined, ['review_id']));

    expect(reportRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ autoAggregationOptOut: null })
    );
  });

  it('should not invalidate cache when no output control configs change', async () => {
    const { service, reportDataCacheService } = createService();

    // command with same values as report (all null)
    const command = new UpdateReportCommand(
      'report-1',
      'proj-1',
      'user-1',
      ['editor'],
      'New Title',
      'dest-1',
      {} as never,
      undefined,
      undefined,
      null,
      null,
      null
    );

    await service.run(command);

    expect(reportDataCacheService.invalidateByReportId).not.toHaveBeenCalled();
  });

  it('should not invalidate cache when uniqueCountConfig is an unchanged source list', async () => {
    const { service, reportDataCacheService, reportRepository } = createService();
    // Every report form posts an array here, so a no-op save re-sends an equal-but-not-identical
    // one — a reference compare would invalidate the Looker cache on every save of every report.
    const stored = { ...makeReport(), uniqueCountConfig: ['orders'] };
    reportRepository.findOne.mockResolvedValue(stored);
    reportRepository.save.mockResolvedValue(stored);

    const command = new UpdateReportCommand(
      'report-1',
      'proj-1',
      'user-1',
      ['editor'],
      'New Title',
      'dest-1',
      {} as never,
      undefined,
      undefined,
      null,
      null,
      null,
      null,
      null,
      ['orders']
    );

    await service.run(command);

    expect(reportDataCacheService.invalidateByReportId).not.toHaveBeenCalled();
  });

  // A legacy report stores `true`; the web mapper reads that as [''] and posts it back unchanged.
  // Comparing the raw shapes made the first no-op save — a title rename — look like a config
  // change, re-billing a warehouse query for a config nobody touched.
  it.each([
    ['the legacy true against its array form', true as unknown, ['']],
    ['a stored empty list against null', [] as unknown, null],
  ])('should not invalidate cache for %s', async (_case, storedConfig, sentConfig) => {
    const { service, reportDataCacheService, reportRepository } = createService();
    const stored = { ...makeReport(), uniqueCountConfig: storedConfig as never };
    reportRepository.findOne.mockResolvedValue(stored);
    reportRepository.save.mockResolvedValue(stored);

    await service.run(
      new UpdateReportCommand(
        'report-1',
        'proj-1',
        'user-1',
        ['editor'],
        'New Title',
        'dest-1',
        {} as never,
        undefined,
        undefined,
        null,
        null,
        null,
        null,
        null,
        sentConfig as never
      )
    );

    expect(reportDataCacheService.invalidateByReportId).not.toHaveBeenCalled();
  });

  it('should invalidate cache when uniqueCountConfig sources change', async () => {
    const { service, reportDataCacheService, reportRepository } = createService();
    const stored = { ...makeReport(), uniqueCountConfig: ['orders'] };
    reportRepository.findOne.mockResolvedValue(stored);
    reportRepository.save.mockResolvedValue(stored);

    const command = new UpdateReportCommand(
      'report-1',
      'proj-1',
      'user-1',
      ['editor'],
      'New Title',
      'dest-1',
      {} as never,
      undefined,
      undefined,
      null,
      null,
      null,
      null,
      null,
      ['orders', 'orders.items']
    );

    await service.run(command);

    expect(reportDataCacheService.invalidateByReportId).toHaveBeenCalledWith('report-1');
  });

  it('should pass aggregationConfig to outputControlsValidator.validateForReport', async () => {
    const { service, outputControlsValidator } = createService();

    const command = new UpdateReportCommand(
      'report-1',
      'proj-1',
      'user-1',
      ['editor'],
      'New Title',
      'dest-1',
      {} as never,
      undefined,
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

  it('should invalidate cache when aggregationConfig changes', async () => {
    const { service, reportDataCacheService } = createService();

    const command = new UpdateReportCommand(
      'report-1',
      'proj-1',
      'user-1',
      ['editor'],
      'New Title',
      'dest-1',
      {} as never,
      undefined,
      undefined,
      null,
      null,
      null,
      [{ column: 'amount', function: 'SUM' }]
    );

    await service.run(command);

    expect(reportDataCacheService.invalidateByReportId).toHaveBeenCalledWith('report-1');
  });

  it('should return DTO carrying capabilities computed for the updater', async () => {
    const { service } = createService();

    const command = new UpdateReportCommand(
      'report-1',
      'proj-1',
      'user-1',
      ['editor'],
      'New Title',
      'dest-1',
      {} as never
    );

    const result = await service.run(command);

    expect(result).toMatchObject({
      canRun: true,
      canManageTriggers: true,
      canEditConfig: true,
    });
  });

  describe('the target of the report', () => {
    const stored = { type: 'google-sheets-config', spreadsheetId: 'ss-1', sheetId: 0 };
    const requester = {
      projectId: 'proj-1',
      userId: 'user-1',
      roles: ['viewer'],
      email: 'ann@owox.com',
      reportId: 'report-1',
    };

    const setup = () => {
      const ctx = createService();
      const report = { ...makeReport(), destinationConfig: stored };
      ctx.reportRepository.findOne.mockResolvedValue(report);
      ctx.dataDestinationService.getByIdAndProjectId.mockResolvedValue({
        id: 'dest-2',
        type: 'GOOGLE_SHEETS',
      });
      const update = (destinationConfig: object, dataDestinationId = 'dest-1') =>
        ctx.service.run({
          ...new UpdateReportCommand(
            'report-1',
            'proj-1',
            'user-1',
            ['viewer'],
            'New Title',
            dataDestinationId,
            destinationConfig as never
          ),
          userEmail: 'ann@owox.com',
        });
      return { ...ctx, update };
    };

    it.each([
      ['another spreadsheet', { ...stored, spreadsheetId: 'ss-2' }, 'dest-1', requester],
      ['another sheet', { ...stored, sheetId: 5 }, 'dest-1', requester],
      ['another Destination', stored, 'dest-2', requester],
      ['only another title', stored, 'dest-1', undefined],
      [
        'the stored target with its keys in another order',
        { sheetId: 0, spreadsheetId: 'ss-1', type: 'google-sheets-config' },
        'dest-1',
        undefined,
      ],
    ])('names the member to check: %s', async (_label, config, destinationId, expected) => {
      const { update, dataDestinationAccessValidationFacade } = setup();

      await update(config, destinationId);

      expect(dataDestinationAccessValidationFacade.checkAccess.mock.calls).toEqual([
        [expect.any(String), config, expect.objectContaining({ id: destinationId }), expected],
      ]);
    });

    it('saves nothing when it is refused', async () => {
      const { update, dataDestinationAccessValidationFacade, reportRepository } = setup();
      dataDestinationAccessValidationFacade.checkAccess.mockRejectedValue(new Error('refused'));

      await expect(update({ ...stored, spreadsheetId: 'ss-2' })).rejects.toThrow('refused');
      expect(reportRepository.save).not.toHaveBeenCalled();
    });

    it('is saved only for the Credential that it was checked with', async () => {
      const { update, destinationCredentials, reportRepository } = setup();
      destinationCredentials.assertStillBound.mockRejectedValue(new Error('has just changed'));

      await expect(update(stored, 'dest-2')).rejects.toThrow('has just changed');
      expect(destinationCredentials.assertStillBound).toHaveBeenCalledWith(
        'proj-1',
        'dest-2',
        'cred-1'
      );
      expect(reportRepository.save).not.toHaveBeenCalled();
    });

    it('is saved only while the report has the target that was read', async () => {
      const { update, destinationCredentials, reportService, reportRepository } = setup();
      reportService.assertSameTarget.mockRejectedValue(new Error('report has just changed'));

      await expect(update({ ...stored, spreadsheetId: 'ss-2' }, 'dest-2')).rejects.toThrow(
        'report has just changed'
      );
      expect(reportService.assertSameTarget).toHaveBeenCalledWith({
        id: 'report-1',
        destinationId: 'dest-1',
        destinationConfig: stored,
      });
      expect(destinationCredentials.assertStillBound).toHaveBeenCalled();
      expect(reportRepository.save).not.toHaveBeenCalled();
    });

    it('takes no lock when it stays the same', async () => {
      const { update, destinationCredentials, reportService } = setup();

      await update(stored);

      expect(destinationCredentials.assertStillBound).not.toHaveBeenCalled();
      expect(reportService.assertSameTarget).not.toHaveBeenCalled();
    });
  });

  describe('runAfterConnectorRun', () => {
    const connectorReport = (storedBy: string | null, destinationType = 'GOOGLE_SHEETS') => ({
      ...makeReport(),
      dataMart: { ...makeReport().dataMart, definitionType: 'CONNECTOR' },
      dataDestination: { id: 'dest-1', type: destinationType },
      runAfterConnectorRunById: storedBy,
    });

    const flagCommand = (
      flag: boolean | undefined,
      userId = 'user-1',
      dataDestinationId = 'dest-1'
    ) =>
      new UpdateReportCommand(
        'report-1',
        'proj-1',
        userId,
        ['editor'],
        'New Title',
        dataDestinationId,
        {} as never,
        undefined,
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

    const setup = (stored: ReturnType<typeof connectorReport>) => {
      const ctx = createService();
      ctx.reportRepository.findOne.mockResolvedValue(stored);
      ctx.reportRepository.save.mockResolvedValue(stored);
      return ctx;
    };

    it('off to on sets the caller and checks operate access on the loaded report', async () => {
      const stored = connectorReport(null);
      const { service, reportRepository, reportAccessService } = setup(stored);

      await service.run(flagCommand(true));

      expect(reportAccessService.checkOperateAccessForReport).toHaveBeenCalledWith(
        'user-1',
        ['editor'],
        stored,
        'proj-1'
      );
      expect(reportRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ runAfterConnectorRunById: 'user-1' })
      );
    });

    it('off to on with a destination change checks the new destination, not the stored one', async () => {
      const stored = connectorReport(null);
      const { service, dataDestinationService, reportAccessService } = setup(stored);
      const next = { id: 'dest-2', type: 'GOOGLE_SHEETS' };
      dataDestinationService.getByIdAndProjectId.mockResolvedValue(next);
      let checkedDestination: unknown;
      reportAccessService.checkOperateAccessForReport.mockImplementation(
        async (_u: string, _r: string[], report: { dataDestination: unknown }) => {
          checkedDestination = report.dataDestination;
        }
      );

      await service.run(flagCommand(true, 'user-1', 'dest-2'));

      expect(checkedDestination).toBe(next);
    });

    it('denied operate access fails with 403 and saves nothing', async () => {
      const { service, reportRepository, reportAccessService } = setup(connectorReport(null));
      reportAccessService.checkOperateAccessForReport.mockRejectedValue(
        new ForbiddenException('no')
      );

      await expect(service.run(flagCommand(true))).rejects.toThrow(ForbiddenException);
      expect(reportRepository.save).not.toHaveBeenCalled();
    });

    it('on to on by another user keeps the stored id and skips the operate check', async () => {
      const { service, reportRepository, reportAccessService } = setup(connectorReport('user-0'));

      await service.run(flagCommand(true, 'user-2'));

      expect(reportRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ runAfterConnectorRunById: 'user-0' })
      );
      expect(reportAccessService.checkOperateAccessForReport).not.toHaveBeenCalled();
    });

    it('omitted flag leaves the stored id unchanged', async () => {
      const { service, reportRepository } = setup(connectorReport('user-0'));

      await service.run(flagCommand(undefined, 'user-2'));

      expect(reportRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ runAfterConnectorRunById: 'user-0' })
      );
    });

    it('omitted flag on an unflagged report stays off', async () => {
      const { service, reportRepository } = setup(connectorReport(null));

      await service.run(flagCommand(undefined));

      expect(reportRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ runAfterConnectorRunById: null })
      );
    });

    it('false clears the stored id', async () => {
      const { service, reportRepository } = setup(connectorReport('user-0'));

      await service.run(flagCommand(false, 'user-2'));

      expect(reportRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ runAfterConnectorRunById: null })
      );
    });

    it('off then on by another user sets the new id', async () => {
      const stored = connectorReport('user-0');
      const { service, reportRepository } = setup(stored);

      await service.run(flagCommand(false, 'user-2'));
      await service.run(flagCommand(true, 'user-3'));

      expect(reportRepository.save).toHaveBeenLastCalledWith(
        expect.objectContaining({ runAfterConnectorRunById: 'user-3' })
      );
    });

    it('flag omitted with a destination change on a flagged report makes the caller the owner', async () => {
      const { service, dataDestinationService, reportRepository, reportAccessService } = setup(
        connectorReport('user-0')
      );
      dataDestinationService.getByIdAndProjectId.mockResolvedValue({
        id: 'dest-2',
        type: 'GOOGLE_SHEETS',
      });

      await service.run(flagCommand(undefined, 'user-2', 'dest-2'));

      expect(reportRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ runAfterConnectorRunById: 'user-2' })
      );
      expect(reportAccessService.checkOperateAccessForReport).not.toHaveBeenCalled();
    });

    it('flag sent as true with a destination change on a flagged report makes the caller the owner', async () => {
      const { service, dataDestinationService, reportRepository } = setup(
        connectorReport('user-0')
      );
      dataDestinationService.getByIdAndProjectId.mockResolvedValue({
        id: 'dest-2',
        type: 'GOOGLE_SHEETS',
      });

      await service.run(flagCommand(true, 'user-2', 'dest-2'));

      expect(reportRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ runAfterConnectorRunById: 'user-2' })
      );
    });

    it('a destination change without the caller having USE on it is refused before the flag moves', async () => {
      const stored = connectorReport('user-0');
      const { service, dataDestinationService, accessDecisionService, reportRepository } =
        setup(stored);
      dataDestinationService.getByIdAndProjectId.mockResolvedValue({
        id: 'dest-2',
        type: 'GOOGLE_SHEETS',
      });
      accessDecisionService.canAccess.mockResolvedValue(false);

      await expect(service.run(flagCommand(undefined, 'user-2', 'dest-2'))).rejects.toThrow(
        ForbiddenException
      );
      expect(reportRepository.save).not.toHaveBeenCalled();
      expect(stored.runAfterConnectorRunById).toBe('user-0');
    });

    it('moving a flagged report to a pull-based destination is a business violation', async () => {
      const { service, dataDestinationService, reportRepository } = setup(
        connectorReport('user-0')
      );
      dataDestinationService.getByIdAndProjectId.mockResolvedValue({
        id: 'dest-2',
        type: 'LOOKER_STUDIO',
      });

      await expect(service.run(flagCommand(undefined, 'user-0', 'dest-2'))).rejects.toThrow(
        BusinessViolationException
      );
      expect(reportRepository.save).not.toHaveBeenCalled();
    });

    it.each(['LOOKER_STUDIO', 'EXCEL'])(
      'true on a %s destination is a business violation',
      async type => {
        const { service } = setup(connectorReport(null, type));

        await expect(service.run(flagCommand(true))).rejects.toThrow(BusinessViolationException);
      }
    );

    it('true on a non-connector Data Mart is a business violation', async () => {
      const stored = connectorReport(null);
      stored.dataMart.definitionType = 'SQL';
      const { service } = setup(stored);

      await expect(service.run(flagCommand(true))).rejects.toThrow(BusinessViolationException);
    });

    it('true without a caller id is a business violation', async () => {
      const { service } = setup(connectorReport(null));

      await expect(service.run(flagCommand(true, ''))).rejects.toThrow(BusinessViolationException);
    });
  });
});
