import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { GetReportGeneratedSqlService } from './get-report-generated-sql.service';
import { GetReportGeneratedSqlCommand } from '../dto/domain/get-report-generated-sql.command';
import { EntityType, Action } from '../services/access-decision';
import { DataMartDefinitionType } from '../enums/data-mart-definition-type.enum';
import { DataStorageType } from '../data-storage-types/enums/data-storage-type.enum';
import { DataDestinationType } from '../data-destination-types/enums/data-destination-type.enum';

describe('GetReportGeneratedSqlService', () => {
  const report = {
    id: 'report-1',
    dataMart: {
      id: 'dm-1',
      storage: { id: 'storage-1', type: 'BIGQUERY' },
    },
    dataDestination: { id: 'dest-1' },
  };

  const createService = ({ canSee = true, canEdit = true } = {}) => {
    const reportRepository = {
      findOne: jest.fn().mockResolvedValue(report),
    };
    const reportSqlComposerService = {
      composeStatic: jest.fn().mockResolvedValue({ sql: 'SELECT 1' }),
      joinedMetricNamesFor: jest.fn().mockResolvedValue({ names: new Set<string>() }),
    };
    const accessDecisionService = {
      canAccess: jest
        .fn()
        .mockImplementation((_userId, _roles, _entityType, _entityId, action) =>
          Promise.resolve(action === Action.EDIT ? canEdit : canSee)
        ),
    };

    const service = new GetReportGeneratedSqlService(
      reportRepository as never,
      reportSqlComposerService as never,
      accessDecisionService as never
    );

    return { service, reportRepository, reportSqlComposerService, accessDecisionService };
  };

  beforeEach(() => jest.clearAllMocks());

  it('returns generated SQL when user has SEE on source data mart', async () => {
    const { service, accessDecisionService, reportSqlComposerService } = createService({
      canSee: true,
      canEdit: true,
    });

    const command = new GetReportGeneratedSqlCommand('report-1', 'user-1', 'proj-1', ['editor']);

    const result = await service.run(command);

    expect(accessDecisionService.canAccess).toHaveBeenCalledWith(
      'user-1',
      ['editor'],
      EntityType.DATA_MART,
      'dm-1',
      Action.SEE,
      'proj-1'
    );
    expect(reportSqlComposerService.composeStatic).toHaveBeenCalledWith(
      report,
      { userId: 'user-1', roles: ['editor'] },
      undefined,
      undefined
    );
    // A destination that reads raw rows needs no joined metric names.
    expect(reportSqlComposerService.joinedMetricNamesFor).not.toHaveBeenCalled();
    expect(result).toEqual({ sql: 'SELECT 1', canModifySource: true });
  });

  it('returns generated SQL with canModifySource false for a viewer who only has SEE', async () => {
    const { service, reportSqlComposerService } = createService({ canSee: true, canEdit: false });

    const command = new GetReportGeneratedSqlCommand('report-1', 'user-1', 'proj-1', ['viewer']);

    const result = await service.run(command);

    expect(reportSqlComposerService.composeStatic).toHaveBeenCalled();
    expect(result).toEqual({ sql: 'SELECT 1', canModifySource: false });
  });

  it('throws UnauthorizedException when userId is empty', async () => {
    const { service, accessDecisionService, reportRepository } = createService();

    const command = new GetReportGeneratedSqlCommand('report-1', '', 'proj-1', []);

    await expect(service.run(command)).rejects.toThrow(UnauthorizedException);
    expect(reportRepository.findOne).not.toHaveBeenCalled();
    expect(accessDecisionService.canAccess).not.toHaveBeenCalled();
  });

  it('throws NotFoundException when report is not found', async () => {
    const { service, reportRepository } = createService();
    reportRepository.findOne = jest.fn().mockResolvedValue(null);

    const command = new GetReportGeneratedSqlCommand('missing', 'user-1', 'proj-1', ['editor']);

    await expect(service.run(command)).rejects.toThrow(NotFoundException);
  });

  it('throws ForbiddenException when user lacks SEE on source data mart', async () => {
    const { service, reportSqlComposerService } = createService({ canSee: false, canEdit: false });

    const command = new GetReportGeneratedSqlCommand('report-1', 'user-1', 'proj-1', ['viewer']);

    await expect(service.run(command)).rejects.toThrow(ForbiddenException);
    expect(reportSqlComposerService.composeStatic).not.toHaveBeenCalled();
  });

  it('throws BadRequestException for TABLE_PATTERN on unsupported storages', async () => {
    const { service, reportRepository, reportSqlComposerService } = createService();
    reportRepository.findOne = jest.fn().mockResolvedValue({
      id: 'report-1',
      dataMart: {
        id: 'dm-1',
        definitionType: DataMartDefinitionType.TABLE_PATTERN,
        storage: { id: 'storage-1', type: DataStorageType.AWS_ATHENA },
      },
      dataDestination: { id: 'dest-1' },
    });

    const command = new GetReportGeneratedSqlCommand('report-1', 'user-1', 'proj-1', ['editor']);

    await expect(service.run(command)).rejects.toThrow(BadRequestException);
    expect(reportSqlComposerService.composeStatic).not.toHaveBeenCalled();
  });

  describe('automatic aggregation in the preview', () => {
    const collapsibleReport = (destinationType: DataDestinationType) => ({
      id: 'report-1',
      dataMart: {
        id: 'dm-1',
        storage: { id: 'storage-1', type: DataStorageType.GOOGLE_BIGQUERY },
        schema: {
          fields: [{ name: 'landing_page', type: 'STRING', status: 'CONNECTED' }],
        },
      },
      columnConfig: ['landing_page'],
      dataDestination: { id: 'dest-1', type: destinationType },
    });

    const composedReport = (reportSqlComposerService: { composeStatic: jest.Mock }) =>
      reportSqlComposerService.composeStatic.mock.calls[0][0] as { distinct?: boolean };

    it('collapses for a destination the server writes into, matching what the run will do', async () => {
      const { service, reportRepository, reportSqlComposerService } = createService();
      reportRepository.findOne = jest
        .fn()
        .mockResolvedValue(collapsibleReport(DataDestinationType.GOOGLE_SHEETS));

      await service.run(
        new GetReportGeneratedSqlCommand('report-1', 'user-1', 'proj-1', ['editor'])
      );

      expect(composedReport(reportSqlComposerService).distinct).toBe(true);
    });

    it('leaves the projection uncollapsed for LOOKER_STUDIO, whose connector reads raw rows', async () => {
      const { service, reportRepository, reportSqlComposerService } = createService();
      reportRepository.findOne = jest
        .fn()
        .mockResolvedValue(collapsibleReport(DataDestinationType.LOOKER_STUDIO));

      await service.run(
        new GetReportGeneratedSqlCommand('report-1', 'user-1', 'proj-1', ['editor'])
      );

      expect(composedReport(reportSqlComposerService).distinct).toBeUndefined();
    });

    it('does not collapse on a filtered joined metric, and hands the loaded schema on', async () => {
      const { service, reportRepository, reportSqlComposerService } = createService();
      const stored = {
        ...collapsibleReport(DataDestinationType.GOOGLE_SHEETS),
        filterConfig: [{ column: 'users__activation_rate', operator: 'gt', value: 0.5 }],
      };
      reportRepository.findOne = jest.fn().mockResolvedValue(stored);
      const blendableSchema = { blendedFields: [] };
      reportSqlComposerService.joinedMetricNamesFor.mockResolvedValue({
        names: new Set(['users__activation_rate']),
        blendableSchema,
      });
      const accessor = { userId: 'user-1', roles: ['editor'] };

      await service.run(
        new GetReportGeneratedSqlCommand('report-1', 'user-1', 'proj-1', ['editor'])
      );

      expect(reportSqlComposerService.joinedMetricNamesFor).toHaveBeenCalledWith(stored, accessor);
      expect(reportSqlComposerService.composeStatic).toHaveBeenCalledWith(
        stored,
        accessor,
        undefined,
        blendableSchema
      );
    });

    it('collapses for EXCEL, where the add-in fetch IS the delivery', async () => {
      // Pulling is not the question — being delivered to is. An Excel report has to return what
      // the same report returns in Google Sheets, or one report answers two ways.
      const { service, reportRepository, reportSqlComposerService } = createService();
      reportRepository.findOne = jest
        .fn()
        .mockResolvedValue(collapsibleReport(DataDestinationType.EXCEL));

      await service.run(
        new GetReportGeneratedSqlCommand('report-1', 'user-1', 'proj-1', ['editor'])
      );

      expect(composedReport(reportSqlComposerService).distinct).toBe(true);
    });
  });

  it('allows TABLE_PATTERN on GOOGLE_BIGQUERY', async () => {
    const { service, reportRepository, reportSqlComposerService } = createService();
    reportRepository.findOne = jest.fn().mockResolvedValue({
      id: 'report-1',
      dataMart: {
        id: 'dm-1',
        definitionType: DataMartDefinitionType.TABLE_PATTERN,
        storage: { id: 'storage-1', type: DataStorageType.GOOGLE_BIGQUERY },
      },
      dataDestination: { id: 'dest-1' },
    });

    const command = new GetReportGeneratedSqlCommand('report-1', 'user-1', 'proj-1', ['editor']);

    const result = await service.run(command);
    expect(reportSqlComposerService.composeStatic).toHaveBeenCalled();
    expect(result).toEqual({ sql: 'SELECT 1', canModifySource: true });
  });
});
