import { INestApplication, Logger } from '@nestjs/common';
import * as crypto from 'crypto';
import * as supertest from 'supertest';
import { inspect } from 'node:util';
import {
  createTestApp,
  closeTestApp,
  setupReportPrerequisites,
  ReportBuilder,
  AUTH_HEADER,
  signLookerPayload,
  mockGoogleJwkFetch,
  restoreGoogleJwkFetch,
} from '@owox/test-utils';
import { ReportDataCacheService } from '../src/data-marts/services/report-data-cache.service';
import { DataMartSchemaProviderFacade } from '../src/data-marts/data-storage-types/facades/data-mart-schema-provider.facade';
import { ReportDataHeader } from '../src/data-marts/dto/domain/report-data-header.dto';
import { ReportDataBatch } from '../src/data-marts/dto/domain/report-data-batch.dto';
import { ReportDataDescription } from '../src/data-marts/dto/domain/report-data-description.dto';
import { BlendingDecision } from '../src/data-marts/dto/domain/blending-decision.dto';
import { BigQueryFieldType } from '../src/data-marts/data-storage-types/bigquery/enums/bigquery-field-type.enum';
import { DataStorageType } from '../src/data-marts/data-storage-types/enums/data-storage-type.enum';
import { AggregateFunction } from '../src/data-marts/dto/schemas/aggregate-function.schema';
import { FieldDataType } from '../src/data-marts/data-destination-types/looker-studio-connector/enums/field-data-type.enum';
import { FieldConceptType } from '../src/data-marts/data-destination-types/looker-studio-connector/enums/field-concept-type.enum';
import { AggregationType } from '../src/data-marts/data-destination-types/looker-studio-connector/enums/aggregation-type.enum';
import { DataMartReadFailedException } from '../src/data-marts/errors/data-mart-read-failed.error';
import { serviceAccountKey } from './fixtures/google-service-account-key';
import { bindStorageCredential, createCredential } from './fixtures/storage-credentials';

// ---------------------------------------------------------------------------
// Mock data for the in-memory reader
// ---------------------------------------------------------------------------
const MOCK_HEADERS: ReportDataHeader[] = [
  new ReportDataHeader('date', 'Date', 'Report date', BigQueryFieldType.STRING),
  new ReportDataHeader('revenue', 'Revenue', 'Total revenue', BigQueryFieldType.FLOAT),
];

const MOCK_ROWS: unknown[][] = [
  ['2024-01-01', 42.5],
  ['2024-01-02', 100.0],
  ['2024-01-03', 75.25],
];

function buildMockReader(headers: ReportDataHeader[], rows: unknown[][]) {
  return {
    prepareReportData: jest.fn().mockResolvedValue(new ReportDataDescription(headers, rows.length)),
    readReportDataBatch: jest.fn().mockResolvedValue(new ReportDataBatch(rows, null)),
    finalize: jest.fn().mockResolvedValue(undefined),
    getState: jest.fn().mockReturnValue(null),
    initFromState: jest.fn().mockResolvedValue(undefined),
    getType: jest.fn().mockReturnValue('GOOGLE_BIGQUERY'),
  };
}

function buildMockCachedReader(
  reader: ReturnType<typeof buildMockReader>,
  headers: ReportDataHeader[],
  rows: unknown[][],
  blendingDecision: BlendingDecision = { needsBlending: false }
) {
  return {
    reader,
    dataDescription: new ReportDataDescription(headers, rows.length),
    fromCache: false,
    blendingDecision,
  };
}

const mockReader = buildMockReader(MOCK_HEADERS, MOCK_ROWS);

const mockCacheService = {
  invalidateByReportId: jest.fn().mockResolvedValue(undefined),
  releaseReader: jest.fn().mockResolvedValue(undefined),
  getOrCreateCachedReader: jest
    .fn()
    .mockResolvedValue(buildMockCachedReader(mockReader, MOCK_HEADERS, MOCK_ROWS)),
};

const mockSchemaProviderFacade = {
  getActualDataMartSchema: jest.fn().mockResolvedValue({
    type: 'bigquery-data-mart-schema',
    fields: [],
  }),
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
describe('Looker Studio Connector (e2e)', () => {
  let app: INestApplication;
  let agent: supertest.Agent;

  let destinationId: string;
  let destinationSecretKey: string;
  let reportId: string;
  let dataMartId: string;
  let dataSource: { query(sql: string, params?: unknown[]): Promise<unknown> };

  /** Send a signed JWT request to a Looker Studio endpoint. */
  function postLooker(path: string, payload: unknown): supertest.Test {
    return agent.post(path).set('Content-Type', 'application/jwt').send(signLookerPayload(payload));
  }

  beforeAll(async () => {
    mockGoogleJwkFetch();

    const testApp = await createTestApp([
      { provide: ReportDataCacheService, useValue: mockCacheService },
      { provide: DataMartSchemaProviderFacade, useValue: mockSchemaProviderFacade },
    ]);
    app = testApp.app;
    agent = testApp.agent;

    // Create prerequisite chain: storage -> data mart -> definition -> publish -> destination
    const prerequisites = await setupReportPrerequisites(agent);
    dataMartId = prerequisites.dataMartId;
    destinationId = prerequisites.dataDestinationId;

    // Seed an old storage credentials row, as a Storage configured before Credentials has.
    /* eslint-disable @typescript-eslint/no-require-imports */
    const backendRoot = require.resolve('@owox/backend/package.json');
    const backendDir = require('path').dirname(backendRoot);
    const { DataSource } = require(require.resolve('typeorm', { paths: [backendDir] }));
    /* eslint-enable @typescript-eslint/no-require-imports */
    dataSource = app.get(DataSource);
    const credentialId = crypto.randomUUID();
    await dataSource.query(
      `INSERT INTO data_storage_credentials (id, projectId, type, credentials, createdAt, modifiedAt)
       VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))`,
      [credentialId, '0', 'google_service_account', JSON.stringify({ type: 'test-credentials' })]
    );
    await dataSource.query(`UPDATE data_storage SET config = ?, credentialId = ? WHERE id = ?`, [
      JSON.stringify({ projectId: 'test-project', dataset: 'test_dataset' }),
      credentialId,
      prerequisites.storageId,
    ]);

    // Read destination to get the auto-generated secret key
    const destRes = await agent.get(`/api/data-destinations/${destinationId}`).set(AUTH_HEADER);
    destinationSecretKey = destRes.body.credentials.destinationSecretKey;

    // Create a report linked to the data mart and destination
    const reportPayload = new ReportBuilder()
      .withDataMartId(prerequisites.dataMartId)
      .withDataDestinationId(destinationId)
      .build();
    const reportRes = await agent.post('/api/reports').set(AUTH_HEADER).send(reportPayload);
    expect(reportRes.status).toBe(201);
    reportId = reportRes.body.id;
  }, 120_000);

  afterAll(async () => {
    restoreGoogleJwkFetch();
    await closeTestApp(app);
  });

  // Reset mock call counts between tests
  beforeEach(() => {
    jest.clearAllMocks();
    // Re-set default mock return values after clearAllMocks
    mockCacheService.getOrCreateCachedReader.mockResolvedValue(
      buildMockCachedReader(mockReader, MOCK_HEADERS, MOCK_ROWS)
    );
    mockReader.readReportDataBatch.mockResolvedValue(new ReportDataBatch(MOCK_ROWS, null));
    mockSchemaProviderFacade.getActualDataMartSchema.mockResolvedValue({
      type: 'bigquery-data-mart-schema',
      fields: [],
    });
  });

  it('blocks connector access while disabled and reconnects the same report after re-enabling', async () => {
    const connectionConfig = {
      deploymentUrl: 'http://localhost',
      destinationId,
      destinationSecretKey,
    };
    const request = {
      configParams: { destinationId, reportId },
      fields: [{ name: 'date' }, { name: 'revenue' }],
      scriptParams: { sampleExtraction: true },
    };
    await agent.delete(`/api/reports/${reportId}`).set(AUTH_HEADER).expect(200);

    const disabled = await postLooker('/api/external/looker/get-config', { connectionConfig });
    expect(disabled.status).toBe(200);
    expect(
      disabled.body.configParams.find((p: { name: string }) => p.name === 'reportId').options
    ).toEqual([]);
    for (const endpoint of ['get-schema', 'get-data']) {
      await postLooker(`/api/external/looker/${endpoint}`, { connectionConfig, request }).expect(
        400
      );
    }
    expect(mockCacheService.getOrCreateCachedReader).not.toHaveBeenCalled();

    const restored = await agent
      .post('/api/reports')
      .set(AUTH_HEADER)
      .send(
        new ReportBuilder().withDataMartId(dataMartId).withDataDestinationId(destinationId).build()
      )
      .expect(201);
    expect(restored.body.id).toBe(reportId);

    const enabled = await postLooker('/api/external/looker/get-config', { connectionConfig });
    expect(enabled.status).toBe(200);
    expect(
      enabled.body.configParams.find((p: { name: string }) => p.name === 'reportId').options
    ).toEqual(expect.arrayContaining([expect.objectContaining({ value: reportId })]));
    await postLooker('/api/external/looker/get-schema', { connectionConfig, request }).expect(200);
    await postLooker('/api/external/looker/get-data', { connectionConfig, request }).expect(200);
  });

  it('writes no Destination key to the log', async () => {
    const connectionConfig = {
      deploymentUrl: 'http://localhost',
      destinationId,
      destinationSecretKey,
    };
    const request = {
      configParams: { destinationId, reportId },
      fields: [{ name: 'date' }],
      scriptParams: { sampleExtraction: true },
    };
    const levels = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map(level =>
      jest.spyOn(Logger.prototype, level)
    );

    try {
      for (const endpoint of ['get-config', 'get-schema', 'get-data']) {
        await postLooker(`/api/external/looker/${endpoint}`, { connectionConfig, request }).expect(
          200
        );
        // A request without a Destination id, and one with a wrong key.
        const malformed = await postLooker(`/api/external/looker/${endpoint}`, {
          connectionConfig: { ...connectionConfig, destinationId: undefined },
          request,
        });
        expect(malformed.status).toBeGreaterThanOrEqual(400);
        const wrongKey = `${destinationSecretKey}-wrong`;
        const refused = await postLooker(`/api/external/looker/${endpoint}`, {
          connectionConfig: { ...connectionConfig, destinationSecretKey: wrongKey },
          request,
        });
        // The configuration of a Destination without reports is an empty list, not an error.
        expect(refused.status).toBe(endpoint === 'get-config' ? 200 : 400);
        expect(JSON.stringify(refused.body)).not.toContain(reportId);
      }

      const lines = levels.flatMap(spy => spy.mock.calls.map(call => inspect(call, { depth: 10 })));
      expect(lines.some(line => line.includes(reportId))).toBe(true);
      expect(lines.filter(line => line.includes(destinationSecretKey))).toEqual([]);
    } finally {
      levels.forEach(spy => spy.mockRestore());
    }
  });

  // -------------------------------------------------------------------------
  // get-config
  // -------------------------------------------------------------------------
  describe('POST /api/external/looker/get-config', () => {
    // LS-01
    // Flow: JWT(payload) → GoogleJwtBody validates signature via mocked Google JWK
    //   → ConfigService.getConfig()
    //   → ConnectionConfigSchema.safeParse(connectionConfig) → OK
    //   → ReportService.getAllByDestinationIdAndLookerStudioSecret(destId, secret)
    //       SQL: JOIN destinations + credentials, JSON_EXTRACT($.destinationSecretKey) = secret
    //       → [report]
    //   → builds reportSelector with options: [{ value: reportId, label: dataMart.title }]
    //   → 200 { configParams: [{ name: 'reportId', type: 'SELECT_SINGLE', options }] }
    it('returns configParams with report selector for valid request', async () => {
      const res = await postLooker('/api/external/looker/get-config', {
        connectionConfig: {
          deploymentUrl: 'http://localhost',
          destinationId,
          destinationSecretKey,
        },
      });

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('configParams');
      expect(Array.isArray(res.body.configParams)).toBe(true);

      const reportSelector = res.body.configParams.find(
        (p: Record<string, unknown>) => p.name === 'reportId'
      );
      expect(reportSelector).toBeDefined();
      expect(reportSelector.type).toBe('SELECT_SINGLE');
      expect(reportSelector.options).toEqual(
        expect.arrayContaining([expect.objectContaining({ value: reportId })])
      );
    });

    // LS-02
    // Flow: JWT(payload) → GoogleJwtBody → OK
    //   → ConfigService.getConfig()
    //   → ConnectionConfigSchema.safeParse({ missing: 'fields' }) → FAIL (Zod: required fields)
    //   → throw BusinessViolationException('Incompatible request config')
    //   → 400
    it('returns error for invalid connectionConfig', async () => {
      const res = await postLooker('/api/external/looker/get-config', {
        connectionConfig: { missing: 'fields' },
      });

      expect(res.status).toBe(400);
    });

    // LS-03
    // Flow: JWT(payload) → GoogleJwtBody → OK
    //   → ConfigService.getConfig()
    //   → ConnectionConfigSchema.safeParse() → OK
    //   → ReportService.getAllByDestinationIdAndLookerStudioSecret(destId, 'wrong-secret')
    //       SQL: JSON_EXTRACT($.destinationSecretKey) = 'wrong-secret' → no match
    //       → []
    //   → reportSelector.options = []
    //   → 200 { configParams: [{ options: [] }] }
    it('returns empty options for wrong destinationSecretKey', async () => {
      const res = await postLooker('/api/external/looker/get-config', {
        connectionConfig: {
          deploymentUrl: 'http://localhost',
          destinationId,
          destinationSecretKey: 'wrong-secret-key',
        },
      });

      expect(res.status).toBe(200);
      const reportSelector = res.body.configParams.find(
        (p: Record<string, unknown>) => p.name === 'reportId'
      );
      expect(reportSelector.options).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  // get-schema
  // -------------------------------------------------------------------------
  describe('POST /api/external/looker/get-schema', () => {
    // LS-04
    // Flow: JWT(payload) → GoogleJwtBody → OK
    //   → ApiService.getSchema()
    //   → validateAndExtractRequestData(): ConnectionConfig + ConfigParams → OK
    //   → ReportService.getByIdAndLookerStudioSecret(reportId, secret) → report
    //   → ReportDataCacheService.getOrCreateCachedReader() → [MOCK: headers date:STRING, revenue:FLOAT]
    //   → SchemaService.getSchema()
    //       → DataMartSchemaProviderFacade.getActualDataMartSchema() → [MOCK: empty]
    //       → getSchemaFields(mockHeaders, GOOGLE_BIGQUERY)
    //           date:BQ_STRING  → LookerTypeMapper → STRING  + semantics: DIMENSION
    //           revenue:BQ_FLOAT → LookerTypeMapper → NUMBER + semantics: METRIC, aggregation: SUM
    //   → 200 { schema: [{ name, dataType, label, semantics }] }
    it('returns schema fields for valid request', async () => {
      const res = await postLooker('/api/external/looker/get-schema', {
        connectionConfig: {
          deploymentUrl: 'http://localhost',
          destinationId,
          destinationSecretKey,
        },
        request: {
          configParams: { destinationId, reportId },
        },
      });

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('schema');
      expect(Array.isArray(res.body.schema)).toBe(true);
      expect(res.body.schema).toHaveLength(MOCK_HEADERS.length);

      // Verify field names match our mock headers
      const fieldNames = res.body.schema.map((f: Record<string, unknown>) => f.name);
      expect(fieldNames).toContain('date');
      expect(fieldNames).toContain('revenue');

      // Verify type mapping: BQ STRING -> Looker STRING, BQ FLOAT -> Looker NUMBER
      const dateField = res.body.schema.find((f: Record<string, unknown>) => f.name === 'date');
      expect(dateField.dataType).toBe('STRING');

      const revenueField = res.body.schema.find(
        (f: Record<string, unknown>) => f.name === 'revenue'
      );
      expect(revenueField.dataType).toBe('NUMBER');
    });

    it('returns guidance and the query error when cached reader creation fails', async () => {
      mockCacheService.getOrCreateCachedReader.mockRejectedValueOnce(
        new DataMartReadFailedException(
          new Error('Query execution failed: Column missing_field cannot be resolved')
        )
      );

      const res = await postLooker('/api/external/looker/get-schema', {
        connectionConfig: {
          deploymentUrl: 'http://localhost',
          destinationId,
          destinationSecretKey,
        },
        request: {
          configParams: { destinationId, reportId },
        },
      });

      expect(res.status).toBe(400);
      expect(res.body.message).toBe(
        'Failed to read data from this Data Mart. Check the Data Mart query and storage access, or contact the Data Mart owner. Details: Query execution failed: Column missing_field cannot be resolved'
      );
      expect(res.body.code).toBe('DATA_MART_READ_FAILED');
    });

    // LS-05
    // Flow: JWT → OK → validateAndExtractRequestData() → OK
    //   → ReportService.getByIdAndLookerStudioSecret('non-existent', secret) → null
    //   → throw BusinessViolationException('No report found...')
    //   → 400
    it('returns error for invalid reportId', async () => {
      const res = await postLooker('/api/external/looker/get-schema', {
        connectionConfig: {
          deploymentUrl: 'http://localhost',
          destinationId,
          destinationSecretKey,
        },
        request: {
          configParams: { destinationId, reportId: 'non-existent-report-id' },
        },
      });

      expect(res.status).toBe(400);
    });

    // LS-06
    // Flow: JWT → OK → validateAndExtractRequestData()
    //   → configParams = undefined
    //   → throw BusinessViolationException('Request configParams not provided')
    //   → 400
    it('returns error for missing configParams', async () => {
      const res = await postLooker('/api/external/looker/get-schema', {
        connectionConfig: {
          deploymentUrl: 'http://localhost',
          destinationId,
          destinationSecretKey,
        },
        request: {},
      });

      expect(res.status).toBe(400);
    });
  });

  // -------------------------------------------------------------------------
  // get-data
  // -------------------------------------------------------------------------
  describe('POST /api/external/looker/get-data', () => {
    // LS-07
    // Flow: JWT → OK → validate → report → cachedReader [MOCK]
    //   → sampleExtraction = undefined → FULL extraction
    //   → getDataStreaming()
    //       isStreamingEnabled() → false (env not set)
    //       → getFullDataExtraction()
    //           ReportRunService.create(report) → reportRun record in DB
    //           ProjectBalanceService.verifyCanPerformOperations() → OK (not configured in test)
    //           DataService.getData(request, report, cachedReader)
    //             prepareHeadersAndMapping([date,revenue], fields:[date,revenue])
    //               → filteredHeaders: [date, revenue], fieldIndexMap: [0, 1]
    //             readAndProcessData(mockReader, [0,1], limit=1_000_000)
    //               mockReader.readReportDataBatch() → 3 rows, nextBatchId: null
    //               rows[i].values = fieldIndexMap.map(idx => convertToFieldValue(row[idx]))
    //             buildResponseSchema(headers, GOOGLE_BIGQUERY) → [{date:STRING}, {revenue:NUMBER}]
    //           handleSuccessfulReportRun() → markAsSuccess, skip consumption (no PubSub)
    //       res.json(result)
    //   → 200 { schema, rows, filtersApplied }
    it('returns schema and rows for valid request', async () => {
      const res = await postLooker('/api/external/looker/get-data', {
        connectionConfig: {
          deploymentUrl: 'http://localhost',
          destinationId,
          destinationSecretKey,
        },
        request: {
          configParams: { destinationId, reportId },
          fields: [{ name: 'date' }, { name: 'revenue' }],
        },
      });

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('schema');
      expect(res.body).toHaveProperty('rows');
      expect(Array.isArray(res.body.schema)).toBe(true);
      expect(Array.isArray(res.body.rows)).toBe(true);

      // Verify schema matches requested fields
      expect(res.body.schema).toHaveLength(2);
      expect(res.body.schema[0].name).toBe('date');
      expect(res.body.schema[1].name).toBe('revenue');

      // Verify rows contain actual data
      expect(res.body.rows).toHaveLength(MOCK_ROWS.length);
      expect(res.body.rows[0].values).toEqual(['2024-01-01', 42.5]);
      expect(res.body.rows[1].values).toEqual(['2024-01-02', 100.0]);
    });

    // LS-08
    // Flow: JWT → OK → validate → report → cachedReader [MOCK]
    //   → scriptParams.sampleExtraction = true
    //   → getDataStreaming()
    //       → getSampleDataExtraction()  ← does NOT create reportRun
    //           DataService.getData(request, report, cachedReader, isSample=true)
    //             effectiveRowLimit = 100  ← hardcoded for samples
    //             readAndProcessData(reader, indexMap, limit=100) → 3 rows (< 100, returns all)
    //       res.json(result)
    //   → 200 { rows: [...] }  (rows.length <= 100)
    it('returns data for sample extraction', async () => {
      const res = await postLooker('/api/external/looker/get-data', {
        connectionConfig: {
          deploymentUrl: 'http://localhost',
          destinationId,
          destinationSecretKey,
        },
        request: {
          configParams: { destinationId, reportId },
          scriptParams: { sampleExtraction: true },
          fields: [{ name: 'date' }, { name: 'revenue' }],
        },
      });

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('rows');
      expect(res.body.rows.length).toBeGreaterThan(0);
      expect(res.body.rows.length).toBeLessThanOrEqual(100);
    });

    // LS-09
    // Flow: JWT → OK → validateAndExtractRequestData() → OK
    //   → ReportService.getByIdAndLookerStudioSecret('non-existent', secret) → null
    //   → throw BusinessViolationException('No report found...')
    //   → 400
    it('returns error for invalid reportId', async () => {
      const res = await postLooker('/api/external/looker/get-data', {
        connectionConfig: {
          deploymentUrl: 'http://localhost',
          destinationId,
          destinationSecretKey,
        },
        request: {
          configParams: { destinationId, reportId: 'non-existent-report-id' },
          fields: [{ name: 'date' }],
        },
      });

      expect(res.status).toBe(400);
    });

    // LS-10
    // Flow: JWT → OK → validate → report → cachedReader [MOCK]
    //   → getFullDataExtraction()
    //       ReportRunService.create() → reportRun
    //       DataService.getData()
    //         prepareHeadersAndMapping([date,revenue], fields:[nonexistent_field])
    //           filteredHeaders = [date,revenue].filter(h => ['nonexistent_field'].includes(h.name))
    //           → filteredHeaders = []  ← empty!
    //           → throw BusinessViolationException('No valid fields found in the request')
    //       handleFailedReportRun() → markAsUnsuccessful in DB
    //   → 400
    it('returns error for non-existent field name', async () => {
      const res = await postLooker('/api/external/looker/get-data', {
        connectionConfig: {
          deploymentUrl: 'http://localhost',
          destinationId,
          destinationSecretKey,
        },
        request: {
          configParams: { destinationId, reportId },
          fields: [{ name: 'nonexistent_field' }],
        },
      });

      expect(res.status).toBe(400);
    });

    // LS-07b
    // Flow: same as LS-07, but fields: [{ name: 'revenue' }] (subset)
    //   → prepareHeadersAndMapping([date,revenue], fields:[revenue])
    //       filteredHeaders: [revenue], fieldIndexMap: [1]  ← index 1 = revenue column
    //   → readAndProcessData()
    //       row.values = fieldIndexMap.map(i => row[i]) → [row[1]] → [42.5]
    //   → schema has 1 field, rows have 1 value each
    it('returns only requested fields when subset is selected', async () => {
      const res = await postLooker('/api/external/looker/get-data', {
        connectionConfig: {
          deploymentUrl: 'http://localhost',
          destinationId,
          destinationSecretKey,
        },
        request: {
          configParams: { destinationId, reportId },
          fields: [{ name: 'revenue' }],
        },
      });

      expect(res.status).toBe(200);
      expect(res.body.schema).toHaveLength(1);
      expect(res.body.schema[0].name).toBe('revenue');
      // Rows should contain only the revenue column values
      expect(res.body.rows[0].values).toEqual([42.5]);
    });
  });

  describe('a Storage bound to a Credential, with no old credentials row', () => {
    let boundDestinationId: string;
    let boundSecretKey: string;
    let boundReportId: string;

    beforeAll(async () => {
      const prerequisites = await setupReportPrerequisites(agent);
      boundDestinationId = prerequisites.dataDestinationId;
      await dataSource.query(`UPDATE data_storage SET config = ? WHERE id = ?`, [
        JSON.stringify({ projectId: 'test-project', dataset: 'test_dataset' }),
        prerequisites.storageId,
      ]);
      const credentialId = await createCredential(app, {
        projectId: '0',
        definitionId: 'google-service-account',
        title: 'Analytics key',
        secret: { value: serviceAccountKey() },
        publicMetadata: null,
        ownerIds: [],
        contextIds: [],
      });
      await bindStorageCredential(app, {
        projectId: '0',
        storageId: prerequisites.storageId,
        type: DataStorageType.GOOGLE_BIGQUERY,
        credentialId,
      });
      await expect(
        dataSource.query(`SELECT credentialId FROM data_storage WHERE id = ?`, [
          prerequisites.storageId,
        ])
      ).resolves.toEqual([{ credentialId: null }]);

      const destRes = await agent
        .get(`/api/data-destinations/${boundDestinationId}`)
        .set(AUTH_HEADER);
      boundSecretKey = destRes.body.credentials.destinationSecretKey;
      const reportRes = await agent
        .post('/api/reports')
        .set(AUTH_HEADER)
        .send(
          new ReportBuilder()
            .withDataMartId(prerequisites.dataMartId)
            .withDataDestinationId(boundDestinationId)
            .build()
        )
        .expect(201);
      boundReportId = reportRes.body.id;
    });

    it('lists its report and serves the report schema and data', async () => {
      const connectionConfig = {
        deploymentUrl: 'http://localhost',
        destinationId: boundDestinationId,
        destinationSecretKey: boundSecretKey,
      };
      const request = {
        configParams: { destinationId: boundDestinationId, reportId: boundReportId },
        fields: [{ name: 'date' }, { name: 'revenue' }],
        scriptParams: { sampleExtraction: true },
      };

      const config = await postLooker('/api/external/looker/get-config', { connectionConfig });

      expect(config.status).toBe(200);
      expect(
        config.body.configParams.find((p: { name: string }) => p.name === 'reportId').options
      ).toEqual([expect.objectContaining({ value: boundReportId })]);
      await postLooker('/api/external/looker/get-schema', { connectionConfig, request }).expect(
        200
      );
      await postLooker('/api/external/looker/get-data', { connectionConfig, request }).expect(200);
    });
  });

  // -------------------------------------------------------------------------
  // Auth edge cases
  // -------------------------------------------------------------------------
  describe('Auth edge cases', () => {
    // LS-11
    // Flow: POST with Content-Type: application/json, body: { connectionConfig: {} }
    //   → express.json() parses body as object → typeof body === 'object'
    //   → GoogleJwtBody: typeof body !== 'string' → true
    //   → throw BadRequestException('Request body must contain JWT token')
    //   → 400
    it('returns 400 when body is not a JWT (plain JSON)', async () => {
      const res = await agent
        .post('/api/external/looker/get-config')
        .set('Content-Type', 'application/json')
        .send({ connectionConfig: {} });

      expect(res.status).toBe(400);
    });

    // LS-12
    // Flow: POST with Content-Type: application/jwt, body: 'invalid.jwt.token'
    //   → express.text() parses body as string → OK
    //   → GoogleJwtBody:
    //       jwt.decode('invalid.jwt.token') → null (malformed)
    //       header?.kid → undefined
    //       → throw UnauthorizedException('JWT header missing kid')
    //   → 401
    it('returns 401 for invalid JWT token', async () => {
      const res = await agent
        .post('/api/external/looker/get-config')
        .set('Content-Type', 'application/jwt')
        .send('invalid.jwt.token');

      expect(res.status).toBe(401);
    });
  });

  describe('Blended data marts: types and aggregations', () => {
    function seedReader(headers: ReportDataHeader[], rows: unknown[][]): void {
      const reader = buildMockReader(headers, rows);
      mockCacheService.getOrCreateCachedReader.mockResolvedValue(
        buildMockCachedReader(reader, headers, rows, { needsBlending: true })
      );
    }

    function getSchemaRequest() {
      return postLooker('/api/external/looker/get-schema', {
        connectionConfig: {
          deploymentUrl: 'http://localhost',
          destinationId,
          destinationSecretKey,
        },
        request: { configParams: { destinationId, reportId } },
      });
    }

    function getDataRequest(fieldNames: string[]) {
      return postLooker('/api/external/looker/get-data', {
        connectionConfig: {
          deploymentUrl: 'http://localhost',
          destinationId,
          destinationSecretKey,
        },
        request: {
          configParams: { destinationId, reportId },
          fields: fieldNames.map(name => ({ name })),
        },
      });
    }

    type AggCase = {
      label: string;
      storageFieldType: BigQueryFieldType;
      aggregateFunction?: AggregateFunction;
      expectedDataType: FieldDataType;
      expectedConceptType: FieldConceptType;
      expectedDefaultAggregation?: AggregationType;
      expectedIsReaggregatable?: boolean;
    };

    const aggCases: AggCase[] = [
      {
        label: 'native NUMBER',
        storageFieldType: BigQueryFieldType.INTEGER,
        expectedDataType: FieldDataType.NUMBER,
        expectedConceptType: FieldConceptType.METRIC,
        expectedDefaultAggregation: AggregationType.SUM,
        expectedIsReaggregatable: true,
      },
      {
        label: 'native STRING',
        storageFieldType: BigQueryFieldType.STRING,
        expectedDataType: FieldDataType.STRING,
        expectedConceptType: FieldConceptType.DIMENSION,
      },
      {
        label: 'COUNT/INTEGER',
        storageFieldType: BigQueryFieldType.INTEGER,
        aggregateFunction: 'COUNT',
        expectedDataType: FieldDataType.NUMBER,
        expectedConceptType: FieldConceptType.METRIC,
        expectedDefaultAggregation: AggregationType.SUM,
        expectedIsReaggregatable: true,
      },
      {
        label: 'COUNT_DISTINCT/INTEGER',
        storageFieldType: BigQueryFieldType.INTEGER,
        aggregateFunction: 'COUNT_DISTINCT',
        expectedDataType: FieldDataType.NUMBER,
        expectedConceptType: FieldConceptType.METRIC,
        expectedIsReaggregatable: false,
      },
      {
        label: 'STRING_AGG',
        storageFieldType: BigQueryFieldType.STRING,
        aggregateFunction: 'STRING_AGG',
        expectedDataType: FieldDataType.STRING,
        expectedConceptType: FieldConceptType.DIMENSION,
      },
      {
        label: 'ANY_VALUE/INTEGER',
        storageFieldType: BigQueryFieldType.INTEGER,
        aggregateFunction: 'ANY_VALUE',
        expectedDataType: FieldDataType.NUMBER,
        expectedConceptType: FieldConceptType.DIMENSION,
      },
      {
        label: 'MAX/INTEGER',
        storageFieldType: BigQueryFieldType.INTEGER,
        aggregateFunction: 'MAX',
        expectedDataType: FieldDataType.NUMBER,
        expectedConceptType: FieldConceptType.METRIC,
        expectedDefaultAggregation: AggregationType.MAX,
        expectedIsReaggregatable: true,
      },
      {
        label: 'MAX/DATE',
        storageFieldType: BigQueryFieldType.DATE,
        aggregateFunction: 'MAX',
        expectedDataType: FieldDataType.STRING,
        expectedConceptType: FieldConceptType.DIMENSION,
      },
      {
        label: 'SUM/INTEGER',
        storageFieldType: BigQueryFieldType.INTEGER,
        aggregateFunction: 'SUM',
        expectedDataType: FieldDataType.NUMBER,
        expectedConceptType: FieldConceptType.METRIC,
        expectedDefaultAggregation: AggregationType.SUM,
        expectedIsReaggregatable: true,
      },
    ];

    it.each(aggCases)('$label → schema reflects type and aggregation', async testCase => {
      seedReader(
        [
          new ReportDataHeader(
            'field',
            'Field',
            undefined,
            testCase.storageFieldType,
            testCase.aggregateFunction
          ),
        ],
        [[null]]
      );

      const schemaRes = await getSchemaRequest();
      expect(schemaRes.status).toBe(200);
      const [field] = schemaRes.body.schema;

      expect(field.dataType).toBe(testCase.expectedDataType);
      expect(field.semantics.conceptType).toBe(testCase.expectedConceptType);
      expect(field.defaultAggregationType).toBe(testCase.expectedDefaultAggregation);
      expect(field.semantics.isReaggregatable).toBe(testCase.expectedIsReaggregatable);
    });

    it('getSchema and getData agree on { name, dataType } for the same headers', async () => {
      const headers = [
        new ReportDataHeader('country', 'Country', undefined, BigQueryFieldType.STRING),
        new ReportDataHeader(
          'orders_count',
          'Orders Count',
          undefined,
          BigQueryFieldType.INTEGER,
          'COUNT'
        ),
        new ReportDataHeader('tags', 'Tags', undefined, BigQueryFieldType.STRING, 'STRING_AGG'),
        new ReportDataHeader('last_seen', 'Last Seen', undefined, BigQueryFieldType.DATE, 'MAX'),
        new ReportDataHeader(
          'max_revenue',
          'Max Revenue',
          undefined,
          BigQueryFieldType.INTEGER,
          'MAX'
        ),
      ];
      seedReader(headers, [['US', 10, 'a,b', '2024-01-01', 999]]);

      const schemaRes = await getSchemaRequest();
      expect(schemaRes.status).toBe(200);

      const dataRes = await getDataRequest(headers.map(h => h.name));
      expect(dataRes.status).toBe(200);

      const schemaPairs = schemaRes.body.schema.map((f: Record<string, unknown>) => ({
        name: f.name,
        dataType: f.dataType,
      }));
      const dataPairs = dataRes.body.schema.map((f: Record<string, unknown>) => ({
        name: f.name,
        dataType: f.dataType,
      }));

      expect(dataPairs).toEqual(schemaPairs);
    });
  });
});
