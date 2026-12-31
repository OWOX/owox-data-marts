jest.mock('../use-cases/list-reports-by-data-mart.service', () => ({
  ListReportsByDataMartService: jest.fn(),
}));
jest.mock('../services/scheduled-trigger.service', () => ({
  ScheduledTriggerService: jest.fn(),
}));
jest.mock('../use-cases/create-report.service', () => ({ CreateReportService: jest.fn() }));
jest.mock('../use-cases/google-sheets/create-google-sheet-document.service', () => ({
  CreateGoogleSheetDocumentService: jest.fn(),
}));
jest.mock('../use-cases/google-sheets/add-google-sheet-to-spreadsheet.service', () => ({
  AddGoogleSheetToSpreadsheetService: jest.fn(),
}));
jest.mock('../use-cases/get-report.service', () => ({
  GetReportService: jest.fn(),
}));
jest.mock('../use-cases/update-report.service', () => ({
  UpdateReportService: jest.fn(),
}));
jest.mock('../use-cases/delete-report.service', () => ({
  DeleteReportService: jest.fn(),
}));
jest.mock('../use-cases/run-report.service', () => ({
  RunReportService: jest.fn(),
}));
jest.mock('../services/data-mart-run.service', () => ({
  DataMartRunService: jest.fn(),
}));
jest.mock('../services/data-mart.service', () => ({
  DataMartService: jest.fn(),
}));
jest.mock('../services/data-destination.service', () => ({
  DataDestinationService: jest.fn(),
}));
jest.mock('../services/report-access.service', () => ({
  ReportAccessService: jest.fn(),
}));
jest.mock('../services/report.service', () => ({
  ReportService: jest.fn(),
}));
jest.mock('../services/output-controls-validator.service', () => ({
  OutputControlsValidatorService: jest.fn(),
}));
jest.mock('../services/access-decision', () => ({
  AccessDecisionService: jest.fn(),
  EntityType: { DATA_MART: 'DATA_MART', DESTINATION: 'DESTINATION' },
  Action: { SEE: 'SEE', USE: 'USE' },
}));

import { ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { RunType } from '../../common/scheduler/shared/types';
import { QueryFailedError } from 'typeorm';
import { DataDestinationType } from '../data-destination-types/enums/data-destination-type.enum';
import { GetReportCommand } from '../dto/domain/get-report.command';
import type { AggregationConfig } from '../dto/schemas/aggregation-config.schema';
import type { DateTruncConfig } from '../dto/schemas/date-trunc-config.schema';
import type { FilterConfig } from '../dto/schemas/filter-config.schema';
import type { SortConfig } from '../dto/schemas/sort-config.schema';
import { DataMart } from '../entities/data-mart.entity';
import { DataMartRun } from '../entities/data-mart-run.entity';
import { DataMartScheduledTrigger } from '../entities/data-mart-scheduled-trigger.entity';
import { DataMartRunStatus } from '../enums/data-mart-run-status.enum';
import { DataMartRunType } from '../enums/data-mart-run-type.enum';
import { DataMartStatus } from '../enums/data-mart-status.enum';
import { ReportRunStatus } from '../enums/report-run-status.enum';
import { ScheduledTriggerType } from '../scheduled-trigger-types/enums/scheduled-trigger-type.enum';
import { ReportDto } from '../dto/domain/report.dto';
import type { AccessDecisionService } from '../services/access-decision';
import type { DataDestinationService } from '../services/data-destination.service';
import type { DataMartRunService } from '../services/data-mart-run.service';
import type { DataMartService } from '../services/data-mart.service';
import type { OutputControlsValidatorService } from '../services/output-controls-validator.service';
import type { ReportAccessService } from '../services/report-access.service';
import type { ReportService } from '../services/report.service';
import type { ScheduledTriggerService } from '../services/scheduled-trigger.service';
import type { CreateReportService } from '../use-cases/create-report.service';
import type { AddGoogleSheetToSpreadsheetService } from '../use-cases/google-sheets/add-google-sheet-to-spreadsheet.service';
import type { CreateGoogleSheetDocumentService } from '../use-cases/google-sheets/create-google-sheet-document.service';
import type { DeleteReportService } from '../use-cases/delete-report.service';
import type { GetReportOutputSchemaService } from '../use-cases/get-report-output-schema.service';
import { GetReportOutputSchemaCommand } from '../dto/domain/get-report-output-schema.command';
import { ReportDataHeader } from '../dto/domain/report-data-header.dto';
import { BigQueryFieldType } from '../data-storage-types/bigquery/enums/bigquery-field-type.enum';
import type { GetReportService } from '../use-cases/get-report.service';
import type { ListReportsByDataMartService } from '../use-cases/list-reports-by-data-mart.service';
import type { RunReportService } from '../use-cases/run-report.service';
import type { UpdateReportService } from '../use-cases/update-report.service';
import { McpReportsFacadeImpl } from './mcp-reports.facade.impl';
import { McpSimilarReportExistsException } from './mcp-reports.facade';

const EMPTY_OUTPUT_CONTROLS = {
  fields: ['*'],
  unique_count_sources: [],
  filters: [],
  slices: [],
  aggregations: [],
  date_buckets: [],
  sort: [],
  limit: null,
};

function buildReport(overrides: {
  id: string;
  title?: string;
  destinationId?: string;
  destinationType?: DataDestinationType;
  destinationConfig?: Record<string, unknown>;
  createdByEmail?: string | null;
  createdByUserId?: string;
  createdAt?: Date;
  columnConfig?: string[] | null;
  filterConfig?: FilterConfig;
  uniqueCountConfig?: string[] | boolean | null;
  canEditConfig?: boolean;
  lastRunAt?: Date;
  lastRunStatus?: ReportRunStatus;
}): ReportDto {
  return {
    id: overrides.id,
    title: overrides.title ?? `Report ${overrides.id}`,
    dataDestinationAccess: {
      id: overrides.destinationId ?? 'dest-1',
      type: overrides.destinationType ?? DataDestinationType.GOOGLE_SHEETS,
    },
    destinationConfig: overrides.destinationConfig,
    createdByUser:
      overrides.createdByEmail === null
        ? null
        : {
            userId: overrides.createdByUserId ?? 'creator-1',
            email: overrides.createdByEmail ?? 'creator@owox.com',
          },
    createdAt: overrides.createdAt ?? new Date('2026-06-01T00:00:00.000Z'),
    columnConfig: overrides.columnConfig,
    filterConfig: overrides.filterConfig,
    uniqueCountConfig: overrides.uniqueCountConfig,
    canEditConfig: overrides.canEditConfig ?? true,
    lastRunAt: overrides.lastRunAt,
    lastRunStatus: overrides.lastRunStatus,
  } as unknown as ReportDto;
}

function buildTrigger(overrides: {
  id?: string;
  reportId: string;
  cron?: string;
  timeZone?: string;
  isActive?: boolean;
  type?: ScheduledTriggerType;
  createdAt?: Date;
  nextRunTimestamp?: Date | null;
  lastRunTimestamp?: Date | null;
}): DataMartScheduledTrigger {
  return {
    id: overrides.id ?? `trigger-${overrides.reportId}`,
    type: overrides.type ?? ScheduledTriggerType.REPORT_RUN,
    triggerConfig: { type: 'scheduled-report-run-config', reportId: overrides.reportId },
    isActive: overrides.isActive ?? true,
    cronExpression: overrides.cron ?? '0 9 * * 1',
    timeZone: overrides.timeZone ?? 'UTC',
    createdAt: overrides.createdAt ?? new Date('2026-01-01T00:00:00.000Z'),
    nextRunTimestamp: overrides.nextRunTimestamp ?? null,
    lastRunTimestamp: overrides.lastRunTimestamp ?? null,
  } as unknown as DataMartScheduledTrigger;
}

function buildRun(overrides: Partial<DataMartRun>): DataMartRun {
  return {
    id: 'run-1',
    reportId: 'report-1',
    dataMartId: 'dm-1',
    type: DataMartRunType.GOOGLE_SHEETS_EXPORT,
    status: DataMartRunStatus.SUCCESS,
    createdAt: new Date('2026-07-01T09:59:00.000Z'),
    startedAt: new Date('2026-07-01T10:00:00.000Z'),
    errors: null,
    ...overrides,
  } as DataMartRun;
}

function createMocks() {
  return {
    listReportsByDataMartService: {
      run: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<ListReportsByDataMartService>,
    scheduledTriggerService: {
      getAllByDataMartIdAndProjectId: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<ScheduledTriggerService>,
    createReportService: {
      run: jest.fn(),
    } as unknown as jest.Mocked<CreateReportService>,
    createGoogleSheetDocumentService: {
      run: jest.fn(),
    } as unknown as jest.Mocked<CreateGoogleSheetDocumentService>,
    getReportService: {
      run: jest.fn().mockResolvedValue(buildReport({ id: 'report-1' })),
    } as unknown as jest.Mocked<GetReportService>,
    updateReportService: {
      run: jest.fn(),
    } as unknown as jest.Mocked<UpdateReportService>,
    deleteReportService: {
      run: jest.fn(),
    } as unknown as jest.Mocked<DeleteReportService>,
    runReportService: {
      run: jest.fn().mockResolvedValue({ dataMartRunId: 'run-1' }),
    } as unknown as jest.Mocked<RunReportService>,
    dataMartRunService: {
      findById: jest.fn().mockResolvedValue(buildRun({})),
    } as unknown as jest.Mocked<DataMartRunService>,
    dataMartService: {
      getByIdAndProjectId: jest.fn().mockResolvedValue({
        id: 'dm-1',
        status: DataMartStatus.PUBLISHED,
        storage: { type: 'GOOGLE_BIGQUERY' },
      } as DataMart),
    } as unknown as jest.Mocked<DataMartService>,
    dataDestinationService: {
      getByIdAndProjectId: jest.fn().mockResolvedValue({
        id: 'dest-1',
        type: DataDestinationType.GOOGLE_SHEETS,
      }),
    } as unknown as jest.Mocked<DataDestinationService>,
    accessDecisionService: {
      canAccess: jest.fn().mockResolvedValue(true),
    } as unknown as jest.Mocked<AccessDecisionService>,
    reportAccessService: {
      checkOperateAccess: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<ReportAccessService>,
    outputControlsValidator: {
      validateForReport: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<OutputControlsValidatorService>,
    reportService: {
      existsByDataMartIdAndDestinationIdAndProjectId: jest.fn().mockResolvedValue(false),
      countByDataMartIdAndProjectId: jest.fn().mockResolvedValue(0),
    } as unknown as jest.Mocked<ReportService>,
    getReportOutputSchemaService: {
      run: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<GetReportOutputSchemaService>,
    addGoogleSheetToSpreadsheetService: {
      run: jest.fn(),
    } as unknown as jest.Mocked<AddGoogleSheetToSpreadsheetService>,
  };
}

function createFacade(overrides?: {
  reports?: ReportDto[];
  triggers?: DataMartScheduledTrigger[];
}) {
  const mocks = createMocks();
  if (overrides?.reports) {
    mocks.listReportsByDataMartService.run.mockResolvedValue(overrides.reports);
  }
  if (overrides?.triggers) {
    mocks.scheduledTriggerService.getAllByDataMartIdAndProjectId.mockResolvedValue(
      overrides.triggers
    );
  }

  return {
    facade: new McpReportsFacadeImpl(
      mocks.listReportsByDataMartService,
      mocks.scheduledTriggerService,
      mocks.createReportService,
      mocks.createGoogleSheetDocumentService,
      mocks.getReportService,
      mocks.updateReportService,
      mocks.deleteReportService,
      mocks.runReportService,
      mocks.dataMartRunService,
      mocks.dataMartService,
      mocks.dataDestinationService,
      mocks.accessDecisionService,
      mocks.reportAccessService,
      mocks.outputControlsValidator,
      mocks.reportService,
      mocks.getReportOutputSchemaService,
      mocks.addGoogleSheetToSpreadsheetService
    ),
    ...mocks,
  };
}

const request = {
  dataMartId: 'dm-1',
  projectId: 'project-1',
  userId: 'user-1',
  roles: ['viewer'],
};

describe('McpReportsFacadeImpl', () => {
  it('maps a scheduled report to the MCP shape', async () => {
    const { facade, listReportsByDataMartService } = createFacade({
      reports: [
        buildReport({
          id: 'r1',
          title: 'Weekly revenue',
          destinationId: 'dest-99',
          destinationType: DataDestinationType.MS_TEAMS,
          createdByEmail: 'ann@owox.com',
          lastRunAt: new Date('2026-06-10T10:00:00.000Z'),
          lastRunStatus: ReportRunStatus.SUCCESS,
        }),
      ],
      triggers: [
        buildTrigger({
          id: 'trigger-1',
          reportId: 'r1',
          cron: '0 9 * * 1',
          timeZone: 'Europe/Kyiv',
          isActive: true,
          nextRunTimestamp: new Date('2026-06-15T06:00:00.000Z'),
          lastRunTimestamp: new Date('2026-06-08T06:00:00.000Z'),
        }),
      ],
    });

    const result = await facade.getDataMartReports(request);

    expect(listReportsByDataMartService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        dataMartId: 'dm-1',
        projectId: 'project-1',
        userId: 'user-1',
        roles: ['viewer'],
      })
    );
    expect(result.reports).toEqual([
      {
        report_id: 'r1',
        data_mart_id: 'dm-1',
        name: 'Weekly revenue',
        destination_id: 'dest-99',
        destination_type: 'teams',
        created_at: '2026-06-01T00:00:00.000Z',
        ...EMPTY_OUTPUT_CONTROLS,
        owner: 'ann@owox.com',
        created_by_current_user: false,
        schedules: [
          {
            trigger_id: 'trigger-1',
            cron_expression: '0 9 * * 1',
            time_zone: 'Europe/Kyiv',
            is_active: true,
            next_run_at: '2026-06-15T06:00:00.000Z',
            last_run_at: '2026-06-08T06:00:00.000Z',
          },
        ],
        last_run_at: '2026-06-10T10:00:00.000Z',
        last_run_status: ReportRunStatus.SUCCESS,
      },
    ]);
  });

  it('exposes what each report exports, its spreadsheet, and whether the caller created it', async () => {
    const { facade } = createFacade({
      reports: [
        buildReport({
          id: 'r1',
          createdByUserId: 'user-1',
          destinationConfig: { type: 'google-sheets-config', spreadsheetId: 'ss-1', sheetId: 7 },
          columnConfig: ['channel', 'revenue'],
          filterConfig: [
            { column: 'channel', operator: 'eq', value: 'ads', placement: 'post-join' },
            { column: 'source', operator: 'eq', value: 'ga4', placement: 'pre-join' },
          ],
        }),
        buildReport({
          id: 'r2',
          destinationType: DataDestinationType.SLACK,
          destinationConfig: { type: 'email-config', subject: 's' },
        }),
      ],
      triggers: [],
    });

    const result = await facade.getDataMartReports(request);

    expect(result.reports[0]).toEqual(
      expect.objectContaining({
        report_id: 'r1',
        created_by_current_user: true,
        fields: ['channel', 'revenue'],
        filters: [{ field: 'channel', operator: 'eq', value: 'ads' }],
        slices: [{ field: 'source', operator: 'eq', value: 'ga4' }],
        spreadsheet_id: 'ss-1',
        sheet_url: 'https://docs.google.com/spreadsheets/d/ss-1/edit#gid=7',
      })
    );
    expect(result.reports[1]).toEqual(
      expect.objectContaining({ report_id: 'r2', created_by_current_user: false, fields: ['*'] })
    );
    expect(result.reports[1]).not.toHaveProperty('spreadsheet_id');
    expect(result.reports[1]).not.toHaveProperty('sheet_url');
  });

  it('returns every schedule of a report, ordered by creation time', async () => {
    const { facade } = createFacade({
      reports: [buildReport({ id: 'r1' })],
      triggers: [
        buildTrigger({
          id: 'newer',
          reportId: 'r1',
          cron: '0 9 * * *',
          isActive: true,
          createdAt: new Date('2026-02-01T00:00:00.000Z'),
        }),
        buildTrigger({
          id: 'older-disabled',
          reportId: 'r1',
          cron: '0 8 * * *',
          isActive: false,
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
        }),
      ],
    });

    const result = await facade.getDataMartReports(request);

    // A disabled schedule is still reported (is_active: false), nothing is collapsed.
    expect(result.reports[0].schedules).toEqual([
      expect.objectContaining({ trigger_id: 'older-disabled', is_active: false }),
      expect.objectContaining({ trigger_id: 'newer', is_active: true }),
    ]);
  });

  it('orders schedules with equal creation time by id, independent of row order', async () => {
    const sharedCreatedAt = new Date('2026-01-01T00:00:00.000Z');
    const { facade } = createFacade({
      reports: [buildReport({ id: 'r1' })],
      triggers: [
        buildTrigger({ id: 'trigger-b', reportId: 'r1', createdAt: sharedCreatedAt }),
        buildTrigger({ id: 'trigger-a', reportId: 'r1', createdAt: sharedCreatedAt }),
      ],
    });

    const result = await facade.getDataMartReports(request);

    expect(result.reports[0].schedules.map(s => s.trigger_id)).toEqual(['trigger-a', 'trigger-b']);
  });

  it('reports an unscheduled report with an empty schedules list', async () => {
    const { facade } = createFacade({ reports: [buildReport({ id: 'r1' })], triggers: [] });

    const result = await facade.getDataMartReports(request);

    expect(result.reports[0]).toMatchObject({
      schedules: [],
      last_run_at: null,
      last_run_status: null,
    });
  });

  it('ignores connector triggers and triggers targeting other reports', async () => {
    const { facade } = createFacade({
      reports: [buildReport({ id: 'r1' })],
      triggers: [
        buildTrigger({ reportId: 'r1', type: ScheduledTriggerType.CONNECTOR_RUN, isActive: true }),
        buildTrigger({ reportId: 'other-report', cron: '0 1 * * *', isActive: true }),
      ],
    });

    const result = await facade.getDataMartReports(request);

    expect(result.reports[0].schedules).toEqual([]);
  });

  it('passes the last run status through unchanged', async () => {
    const { facade } = createFacade({
      reports: [
        buildReport({ id: 'ok', lastRunStatus: ReportRunStatus.SUCCESS }),
        buildReport({ id: 'failed', lastRunStatus: ReportRunStatus.ERROR }),
        buildReport({ id: 'never-ran' }),
      ],
      triggers: [],
    });

    const result = await facade.getDataMartReports(request);
    const byId = Object.fromEntries(result.reports.map(r => [r.report_id, r]));

    expect(byId['ok'].last_run_status).toBe(ReportRunStatus.SUCCESS);
    expect(byId['failed'].last_run_status).toBe(ReportRunStatus.ERROR);
    expect(byId['never-ran'].last_run_status).toBeNull();
  });

  it('returns an empty list without querying triggers when there are no reports', async () => {
    const { facade, scheduledTriggerService } = createFacade({ reports: [], triggers: [] });

    const result = await facade.getDataMartReports(request);

    expect(result).toEqual({ reports: [] });
    expect(scheduledTriggerService.getAllByDataMartIdAndProjectId).not.toHaveBeenCalled();
  });

  it('returns owner null when the report has no creator', async () => {
    const { facade } = createFacade({
      reports: [buildReport({ id: 'r1', createdByEmail: null })],
      triggers: [],
    });

    const result = await facade.getDataMartReports(request);

    expect(result.reports[0].owner).toBeNull();
  });
});

describe('McpReportsFacadeImpl.addReport', () => {
  const addRequest = {
    dataMartId: 'dm-1',
    destinationId: 'dest-1',
    fields: ['channel', 'revenue'],
    name: 'Weekly revenue',
    runImmediately: false,
    projectId: 'project-1',
    userId: 'user-1',
    userEmail: 'ann@owox.com',
    roles: ['editor'],
  };

  it('pre-validates, auto-creates a sheet, then creates a report pointing at it', async () => {
    const {
      facade,
      createGoogleSheetDocumentService,
      createReportService,
      accessDecisionService,
      outputControlsValidator,
    } = createFacade({ reports: [], triggers: [] });
    createGoogleSheetDocumentService.run.mockResolvedValue({ spreadsheetId: 'ss-1', sheetId: 0 });
    createReportService.run.mockResolvedValue({
      id: 'report-1',
      createdByUser: { email: 'ann@owox.com' },
    } as unknown as ReportDto);

    const result = await facade.addReport(addRequest);

    expect(accessDecisionService.canAccess).toHaveBeenCalledWith(
      'user-1',
      ['editor'],
      'DATA_MART',
      'dm-1',
      'USE',
      'project-1'
    );
    expect(accessDecisionService.canAccess).toHaveBeenCalledWith(
      'user-1',
      ['editor'],
      'DESTINATION',
      'dest-1',
      'USE',
      'project-1'
    );
    expect(outputControlsValidator.validateForReport).toHaveBeenCalledWith(
      expect.objectContaining({
        storageType: 'GOOGLE_BIGQUERY',
        dataMartId: 'dm-1',
        projectId: 'project-1',
        columnConfig: ['channel', 'revenue'],
      })
    );
    expect(createGoogleSheetDocumentService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationId: 'dest-1',
        projectId: 'project-1',
        title: 'Weekly revenue',
        requestedByUserId: 'user-1',
        userEmail: 'ann@owox.com',
        roles: ['editor'],
      })
    );
    expect(createReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'project-1',
        userId: 'user-1',
        title: 'Weekly revenue',
        dataMartId: 'dm-1',
        dataDestinationId: 'dest-1',
        destinationConfig: {
          type: 'google-sheets-config',
          spreadsheetId: 'ss-1',
          sheetId: 0,
        },
        columnConfig: ['channel', 'revenue'],
        userEmail: 'ann@owox.com',
        sheetMadeForUser: true,
      })
    );
    expect(result).toEqual({
      report_id: 'report-1',
      destination_type: 'google_sheets',
      owner: 'ann@owox.com',
      status: 'created',
      initial_run: { status: 'not_requested' },
      spreadsheet_id: 'ss-1',
      sheet_url: 'https://docs.google.com/spreadsheets/d/ss-1/edit#gid=0',
    });
  });

  it('adds a sheet to an existing spreadsheet when spreadsheetId is given', async () => {
    const {
      facade,
      addGoogleSheetToSpreadsheetService,
      createGoogleSheetDocumentService,
      createReportService,
    } = createFacade({ reports: [], triggers: [] });
    addGoogleSheetToSpreadsheetService.run.mockResolvedValue({
      spreadsheetId: 'ss-existing',
      sheetId: 4242,
      sheetTitle: 'Weekly revenue',
      sharedWithRequester: false,
    });
    createReportService.run.mockResolvedValue({
      id: 'report-2',
      createdByUser: { email: 'ann@owox.com' },
    } as unknown as ReportDto);

    const result = await facade.addReport({ ...addRequest, spreadsheetId: 'ss-existing' });

    expect(createGoogleSheetDocumentService.run).not.toHaveBeenCalled();
    expect(addGoogleSheetToSpreadsheetService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationId: 'dest-1',
        projectId: 'project-1',
        spreadsheetId: 'ss-existing',
        title: 'Weekly revenue',
        roles: ['editor'],
      })
    );
    expect(createReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationConfig: {
          type: 'google-sheets-config',
          spreadsheetId: 'ss-existing',
          sheetId: 4242,
        },
        sheetMadeForUser: true,
      })
    );
    expect(result).toEqual({
      report_id: 'report-2',
      destination_type: 'google_sheets',
      owner: 'ann@owox.com',
      status: 'created',
      initial_run: { status: 'not_requested' },
      spreadsheet_id: 'ss-existing',
      sheet_url: 'https://docs.google.com/spreadsheets/d/ss-existing/edit#gid=4242',
      shared_with_requester: false,
    });
    // Folder placement describes a new file; sharing also applies to an existing spreadsheet.
    expect(result).not.toHaveProperty('placed_in_root');
  });

  it('rejects spreadsheetId for a non-Google-Sheets destination before any side effect', async () => {
    const { facade, dataDestinationService, createReportService } = createFacade({
      reports: [],
      triggers: [],
    });
    dataDestinationService.getByIdAndProjectId.mockResolvedValue({
      id: 'dest-slack',
      type: DataDestinationType.SLACK,
    } as never);

    await expect(
      facade.addReport({
        ...addRequest,
        destinationId: 'dest-slack',
        spreadsheetId: 'ss-1',
        message: { body: '{{table}}' },
      })
    ).rejects.toThrow('The spreadsheet_id parameter applies only to Google Sheets destinations');
    expect(createReportService.run).not.toHaveBeenCalled();
  });

  describe('similar-report guard', () => {
    const existing = buildReport({
      id: 'report-existing',
      title: 'Weekly revenue',
      createdByUserId: 'user-1',
      createdAt: new Date('2026-06-02T00:00:00.000Z'),
      columnConfig: ['revenue', 'channel'],
      filterConfig: [{ column: 'channel', operator: 'eq', value: 'ads', placement: 'post-join' }],
      destinationConfig: { type: 'google-sheets-config', spreadsheetId: 'ss-1', sheetId: 0 },
    });

    it("refuses a report duplicating the caller's own field selection, before the sheet exists", async () => {
      const { facade, createGoogleSheetDocumentService, createReportService } = createFacade({
        reports: [existing],
        triggers: [],
      });

      const failure = await facade.addReport(addRequest).catch(error => error);

      expect(failure).toBeInstanceOf(McpSimilarReportExistsException);
      expect(failure.message).toContain('"Weekly revenue" (report_id report-existing)');
      expect(failure.existingReport).toEqual(
        expect.objectContaining({
          report_id: 'report-existing',
          data_mart_id: 'dm-1',
          destination_type: 'google_sheets',
          fields: ['revenue', 'channel'],
          filters: [{ field: 'channel', operator: 'eq', value: 'ads' }],
          spreadsheet_id: 'ss-1',
        })
      );
      expect(createGoogleSheetDocumentService.run).not.toHaveBeenCalled();
      expect(createReportService.run).not.toHaveBeenCalled();
    });

    it('names the newest match when several qualify', async () => {
      const older = buildReport({
        id: 'report-older',
        createdByUserId: 'user-1',
        createdAt: new Date('2026-05-01T00:00:00.000Z'),
        columnConfig: ['channel', 'revenue'],
      });
      const { facade } = createFacade({ reports: [older, existing], triggers: [] });

      const failure = await facade.addReport(addRequest).catch(error => error);

      expect(failure.existingReport.report_id).toBe('report-existing');
    });

    it.each([
      ['another user created it', { createdByUserId: 'someone-else' }],
      ['it exports different fields', { columnConfig: ['channel'] }],
      ['it exports to another destination', { destinationId: 'dest-other' }],
      // Creator identity is not current access: update_report would 403.
      ['the caller can no longer edit it', { canEditConfig: false }],
      // add_report cannot produce a Unique Count, update_report cannot drop it.
      ['it carries a Unique Count metric', { uniqueCountConfig: ['orders'] }],
      ['it carries the legacy main Unique Count', { uniqueCountConfig: true }],
    ])('creates the report when %s', async (_reason, overrides) => {
      const { facade, createGoogleSheetDocumentService, createReportService } = createFacade({
        reports: [
          buildReport({
            id: 'report-existing',
            createdByUserId: 'user-1',
            columnConfig: ['revenue', 'channel'],
            ...overrides,
          }),
        ],
        triggers: [],
      });
      createGoogleSheetDocumentService.run.mockResolvedValue({ spreadsheetId: 'ss-1', sheetId: 0 });
      createReportService.run.mockResolvedValue({
        id: 'report-1',
        createdByUser: { email: 'ann@owox.com' },
      } as unknown as ReportDto);

      await expect(facade.addReport(addRequest)).resolves.toEqual(
        expect.objectContaining({ report_id: 'report-1' })
      );
    });

    it('creates the report anyway when allowSimilar is set', async () => {
      const { facade, createGoogleSheetDocumentService, createReportService } = createFacade({
        reports: [existing],
        triggers: [],
      });
      createGoogleSheetDocumentService.run.mockResolvedValue({ spreadsheetId: 'ss-1', sheetId: 0 });
      createReportService.run.mockResolvedValue({
        id: 'report-1',
        createdByUser: { email: 'ann@owox.com' },
      } as unknown as ReportDto);

      await expect(facade.addReport({ ...addRequest, allowSimilar: true })).resolves.toEqual(
        expect.objectContaining({ report_id: 'report-1' })
      );
    });

    it('does not treat a metrics-only report (empty projection) as an all-fields duplicate', async () => {
      const { facade, createGoogleSheetDocumentService, createReportService } = createFacade({
        reports: [buildReport({ id: 'metrics-only', createdByUserId: 'user-1', columnConfig: [] })],
        triggers: [],
      });
      createGoogleSheetDocumentService.run.mockResolvedValue({ spreadsheetId: 'ss-1', sheetId: 0 });
      createReportService.run.mockResolvedValue({
        id: 'report-1',
        createdByUser: { email: 'ann@owox.com' },
      } as unknown as ReportDto);

      await expect(facade.addReport({ ...addRequest, fields: ['*'] })).resolves.toEqual(
        expect.objectContaining({ report_id: 'report-1' })
      );
    });

    it("treats ['*'] and no projection as the same selection", async () => {
      const { facade } = createFacade({
        reports: [buildReport({ id: 'all-fields', createdByUserId: 'user-1', columnConfig: null })],
        triggers: [],
      });

      await expect(facade.addReport({ ...addRequest, fields: ['*'] })).rejects.toThrow(
        McpSimilarReportExistsException
      );
    });
  });

  it('queues the first run by default for a push destination', async () => {
    const { facade, createGoogleSheetDocumentService, createReportService, runReportService } =
      createFacade({ reports: [], triggers: [] });
    createGoogleSheetDocumentService.run.mockResolvedValue({ spreadsheetId: 'ss-1', sheetId: 0 });
    createReportService.run.mockResolvedValue({
      id: 'report-1',
      createdByUser: { email: 'ann@owox.com' },
    } as unknown as ReportDto);

    const result = await facade.addReport({ ...addRequest, runImmediately: undefined });

    expect(runReportService.run).toHaveBeenCalledWith({
      reportId: 'report-1',
      userId: 'user-1',
      roles: ['editor'],
      projectId: 'project-1',
      runType: RunType.manual,
    });
    expect(result.initial_run).toEqual({ status: 'queued', run_id: 'run-1' });
  });

  it.each([
    [DataDestinationType.EMAIL, 'email'],
    [DataDestinationType.SLACK, 'slack'],
    [DataDestinationType.MS_TEAMS, 'teams'],
    [DataDestinationType.GOOGLE_CHAT, 'google_chat'],
  ] as const)(
    'queues the first run by default for the %s email-family destination',
    async (destinationType, mcpDestinationType) => {
      const {
        facade,
        dataDestinationService,
        createReportService,
        getReportService,
        runReportService,
      } = createFacade({ reports: [], triggers: [] });
      dataDestinationService.getByIdAndProjectId.mockResolvedValue({
        id: 'dest-1',
        type: destinationType,
      } as never);
      createReportService.run.mockResolvedValue({
        id: 'report-1',
        createdByUser: { email: 'ann@owox.com' },
      } as unknown as ReportDto);
      getReportService.run.mockResolvedValue(buildReport({ id: 'report-1', destinationType }));

      const result = await facade.addReport({
        ...addRequest,
        runImmediately: undefined,
        message: { body: '{{table}}' },
      });

      expect(runReportService.run).toHaveBeenCalledWith({
        reportId: 'report-1',
        userId: 'user-1',
        roles: ['editor'],
        projectId: 'project-1',
        runType: RunType.manual,
      });
      expect(result).toMatchObject({
        destination_type: mcpDestinationType,
        initial_run: { status: 'queued', run_id: 'run-1' },
      });
    }
  );

  it('returns partial success when the report exists but its first run cannot be queued', async () => {
    const logError = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const { facade, createGoogleSheetDocumentService, createReportService, runReportService } =
      createFacade({ reports: [], triggers: [] });
    createGoogleSheetDocumentService.run.mockResolvedValue({ spreadsheetId: 'ss-1', sheetId: 0 });
    createReportService.run.mockResolvedValue({
      id: 'report-1',
      createdByUser: { email: 'ann@owox.com' },
    } as unknown as ReportDto);
    runReportService.run.mockRejectedValue(new Error('queue unavailable'));

    const result = await facade.addReport({ ...addRequest, runImmediately: undefined });

    expect(result).toMatchObject({
      report_id: 'report-1',
      status: 'created',
      initial_run: { status: 'failed_to_queue', error: 'queue unavailable' },
    });
    expect(createReportService.run).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalled();
    logError.mockRestore();
  });

  it('passes the placed-in-root and shared-with-requester flags through', async () => {
    const { facade, createGoogleSheetDocumentService, createReportService } = createFacade({
      reports: [],
      triggers: [],
    });
    createGoogleSheetDocumentService.run.mockResolvedValue({
      spreadsheetId: 'ss-1',
      sheetId: 0,
      placedInRoot: true,
      sharedWithRequester: false,
    });
    createReportService.run.mockResolvedValue({
      id: 'report-1',
      createdByUser: null,
    } as unknown as ReportDto);

    const result = await facade.addReport(addRequest);

    expect(result).toMatchObject({ placed_in_root: true, shared_with_requester: false });
  });

  it('maps fields ["*"] to no column projection (all fields)', async () => {
    const {
      facade,
      createGoogleSheetDocumentService,
      createReportService,
      outputControlsValidator,
    } = createFacade({ reports: [], triggers: [] });
    createGoogleSheetDocumentService.run.mockResolvedValue({ spreadsheetId: 'ss-2', sheetId: 3 });
    createReportService.run.mockResolvedValue({ id: 'report-2', createdByUser: null } as ReportDto);

    await facade.addReport({ ...addRequest, fields: ['*'] });

    expect(outputControlsValidator.validateForReport).toHaveBeenCalledWith(
      expect.objectContaining({ columnConfig: null })
    );
    expect(createReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({ columnConfig: null })
    );
  });

  it('threads the filter rules into the pre-flight validation and the created report', async () => {
    const {
      facade,
      createGoogleSheetDocumentService,
      createReportService,
      outputControlsValidator,
    } = createFacade({ reports: [], triggers: [] });
    createGoogleSheetDocumentService.run.mockResolvedValue({ spreadsheetId: 'ss-1', sheetId: 0 });
    createReportService.run.mockResolvedValue({ id: 'report-1', createdByUser: null } as ReportDto);

    const filterConfig: FilterConfig = [
      { column: 'purchases', operator: 'eq', value: 0, placement: 'post-join' },
    ];
    await facade.addReport({ ...addRequest, filterConfig });

    // Filters must be validated BEFORE the sheet side effect, exactly like columns.
    expect(outputControlsValidator.validateForReport).toHaveBeenCalledWith(
      expect.objectContaining({ filterConfig })
    );
    expect(createReportService.run).toHaveBeenCalledWith(expect.objectContaining({ filterConfig }));
  });

  it('threads aggregations, date buckets, sort, and limit into the pre-flight and the report', async () => {
    const {
      facade,
      createGoogleSheetDocumentService,
      createReportService,
      outputControlsValidator,
    } = createFacade({ reports: [], triggers: [] });
    createGoogleSheetDocumentService.run.mockResolvedValue({ spreadsheetId: 'ss-1', sheetId: 0 });
    createReportService.run.mockResolvedValue({ id: 'report-1', createdByUser: null } as ReportDto);

    const aggregationConfig: AggregationConfig = [{ column: 'revenue', function: 'SUM' }];
    const dateTruncConfig: DateTruncConfig = [{ column: 'date', unit: 'MONTH' }];
    const sortConfig: SortConfig = [{ column: 'revenue', direction: 'desc' }];
    await facade.addReport({
      ...addRequest,
      aggregationConfig,
      dateTruncConfig,
      sortConfig,
      limitConfig: 500,
    });

    const expected = { aggregationConfig, dateTruncConfig, sortConfig, limitConfig: 500 };
    expect(outputControlsValidator.validateForReport).toHaveBeenCalledWith(
      expect.objectContaining(expected)
    );
    expect(createReportService.run).toHaveBeenCalledWith(expect.objectContaining(expected));
  });

  it('rejects a non-published data mart before creating the sheet', async () => {
    const { facade, createGoogleSheetDocumentService, dataMartService } = createFacade({
      reports: [],
      triggers: [],
    });
    dataMartService.getByIdAndProjectId.mockResolvedValue({
      id: 'dm-1',
      status: 'DRAFT',
      storage: { type: 'GOOGLE_BIGQUERY' },
    } as never);

    await expect(facade.addReport(addRequest)).rejects.toThrow('PUBLISHED');
    expect(createGoogleSheetDocumentService.run).not.toHaveBeenCalled();
  });

  it('rejects a caller without data mart access before creating the sheet', async () => {
    const { facade, createGoogleSheetDocumentService, accessDecisionService } = createFacade({
      reports: [],
      triggers: [],
    });
    accessDecisionService.canAccess.mockResolvedValueOnce(false);

    await expect(facade.addReport(addRequest)).rejects.toThrow('access to the DataMart');
    expect(createGoogleSheetDocumentService.run).not.toHaveBeenCalled();
  });

  it.each([undefined, 'ss-existing'])(
    'rejects a caller without destination access before creating a file or tab: %s',
    async spreadsheetId => {
      const {
        facade,
        createGoogleSheetDocumentService,
        addGoogleSheetToSpreadsheetService,
        accessDecisionService,
      } = createFacade({ reports: [], triggers: [] });
      accessDecisionService.canAccess.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

      await expect(facade.addReport({ ...addRequest, spreadsheetId })).rejects.toThrow(
        'access to the Destination'
      );
      expect(createGoogleSheetDocumentService.run).not.toHaveBeenCalled();
      expect(addGoogleSheetToSpreadsheetService.run).not.toHaveBeenCalled();
    }
  );

  it('rejects invalid fields before creating the sheet', async () => {
    const { facade, createGoogleSheetDocumentService, outputControlsValidator } = createFacade({
      reports: [],
      triggers: [],
    });
    outputControlsValidator.validateForReport.mockRejectedValue(new Error('Unknown column'));

    await expect(facade.addReport(addRequest)).rejects.toThrow('Unknown column');
    expect(createGoogleSheetDocumentService.run).not.toHaveBeenCalled();
  });

  it('does not create the report when sheet creation fails', async () => {
    const { facade, createGoogleSheetDocumentService, createReportService } = createFacade({
      reports: [],
      triggers: [],
    });
    createGoogleSheetDocumentService.run.mockRejectedValue(
      new Error('Destination is not a Google Sheets destination')
    );

    await expect(facade.addReport(addRequest)).rejects.toThrow(
      'Destination is not a Google Sheets destination'
    );
    expect(createReportService.run).not.toHaveBeenCalled();
  });

  it('creates a Looker Studio report with the default config and no sheet fields', async () => {
    const {
      facade,
      dataDestinationService,
      createGoogleSheetDocumentService,
      createReportService,
      accessDecisionService,
      outputControlsValidator,
    } = createFacade({ reports: [], triggers: [] });
    dataDestinationService.getByIdAndProjectId.mockResolvedValue({
      id: 'dest-1',
      type: DataDestinationType.LOOKER_STUDIO,
    } as never);
    createReportService.run.mockResolvedValue({
      id: 'report-1',
      createdByUser: { email: 'ann@owox.com' },
    } as unknown as ReportDto);

    const result = await facade.addReport({ ...addRequest, name: undefined });

    expect(createReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'project-1',
        userId: 'user-1',
        // Looker Studio reports carry no name; the domain clears the title on
        // insert, so the facade passes the empty string it would become anyway.
        title: '',
        dataMartId: 'dm-1',
        dataDestinationId: 'dest-1',
        destinationConfig: {
          type: 'looker-studio-config',
          cacheLifetime: 300,
        },
        columnConfig: ['channel', 'revenue'],
      })
    );
    // No external side effect → no sheet and no pre-flight; CreateReportService
    // performs every check itself, inside its transaction.
    expect(createGoogleSheetDocumentService.run).not.toHaveBeenCalled();
    expect(accessDecisionService.canAccess).not.toHaveBeenCalled();
    expect(outputControlsValidator.validateForReport).not.toHaveBeenCalled();
    expect(result).toEqual({
      report_id: 'report-1',
      destination_type: 'looker_studio',
      owner: 'ann@owox.com',
      status: 'created',
      initial_run: { status: 'not_applicable' },
    });
    expect(result).not.toHaveProperty('sheet_url');
  });

  it('rejects an explicit initial run for Looker Studio before creating a report', async () => {
    const { facade, dataDestinationService, createReportService } = createFacade({
      reports: [],
      triggers: [],
    });
    dataDestinationService.getByIdAndProjectId.mockResolvedValue({
      id: 'dest-1',
      type: DataDestinationType.LOOKER_STUDIO,
    } as never);

    await expect(
      facade.addReport({ ...addRequest, name: undefined, runImmediately: true })
    ).rejects.toThrow('run_immediately is not applicable');
    expect(createReportService.run).not.toHaveBeenCalled();
  });

  it('maps fields ["*"] to no column projection for Looker Studio reports', async () => {
    const { facade, dataDestinationService, createReportService } = createFacade({
      reports: [],
      triggers: [],
    });
    dataDestinationService.getByIdAndProjectId.mockResolvedValue({
      id: 'dest-1',
      type: DataDestinationType.LOOKER_STUDIO,
    } as never);
    createReportService.run.mockResolvedValue({ id: 'report-3', createdByUser: null } as ReportDto);

    await facade.addReport({ ...addRequest, name: undefined, fields: ['*'] });

    expect(createReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({ columnConfig: null })
    );
  });

  it('rejects a provided name for Looker Studio reports, which carry none', async () => {
    const { facade, dataDestinationService, createReportService } = createFacade({
      reports: [],
      triggers: [],
    });
    dataDestinationService.getByIdAndProjectId.mockResolvedValue({
      id: 'dest-1',
      type: DataDestinationType.LOOKER_STUDIO,
    } as never);

    await expect(facade.addReport(addRequest)).rejects.toThrow(
      'name parameter is not applicable to Looker Studio'
    );
    expect(createReportService.run).not.toHaveBeenCalled();
  });

  it('rejects a second Looker Studio report for the same data mart and destination', async () => {
    const { facade, dataDestinationService, createReportService, reportService } = createFacade({
      reports: [],
      triggers: [],
    });
    dataDestinationService.getByIdAndProjectId.mockResolvedValue({
      id: 'dest-1',
      type: DataDestinationType.LOOKER_STUDIO,
    } as never);
    reportService.existsByDataMartIdAndDestinationIdAndProjectId.mockResolvedValue(true);

    await expect(facade.addReport({ ...addRequest, name: undefined })).rejects.toThrow(
      'already exists for this data mart and destination'
    );
    expect(reportService.existsByDataMartIdAndDestinationIdAndProjectId).toHaveBeenCalledWith(
      'dm-1',
      'dest-1',
      'project-1'
    );
    expect(createReportService.run).not.toHaveBeenCalled();
  });

  it('translates a lost duplicate race into the same clean error', async () => {
    const { facade, dataDestinationService, createReportService, reportService } = createFacade({
      reports: [],
      triggers: [],
    });
    dataDestinationService.getByIdAndProjectId.mockResolvedValue({
      id: 'dest-1',
      type: DataDestinationType.LOOKER_STUDIO,
    } as never);
    // First check passes (no report yet); the concurrent winner then makes the
    // INSERT fail, and the re-check finds the now-existing report.
    reportService.existsByDataMartIdAndDestinationIdAndProjectId
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    createReportService.run.mockRejectedValue(
      new QueryFailedError('INSERT INTO report', [], new Error('duplicate key'))
    );

    await expect(facade.addReport({ ...addRequest, name: undefined })).rejects.toThrow(
      'already exists for this data mart and destination'
    );
  });

  it('keeps the original error when a Looker insert fails for another reason', async () => {
    const { facade, dataDestinationService, createReportService, reportService } = createFacade({
      reports: [],
      triggers: [],
    });
    dataDestinationService.getByIdAndProjectId.mockResolvedValue({
      id: 'dest-1',
      type: DataDestinationType.LOOKER_STUDIO,
    } as never);
    reportService.existsByDataMartIdAndDestinationIdAndProjectId.mockResolvedValue(false);
    createReportService.run.mockRejectedValue(
      new QueryFailedError('INSERT INTO report', [], new Error('connection reset'))
    );

    await expect(facade.addReport({ ...addRequest, name: undefined })).rejects.toThrow(
      QueryFailedError
    );
  });

  it('requires a name for Google Sheets reports', async () => {
    const { facade, createGoogleSheetDocumentService, createReportService } = createFacade({
      reports: [],
      triggers: [],
    });

    await expect(facade.addReport({ ...addRequest, name: undefined })).rejects.toThrow(
      'name is required'
    );
    expect(createGoogleSheetDocumentService.run).not.toHaveBeenCalled();
    expect(createReportService.run).not.toHaveBeenCalled();
  });

  it('requires a name for email-family reports', async () => {
    const { facade, dataDestinationService, createReportService } = createFacade({
      reports: [],
      triggers: [],
    });
    dataDestinationService.getByIdAndProjectId.mockResolvedValue({
      id: 'dest-1',
      type: DataDestinationType.EMAIL,
    } as never);

    await expect(
      facade.addReport({ ...addRequest, name: undefined, message: { body: '{{table}}' } })
    ).rejects.toThrow('name is required');
    expect(createReportService.run).not.toHaveBeenCalled();
  });

  it('creates an email-family report with the message and the default send condition', async () => {
    const {
      facade,
      dataDestinationService,
      createGoogleSheetDocumentService,
      createReportService,
      accessDecisionService,
      outputControlsValidator,
    } = createFacade({ reports: [], triggers: [] });
    dataDestinationService.getByIdAndProjectId.mockResolvedValue({
      id: 'dest-1',
      type: DataDestinationType.SLACK,
    } as never);
    createReportService.run.mockResolvedValue({
      id: 'report-4',
      createdByUser: { email: 'ann@owox.com' },
    } as unknown as ReportDto);

    const result = await facade.addReport({
      ...addRequest,
      message: { subject: 'Weekly revenue by channel', body: 'Fresh numbers:\n{{table}}' },
    });

    expect(createReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'project-1',
        userId: 'user-1',
        title: 'Weekly revenue',
        dataMartId: 'dm-1',
        dataDestinationId: 'dest-1',
        destinationConfig: {
          type: 'email-config',
          subject: 'Weekly revenue by channel',
          templateSource: {
            type: 'CUSTOM_MESSAGE',
            config: { messageTemplate: 'Fresh numbers:\n{{table}}' },
          },
          reportCondition: 'ALWAYS',
        },
        columnConfig: ['channel', 'revenue'],
      })
    );
    // No external side effect → no sheet and no pre-flight (same as Looker).
    expect(createGoogleSheetDocumentService.run).not.toHaveBeenCalled();
    expect(accessDecisionService.canAccess).not.toHaveBeenCalled();
    expect(outputControlsValidator.validateForReport).not.toHaveBeenCalled();
    expect(result).toEqual({
      report_id: 'report-4',
      destination_type: 'slack',
      owner: 'ann@owox.com',
      status: 'created',
      initial_run: { status: 'not_requested' },
    });
    expect(result).not.toHaveProperty('sheet_url');
  });

  it('threads the filter rules into side-effect-free (non-sheets) reports too', async () => {
    const { facade, dataDestinationService, createReportService } = createFacade({
      reports: [],
      triggers: [],
    });
    dataDestinationService.getByIdAndProjectId.mockResolvedValue({
      id: 'dest-1',
      type: DataDestinationType.SLACK,
    } as never);
    createReportService.run.mockResolvedValue({ id: 'report-5', createdByUser: null } as ReportDto);

    const filterConfig: FilterConfig = [
      { column: 'revenue', operator: 'gt', value: 100, placement: 'post-join' },
    ];
    await facade.addReport({
      ...addRequest,
      filterConfig,
      message: { body: '{{table}}' },
    });

    expect(createReportService.run).toHaveBeenCalledWith(expect.objectContaining({ filterConfig }));
  });

  it('defaults the message subject to the report name', async () => {
    const { facade, dataDestinationService, createReportService } = createFacade({
      reports: [],
      triggers: [],
    });
    dataDestinationService.getByIdAndProjectId.mockResolvedValue({
      id: 'dest-1',
      type: DataDestinationType.EMAIL,
    } as never);
    createReportService.run.mockResolvedValue({ id: 'report-5', createdByUser: null } as ReportDto);

    await facade.addReport({ ...addRequest, message: { body: '{{table}}' } });

    expect(createReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationConfig: expect.objectContaining({ subject: 'Weekly revenue' }),
      })
    );
  });

  it('requires message.body for email-family destinations', async () => {
    const { facade, dataDestinationService, createReportService } = createFacade({
      reports: [],
      triggers: [],
    });
    dataDestinationService.getByIdAndProjectId.mockResolvedValue({
      id: 'dest-1',
      type: DataDestinationType.MS_TEAMS,
    } as never);

    await expect(facade.addReport(addRequest)).rejects.toThrow(
      'message.body is required for Microsoft Teams destinations'
    );
    await expect(
      facade.addReport({ ...addRequest, message: { subject: 'Hi', body: '   ' } })
    ).rejects.toThrow('message.body is required');
    expect(createReportService.run).not.toHaveBeenCalled();
  });

  it('rejects the message parameter for destinations that cannot carry one', async () => {
    const {
      facade,
      dataDestinationService,
      createGoogleSheetDocumentService,
      createReportService,
    } = createFacade({ reports: [], triggers: [] });
    const messageRequest = { ...addRequest, message: { body: '{{table}}' } };

    await expect(facade.addReport(messageRequest)).rejects.toThrow(
      'the target destination is Google Sheets'
    );

    dataDestinationService.getByIdAndProjectId.mockResolvedValue({
      id: 'dest-1',
      type: DataDestinationType.LOOKER_STUDIO,
    } as never);
    await expect(facade.addReport(messageRequest)).rejects.toThrow(
      'the target destination is Data Studio'
    );

    expect(createGoogleSheetDocumentService.run).not.toHaveBeenCalled();
    expect(createReportService.run).not.toHaveBeenCalled();
  });

  it('rejects unsupported destination types by name without touching any service', async () => {
    const {
      facade,
      dataDestinationService,
      createGoogleSheetDocumentService,
      createReportService,
    } = createFacade({ reports: [], triggers: [] });
    // Every current product type is supported; the guard protects against
    // future enum values reaching the tool before it learns about them.
    dataDestinationService.getByIdAndProjectId.mockResolvedValue({
      id: 'dest-1',
      type: 'SOME_FUTURE_TYPE',
    } as never);

    await expect(facade.addReport(addRequest)).rejects.toThrow(
      'add_report does not support SOME_FUTURE_TYPE destinations yet'
    );
    expect(createGoogleSheetDocumentService.run).not.toHaveBeenCalled();
    expect(createReportService.run).not.toHaveBeenCalled();
  });

  it('propagates a missing destination without creating anything', async () => {
    const {
      facade,
      dataDestinationService,
      createGoogleSheetDocumentService,
      createReportService,
    } = createFacade({ reports: [], triggers: [] });
    dataDestinationService.getByIdAndProjectId.mockRejectedValue(
      new NotFoundException('Data Destination with id dest-1 and projectId project-1 not found')
    );

    await expect(facade.addReport(addRequest)).rejects.toThrow(NotFoundException);
    expect(createGoogleSheetDocumentService.run).not.toHaveBeenCalled();
    expect(createReportService.run).not.toHaveBeenCalled();
  });
});

describe('McpReportsFacadeImpl.updateReport', () => {
  const updateRequest = {
    reportId: 'report-1',
    projectId: 'project-1',
    userId: 'user-1',
    roles: ['editor'],
  };

  const currentReport = {
    id: 'report-1',
    title: 'Old name',
    dataDestinationAccess: { id: 'dest-1', type: DataDestinationType.GOOGLE_SHEETS },
    destinationConfig: { type: 'google-sheets-config', spreadsheetId: 'ss-1', sheetId: 0 },
    columnConfig: ['channel', 'revenue'],
    filterConfig: [{ column: 'channel', operator: 'eq', value: 'ads' }],
    sortConfig: [{ column: 'revenue', direction: 'desc' }],
    limitConfig: 100,
    aggregationConfig: [{ column: 'revenue', function: 'SUM' }],
    dateTruncConfig: [{ column: 'date', unit: 'MONTH' }],
    uniqueCountConfig: undefined,
  } as unknown as ReportDto;

  const currentReportOutput = {
    destination_type: 'google_sheets',
    fields: ['channel', 'revenue'],
    unique_count_sources: [],
    filters: [{ field: 'channel', operator: 'eq', value: 'ads' }],
    slices: [],
    aggregations: [{ field: 'revenue', function: 'SUM' }],
    date_buckets: [{ field: 'date', unit: 'MONTH' }],
    sort: [{ field: 'revenue', direction: 'desc' }],
    limit: 100,
    spreadsheet_id: 'ss-1',
    sheet_url: 'https://docs.google.com/spreadsheets/d/ss-1/edit#gid=0',
  };

  function buildUpdateFacade() {
    const built = createFacade({ reports: [], triggers: [] });
    built.getReportService.run.mockResolvedValue(currentReport);
    built.updateReportService.run.mockResolvedValue(currentReport);
    return built;
  }

  it('leaves runAfterConnectorRun unset so an MCP update keeps the stored flag', async () => {
    const { facade, updateReportService } = buildUpdateFacade();

    await facade.updateReport({ ...updateRequest, name: 'New name' });

    const command = updateReportService.run.mock.calls[0][0];
    expect(command.runAfterConnectorRun).toBeUndefined();
  });

  it('renames the report while preserving every other setting', async () => {
    const { facade, getReportService, updateReportService } = buildUpdateFacade();

    const result = await facade.updateReport({ ...updateRequest, name: 'New name' });

    expect(getReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'report-1',
        projectId: 'project-1',
        userId: 'user-1',
        roles: ['editor'],
      })
    );
    expect(updateReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'report-1',
        // Authorization inputs must be forwarded verbatim — UpdateReportService
        // derives mutate-access decisions from them.
        projectId: 'project-1',
        userId: 'user-1',
        roles: ['editor'],
        title: 'New name',
        dataDestinationId: 'dest-1',
        destinationConfig: currentReport.destinationConfig,
        ownerIds: undefined,
        columnConfig: ['channel', 'revenue'],
        filterConfig: currentReport.filterConfig,
        sortConfig: currentReport.sortConfig,
        limitConfig: 100,
        aggregationConfig: currentReport.aggregationConfig,
        dateTruncConfig: currentReport.dateTruncConfig,
      })
    );
    expect(result).toEqual({
      report_id: 'report-1',
      status: 'updated',
      name: 'Old name',
      ...currentReportOutput,
      // A rename delivers nothing new, so no run is queued by default.
      run: { status: 'not_requested' },
    });
  });

  it('re-runs a push report by default when the export changed', async () => {
    const { facade, runReportService } = buildUpdateFacade();

    const result = await facade.updateReport({ ...updateRequest, fields: ['channel'] });

    expect(runReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({ reportId: 'report-1', runType: RunType.manual })
    );
    expect(result).toEqual(
      expect.objectContaining({
        status: 'updated',
        fields: ['channel', 'revenue'],
        run: { status: 'queued', run_id: 'run-1' },
      })
    );
  });

  it('keeps UI-only rules when filters are replaced, so adding a filter never broadens the data', async () => {
    const built = buildUpdateFacade();
    const having = { column: 'revenue', operator: 'gt', value: 100, function: 'SUM' } as const;
    const regexSlice = {
      column: 'name',
      operator: 'regex',
      value: '^a',
      placement: 'pre-join',
    } as const;
    const today = { column: 'date', operator: 'relative_date', value: { kind: 'today' } } as const;
    const stored = {
      ...currentReport,
      filterConfig: [
        { column: 'channel', operator: 'eq', value: 'ads', placement: 'post-join' },
        having,
        regexSlice,
        today,
      ],
    } as unknown as ReportDto;
    built.getReportService.run.mockResolvedValue(stored);
    built.updateReportService.run.mockResolvedValue(stored);

    // The core "add a filter" flow: the agent sends the expressible filters it
    // saw plus the new one. The HAVING rule and the calendar preset (post-join)
    // survive, and the untouched slice keeps its regex.
    await built.facade.updateReport({
      ...updateRequest,
      postJoinFilters: [
        { column: 'channel', operator: 'eq', value: 'ads', placement: 'post-join' },
        { column: 'country', operator: 'eq', value: 'UA', placement: 'post-join' },
      ],
    });

    expect(built.updateReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        filterConfig: [
          regexSlice,
          having,
          today,
          { column: 'channel', operator: 'eq', value: 'ads', placement: 'post-join' },
          { column: 'country', operator: 'eq', value: 'UA', placement: 'post-join' },
        ],
      })
    );

    // Clearing the expressible filters still keeps every UI-only rule.
    await built.facade.updateReport({ ...updateRequest, postJoinFilters: null });
    expect(built.updateReportService.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ filterConfig: [regexSlice, having, today] })
    );

    // Replacing slices keeps the UI-only slice and every post-join rule.
    await built.facade.updateReport({
      ...updateRequest,
      preJoinFilters: [{ column: 'source', operator: 'eq', value: 'ga4', placement: 'pre-join' }],
    });
    expect(built.updateReportService.run).toHaveBeenLastCalledWith(
      expect.objectContaining({
        filterConfig: [
          regexSlice,
          { column: 'source', operator: 'eq', value: 'ga4', placement: 'pre-join' },
          { column: 'channel', operator: 'eq', value: 'ads', placement: 'post-join' },
          having,
          today,
        ],
      })
    );
  });

  it('does not re-run when the re-sent controls equal the stored definition', async () => {
    const { facade, runReportService, updateReportService } = buildUpdateFacade();

    // Same fields and the same filter, echoed back exactly as stored.
    const result = await facade.updateReport({
      ...updateRequest,
      fields: ['channel', 'revenue'],
      postJoinFilters: [{ column: 'channel', operator: 'eq', value: 'ads' }],
    });

    expect(updateReportService.run).toHaveBeenCalledTimes(1);
    expect(runReportService.run).not.toHaveBeenCalled();
    expect(result.run).toEqual({ status: 'not_requested' });
  });

  it('honours an explicit runImmediately for a name-only or a data change', async () => {
    const { facade, runReportService } = buildUpdateFacade();

    await expect(
      facade.updateReport({ ...updateRequest, name: 'New name', runImmediately: true })
    ).resolves.toEqual(expect.objectContaining({ run: { status: 'queued', run_id: 'run-1' } }));
    await expect(
      facade.updateReport({ ...updateRequest, fields: ['channel'], runImmediately: false })
    ).resolves.toEqual(expect.objectContaining({ run: { status: 'not_requested' } }));
    expect(runReportService.run).toHaveBeenCalledTimes(1);
  });

  it('returns the update as partial success when the refresh run cannot be queued', async () => {
    const { facade, runReportService, updateReportService } = buildUpdateFacade();
    runReportService.run.mockResolvedValue(undefined as never);

    const result = await facade.updateReport({ ...updateRequest, fields: ['channel'] });

    expect(updateReportService.run).toHaveBeenCalled();
    expect(result.run).toEqual({
      status: 'failed_to_queue',
      error: 'Report is already running or pending',
    });
  });

  it('reports a pull-based report as not applicable and rejects runImmediately=true for it', async () => {
    const built = buildUpdateFacade();
    const lookerReport = {
      ...currentReport,
      dataDestinationAccess: { id: 'dest-ls', type: DataDestinationType.LOOKER_STUDIO },
      destinationConfig: { type: 'looker-studio-connector-config', cacheLifetime: 300 },
    } as unknown as ReportDto;
    built.getReportService.run.mockResolvedValue(lookerReport);
    built.updateReportService.run.mockResolvedValue(lookerReport);

    await expect(
      built.facade.updateReport({ ...updateRequest, fields: ['channel'] })
    ).resolves.toEqual(
      expect.objectContaining({
        destination_type: 'looker_studio',
        run: { status: 'not_applicable' },
      })
    );
    await expect(
      built.facade.updateReport({ ...updateRequest, fields: ['channel'], runImmediately: true })
    ).rejects.toThrow('run_immediately is not applicable to Data Studio reports');
    expect(built.runReportService.run).not.toHaveBeenCalled();
    // The guard must run BEFORE the write: only the first (valid) call reached the service.
    expect(built.updateReportService.run).toHaveBeenCalledTimes(1);
  });

  it('does not re-send an email-family report by default, only on explicit request', async () => {
    const built = buildUpdateFacade();
    const slackReport = {
      ...currentReport,
      dataDestinationAccess: { id: 'dest-slack', type: DataDestinationType.SLACK },
      destinationConfig: {
        type: 'email-config',
        subject: 'Digest',
        templateSource: { type: 'CUSTOM_MESSAGE', config: { messageTemplate: '{{table}}' } },
        reportCondition: 'ALWAYS',
      },
    } as unknown as ReportDto;
    built.getReportService.run.mockResolvedValue(slackReport);
    built.updateReportService.run.mockResolvedValue(slackReport);

    // A data change alone must not broadcast to the channel.
    await expect(
      built.facade.updateReport({ ...updateRequest, fields: ['channel'] })
    ).resolves.toEqual(
      expect.objectContaining({ destination_type: 'slack', run: { status: 'not_requested' } })
    );
    expect(built.runReportService.run).not.toHaveBeenCalled();

    await expect(
      built.facade.updateReport({ ...updateRequest, fields: ['channel'], runImmediately: true })
    ).resolves.toEqual(expect.objectContaining({ run: { status: 'queued', run_id: 'run-1' } }));
    expect(built.runReportService.run).toHaveBeenCalledTimes(1);
  });

  it('rejects a call with nothing to update before touching any service', async () => {
    const { facade, getReportService, updateReportService } = buildUpdateFacade();

    await expect(facade.updateReport(updateRequest)).rejects.toThrow(
      'Nothing to update: provide fields, filters, slices, aggregations, date_buckets, sort, limit, name, and/or message'
    );
    expect(getReportService.run).not.toHaveBeenCalled();
    expect(updateReportService.run).not.toHaveBeenCalled();
  });

  it('replaces the column selection while preserving the name and filters', async () => {
    const { facade, updateReportService } = buildUpdateFacade();

    await facade.updateReport({ ...updateRequest, fields: ['channel'] });

    expect(updateReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Old name',
        columnConfig: ['channel'],
        filterConfig: currentReport.filterConfig,
      })
    );
  });

  it('maps fields ["*"] to no column projection', async () => {
    const { facade, updateReportService } = buildUpdateFacade();

    await facade.updateReport({ ...updateRequest, fields: ['*'] });

    expect(updateReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({ columnConfig: null })
    );
  });

  describe('fields ["*"] on a report carrying a joined Unique Count (#6792)', () => {
    const reportWithJoinedUniqueCount = {
      ...currentReport,
      columnConfig: null,
      uniqueCountConfig: ['orders'],
      dataMart: {
        id: 'dm-1',
        schema: {
          fields: [
            { name: 'channel', type: 'STRING' },
            {
              name: 'customer',
              type: 'RECORD',
              fields: [{ name: 'id', type: 'STRING' }],
            },
            { name: 'internal_only', type: 'STRING', isHiddenForReporting: true },
            { name: 'gone', type: 'STRING', status: 'DISCONNECTED' },
          ],
        },
      },
    } as unknown as ReportDto;

    it('materializes the explicit column list from the data mart schema', async () => {
      const built = buildUpdateFacade();
      built.getReportService.run.mockResolvedValue(reportWithJoinedUniqueCount);

      await built.facade.updateReport({ ...updateRequest, fields: ['*'] });

      // Same walk the web picker materializes with: nested paths included, hidden and
      // disconnected fields pruned.
      expect(built.updateReportService.run).toHaveBeenCalledWith(
        expect.objectContaining({
          columnConfig: ['channel', 'customer', 'customer.id'],
          uniqueCountConfig: ['orders'],
        })
      );
    });

    it('keeps an explicit field list untouched', async () => {
      const built = buildUpdateFacade();
      built.getReportService.run.mockResolvedValue(reportWithJoinedUniqueCount);

      await built.facade.updateReport({ ...updateRequest, fields: ['channel'] });

      expect(built.updateReportService.run).toHaveBeenCalledWith(
        expect.objectContaining({ columnConfig: ['channel'] })
      );
    });

    // Decision 10: a calculated field enters a query only when it is selected BY NAME.
    // This expansion runs exactly when the report carries a joined Unique Count — i.e. exactly
    // when it is blended, where a selected metric is refused outright — so writing one in here
    // would turn an agent's "keep all fields" update into a report that 400s on every later run.
    it('excludes a calculated field from the materialized list', async () => {
      const built = buildUpdateFacade();
      built.getReportService.run.mockResolvedValue({
        ...reportWithJoinedUniqueCount,
        dataMart: {
          id: 'dm-1',
          schema: {
            fields: [
              { name: 'channel', type: 'STRING' },
              {
                name: 'ctr',
                type: 'FLOAT',
                calculated: {
                  formula: 'SUM({{ref field="clicks"}}) / NULLIF(SUM({{ref field="views"}}), 0)',
                  level: 'metric',
                },
              },
            ],
          },
        },
      } as unknown as ReportDto);

      await built.facade.updateReport({ ...updateRequest, fields: ['*'] });

      expect(built.updateReportService.run).toHaveBeenCalledWith(
        expect.objectContaining({ columnConfig: ['channel'] })
      );
    });

    // An empty expansion is an explicit "project nothing", which the validator accepts as a
    // metrics-only selection — so "all fields" saved as "no dimensions", silently.
    it.each([
      ['the schema is absent entirely', undefined],
      ['every field is pruned as hidden or disconnected', { fields: [] }],
    ])('refuses fields ["*"] it cannot expand — %s', async (_case, schema) => {
      const built = buildUpdateFacade();
      built.getReportService.run.mockResolvedValue({
        ...reportWithJoinedUniqueCount,
        dataMart: { id: 'dm-1', title: 'Orders DM', schema },
      } as unknown as ReportDto);

      await expect(built.facade.updateReport({ ...updateRequest, fields: ['*'] })).rejects.toThrow(
        /cannot be expanded.*Orders DM/s
      );
      expect(built.updateReportService.run).not.toHaveBeenCalled();
    });

    it('leaves fields ["*"] as no projection when only the MAIN mart Unique Count is on', async () => {
      const built = buildUpdateFacade();
      built.getReportService.run.mockResolvedValue({
        ...reportWithJoinedUniqueCount,
        uniqueCountConfig: true,
      } as unknown as ReportDto);

      await built.facade.updateReport({ ...updateRequest, fields: ['*'] });

      expect(built.updateReportService.run).toHaveBeenCalledWith(
        expect.objectContaining({ columnConfig: null })
      );
    });
  });

  it('replaces the row filters while preserving the name and columns', async () => {
    const { facade, updateReportService } = buildUpdateFacade();

    const postJoinFilters: FilterConfig = [
      { column: 'purchases', operator: 'eq', value: 0, placement: 'post-join' },
    ];
    await facade.updateReport({ ...updateRequest, postJoinFilters });

    expect(updateReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Old name',
        columnConfig: ['channel', 'revenue'],
        filterConfig: postJoinFilters,
      })
    );
  });

  it('replaces only the touched filter kind, preserving the stored rules of the other', async () => {
    const { facade, getReportService, updateReportService } = buildUpdateFacade();
    const storedSlice = { column: 'source', operator: 'eq', value: 'ga4', placement: 'pre-join' };
    const storedFilter = {
      column: 'channel',
      operator: 'eq',
      value: 'ads',
      placement: 'post-join',
    };
    getReportService.run.mockResolvedValue({
      ...currentReport,
      filterConfig: [storedSlice, storedFilter],
    } as unknown as ReportDto);

    // Row filters only → the stored slice survives untouched.
    const postJoinFilters: FilterConfig = [
      { column: 'purchases', operator: 'gt', value: 10, placement: 'post-join' },
    ];
    await facade.updateReport({ ...updateRequest, postJoinFilters });
    expect(updateReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({ filterConfig: [storedSlice, ...(postJoinFilters ?? [])] })
    );

    // Slices only → the stored row filter survives untouched.
    const preJoinFilters: FilterConfig = [
      { column: 'source', operator: 'eq', value: 'meta', placement: 'pre-join' },
    ];
    await facade.updateReport({ ...updateRequest, preJoinFilters });
    expect(updateReportService.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ filterConfig: [...(preJoinFilters ?? []), storedFilter] })
    );

    // Clearing one kind with null leaves the other kind in place.
    await facade.updateReport({ ...updateRequest, postJoinFilters: null });
    expect(updateReportService.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ filterConfig: [storedSlice] })
    );
  });

  it('clears the row filters with null, treating placement-less stored rules as post-join', async () => {
    // currentReport's stored rule carries no placement (UI-created) — it must be
    // treated as post-join and thus removed by a post-join clear.
    const { facade, updateReportService } = buildUpdateFacade();

    await facade.updateReport({ ...updateRequest, postJoinFilters: null });

    expect(updateReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({ filterConfig: null })
    );
  });

  it('replaces aggregations, date buckets, sort, and limit while preserving untouched controls', async () => {
    const { facade, updateReportService } = buildUpdateFacade();

    const aggregationConfig: AggregationConfig = [{ column: 'revenue', function: 'SUM' }];
    const dateTruncConfig: DateTruncConfig = [{ column: 'date', unit: 'MONTH' }];
    await facade.updateReport({ ...updateRequest, aggregationConfig, dateTruncConfig });

    expect(updateReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        aggregationConfig,
        dateTruncConfig,
        // Untouched controls keep their current values.
        filterConfig: currentReport.filterConfig,
        sortConfig: currentReport.sortConfig,
        limitConfig: 100,
      })
    );

    await facade.updateReport({
      ...updateRequest,
      sortConfig: null,
      limitConfig: null,
    });
    expect(updateReportService.run).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sortConfig: null,
        limitConfig: null,
        aggregationConfig: currentReport.aggregationConfig,
      })
    );
  });

  it('applies name and fields together', async () => {
    const { facade, updateReportService } = buildUpdateFacade();

    await facade.updateReport({ ...updateRequest, name: 'New name', fields: ['channel'] });

    expect(updateReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'New name', columnConfig: ['channel'] })
    );
  });

  it('does not update when loading the current report fails', async () => {
    const { facade, getReportService, updateReportService } = buildUpdateFacade();
    getReportService.run.mockRejectedValue(new Error('Report with ID report-1 not found'));

    await expect(facade.updateReport({ ...updateRequest, name: 'New name' })).rejects.toThrow(
      'not found'
    );
    expect(updateReportService.run).not.toHaveBeenCalled();
  });

  it('rejects a rename of a Looker Studio report, which carries no name', async () => {
    const { facade, getReportService, updateReportService } = buildUpdateFacade();
    getReportService.run.mockResolvedValue({
      ...currentReport,
      title: '',
      dataDestinationAccess: { id: 'dest-3', type: DataDestinationType.LOOKER_STUDIO },
      destinationConfig: { type: 'looker-studio-config', cacheLifetime: 300 },
    } as unknown as ReportDto);

    await expect(facade.updateReport({ ...updateRequest, name: 'New name' })).rejects.toThrow(
      'not applicable to Looker Studio'
    );
    expect(updateReportService.run).not.toHaveBeenCalled();
  });

  it('still updates the column selection of a Looker Studio report', async () => {
    const { facade, getReportService, updateReportService } = buildUpdateFacade();
    getReportService.run.mockResolvedValue({
      ...currentReport,
      title: '',
      dataDestinationAccess: { id: 'dest-3', type: DataDestinationType.LOOKER_STUDIO },
      destinationConfig: { type: 'looker-studio-config', cacheLifetime: 300 },
    } as unknown as ReportDto);

    await facade.updateReport({ ...updateRequest, fields: ['channel'] });

    expect(updateReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({ title: '', columnConfig: ['channel'] })
    );
  });

  const currentEmailReport = {
    ...currentReport,
    dataDestinationAccess: { id: 'dest-2', type: DataDestinationType.SLACK },
    destinationConfig: {
      type: 'email-config',
      subject: 'Old subject',
      templateSource: {
        type: 'CUSTOM_MESSAGE',
        config: { messageTemplate: 'Old body {{table}}' },
      },
      reportCondition: 'RESULT_IS_NOT_EMPTY',
    },
  } as unknown as ReportDto;

  function buildEmailUpdateFacade() {
    const built = buildUpdateFacade();
    built.getReportService.run.mockResolvedValue(currentEmailReport);
    return built;
  }

  it('updates the message subject and body while preserving the send condition', async () => {
    const { facade, updateReportService } = buildEmailUpdateFacade();

    await facade.updateReport({
      ...updateRequest,
      message: { subject: 'New subject', body: 'New body' },
    });

    expect(updateReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Old name',
        dataDestinationId: 'dest-2',
        destinationConfig: {
          type: 'email-config',
          subject: 'New subject',
          templateSource: {
            type: 'CUSTOM_MESSAGE',
            config: { messageTemplate: 'New body' },
          },
          reportCondition: 'RESULT_IS_NOT_EMPTY',
        },
      })
    );
  });

  it('changes only the subject, keeping the current template source untouched', async () => {
    const { facade, getReportService, updateReportService } = buildEmailUpdateFacade();
    getReportService.run.mockResolvedValue({
      ...currentEmailReport,
      destinationConfig: {
        type: 'email-config',
        subject: 'Old subject',
        templateSource: {
          type: 'INSIGHT_TEMPLATE',
          config: { insightTemplateId: 'tpl-1' },
        },
        reportCondition: 'ALWAYS',
      },
    } as unknown as ReportDto);

    await facade.updateReport({ ...updateRequest, message: { subject: 'New subject' } });

    expect(updateReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationConfig: {
          type: 'email-config',
          subject: 'New subject',
          templateSource: {
            type: 'INSIGHT_TEMPLATE',
            config: { insightTemplateId: 'tpl-1' },
          },
          reportCondition: 'ALWAYS',
        },
      })
    );
  });

  it('changes only the body, keeping the current subject and switching to a custom message', async () => {
    const { facade, updateReportService } = buildEmailUpdateFacade();

    await facade.updateReport({ ...updateRequest, message: { body: 'Only new body' } });

    expect(updateReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationConfig: expect.objectContaining({
          subject: 'Old subject',
          templateSource: {
            type: 'CUSTOM_MESSAGE',
            config: { messageTemplate: 'Only new body' },
          },
        }),
      })
    );
  });

  it('rejects message changes for reports whose destination has no message', async () => {
    const { facade, getReportService, updateReportService } = buildUpdateFacade();
    getReportService.run.mockResolvedValue({
      ...currentReport,
      dataDestinationAccess: { id: 'dest-1', type: DataDestinationType.GOOGLE_SHEETS },
    } as unknown as ReportDto);

    await expect(
      facade.updateReport({ ...updateRequest, message: { subject: 'New subject' } })
    ).rejects.toThrow("this report's destination is Google Sheets");
    expect(updateReportService.run).not.toHaveBeenCalled();
  });

  it('rejects a message group with nothing meaningful inside', async () => {
    const { facade, updateReportService } = buildEmailUpdateFacade();

    await expect(
      facade.updateReport({ ...updateRequest, message: { subject: '   ' } })
    ).rejects.toThrow('Provide at least one of message.subject or message.body');
    expect(updateReportService.run).not.toHaveBeenCalled();
  });
});

describe('McpReportsFacadeImpl.deleteReport', () => {
  const deleteRequest = {
    reportId: 'report-1',
    projectId: 'project-1',
    userId: 'user-1',
    roles: ['editor'],
  };

  it('deletes the report and synthesizes the confirmation shape', async () => {
    const { facade, deleteReportService } = createFacade();
    deleteReportService.run.mockResolvedValue(undefined);

    const result = await facade.deleteReport(deleteRequest);

    expect(deleteReportService.run).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'report-1',
        projectId: 'project-1',
        userId: 'user-1',
        roles: ['editor'],
      })
    );
    expect(result).toEqual({ report_id: 'report-1', status: 'deleted' });
  });

  it('propagates a not-found error instead of reporting success', async () => {
    const { facade, deleteReportService } = createFacade();
    deleteReportService.run.mockRejectedValue(new Error('Report with ID report-1 not found'));

    await expect(facade.deleteReport(deleteRequest)).rejects.toThrow('not found');
  });
});

describe('McpReportsFacadeImpl.runReport', () => {
  const runRequest = {
    projectId: 'project-1',
    userId: 'user-1',
    roles: ['viewer'],
    reportId: 'report-1',
  };

  it('enqueues a manual run and returns only the report and run ids', async () => {
    const { facade, getReportService, runReportService, dataMartRunService, reportAccessService } =
      createFacade();

    await expect(facade.runReport(runRequest)).resolves.toEqual({
      reportId: 'report-1',
      runId: 'run-1',
    });

    expect(reportAccessService.checkOperateAccess).toHaveBeenCalledWith(
      'user-1',
      ['viewer'],
      'report-1',
      'project-1'
    );
    expect(getReportService.run).toHaveBeenCalledWith(
      new GetReportCommand('report-1', 'project-1', 'user-1', ['viewer'])
    );
    expect(runReportService.run).toHaveBeenCalledWith({
      reportId: 'report-1',
      userId: 'user-1',
      roles: ['viewer'],
      projectId: 'project-1',
      runType: RunType.manual,
    });
    expect(dataMartRunService.findById).not.toHaveBeenCalled();
  });

  it('rejects pull-based reports in the MCP facade before enqueuing a run', async () => {
    const { facade, getReportService, runReportService } = createFacade();
    getReportService.run.mockResolvedValue(
      buildReport({
        id: 'report-1',
        destinationType: DataDestinationType.LOOKER_STUDIO,
      })
    );

    await expect(facade.runReport(runRequest)).rejects.toThrow(
      'Reports with a Data Studio destination are pull-based and cannot be run through run_report'
    );
    expect(runReportService.run).not.toHaveBeenCalled();
  });

  it('rejects unsupported destination types without calling them pull-based', async () => {
    const { facade, getReportService, runReportService } = createFacade();
    getReportService.run.mockResolvedValue(
      buildReport({
        id: 'report-1',
        destinationType: 'FUTURE_PUSH_DESTINATION' as DataDestinationType,
      })
    );

    await expect(facade.runReport(runRequest)).rejects.toThrow(
      'Reports with a FUTURE_PUSH_DESTINATION destination are not supported by run_report'
    );
    await expect(facade.runReport(runRequest)).rejects.not.toThrow('pull-based');
    expect(runReportService.run).not.toHaveBeenCalled();
  });

  it('rejects when the report is already running or pending', async () => {
    const { facade, runReportService } = createFacade();
    runReportService.run.mockResolvedValue(null);

    await expect(facade.runReport(runRequest)).rejects.toThrow(
      'Report is already running or pending'
    );
  });
});

describe('McpReportsFacadeImpl.getReportRunStatus', () => {
  const statusRequest = {
    projectId: 'project-1',
    userId: 'user-1',
    roles: ['viewer'],
    reportId: 'report-1',
    runId: 'run-1',
  };

  it('checks operate access before returning status', async () => {
    const { facade, reportAccessService, dataMartService, accessDecisionService } = createFacade();

    await expect(facade.getReportRunStatus(statusRequest)).resolves.toMatchObject({
      reportId: 'report-1',
      runId: 'run-1',
      status: 'success',
    });

    expect(reportAccessService.checkOperateAccess).toHaveBeenCalledWith(
      'user-1',
      ['viewer'],
      'report-1',
      'project-1'
    );
    expect(dataMartService.getByIdAndProjectId).not.toHaveBeenCalled();
    expect(accessDecisionService.canAccess).not.toHaveBeenCalled();
  });

  it('rejects when the caller cannot operate the report, without looking up the run', async () => {
    const { facade, reportAccessService, dataMartRunService } = createFacade();
    reportAccessService.checkOperateAccess.mockRejectedValue(
      new ForbiddenException(
        'You do not have access to the destination configured for this report.'
      )
    );

    await expect(facade.getReportRunStatus(statusRequest)).rejects.toThrow(ForbiddenException);
    expect(dataMartRunService.findById).not.toHaveBeenCalled();

    expect(reportAccessService.checkOperateAccess).toHaveBeenCalledWith(
      'user-1',
      ['viewer'],
      'report-1',
      'project-1'
    );
  });

  it('normalizes foreign-project report access through ReportAccessService', async () => {
    const { facade, reportAccessService, dataMartService } = createFacade();
    reportAccessService.checkOperateAccess.mockRejectedValue(
      new ForbiddenException('Report not found.')
    );

    await expect(facade.getReportRunStatus(statusRequest)).rejects.toThrow('Report not found');

    expect(dataMartService.getByIdAndProjectId).not.toHaveBeenCalled();
  });

  it('reports success with the actual start time', async () => {
    const { facade } = createFacade();

    await expect(facade.getReportRunStatus(statusRequest)).resolves.toEqual({
      reportId: 'report-1',
      runId: 'run-1',
      status: 'success',
      queuedAt: '2026-07-01T09:59:00.000Z',
      startedAt: '2026-07-01T10:00:00.000Z',
      rawStatus: DataMartRunStatus.SUCCESS,
      error: null,
    });
  });

  it('reports a not-yet-started or in-progress run as running with null started_at', async () => {
    const { facade, dataMartRunService } = createFacade();
    dataMartRunService.findById.mockResolvedValue(
      buildRun({ status: DataMartRunStatus.PENDING, startedAt: null })
    );

    await expect(facade.getReportRunStatus(statusRequest)).resolves.toEqual({
      reportId: 'report-1',
      runId: 'run-1',
      status: 'running',
      queuedAt: '2026-07-01T09:59:00.000Z',
      startedAt: null,
      rawStatus: DataMartRunStatus.PENDING,
      error: null,
    });
  });

  it.each<[DataMartRunStatus, string[] | null, string, string | null]>([
    [
      DataMartRunStatus.FAILED,
      [
        JSON.stringify({
          type: 'error',
          at: '2026-07-02T10:00:01.000Z',
          error: 'storage read failed',
        }),
      ],
      'failed',
      'storage read failed',
    ],
    [
      DataMartRunStatus.FAILED,
      [JSON.stringify({ message: 'worker failed' })],
      'failed',
      'worker failed',
    ],
    [
      DataMartRunStatus.FAILED,
      [JSON.stringify({ msg: 'delivery failed' })],
      'failed',
      'delivery failed',
    ],
    [DataMartRunStatus.FAILED, ['Trigger handling failed'], 'failed', 'Trigger handling failed'],
    [DataMartRunStatus.FAILED, null, 'failed', 'Report run failed; no detailed error was recorded'],
    [DataMartRunStatus.CANCELLED, null, 'cancelled', null],
    [DataMartRunStatus.INTERRUPTED, null, 'interrupted', null],
    [DataMartRunStatus.RESTRICTED, null, 'restricted', null],
  ])(
    'reports %s runs with the matching MCP terminal status',
    async (status, errors, expectedStatus, expectedError) => {
      const { facade, dataMartRunService } = createFacade();
      dataMartRunService.findById.mockResolvedValue(buildRun({ status, errors }));

      await expect(facade.getReportRunStatus(statusRequest)).resolves.toMatchObject({
        status: expectedStatus,
        rawStatus: status,
        error: expectedError,
      });
    }
  );

  it('keeps backend error details for failed runs only', async () => {
    const { facade, dataMartRunService } = createFacade();
    dataMartRunService.findById.mockResolvedValue(
      buildRun({ status: DataMartRunStatus.FAILED, errors: ['Trigger handling failed'] })
    );

    await expect(facade.getReportRunStatus(statusRequest)).resolves.toMatchObject({
      status: 'failed',
      rawStatus: DataMartRunStatus.FAILED,
      error: 'Trigger handling failed',
    });
  });

  it('rejects when the run does not exist', async () => {
    const { facade, dataMartRunService } = createFacade();
    dataMartRunService.findById.mockResolvedValue(null);

    await expect(facade.getReportRunStatus(statusRequest)).rejects.toThrow(NotFoundException);
  });

  it('rejects when the run belongs to a different report, without leaking its status', async () => {
    const { facade, dataMartRunService, reportAccessService } = createFacade();
    dataMartRunService.findById.mockResolvedValue(
      buildRun({ reportId: 'someone-elses-report', status: DataMartRunStatus.SUCCESS })
    );

    await expect(facade.getReportRunStatus(statusRequest)).rejects.toThrow(NotFoundException);
    expect(dataMartRunService.findById).toHaveBeenCalledWith('run-1');
    expect(reportAccessService.checkOperateAccess).toHaveBeenCalledWith(
      'user-1',
      ['viewer'],
      'report-1',
      'project-1'
    );
  });

  it('rejects a non-report run (e.g. connector run) whose reportId is null', async () => {
    const { facade, dataMartRunService } = createFacade();
    dataMartRunService.findById.mockResolvedValue(
      buildRun({ reportId: null, status: DataMartRunStatus.SUCCESS })
    );

    await expect(facade.getReportRunStatus(statusRequest)).rejects.toThrow(NotFoundException);
  });

  it('rejects report runs that could not have been returned by run_report', async () => {
    const { facade, dataMartRunService, reportAccessService } = createFacade();
    dataMartRunService.findById.mockResolvedValue(
      buildRun({ type: DataMartRunType.LOOKER_STUDIO, status: DataMartRunStatus.SUCCESS })
    );

    await expect(facade.getReportRunStatus(statusRequest)).rejects.toThrow(NotFoundException);
    expect(reportAccessService.checkOperateAccess).toHaveBeenCalledWith(
      'user-1',
      ['viewer'],
      'report-1',
      'project-1'
    );
  });
});

describe('McpReportsFacadeImpl.getReportOutputSchema', () => {
  it('delegates to the output-schema service with the caller identity', async () => {
    const { facade, getReportOutputSchemaService } = createFacade();

    await facade.getReportOutputSchema({
      projectId: 'project-1',
      userId: 'user-1',
      roles: ['viewer'],
      reportId: 'report-1',
    });

    expect(getReportOutputSchemaService.run).toHaveBeenCalledWith(
      new GetReportOutputSchemaCommand('report-1', 'user-1', 'project-1', ['viewer'])
    );
  });

  // An MCP result is serialized to JSON, where an absent key reads as "unknown" rather than
  // "this column has no alias". Every optional header field is published as an explicit null.
  it('publishes a header with no alias, description or type as explicit nulls', async () => {
    const { facade, getReportOutputSchemaService } = createFacade();
    getReportOutputSchemaService.run.mockResolvedValue([
      new ReportDataHeader('date', 'Date', 'Reporting day', BigQueryFieldType.DATE),
      new ReportDataHeader('clicks'),
    ]);

    await expect(
      facade.getReportOutputSchema({
        projectId: 'project-1',
        userId: 'user-1',
        roles: ['viewer'],
        reportId: 'report-1',
      })
    ).resolves.toEqual({
      reportId: 'report-1',
      columns: [
        {
          name: 'date',
          title: 'Date',
          description: 'Reporting day',
          type: BigQueryFieldType.DATE,
          aggregateFunction: null,
          calculatedFieldLevel: null,
          rollupAggregations: null,
        },
        {
          name: 'clicks',
          title: null,
          description: null,
          type: null,
          aggregateFunction: null,
          calculatedFieldLevel: null,
          rollupAggregations: null,
        },
      ],
    });
  });

  it('carries the rollup functions of a calculated metric from the header', async () => {
    const { facade, getReportOutputSchemaService } = createFacade();
    getReportOutputSchemaService.run.mockResolvedValue([
      new ReportDataHeader(
        'revenue',
        undefined,
        undefined,
        BigQueryFieldType.FLOAT,
        undefined,
        'metric',
        ['SUM']
      ),
      new ReportDataHeader(
        'ctr',
        undefined,
        undefined,
        BigQueryFieldType.FLOAT,
        undefined,
        'metric',
        []
      ),
    ]);

    const result = await facade.getReportOutputSchema({
      projectId: 'project-1',
      userId: 'user-1',
      roles: ['viewer'],
      reportId: 'report-1',
    });

    expect(result.columns[0].rollupAggregations).toEqual(['SUM']);
    // `[]` says no function combines the values; `null` says the column is not a metric.
    expect(result.columns[1].rollupAggregations).toEqual([]);
  });

  it('lets the service refuse a caller who cannot see the source data mart', async () => {
    const { facade, getReportOutputSchemaService } = createFacade();
    getReportOutputSchemaService.run.mockRejectedValue(new ForbiddenException('nope'));

    await expect(
      facade.getReportOutputSchema({
        projectId: 'project-1',
        userId: 'user-1',
        roles: ['viewer'],
        reportId: 'report-1',
      })
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

// query_data_mart asks this after each answer, so it counts the reports instead of loading them.
describe('McpReportsFacadeImpl.hasDataMartReports', () => {
  it('counts the reports of a Data Mart that the user can see', async () => {
    const { facade, reportService, listReportsByDataMartService } = createFacade();
    reportService.countByDataMartIdAndProjectId.mockResolvedValue(2);

    await expect(facade.hasDataMartReports(request)).resolves.toBe(true);
    expect(reportService.countByDataMartIdAndProjectId).toHaveBeenCalledWith('dm-1', 'project-1');
    expect(listReportsByDataMartService.run).not.toHaveBeenCalled();
  });

  it('is false for a Data Mart without reports', async () => {
    const { facade } = createFacade();

    await expect(facade.hasDataMartReports(request)).resolves.toBe(false);
  });

  it('does not count the reports of a Data Mart that the user cannot see', async () => {
    const { facade, reportService, accessDecisionService } = createFacade();
    accessDecisionService.canAccess.mockResolvedValue(false);

    await expect(facade.hasDataMartReports(request)).resolves.toBe(false);
    expect(accessDecisionService.canAccess).toHaveBeenCalledWith(
      'user-1',
      ['viewer'],
      'DATA_MART',
      'dm-1',
      'SEE',
      'project-1'
    );
    expect(reportService.countByDataMartIdAndProjectId).not.toHaveBeenCalled();
  });
});
