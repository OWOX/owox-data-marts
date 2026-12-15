import { Test, TestingModule } from '@nestjs/testing';
import { ClsService } from 'nestjs-cls';
import { AUTH_CONTEXT } from '../../idp/guards/idp.guard';
import { DataMartMapper } from './data-mart.mapper';
import { DataStorageMapper } from './data-storage.mapper';
import { ConnectorSecretService } from '../services/connector/connector-secret.service';
import { DataMartRun as DataMartRunEntity } from '../entities/data-mart-run.entity';
import { UserProjectionsListDto } from '../../idp/dto/domain/user-projections-list.dto';
import { DataMartRunType } from '../enums/data-mart-run-type.enum';
import { DataMart } from '../entities/data-mart.entity';
import { DataMartStatus } from '../enums/data-mart-status.enum';
import { DataStorageType } from '../data-storage-types/enums/data-storage-type.enum';
import { DataQualitySummaryState } from '../enums/data-quality-summary-state.enum';
import { DataMartIcon } from '../enums/data-mart-icon.enum';
import { DataMartDefinitionType } from '../enums/data-mart-definition-type.enum';
import { SourceCredentialBindingService } from '../connector-types/source-credential-binding.service';
import type { EffectiveCalculatedConfig } from '../calculated-fields/calculated-field.utils';

const SAFE_DATA_QUALITY_RUN_ERROR = 'Data Quality run failed during execution';

describe('DataMartMapper', () => {
  let mapper: DataMartMapper;
  let connectorSecretService: { mask: jest.Mock };
  let sourceCredentials: {
    boundCredentialIds: jest.Mock;
    boundConfigs: jest.Mock;
    summarizeForDataMart: jest.Mock;
  };
  let authContext: { authFlow?: string } | undefined;

  beforeEach(async () => {
    authContext = undefined;
    connectorSecretService = { mask: jest.fn() };
    sourceCredentials = {
      boundCredentialIds: jest.fn().mockResolvedValue(new Map()),
      boundConfigs: jest.fn().mockResolvedValue([]),
      summarizeForDataMart: jest.fn().mockResolvedValue(new Map()),
    };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DataMartMapper,
        {
          provide: DataStorageMapper,
          useValue: {
            toDomainDto: jest.fn().mockReturnValue({}),
            toApiResponse: jest.fn().mockResolvedValue({}),
            findManagedByStorageIds: jest.fn().mockResolvedValue(new Map()),
          },
        },
        {
          provide: ConnectorSecretService,
          useValue: connectorSecretService,
        },
        { provide: SourceCredentialBindingService, useValue: sourceCredentials },
        {
          provide: ClsService,
          useValue: {
            isActive: () => true,
            get: (key: string) => (key === AUTH_CONTEXT ? authContext : undefined),
          },
        },
      ],
    }).compile();

    mapper = module.get<DataMartMapper>(DataMartMapper);
  });

  describe('toResponseList', () => {
    it('looks the OWOX Storage records up once for the distinct storages and passes each down', async () => {
      const storageMapper = (mapper as never as { dataStorageMapper: Record<string, jest.Mock> })
        .dataStorageMapper;
      const managed = { storageId: 's1' };
      storageMapper.findManagedByStorageIds.mockResolvedValue(new Map([['s1', managed]]));
      const dto = (id: string, storageId: string) =>
        ({ id, projectId: 'p', storage: { id: storageId }, definitionType: undefined }) as never;

      await mapper.toResponseList([dto('m1', 's1'), dto('m2', 's2'), dto('m3', 's1')]);

      expect(storageMapper.findManagedByStorageIds).toHaveBeenCalledTimes(1);
      expect(storageMapper.findManagedByStorageIds).toHaveBeenCalledWith(['s1', 's2']);
      expect(storageMapper.toApiResponse.mock.calls.map(c => c[1])).toEqual([
        managed,
        null,
        managed,
      ]);
    });
  });

  describe('a connector Data Mart response', () => {
    const definition = {
      connector: {
        source: { name: 'GitHub', configuration: [{ _id: 'cfg-1' }], node: 'stars', fields: [] },
        storage: { fullyQualifiedName: 'dataset.table' },
      },
    };
    const dto = {
      id: 'data-mart-1',
      projectId: 'project-1',
      storage: {},
      definitionType: DataMartDefinitionType.CONNECTOR,
      definition,
      contexts: [],
    } as never;
    const summary = {
      access: 'visible',
      id: 'cred-1',
      title: 'GitHub token',
      definitionId: 'github',
      providerName: 'GitHub',
      identity: null,
      state: 'ready',
    };

    it('returns each configuration _credential_id from its binding, as masks are put back', async () => {
      const bound = new Map([['cfg-1', 'cred-1']]);
      const masked = { masked: true };
      sourceCredentials.boundCredentialIds.mockResolvedValue(bound);
      connectorSecretService.mask.mockResolvedValue(masked);

      const response = await mapper.toResponse(dto);

      expect(sourceCredentials.boundCredentialIds).toHaveBeenCalledWith('project-1', 'data-mart-1');
      expect(connectorSecretService.mask).toHaveBeenCalledWith(
        'project-1',
        definition,
        undefined,
        bound
      );
      expect(response.definition).toBe(masked);
      expect(response).not.toHaveProperty('sourceCredentials');
    });

    it('sourceCredentials summarizes each bound configuration for the member', async () => {
      sourceCredentials.summarizeForDataMart.mockResolvedValue(new Map([['cfg-1', summary]]));

      const response = await mapper.toResponse(dto, {
        projectId: 'project-1',
        userId: 'member-1',
        roles: ['editor'],
      });

      expect(sourceCredentials.summarizeForDataMart).toHaveBeenCalledWith({
        projectId: 'project-1',
        userId: 'member-1',
        roles: ['editor'],
        dataMartId: 'data-mart-1',
      });
      expect(response.sourceCredentials).toEqual([{ configId: 'cfg-1', summary }]);
    });

    it('toUpdateSchemaResponse carries the member Credential summaries', async () => {
      sourceCredentials.summarizeForDataMart.mockResolvedValue(new Map([['cfg-1', summary]]));

      const response = await mapper.toUpdateSchemaResponse(
        { ...(dto as object), warnings: [] } as never,
        { projectId: 'project-1', userId: 'member-1', roles: ['editor'] }
      );

      expect(response.sourceCredentials).toEqual([{ configId: 'cfg-1', summary }]);
    });

    it('hides which Credential a configuration uses from a plugin request', async () => {
      authContext = { authFlow: 'plugin' };
      sourceCredentials.summarizeForDataMart.mockResolvedValue(
        new Map([
          ['cfg-1', summary],
          ['cfg-2', { access: 'pending', state: 'ready' }],
        ])
      );

      const response = await mapper.toResponse(dto, {
        projectId: 'project-1',
        userId: 'member-1',
        roles: ['editor'],
      });

      expect(response.sourceCredentials).toEqual([
        { configId: 'cfg-1', summary: { access: 'restricted', state: 'ready' } },
        { configId: 'cfg-2', summary: { access: 'pending', state: 'ready' } },
      ]);
    });

    it('a list reads the bindings of all its Data Marts once', async () => {
      const other = { ...(dto as object), id: 'data-mart-2' } as never;
      sourceCredentials.boundConfigs.mockResolvedValue([
        { consumerId: 'data-mart-1', requirementKey: 'cfg-1', credential: { id: 'cred-1' } },
        { consumerId: 'data-mart-2', requirementKey: 'cfg-1', credential: null },
      ]);

      await mapper.toResponseList([dto, other]);

      expect(sourceCredentials.boundConfigs).toHaveBeenCalledTimes(1);
      expect(sourceCredentials.boundConfigs).toHaveBeenCalledWith('project-1', [
        'data-mart-1',
        'data-mart-2',
      ]);
      expect(sourceCredentials.boundCredentialIds).not.toHaveBeenCalled();
      expect(connectorSecretService.mask.mock.calls.map(c => [...c[3]])).toEqual([
        [['cfg-1', 'cred-1']],
        [['cfg-1', null]],
      ]);
      expect(connectorSecretService.mask.mock.calls[0][2]).toBe(
        connectorSecretService.mask.mock.calls[1][2]
      );
    });
  });

  describe('Data Mart list items', () => {
    it('keeps Data Quality state out of the generic list item response', () => {
      const response = mapper.toListItemResponse({
        id: 'data-mart-1',
        qualitySummary: { state: DataQualitySummaryState.PASSED },
      } as never);

      expect(response).not.toHaveProperty('qualitySummary');
    });

    it('preserves a persisted null definition type for a draft', () => {
      const definitionState = {
        definitionType: null,
      } satisfies Pick<DataMart, 'definitionType'>;
      const entity = {
        id: 'data-mart-1',
        title: 'New draft',
        status: DataMartStatus.DRAFT,
        storage: {
          type: DataStorageType.GOOGLE_BIGQUERY,
          title: 'Warehouse',
        },
        createdAt: new Date('2026-07-23T12:00:00.000Z'),
        modifiedAt: new Date('2026-07-23T12:00:00.000Z'),
        description: undefined,
        availableForReporting: true,
        availableForMaintenance: false,
        contexts: [],
        ...definitionState,
      } as unknown as DataMart;

      const response = mapper.toListItemResponse(
        mapper.toListItemDto(entity, { triggersCount: 0, reportsCount: 0, relationshipsCount: 0 })
      );

      expect(response.definitionType).toBeNull();
    });

    it('normalizes a persisted null definition type outside the list contract', () => {
      const definitionState = {
        definitionType: null,
      } satisfies Pick<DataMart, 'definitionType'>;
      const entity = {
        id: 'data-mart-1',
        title: 'New draft',
        status: DataMartStatus.DRAFT,
        storage: {
          type: DataStorageType.GOOGLE_BIGQUERY,
          title: 'Warehouse',
        },
        createdAt: new Date('2026-07-23T12:00:00.000Z'),
        modifiedAt: new Date('2026-07-23T12:00:00.000Z'),
        description: undefined,
        availableForReporting: true,
        availableForMaintenance: false,
        contexts: [],
        ...definitionState,
      } as unknown as DataMart;

      expect(mapper.toDomainDto(entity).definitionType).toBeUndefined();
    });

    it('carries the picked icon to the list item and defaults it to null', () => {
      const entity = {
        id: 'data-mart-1',
        title: 'Purchases',
        status: DataMartStatus.PUBLISHED,
        storage: { type: DataStorageType.GOOGLE_BIGQUERY, title: 'Warehouse' },
        createdAt: new Date('2026-07-23T12:00:00.000Z'),
        modifiedAt: new Date('2026-07-23T12:00:00.000Z'),
        contexts: [],
        icon: DataMartIcon.PURCHASES,
      } as unknown as DataMart;
      const toResponse = (e: DataMart) =>
        mapper.toListItemResponse(
          mapper.toListItemDto(e, { triggersCount: 0, reportsCount: 0, relationshipsCount: 0 })
        );

      expect(toResponse(entity).icon).toBe(DataMartIcon.PURCHASES);
      expect(mapper.toDomainDto(entity).icon).toBe(DataMartIcon.PURCHASES);
      expect(toResponse({ ...entity, icon: undefined } as DataMart).icon).toBeNull();
    });

    it('carries the relationships count to the list item', () => {
      const entity = {
        id: 'data-mart-1',
        title: 'Purchases',
        status: DataMartStatus.PUBLISHED,
        storage: { type: DataStorageType.GOOGLE_BIGQUERY, title: 'Warehouse' },
        createdAt: new Date('2026-07-23T12:00:00.000Z'),
        modifiedAt: new Date('2026-07-23T12:00:00.000Z'),
        contexts: [],
      } as unknown as DataMart;

      expect(
        mapper.toListItemResponse(
          mapper.toListItemDto(entity, { triggersCount: 0, reportsCount: 0, relationshipsCount: 3 })
        ).relationshipsCount
      ).toBe(3);
    });
  });

  it('returns the effective level and rollup functions of a calculated field, as copies', async () => {
    const fields = [
      { name: 'revenue', type: 'INTEGER' },
      {
        name: 'roas',
        type: 'INTEGER',
        calculated: { formula: 'SUM({{ref field="revenue"}})', level: 'column' },
      },
    ];
    const dto = {
      id: 'data-mart-1',
      storage: { type: DataStorageType.GOOGLE_BIGQUERY },
      schema: { type: 'bigquery-data-mart-schema', fields },
      contexts: [],
    } as never;

    const response = await mapper.toResponse(dto);

    const [native, roas] = response.schema!.fields as { calculated?: EffectiveCalculatedConfig }[];
    expect(native.calculated).toBeUndefined();
    expect(roas.calculated).toMatchObject({ level: 'metric', rollupAggregations: ['SUM'] });
    expect(fields[1].calculated).toEqual({
      formula: 'SUM({{ref field="revenue"}})',
      level: 'column',
    });
  });

  describe('calculated fields in the response', () => {
    const calculatedOf = async (
      formulas: Record<string, string>,
      storageType = DataStorageType.GOOGLE_BIGQUERY
    ) => {
      const fields = [
        { name: 'a', type: 'INTEGER' },
        { name: 'b', type: 'INTEGER' },
        ...Object.entries(formulas).map(([name, formula]) => ({
          name,
          type: 'FLOAT',
          calculated: { formula, level: 'column' },
        })),
      ];
      const response = await mapper.toResponse({
        id: 'data-mart-1',
        storage: { type: storageType },
        schema: { type: 'bigquery-data-mart-schema', fields },
        contexts: [],
      } as never);
      const published = response.schema!.fields as {
        name: string;
        calculated?: EffectiveCalculatedConfig;
      }[];
      return Object.fromEntries(published.map(f => [f.name, f.calculated]));
    };

    it('gives a ratio of sums none, and keeps a row-level field without rollup functions', async () => {
      const calculated = await calculatedOf({
        ratio: 'SUM({{ref field="a"}}) / SUM({{ref field="b"}})',
        doubled: '{{ref field="a"}} * 2',
      });

      expect(calculated.ratio).toMatchObject({ level: 'metric', rollupAggregations: [] });
      expect(calculated.doubled).toEqual({ formula: '{{ref field="a"}} * 2', level: 'column' });
    });

    // Athena truncates `INTEGER / INTEGER` per group, so the group values no longer add up.
    it('reads the storage type for a division', async () => {
      const scaled = { scaled: 'SUM({{ref field="a"}}) / 100' };

      expect((await calculatedOf(scaled)).scaled?.rollupAggregations).toEqual(['SUM']);
      expect(
        (await calculatedOf(scaled, DataStorageType.AWS_ATHENA)).scaled?.rollupAggregations
      ).toEqual([]);
    });
  });

  it('keeps Data Quality state out of the generic Data Mart response', async () => {
    const response = await mapper.toResponse({
      id: 'data-mart-1',
      title: 'Orders',
      status: DataMartStatus.PUBLISHED,
      storage: {},
      createdAt: new Date('2026-07-23T12:00:00.000Z'),
      modifiedAt: new Date('2026-07-23T12:00:00.000Z'),
      triggersCount: 0,
      reportsCount: 0,
      createdByUser: null,
      businessOwnerUsers: [],
      technicalOwnerUsers: [],
      availableForReporting: true,
      availableForMaintenance: true,
      contexts: [],
      qualitySummary: { state: DataQualitySummaryState.PASSED },
    } as never);

    expect(response).not.toHaveProperty('qualitySummary');
  });

  it('keeps the connector short link cache and slice checkpoint out of the Data Mart response', async () => {
    const response = await mapper.toResponse({
      id: 'data-mart-1',
      title: 'Orders',
      status: DataMartStatus.PUBLISHED,
      storage: {},
      createdAt: new Date('2026-07-23T12:00:00.000Z'),
      modifiedAt: new Date('2026-07-23T12:00:00.000Z'),
      triggersCount: 0,
      reportsCount: 0,
      createdByUser: null,
      businessOwnerUsers: [],
      technicalOwnerUsers: [],
      availableForReporting: true,
      availableForMaintenance: true,
      contexts: [],
      connectorState: {
        at: '2026-09-24T10:00:00.000Z',
        states: [
          {
            _id: 'cfg-1',
            at: '2026-09-24T10:00:00.000Z',
            state: {
              date: '2026-09-23',
              shortLinks: { 'https://s.example/a': ['https://e.example', 1] },
              sliceCheckpoint: { runId: 'run-1', done: ['stats|||x'], current: null },
            },
          },
        ],
      },
    } as never);

    expect(response.connectorState).toEqual({
      at: '2026-09-24T10:00:00.000Z',
      states: [{ _id: 'cfg-1', at: '2026-09-24T10:00:00.000Z', state: { date: '2026-09-23' } }],
    });
  });

  describe('toUpdateSchemaResponse', () => {
    const member = { projectId: 'project-1', userId: 'member-1' };

    it('carries calculated-field warnings through to the HTTP response body', async () => {
      const warnings = [
        { code: 'FORMULA_UNGUARDED_DIVISION', field: 'ctr', message: 'divides without guarding' },
      ];

      const response = await mapper.toUpdateSchemaResponse(
        {
          id: 'data-mart-1',
          title: 'Orders',
          status: DataMartStatus.PUBLISHED,
          storage: {},
          createdAt: new Date('2026-07-23T12:00:00.000Z'),
          modifiedAt: new Date('2026-07-23T12:00:00.000Z'),
          triggersCount: 0,
          reportsCount: 0,
          createdByUser: null,
          businessOwnerUsers: [],
          technicalOwnerUsers: [],
          availableForReporting: true,
          availableForMaintenance: true,
          contexts: [],
          warnings,
        } as never,
        member
      );

      expect(response.warnings).toEqual(warnings);
    });

    it('returns an empty warnings array on the wire when there is nothing to warn about', async () => {
      const response = await mapper.toUpdateSchemaResponse(
        {
          id: 'data-mart-1',
          title: 'Orders',
          status: DataMartStatus.PUBLISHED,
          storage: {},
          createdAt: new Date('2026-07-23T12:00:00.000Z'),
          modifiedAt: new Date('2026-07-23T12:00:00.000Z'),
          triggersCount: 0,
          reportsCount: 0,
          createdByUser: null,
          businessOwnerUsers: [],
          technicalOwnerUsers: [],
          availableForReporting: true,
          availableForMaintenance: true,
          contexts: [],
          warnings: [],
        } as never,
        member
      );

      expect(response.warnings).toEqual([]);
    });
  });

  describe('toBatchHealthStatusDomainResponse', () => {
    it('should map items and pick the latest report run if there are multiple', () => {
      const requestedIds = ['mart-1'];

      // Create a fake UserProjectionsListDto that doesn't actually need real data for this test
      const userProjections = new UserProjectionsListDto([]);

      const oldReportRun = {
        id: 'report-run-1',
        dataMartId: 'mart-1',
        type: DataMartRunType.EMAIL,
        createdAt: new Date('2026-01-01T10:00:00Z'),
      } as DataMartRunEntity;

      const latestReportRun = {
        id: 'report-run-2',
        dataMartId: 'mart-1',
        type: DataMartRunType.SLACK,
        createdAt: new Date('2026-01-02T10:00:00Z'),
      } as DataMartRunEntity;

      const connectorRun = {
        id: 'connector-run-1',
        dataMartId: 'mart-1',
        type: DataMartRunType.CONNECTOR,
        createdAt: new Date('2026-01-02T12:00:00Z'),
      } as DataMartRunEntity;

      // The array has the latest report run first, which means if no date check existed,
      // the oldReportRun (which is at the end) would overwrite the latestReportRun.
      const latestRuns = [latestReportRun, connectorRun, oldReportRun];

      const result = mapper.toBatchHealthStatusDomainResponse(
        requestedIds,
        latestRuns,
        userProjections
      );

      expect(result.items).toHaveLength(1);

      const mappedItem = result.items[0];
      expect(mappedItem.dataMartId).toBe('mart-1');

      expect(mappedItem.connector).toBeDefined();
      expect(mappedItem.connector?.type).toBe(DataMartRunType.CONNECTOR);
      expect(mappedItem.connector?.id).toBe(connectorRun.id);

      // The report should exactly match the latestReportRun's date,
      // preventing oldReportRun from overwriting it.
      expect(mappedItem.report).toBeDefined();
      expect(mappedItem.report?.createdAt).toEqual(latestReportRun.createdAt);
      expect(mappedItem.report?.type).toEqual(latestReportRun.type);
      expect(mappedItem.report?.id).toEqual(latestReportRun.id);

      expect(mappedItem.insight).toBeNull();
    });

    it('does not classify DATA_QUALITY as report health', () => {
      const userProjections = new UserProjectionsListDto([]);
      const latestRuns = [
        {
          id: 'dq-run',
          dataMartId: 'mart-1',
          type: DataMartRunType.DATA_QUALITY,
          createdAt: new Date(),
        },
      ] as DataMartRunEntity[];

      const [item] = mapper.toBatchHealthStatusDomainResponse(
        ['mart-1'],
        latestRuns,
        userProjections
      ).items;

      expect(item.report).toBeNull();
    });

    it('preserves the existing fallback report health classification for MCP query runs', () => {
      const userProjections = new UserProjectionsListDto([]);
      const mcpRun = {
        id: 'mcp-run',
        dataMartId: 'mart-1',
        type: DataMartRunType.MCP_QUERY,
        createdAt: new Date(),
      } as DataMartRunEntity;

      const [item] = mapper.toBatchHealthStatusDomainResponse(
        ['mart-1'],
        [mcpRun],
        userProjections
      ).items;

      expect(item.report?.id).toBe('mcp-run');
    });
  });

  describe('Data Quality run history summary', () => {
    it('maps the compact summary from the DataMartRun row', () => {
      const entity = {
        id: 'run-dq',
        status: 'SUCCESS',
        type: DataMartRunType.DATA_QUALITY,
        runType: 'manual',
        dataMartId: 'dm-1',
        createdAt: new Date('2026-05-28T10:00:00Z'),
        finishedAt: new Date('2026-05-28T10:01:00Z'),
        dataQualitySummary: {
          state: DataQualitySummaryState.ISSUES,
          enabledChecks: 2,
          totalChecks: 2,
          passedChecks: 1,
          failedChecks: 1,
          notApplicableChecks: 0,
          errorChecks: 0,
          noticeFindings: 0,
          warningFindings: 1,
          errorFindings: 0,
          violationCount: 4,
          highestSeverity: 'warning',
        },
      } as unknown as DataMartRunEntity;

      expect(mapper.toDataMartRunDto(entity).qualitySummary).toMatchObject({
        dataMartRunId: 'run-dq',
        lastRunAt: new Date('2026-05-28T10:01:00Z'),
        state: DataQualitySummaryState.ISSUES,
      });
    });

    it('keeps the summary null for non-DQ history rows', () => {
      const entity = {
        id: 'run-report',
        status: 'SUCCESS',
        type: DataMartRunType.EMAIL,
        runType: 'manual',
        dataMartId: 'dm-1',
        createdAt: new Date(),
      } as unknown as DataMartRunEntity;
      expect(mapper.toDataMartRunDto(entity).qualitySummary).toBeNull();
    });

    it('keeps heavy DQ detail out of Data Mart and project list rows', async () => {
      const dataQuality = {
        snapshot: { config: { rules: [] }, relationships: [] },
        summary: { state: DataQualitySummaryState.PASSED },
        results: [{ ruleKey: 'empty_table:data_mart', sql: 'SELECT secret' }],
      };
      const run = {
        id: 'run-dq',
        status: 'SUCCESS',
        type: DataMartRunType.DATA_QUALITY,
        runType: 'manual',
        dataMartId: 'dm-1',
        definitionRun: { type: 'table' },
        reportId: null,
        reportDefinition: null,
        insightId: null,
        insightDefinition: null,
        insightTemplateId: null,
        insightTemplateDefinition: null,
        aiSourceDefinition: null,
        logs: [],
        errors: [SAFE_DATA_QUALITY_RUN_ERROR],
        createdAt: new Date('2026-05-28T10:00:00Z'),
        startedAt: null,
        finishedAt: null,
        createdByUser: null,
        additionalParams: null,
        qualitySummary: { state: DataQualitySummaryState.PASSED },
        dataQuality,
      } as never;

      const [dataMartList, projectList] = await Promise.all([
        mapper.toRunsResponse([run], 'proj-1'),
        mapper.toProjectRunsResponse(
          [{ run, dataMart: { id: 'dm-1', title: 'Data Mart' } } as never],
          'proj-1'
        ),
      ]);

      expect(dataMartList.runs[0]).toMatchObject({
        type: DataMartRunType.DATA_QUALITY,
        errors: [SAFE_DATA_QUALITY_RUN_ERROR],
        totals: null,
        qualitySummary: { state: DataQualitySummaryState.PASSED },
      });
      expect(dataMartList.runs[0]).not.toHaveProperty('dataQuality');
      expect(dataMartList.runs[0]).not.toHaveProperty('snapshot');
      expect(dataMartList.runs[0]).not.toHaveProperty('results');
      expect(projectList.runs[0]).toMatchObject({
        type: DataMartRunType.DATA_QUALITY,
        errors: [SAFE_DATA_QUALITY_RUN_ERROR],
        totals: null,
        qualitySummary: { state: DataQualitySummaryState.PASSED },
      });
      expect(projectList.runs[0]).not.toHaveProperty('dataQuality');
      expect(projectList.runs[0]).not.toHaveProperty('snapshot');
      expect(projectList.runs[0]).not.toHaveProperty('results');
    });

    it('includes full DQ data only in the exact-run detail response', async () => {
      const dataQuality = {
        snapshot: { config: { rules: [] }, relationships: [] },
        summary: { state: DataQualitySummaryState.PASSED },
        results: [
          {
            ruleKey: 'empty_table:data_mart',
            error: {
              code: 'WAREHOUSE_DENIED',
              message: 'SELECT credential FROM private_schema.secret_table',
            },
          },
        ],
      };
      const run = {
        id: 'run-dq',
        status: 'SUCCESS',
        type: DataMartRunType.DATA_QUALITY,
        runType: 'manual',
        dataMartId: 'dm-1',
        definitionRun: { type: 'table' },
        reportId: null,
        reportDefinition: null,
        insightId: null,
        insightDefinition: null,
        insightTemplateId: null,
        insightTemplateDefinition: null,
        aiSourceDefinition: null,
        logs: [],
        errors: [SAFE_DATA_QUALITY_RUN_ERROR],
        createdAt: new Date('2026-05-28T10:00:00Z'),
        startedAt: null,
        finishedAt: null,
        createdByUser: null,
        additionalParams: null,
        qualitySummary: { state: DataQualitySummaryState.PASSED },
        dataQuality,
      } as never;

      await expect(mapper.toRunResponse(run)).resolves.not.toHaveProperty('dataQuality');
      await expect(mapper.toRunDetailResponse(run)).resolves.toMatchObject({
        errors: [SAFE_DATA_QUALITY_RUN_ERROR],
        dataQuality,
      });
    });
  });

  describe('totals (top-level) + additionalParams masking (via toRunResponse)', () => {
    it('preserves the run creator in the shared run response contract', async () => {
      const entity = {
        id: 'run-with-creator',
        status: 'SUCCESS',
        type: DataMartRunType.CONNECTOR,
        runType: 'manual',
        dataMartId: 'dm-1',
        createdAt: new Date('2026-05-28T10:00:00Z'),
      } as unknown as DataMartRunEntity;
      const createdByUser = {
        userId: 'user-1',
        fullName: 'Ada Lovelace',
        email: 'ada@example.com',
        avatar: null,
      };

      const response = await mapper.toRunResponse(mapper.toDataMartRunDto(entity, createdByUser));

      expect(response.createdByUser).toEqual(createdByUser);
    });

    it('exposes the loaded marker in the run response', async () => {
      const entity = {
        id: 'run-loaded',
        status: 'FAILED',
        type: DataMartRunType.CONNECTOR,
        runType: 'manual',
        dataMartId: 'dm-1',
        loaded: true,
        createdAt: new Date('2026-05-28T10:00:00Z'),
      } as unknown as DataMartRunEntity;

      const response = await mapper.toRunResponse(mapper.toDataMartRunDto(entity));

      expect(response.loaded).toBe(true);
    });

    it('exposes only the httpData subtree for HTTP_DATA runs; totals null when absent', async () => {
      const entity = {
        id: 'run-1',
        status: 'SUCCESS',
        type: DataMartRunType.HTTP_DATA,
        runType: 'manual',
        dataMartId: 'dm-1',
        definitionRun: { kind: 'sql', sql: 'SELECT 1' },
        additionalParams: { httpData: { format: 'ndjson', columns: ['date'] }, internalNote: 'x' },
        createdAt: new Date('2026-05-28T10:00:00Z'),
      } as unknown as DataMartRunEntity;

      const response = await mapper.toRunResponse(mapper.toDataMartRunDto(entity));

      expect(response.additionalParams).toEqual({
        httpData: { format: 'ndjson', columns: ['date'] },
      });
      expect(response.totals).toBeNull();
    });

    it('surfaces HTTP_DATA totals at the TOP LEVEL and strips them from the exposed httpData subtree', async () => {
      const totals = { 'revenue | SUM': 100 };
      const entity = {
        id: 'run-1b',
        status: 'SUCCESS',
        type: DataMartRunType.HTTP_DATA,
        runType: 'manual',
        dataMartId: 'dm-1',
        additionalParams: {
          httpData: { format: 'ndjson', columns: ['date'], totals },
          internalNote: 'x',
        },
        createdAt: new Date('2026-05-28T10:00:00Z'),
      } as unknown as DataMartRunEntity;

      const response = await mapper.toRunResponse(mapper.toDataMartRunDto(entity));

      expect(response.totals).toEqual(totals);
      expect(response.additionalParams).toEqual({
        httpData: { format: 'ndjson', columns: ['date'] },
      });
    });

    it('returns null additionalParams and null totals for non-HTTP_DATA runs without totals', async () => {
      const entity = {
        id: 'run-2',
        status: 'SUCCESS',
        type: DataMartRunType.CONNECTOR,
        runType: 'manual',
        dataMartId: 'dm-1',
        additionalParams: { somethingElse: true },
        createdAt: new Date('2026-05-28T10:00:00Z'),
      } as unknown as DataMartRunEntity;

      const response = await mapper.toRunResponse(mapper.toDataMartRunDto(entity));

      expect(response.additionalParams).toBeNull();
      expect(response.totals).toBeNull();
    });

    it('surfaces report-run totals at the TOP LEVEL (not under additionalParams), masking other internal params', async () => {
      const totals = { 'revenue | SUM': 100, 'quantity | MAX': 6 };
      const entity = {
        id: 'run-3',
        status: 'SUCCESS',
        type: DataMartRunType.GOOGLE_SHEETS_EXPORT,
        runType: 'manual',
        dataMartId: 'dm-1',
        additionalParams: { totals, internalNote: 'secret' },
        createdAt: new Date('2026-05-28T10:00:00Z'),
      } as unknown as DataMartRunEntity;

      const response = await mapper.toRunResponse(mapper.toDataMartRunDto(entity));

      expect(response.totals).toEqual(totals);
      expect(response.additionalParams).toBeNull();
    });

    it('returns null additionalParams and null totals for a report run without totals', async () => {
      const entity = {
        id: 'run-4',
        status: 'SUCCESS',
        type: DataMartRunType.GOOGLE_SHEETS_EXPORT,
        runType: 'manual',
        dataMartId: 'dm-1',
        additionalParams: { internalNote: 'secret' },
        createdAt: new Date('2026-05-28T10:00:00Z'),
      } as unknown as DataMartRunEntity;

      const response = await mapper.toRunResponse(mapper.toDataMartRunDto(entity));

      expect(response.additionalParams).toBeNull();
      expect(response.totals).toBeNull();
    });

    it('surfaces the mcpQuery subtree for MCP_QUERY runs and drops unrelated internal keys', async () => {
      const entity = {
        id: 'run-5',
        status: 'SUCCESS',
        type: DataMartRunType.MCP_QUERY,
        runType: 'manual',
        dataMartId: 'dm-1',
        additionalParams: {
          mcpQuery: {
            columns: ['event_name', 'revenue | SUM'],
            rowCount: 3,
            truncated: false,
            query: { fields: ['event_name', 'revenue'], limit: 100 },
          },
          internalNote: 'x',
        },
        createdAt: new Date('2026-05-28T10:00:00Z'),
      } as unknown as DataMartRunEntity;

      const response = await mapper.toRunResponse(mapper.toDataMartRunDto(entity));

      expect(response.additionalParams).toEqual({
        mcpQuery: {
          columns: ['event_name', 'revenue | SUM'],
          rowCount: 3,
          truncated: false,
          query: { fields: ['event_name', 'revenue'], limit: 100 },
        },
      });
      expect(response.totals).toBeNull();
    });
  });

  describe('loaded marker across run responses', () => {
    const runEntity = (loaded?: boolean) =>
      ({
        id: 'run-l',
        status: 'SUCCESS',
        type: DataMartRunType.CONNECTOR,
        runType: 'manual',
        dataMartId: 'dm-1',
        definitionRun: null,
        createdAt: new Date('2026-05-28T10:00:00Z'),
        ...(loaded === undefined ? {} : { loaded }),
      }) as unknown as DataMartRunEntity;

    it.each([
      [true, true],
      [undefined, false],
    ])('carries loaded=%s as %s in every response shape', async (input, expected) => {
      const run = mapper.toDataMartRunDto(runEntity(input));

      const single = await mapper.toRunResponse(run, 'proj-1');
      const list = await mapper.toRunsResponse([run], 'proj-1');
      const project = await mapper.toProjectRunsResponse(
        [{ run, dataMart: { id: 'dm-1', title: 'Data Mart' } } as never],
        'proj-1'
      );

      expect(single.loaded).toBe(expected);
      expect(list.runs[0].loaded).toBe(expected);
      expect(project.runs[0].loaded).toBe(expected);
    });
  });

  describe('toProjectRunsResponse', () => {
    it('preserves an unavailable definition snapshot from a historical run', async () => {
      const entity = {
        id: 'legacy-run-1',
        status: 'FAILED',
        type: DataMartRunType.CONNECTOR,
        runType: 'manual',
        dataMartId: 'dm-legacy',
        definitionRun: null,
        createdAt: new Date('2025-01-01T00:00:00Z'),
      } as unknown as DataMartRunEntity;

      const response = await mapper.toProjectRunsResponse([
        {
          run: mapper.toDataMartRunDto(entity),
          dataMart: { id: 'dm-legacy', title: 'Legacy Data Mart' },
        },
      ]);

      expect(response.runs[0].definitionRun).toBeNull();
    });
  });

  describe('run history masking of a custom connector definition', () => {
    // A custom connector's specification lives in the project, not in the bundle, so it
    // only resolves when the caller's project id is supplied. Without it the lookup falls
    // to the bundled-only path, throws NotFound, and ConnectorSecretService fails closed by
    // masking EVERY configuration value — which in run history means dates, account ids and
    // node params all come back as `**********`, plus a logger warning per run per page.
    // What masking keeps is ConnectorSecretService's own spec; here, that the mapper asks it
    // with the project and hands out its answer, never the stored definition.
    const MASKED = { connector: { source: { name: 'MyCustomConnector', masked: true } } };

    const createMapper = async () => {
      const mask = jest.fn().mockResolvedValue(MASKED);
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          DataMartMapper,
          {
            provide: DataStorageMapper,
            useValue: {
              toDomainDto: jest.fn().mockReturnValue({}),
              toApiResponse: jest.fn().mockResolvedValue({}),
            },
          },
          { provide: ConnectorSecretService, useValue: { mask } },
          { provide: SourceCredentialBindingService, useValue: {} },
          { provide: ClsService, useValue: { isActive: () => false } },
        ],
      }).compile();

      return { mapper: module.get<DataMartMapper>(DataMartMapper), mask };
    };

    const definitionRun = {
      connector: {
        source: {
          name: 'MyCustomConnector',
          version: 3,
          node: 'campaigns',
          fields: ['id'],
          configuration: [{ _id: 'cfg-1', AccountId: '12345', StartDate: '2026-01-01' }],
        },
        storage: { fullyQualifiedName: 'dataset.table' },
      },
    };

    const runEntity = () =>
      ({
        id: 'run-1',
        status: 'SUCCESS',
        type: DataMartRunType.CONNECTOR,
        runType: 'manual',
        dataMartId: 'dm-1',
        definitionRun,
        createdAt: new Date('2026-08-01T00:00:00Z'),
      }) as unknown as DataMartRunEntity;

    it('resolves the run definition specification within the requesting project', async () => {
      const { mapper: scopedMapper, mask } = await createMapper();

      const list = await scopedMapper.toRunsResponse(
        [scopedMapper.toDataMartRunDto(runEntity())],
        'proj-1'
      );
      const detail = await scopedMapper.toRunDetailResponse(
        scopedMapper.toDataMartRunDto(runEntity()),
        'proj-1'
      );

      expect(mask).toHaveBeenCalledWith('proj-1', definitionRun, expect.any(Map));
      expect(mask).not.toHaveBeenCalledWith(undefined, expect.anything(), expect.anything());
      expect(list.runs[0].definitionRun).toEqual(MASKED);
      expect(detail.definitionRun).toEqual(MASKED);
    });

    it('shares one specification cache across the runs of a list', async () => {
      const { mapper: scopedMapper, mask } = await createMapper();

      await scopedMapper.toRunsResponse(
        [scopedMapper.toDataMartRunDto(runEntity()), scopedMapper.toDataMartRunDto(runEntity())],
        'proj-1'
      );

      expect(mask).toHaveBeenCalledTimes(2);
      expect(mask.mock.calls[0][2]).toBeInstanceOf(Map);
      expect(mask.mock.calls[1][2]).toBe(mask.mock.calls[0][2]);
    });

    // The Data Marts list asks for every mart's last runs; without the project a custom
    // connector's specification could not be found and masking fell back to guessing.
    it('resolves the specification for the Data Marts list health status too', async () => {
      const { mapper: scopedMapper, mask } = await createMapper();

      await scopedMapper.toBatchHealthStatusResponse(
        {
          items: [
            {
              dataMartId: 'dm-1',
              connector: scopedMapper.toDataMartRunDto(runEntity()),
              report: null,
              insight: null,
            },
          ],
        },
        'proj-1'
      );

      expect(mask).toHaveBeenCalledWith('proj-1', definitionRun, expect.any(Map));
      expect(mask).not.toHaveBeenCalledWith(undefined, expect.anything(), expect.anything());
    });

    it('resolves the specification for the project-wide run list too', async () => {
      const { mapper: scopedMapper, mask } = await createMapper();

      const response = await scopedMapper.toProjectRunsResponse(
        [
          {
            run: scopedMapper.toDataMartRunDto(runEntity()),
            dataMart: { id: 'dm-1', title: 'Data Mart' },
          },
        ],
        'proj-1'
      );

      expect(mask).toHaveBeenCalledWith('proj-1', definitionRun, expect.any(Map));
      expect(response.runs[0].definitionRun).toEqual(MASKED);
    });
  });
});
