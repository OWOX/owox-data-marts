import { INestApplication } from '@nestjs/common';
import * as supertest from 'supertest';
import {
  createTestApp,
  closeTestApp,
  setupReportPrerequisites,
  setupBlendedReportPrerequisites,
  DataDestinationBuilder,
  ReportBuilder,
  AUTH_HEADER,
  setDataMartSchema,
  waitForReportCompletion,
  EMAIL_REPORT_DESTINATION_CONFIG,
} from '@owox/test-utils';
import { EMAIL_PROVIDER_FACADE } from 'src/common/email/shared/email-provider.facade';
import { TypeResolver } from 'src/common/resolver/type-resolver';
import { DataDestinationType } from 'src/data-marts/data-destination-types/enums/data-destination-type.enum';
import { DATA_STORAGE_REPORT_READER_RESOLVER } from 'src/data-marts/data-storage-types/data-storage-providers';
import { DataStorageType } from 'src/data-marts/data-storage-types/enums/data-storage-type.enum';
import { DataMartSchemaProviderFacade } from 'src/data-marts/data-storage-types/facades/data-mart-schema-provider.facade';
import { DataStorageReportReader } from 'src/data-marts/data-storage-types/interfaces/data-storage-report-reader.interface';
import { ReportDataBatch } from 'src/data-marts/dto/domain/report-data-batch.dto';
import { ReportDataDescription } from 'src/data-marts/dto/domain/report-data-description.dto';
import { ReportDataHeader } from 'src/data-marts/dto/domain/report-data-header.dto';
import { CreateViewService } from 'src/data-marts/use-cases/create-view.service';
import { CreateViewCommand } from 'src/data-marts/dto/domain/create-view.command';

// A reader stub for the auto-collapse block below: it answers any query with one fixed row, since
// those assertions are about the run record, never the row content.
function buildAutoCollapseMockReader(): DataStorageReportReader {
  return {
    type: DataStorageType.GOOGLE_BIGQUERY,
    prepareReportData: jest.fn(
      async () => new ReportDataDescription([new ReportDataHeader('landing_page')], 1)
    ),
    readReportDataBatch: jest.fn(async () => new ReportDataBatch([['/home']], null)),
    finalize: jest.fn(async () => undefined),
    getState: jest.fn(() => null),
    initFromState: jest.fn(async () => undefined),
  } as unknown as DataStorageReportReader;
}

function buildMockResolver(
  reader: DataStorageReportReader
): TypeResolver<DataStorageType, DataStorageReportReader> {
  return {
    resolve: jest.fn(async () => reader),
  } as unknown as TypeResolver<DataStorageType, DataStorageReportReader>;
}

// e2e coverage for the output-controls feature on the report API surface
// (limit/filter/sort persistence + class-validator and validator-service
// rejection paths). SQL-emission paths are covered by unit tests in
// abstract-blended-query-builder.spec.ts and bigquery-clause-renderer.spec.ts.
//
// Athena output-controls SQL emission is covered by unit specs
// (athena-clause-renderer.spec.ts, athena-query.builder.spec.ts,
// athena-blended-query-builder.spec.ts). Capability acceptance is asserted in
// output-controls-capability.service.spec.ts. No live-warehouse e2e by design:
// the /generated-sql path calls CreateViewService for a joined SQL-defined data
// mart, which requires real storage credentials — stubbed below, so the tests that
// compose assert SQL shape without ever reaching BigQuery.

describe('Output controls API (e2e)', () => {
  let app: INestApplication;
  let agent: supertest.Agent;
  let dataMartId: string;
  let dataDestinationId: string;
  let reportId: string;

  function expectDisconnectedColumns(res: supertest.Response, unknownColumns: string[]): void {
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('Disconnected columns:');
    expect(res.body.message).toContain(
      'They are missing from the current Data Mart output schema.'
    );
    expect(res.body.errorDetails).toEqual({ unknownColumns, dataMartId });
  }

  // The /generated-sql path reads the main SQL-defined data mart inline, but a joined one
  // through its view (CreateViewService), which needs live credentials: the stub keeps it offline.
  // The one test here that composes asserts SQL SHAPE, not BigQuery execution — same stub the
  // blended full-flow e2e uses.
  const createViewServiceMock = {
    run: jest.fn(async (command: CreateViewCommand) => ({
      fullyQualifiedName: `\`output_controls_test.${command.viewName}\``,
    })),
  };

  beforeAll(async () => {
    const testApp = await createTestApp([
      { provide: CreateViewService, useValue: createViewServiceMock },
      // Only the auto-collapse block below drives a report to completion; the rest of this file
      // composes SQL statically and never reads through this resolver.
      {
        provide: DATA_STORAGE_REPORT_READER_RESOLVER,
        useValue: buildMockResolver(buildAutoCollapseMockReader()),
      },
      // The default EMAIL provider throws on send so a misconfigured deployment fails loud; the
      // block below runs an EMAIL report to completion and cares only about the run record.
      { provide: EMAIL_PROVIDER_FACADE, useValue: { sendEmail: jest.fn(async () => undefined) } },
      // Test storages carry no real config, so actualization would refuse before the run reaches
      // the reader above. Echoing the mart's own schema makes it an identity merge instead.
      {
        provide: DataMartSchemaProviderFacade,
        useValue: {
          getActualDataMartSchema: jest.fn(
            async (dataMart: { schema: unknown }) => dataMart.schema
          ),
        },
      },
    ]);
    app = testApp.app;
    agent = testApp.agent;

    const prereqs = await setupReportPrerequisites(agent);
    dataMartId = prereqs.dataMartId;
    dataDestinationId = prereqs.dataDestinationId;

    await setDataMartSchema(agent, app, dataMartId, {
      type: 'bigquery-data-mart-schema',
      fields: [
        { name: 'col_a', type: 'STRING', mode: 'NULLABLE', status: 'CONNECTED' },
        { name: 'col_b', type: 'STRING', mode: 'NULLABLE', status: 'CONNECTED' },
      ],
    });

    // Seed baseline report. LOOKER_STUDIO destinations use a deterministic
    // UUID v5 derived from (dataMartId, dataDestinationId), so there can be
    // only one such report per pair — subsequent POST attempts collide.
    const createRes = await agent
      .post('/api/reports')
      .set(AUTH_HEADER)
      .send(
        new ReportBuilder()
          .withDataMartId(dataMartId)
          .withDataDestinationId(dataDestinationId)
          .build()
      );
    expect(createRes.status).toBe(201);
    reportId = createRes.body.id;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  it('PUT updates report with limit-only output control and GET returns it', async () => {
    const res = await agent
      .put(`/api/reports/${reportId}`)
      .set(AUTH_HEADER)
      .send({
        title: 'Limit only',
        dataDestinationId,
        destinationConfig: { type: 'looker-studio-config', cacheLifetime: 7200 },
        columnConfig: ['col_a', 'col_b'],
        limitConfig: 1000,
      });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      columnConfig: ['col_a', 'col_b'],
      limitConfig: 1000,
    });

    const getRes = await agent.get(`/api/reports/${reportId}`).set(AUTH_HEADER);
    expect(getRes.status).toBe(200);
    expect(getRes.body).toMatchObject({
      columnConfig: ['col_a', 'col_b'],
      limitConfig: 1000,
    });
  });

  it('PUT accepts a sort on a known column that is not in columnConfig for an ungrouped report', async () => {
    // Without aggregations ORDER BY resolves against the source row, so sorting by a known but
    // unselected column is valid SQL — symmetric with a filter on one.
    const res = await agent
      .put(`/api/reports/${reportId}`)
      .set(AUTH_HEADER)
      .send({
        title: 'Sort by unselected',
        dataDestinationId,
        destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
        columnConfig: ['col_a'],
        sortConfig: [{ column: 'col_b', direction: 'asc' }],
      });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      columnConfig: ['col_a'],
      sortConfig: [{ column: 'col_b', direction: 'asc' }],
    });
  });

  it('PUT rejects a sort on a non-selected column once the report aggregates (SORT_COLUMN_NOT_SELECTED)', async () => {
    const res = await agent
      .put(`/api/reports/${reportId}`)
      .set(AUTH_HEADER)
      .send({
        title: 'Bad grouped sort',
        dataDestinationId,
        destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
        columnConfig: ['col_a'],
        aggregationConfig: [{ column: 'col_a', function: 'COUNT' }],
        sortConfig: [{ column: 'col_b', direction: 'asc' }],
      });

    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('SORT_COLUMN_NOT_SELECTED');
  });

  it('PUT reports an aggregation on a column missing from the schema as a disconnected column', async () => {
    const res = await agent
      .put(`/api/reports/${reportId}`)
      .set(AUTH_HEADER)
      .send({
        title: 'Aggregation on a gone column',
        dataDestinationId,
        destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
        columnConfig: ['col_a', 'col_gone'],
        aggregationConfig: [{ column: 'col_gone', function: 'COUNT' }],
      });

    expectDisconnectedColumns(res, ['col_gone']);
    expect(JSON.stringify(res.body)).not.toContain('AGGREGATION_COLUMN_NOT_SELECTED');
  });

  it('PUT with filter on a column missing from the data mart schema reports disconnected columns', async () => {
    const res = await agent
      .put(`/api/reports/${reportId}`)
      .set(AUTH_HEADER)
      .send({
        title: 'Filter on unknown column',
        dataDestinationId,
        destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
        columnConfig: ['col_a'],
        filterConfig: [{ column: 'definitely_does_not_exist', operator: 'is_empty' }],
      });

    expectDisconnectedColumns(res, ['definitely_does_not_exist']);
  });

  it('PUT rejects limitConfig <= 0 via class-validator @IsPositive', async () => {
    const res = await agent
      .put(`/api/reports/${reportId}`)
      .set(AUTH_HEADER)
      .send({
        title: 'Bad limit',
        dataDestinationId,
        destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
        columnConfig: ['col_a'],
        limitConfig: 0,
      });

    expect(res.status).toBe(400);
  });

  it('PUT rejects limitConfig > 10_000_000 via class-validator @Max', async () => {
    const res = await agent
      .put(`/api/reports/${reportId}`)
      .set(AUTH_HEADER)
      .send({
        title: 'Too big limit',
        dataDestinationId,
        destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
        columnConfig: ['col_a'],
        limitConfig: 99_999_999,
      });

    expect(res.status).toBe(400);
  });

  it('PUT rejects sortConfig with > 10 entries via @ArrayMaxSize', async () => {
    const res = await agent
      .put(`/api/reports/${reportId}`)
      .set(AUTH_HEADER)
      .send({
        title: 'Too many sorts',
        dataDestinationId,
        destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
        columnConfig: ['col_a'],
        sortConfig: Array.from({ length: 11 }, () => ({
          column: 'col_a',
          direction: 'asc',
        })),
      });

    expect(res.status).toBe(400);
  });

  it('PUT clears output controls when nullable fields are set to null', async () => {
    const res = await agent
      .put(`/api/reports/${reportId}`)
      .set(AUTH_HEADER)
      .send({
        title: 'Clear controls',
        dataDestinationId,
        destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
        columnConfig: ['col_a'],
        filterConfig: null,
        sortConfig: null,
        limitConfig: null,
      });

    expect(res.status).toBe(200);
    const getRes = await agent.get(`/api/reports/${reportId}`).set(AUTH_HEADER);
    expect(getRes.status).toBe(200);
    expect(getRes.body.filterConfig).toBeNull();
    expect(getRes.body.sortConfig).toBeNull();
    expect(getRes.body.limitConfig).toBeNull();
  });

  it('PUT pre-join filter on simple report reports disconnected columns', async () => {
    const putRes = await agent
      .put(`/api/reports/${reportId}`)
      .set(AUTH_HEADER)
      .send({
        title: 'Pre-join on simple',
        dataDestinationId,
        destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
        columnConfig: ['col_a'],
        filterConfig: [
          {
            column: 'users__userRole',
            operator: 'eq',
            value: 'admin',
            placement: 'pre-join',
          },
        ],
      });
    expectDisconnectedColumns(putRes, ['users__userRole']);
  });

  it('PUT pre-join filter on home mart column → 400 disconnected (home mart not slicable)', async () => {
    const res = await agent
      .put(`/api/reports/${reportId}`)
      .set(AUTH_HEADER)
      .send({
        title: 'Pre-join on home',
        dataDestinationId,
        destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
        columnConfig: ['col_a'],
        filterConfig: [{ column: 'main__x', operator: 'eq', value: 1, placement: 'pre-join' }],
      });
    // No Zod superRefine on aliasPath="main" in the new model — the unified column
    // name "main__x" is simply not found in the blended field index, so it flows
    // through as a disconnected column (FILTER_COLUMN_UNKNOWN path).
    expectDisconnectedColumns(res, ['main__x']);
  });

  // The READ path is the one with no other coverage: `Report.uniqueCountConfig` runs its stored
  // value back through `UniqueCountConfigSchema` on every load, so a shape the transformer refuses
  // does not reject a bad write — it bricks a report that saved cleanly, with nothing in the
  // editor able to open it again. Both stored shapes have to survive a full round trip (#6792).
  describe('uniqueCountConfig persistence round trip', () => {
    let blendedReportId: string;
    let blendedDestinationId: string;

    beforeAll(async () => {
      const prereqs = await setupBlendedReportPrerequisites(agent);

      // Schemas with a declared primary key on both marts: the main one gates `''`
      // (UNIQUE_COUNT_REQUIRES_PRIMARY_KEY) and the joined one makes `users` an 'available'
      // Unique Count source rather than one the create call refuses.
      const schemas: Array<[string, Record<string, unknown>]> = [
        [
          prereqs.mainDataMartId,
          {
            type: 'bigquery-data-mart-schema',
            fields: [
              {
                name: 'event_id',
                type: 'STRING',
                mode: 'NULLABLE',
                status: 'CONNECTED',
                isPrimaryKey: true,
              },
              { name: 'user_id', type: 'STRING', mode: 'NULLABLE', status: 'CONNECTED' },
              { name: 'amount', type: 'NUMERIC', mode: 'NULLABLE', status: 'CONNECTED' },
            ],
          },
        ],
        [
          prereqs.usersDataMartId,
          {
            type: 'bigquery-data-mart-schema',
            fields: [
              {
                name: 'id',
                type: 'STRING',
                mode: 'NULLABLE',
                status: 'CONNECTED',
                isPrimaryKey: true,
              },
              { name: 'role', type: 'STRING', mode: 'NULLABLE', status: 'CONNECTED' },
            ],
          },
        ],
      ];
      for (const [id, schema] of schemas) {
        await setDataMartSchema(agent, app, id, schema);
      }

      // A LOOKER_STUDIO report id is a UUID v5 of (dataMartId, dataDestinationId), so the
      // prerequisites' own report already owns the pair — a second destination is what makes a
      // POST (rather than a PUT onto that report) possible at all.
      const destRes = await agent
        .post('/api/data-destinations')
        .set(AUTH_HEADER)
        .send(
          new DataDestinationBuilder()
            .withTitle('Unique Count round trip')
            .withType(DataDestinationType.LOOKER_STUDIO)
            .withCredentials({ type: 'looker-studio-credentials' })
            .build()
        );
      expect(destRes.status).toBe(201);
      blendedDestinationId = destRes.body.id;
      await agent
        .put(`/api/data-destinations/${blendedDestinationId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForUse: true, availableForMaintenance: true });

      const createRes = await agent
        .post('/api/reports')
        .set(AUTH_HEADER)
        .send({
          title: 'Joined Unique Count',
          dataMartId: prereqs.mainDataMartId,
          dataDestinationId: blendedDestinationId,
          destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
          columnConfig: ['event_id'],
          uniqueCountConfig: ['', 'users'],
        });
      expect(createRes.status).toBe(201);
      blendedReportId = createRes.body.id;
    }, 120_000);

    const putUniqueCountConfig = (uniqueCountConfig: unknown) =>
      agent
        .put(`/api/reports/${blendedReportId}`)
        .set(AUTH_HEADER)
        .send({
          title: 'Joined Unique Count',
          dataDestinationId: blendedDestinationId,
          destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
          columnConfig: ['event_id'],
          uniqueCountConfig,
        });

    // One test, not four: every write below lands on the same report, so as separate cases they
    // would only pass in declaration order — and `--testNamePattern` or any future randomization
    // would silently reorder them.
    it('round-trips the per-source array, the legacy boolean, an empty list and null', async () => {
      const created = await agent.get(`/api/reports/${blendedReportId}`).set(AUTH_HEADER);
      expect(created.status).toBe(200);
      // Deep equality, not toMatchObject: order and the empty-string main-Data-Mart entry are both
      // load-bearing, and `['']` read back as `true` (or dropped) would be a silent migration.
      expect(created.body.uniqueCountConfig).toEqual(['', 'users']);
      expect(created.body.columnConfig).toEqual(['event_id']);

      expect((await putUniqueCountConfig(true)).status).toBe(200);
      const legacy = await agent.get(`/api/reports/${blendedReportId}`).set(AUTH_HEADER);
      expect(legacy.body.uniqueCountConfig).toBe(true);

      // `[]` is TRUTHY, and the released Google Sheets add-on reads this field as a boolean — so an
      // empty list has to persist as the value every client already reads as "off".
      expect((await putUniqueCountConfig([])).status).toBe(200);
      const emptied = await agent.get(`/api/reports/${blendedReportId}`).set(AUTH_HEADER);
      expect(emptied.body.uniqueCountConfig).toBeNull();

      expect((await putUniqueCountConfig(null)).status).toBe(200);
      const cleared = await agent.get(`/api/reports/${blendedReportId}`).set(AUTH_HEADER);
      expect(cleared.body.uniqueCountConfig).toBeNull();
    });

    // The rule is unit-tested; this pins that it survives the real controller → DTO → validator
    // chain, which is the boundary the metric's whole "selectable and sortable only" contract
    // leans on.
    it('PUT refuses a filter on a joined Unique Count through the real HTTP chain', async () => {
      const res = await agent
        .put(`/api/reports/${blendedReportId}`)
        .set(AUTH_HEADER)
        .send({
          title: 'Joined Unique Count',
          dataDestinationId: blendedDestinationId,
          destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
          columnConfig: ['event_id'],
          uniqueCountConfig: ['users'],
          filterConfig: [{ column: 'users__unique_count', operator: 'eq', value: 5 }],
        });

      expect(res.status).toBe(400);
      expect(res.body.details.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'UNIQUE_COUNT_FILTER_UNSUPPORTED',
            column: 'users__unique_count',
          }),
        ])
      );
    });

    // MCP's add_report copies `fields` straight into the projection, so this used to save clean and
    // fail every subsequent run — after the Google Sheet already existed.
    it('PUT refuses a Unique Count column named in the projection', async () => {
      const res = await agent
        .put(`/api/reports/${blendedReportId}`)
        .set(AUTH_HEADER)
        .send({
          title: 'Joined Unique Count',
          dataDestinationId: blendedDestinationId,
          destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
          columnConfig: ['event_id', 'users__unique_count'],
          uniqueCountConfig: null,
        });

      expect(res.status).toBe(400);
      expect(res.body.details.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'UNIQUE_COUNT_COLUMN_NOT_PROJECTABLE',
            column: 'users__unique_count',
          }),
        ])
      );
    });
  });

  it('PUT rejects filterConfig with > 50 entries via @ArrayMaxSize(50)', async () => {
    const tooMany = Array.from({ length: 51 }, (_, i) => ({
      column: 'col_a',
      operator: 'eq',
      value: `v${i}`,
    }));
    const res = await agent
      .put(`/api/reports/${reportId}`)
      .set(AUTH_HEADER)
      .send({
        title: 'Too many filters',
        dataDestinationId,
        destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
        columnConfig: ['col_a'],
        filterConfig: tooMany,
      });
    expect(res.status).toBe(400);
  });

  // Calculated fields. What http-data.e2e-spec.ts already covers (implicit-all
  // exclusion, explicit selection, AGGREGATION_ON_CALCULATED_FIELD) is not repeated here — this
  // block fills the gaps: the schema-save validation contract itself (§6.2's `{ errors, warnings }`
  // channel, the joined-reference gate) and the composition guards that only a report's own save
  // / read path can exercise. No live warehouse call is needed for any of it: a formula is rejected
  // by OUR parser before a dry run is ever attempted (CalculatedFieldValidatorService only reaches
  // the warehouse once the parser pass is clean), and the tests that compose go through the
  // file-wide CreateViewService stub (see the file-level comment above), so they assert SQL shape
  // rather than BigQuery execution.
  describe('Calculated field — save and composition guards', () => {
    const CTR_FORMULA = 'SUM({{ref field="clicks"}}) / NULLIF(SUM({{ref field="impressions"}}), 0)';
    let cmDataMartId: string;
    let cmDataDestinationId: string;
    let cmReportId: string;

    beforeAll(async () => {
      const prereqs = await setupReportPrerequisites(agent);
      cmDataMartId = prereqs.dataMartId;
      cmDataDestinationId = prereqs.dataDestinationId;

      // Seeded CONNECTED on purpose: later saves carry it forward, and blending drops DISCONNECTED columns.
      await setDataMartSchema(agent, app, cmDataMartId, {
        type: 'bigquery-data-mart-schema',
        fields: [
          { name: 'clicks', type: 'INTEGER', mode: 'NULLABLE', status: 'CONNECTED' },
          { name: 'impressions', type: 'INTEGER', mode: 'NULLABLE', status: 'CONNECTED' },
        ],
      });

      const createRes = await agent
        .post('/api/reports')
        .set(AUTH_HEADER)
        .send(
          new ReportBuilder()
            .withDataMartId(cmDataMartId)
            .withDataDestinationId(cmDataDestinationId)
            .build()
        );
      expect(createRes.status).toBe(201);
      cmReportId = createRes.body.id;
    });

    // Rejected, so it leaves the seeded schema untouched.
    it('PUT schema rejects a formula whose joined path names no source with FORMULA_JOINED_PATH_NOT_FOUND', async () => {
      const res = await agent
        .put(`/api/data-marts/${cmDataMartId}/schema`)
        .set(AUTH_HEADER)
        .send({
          schema: {
            type: 'bigquery-data-mart-schema',
            fields: [
              { name: 'clicks', type: 'INTEGER', mode: 'NULLABLE', status: 'CONNECTED' },
              {
                name: 'ctr',
                type: 'FLOAT',
                mode: 'NULLABLE',
                status: 'CONNECTED',
                calculated: {
                  formula: 'SUM({{ref path="orders" field="revenue"}})',
                  level: 'metric',
                },
              },
            ],
          },
        });

      expect(res.status).toBe(400);
      expect(res.body.errorDetails.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'FORMULA_JOINED_PATH_NOT_FOUND',
            field: 'ctr',
          }),
        ])
      );
    });

    // Every later test in this block reads the schema THIS save leaves behind.
    it('PUT schema accepts a valid own-Data-Mart formula, stamps it skipped (no storage configured), and returns the warning on the wire', async () => {
      const res = await agent
        .put(`/api/data-marts/${cmDataMartId}/schema`)
        .set(AUTH_HEADER)
        .send({
          schema: {
            type: 'bigquery-data-mart-schema',
            fields: [
              { name: 'clicks', type: 'INTEGER', mode: 'NULLABLE', status: 'CONNECTED' },
              { name: 'impressions', type: 'INTEGER', mode: 'NULLABLE', status: 'CONNECTED' },
              {
                name: 'ctr',
                type: 'FLOAT',
                mode: 'NULLABLE',
                status: 'CONNECTED',
                calculated: { formula: CTR_FORMULA, level: 'metric' },
              },
            ],
          },
        });

      expect(res.status).toBe(200);
      // §6.2: the save response carries `{ errors, warnings }` on the wire, not only internally.
      // This test's storage was created via POST /api/data-storages with no config, so the dry run
      // is skipped rather than attempted — that must surface as a warning, not a
      // silent pass.
      expect(res.body.warnings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: 'FORMULA_WAREHOUSE_CHECK_SKIPPED', field: 'ctr' }),
        ])
      );
      // Decision 9: the stamp is PERSISTED on the field, not only returned once — a later save
      // must be able to tell it still needs re-checking.
      const ctrField = res.body.schema.fields.find((f: { name: string }) => f.name === 'ctr');
      expect(ctrField.calculated.warehouseValidation).toBe('skipped');
    });

    // Canonicalization is what lets the WEB reader stay a strict, simple pattern instead of
    // reimplementing the Handlebars grammar: `CalculatedFieldValidatorService.validate` rewrites
    // every tag through `serializeFormulaReference` IN PLACE, on the very object the save then
    // persists. Nothing pinned that seam end-to-end — `validate` is mocked in every
    // update-data-mart-schema.service.spec.ts test, so wrapping its argument in `structuredClone`
    // (which the method's own docstring invites: "a caller that must not mutate its input should
    // pass a deep copy") leaves the whole unit suite green while persisting the raw text, after
    // which the strict web reader shows the analyst `{{ref …}}` tags. This save submits the tag
    // spellings a non-web client can legitimately produce — extra whitespace, single quotes, an
    // unknown extra key — and asserts what comes back is the one canonical spelling.
    it('PUT schema persists a non-canonical formula in canonical spelling', async () => {
      const res = await agent
        .put(`/api/data-marts/${cmDataMartId}/schema`)
        .set(AUTH_HEADER)
        .send({
          schema: {
            type: 'bigquery-data-mart-schema',
            fields: [
              { name: 'clicks', type: 'INTEGER', mode: 'NULLABLE', status: 'CONNECTED' },
              { name: 'impressions', type: 'INTEGER', mode: 'NULLABLE', status: 'CONNECTED' },
              {
                name: 'ctr',
                type: 'FLOAT',
                mode: 'NULLABLE',
                status: 'CONNECTED',
                calculated: {
                  formula:
                    "SUM({{ref   field='clicks'  }}) / " +
                    'NULLIF(SUM({{ref field="impressions" note="ignored"}}), 0)',
                  level: 'metric',
                },
              },
            ],
          },
        });

      expect(res.status).toBe(200);
      const ctrField = res.body.schema.fields.find((f: { name: string }) => f.name === 'ctr');
      // Byte-for-byte the canonical form, which is also exactly what the previous save left
      // behind — so the tests after this one still read the schema they expect.
      expect(ctrField.calculated.formula).toBe(CTR_FORMULA);
    });

    it('PUT report rejects a date-trunc naming the calculated field with CALCULATED_FIELD_AS_DIMENSION', async () => {
      const res = await agent
        .put(`/api/reports/${cmReportId}`)
        .set(AUTH_HEADER)
        .send({
          title: 'Metric as dimension',
          dataDestinationId: cmDataDestinationId,
          destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
          columnConfig: ['ctr'],
          dateTruncConfig: [{ column: 'ctr', unit: 'DAY' }],
        });

      expect(res.status).toBe(400);
      expect(res.body.details.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: 'CALCULATED_FIELD_AS_DIMENSION', column: 'ctr' }),
        ])
      );
    });

    it('GET output-schema gives each selected calculated metric its rollup functions', async () => {
      const schemaRes = await agent
        .put(`/api/data-marts/${cmDataMartId}/schema`)
        .set(AUTH_HEADER)
        .send({
          schema: {
            type: 'bigquery-data-mart-schema',
            fields: [
              { name: 'clicks', type: 'INTEGER', mode: 'NULLABLE', status: 'CONNECTED' },
              { name: 'impressions', type: 'INTEGER', mode: 'NULLABLE', status: 'CONNECTED' },
              {
                name: 'ctr',
                type: 'FLOAT',
                mode: 'NULLABLE',
                status: 'CONNECTED',
                calculated: { formula: CTR_FORMULA, level: 'metric' },
              },
              {
                name: 'total_clicks',
                type: 'INTEGER',
                mode: 'NULLABLE',
                status: 'CONNECTED',
                calculated: { formula: 'SUM({{ref field="clicks"}})', level: 'metric' },
              },
            ],
          },
        });
      expect(schemaRes.status).toBe(200);

      const reportRes = await agent
        .put(`/api/reports/${cmReportId}`)
        .set(AUTH_HEADER)
        .send({
          title: 'Rollup functions',
          dataDestinationId: cmDataDestinationId,
          destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
          columnConfig: ['total_clicks', 'ctr'],
        });
      expect(reportRes.status).toBe(200);

      const res = await agent.get(`/api/reports/${cmReportId}/output-schema`).set(AUTH_HEADER);

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(2);
      expect(res.body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'total_clicks',
            calculatedFieldLevel: 'metric',
            rollupAggregations: ['SUM'],
          }),
          expect.objectContaining({
            name: 'ctr',
            calculatedFieldLevel: 'metric',
            rollupAggregations: [],
          }),
        ])
      );
    });

    // The value is derived on each read, so a save that sends one back changes nothing.
    it('GET data mart derives the rollup functions and ignores the ones a save sends', async () => {
      const schemaRes = await agent
        .put(`/api/data-marts/${cmDataMartId}/schema`)
        .set(AUTH_HEADER)
        .send({
          schema: {
            type: 'bigquery-data-mart-schema',
            fields: [
              { name: 'clicks', type: 'INTEGER', mode: 'NULLABLE', status: 'CONNECTED' },
              { name: 'impressions', type: 'INTEGER', mode: 'NULLABLE', status: 'CONNECTED' },
              {
                name: 'ctr',
                type: 'FLOAT',
                mode: 'NULLABLE',
                status: 'CONNECTED',
                calculated: { formula: CTR_FORMULA, level: 'metric' },
              },
              {
                name: 'total_clicks',
                type: 'INTEGER',
                mode: 'NULLABLE',
                status: 'CONNECTED',
                calculated: {
                  formula: 'SUM({{ref field="clicks"}})',
                  level: 'metric',
                  rollupAggregations: ['MAX'],
                },
              },
            ],
          },
        });
      expect(schemaRes.status).toBe(200);

      const res = await agent.get(`/api/data-marts/${cmDataMartId}`).set(AUTH_HEADER);

      expect(res.status).toBe(200);
      const fields = res.body.schema.fields as { name: string; calculated?: object }[];
      expect(fields.find(f => f.name === 'total_clicks')?.calculated).toMatchObject({
        level: 'metric',
        rollupAggregations: ['SUM'],
      });
      expect(fields.find(f => f.name === 'ctr')?.calculated).toMatchObject({
        level: 'metric',
        rollupAggregations: [],
      });
    });
  });

  // A main-owner calculated field on a report that ALSO spans a joined Data Mart. Forced onto
  // the blended path here via a joined Unique Count, mirroring the `uniqueCountConfig persistence
  // round trip` block above.
  describe('Calculated field — on a blended report', () => {
    const CTR_FORMULA = 'SUM({{ref field="clicks"}}) / NULLIF(SUM({{ref field="impressions"}}), 0)';
    let blendMainDataMartId: string;
    let blendDestinationId: string;
    let blendReportId: string;

    beforeAll(async () => {
      const prereqs = await setupBlendedReportPrerequisites(agent);
      blendMainDataMartId = prereqs.mainDataMartId;

      await setDataMartSchema(agent, app, prereqs.mainDataMartId, {
        type: 'bigquery-data-mart-schema',
        fields: [
          { name: 'clicks', type: 'INTEGER', mode: 'NULLABLE', status: 'CONNECTED' },
          { name: 'impressions', type: 'INTEGER', mode: 'NULLABLE', status: 'CONNECTED' },
          {
            name: 'ctr',
            type: 'FLOAT',
            mode: 'NULLABLE',
            status: 'CONNECTED',
            calculated: { formula: CTR_FORMULA, level: 'metric' },
          },
        ],
      });

      // A declared primary key is what makes `users` an available Unique Count source at all.
      await setDataMartSchema(agent, app, prereqs.usersDataMartId, {
        type: 'bigquery-data-mart-schema',
        fields: [
          { name: 'id', type: 'STRING', mode: 'NULLABLE', status: 'CONNECTED', isPrimaryKey: true },
        ],
      });

      // A fresh destination: the prerequisites' own report already owns the
      // (mainDataMartId, dataDestinationId) pair used by its deterministic LOOKER_STUDIO UUID.
      const destRes = await agent
        .post('/api/data-destinations')
        .set(AUTH_HEADER)
        .send(
          new DataDestinationBuilder()
            .withTitle('Calculated field on blended')
            .withType(DataDestinationType.LOOKER_STUDIO)
            .withCredentials({ type: 'looker-studio-credentials' })
            .build()
        );
      expect(destRes.status).toBe(201);
      blendDestinationId = destRes.body.id;
      await agent
        .put(`/api/data-destinations/${blendDestinationId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForUse: true, availableForMaintenance: true });
    }, 120_000);

    // The save-time refusal is gone: the blended builder now renders the metric from its stored
    // formula, at the same grain as the joined aggregates beside it.
    it('POST report accepts the metric beside a joined Unique Count', async () => {
      const res = await agent
        .post('/api/reports')
        .set(AUTH_HEADER)
        .send({
          title: 'Metric on blended',
          dataMartId: blendMainDataMartId,
          dataDestinationId: blendDestinationId,
          destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
          columnConfig: ['ctr'],
          uniqueCountConfig: ['users'],
        });

      expect(res.status).toBe(201);
      blendReportId = res.body.id;
    });

    // Composition, not just the save: the whole pipeline (validator → decision → blended builder)
    // has to put the substituted formula in the outer SELECT and the columns it reads in the main
    // CTE, beside the joined Unique Count that forced the blended path in the first place.
    it('GET generated-sql renders the substituted formula beside the joined Unique Count', async () => {
      const res = await agent.get(`/api/reports/${blendReportId}/generated-sql`).set(AUTH_HEADER);

      expect(res.status).toBe(200);
      const sql = res.body.sql as string;
      expect(sql).toContain('SUM(main.clicks) / NULLIF(SUM(main.impressions), 0) AS `ctr`');
      expect(sql).toContain('users__unique_count');
      const mainCte = /main AS \(([\s\S]+?)\n {2}\)/m.exec(sql);
      expect(mainCte).not.toBeNull();
      expect(mainCte![1]).toContain('clicks');
      expect(mainCte![1]).toContain('impressions');
      // A metric is already an aggregate, and it is the only projected column here — so the outer
      // query groups by nothing at all. (Every CTE above it has a GROUP BY of its own.)
      const outerQuery = sql.slice(sql.lastIndexOf('\nSELECT\n'));
      expect(outerQuery).toContain('AS `ctr`');
      expect(outerQuery).not.toContain('GROUP BY');
    });

    // Sorting by a metric is supported — `validateSort` only asks that the column be
    // selected. So this saves, and then every
    // run, Looker fetch and HTTP-Data stream has to work: `ctr` is an outer-SELECT alias, and
    // seeding the builder's referenced columns from the sort put it in the main raw CTE's
    // projection, failing at the warehouse with `Unrecognized name: ctr`.
    // The sort orders by the metric's CAST EXPRESSION rather than its bare alias: a sort is a
    // comparison, so the declared type reaches it the same way it reaches a filter, and ordering
    // the alias sorted a FLOAT-declared formula's text — under a LIMIT a different ROW SET, not a
    // different order. The alias cannot simply be wrapped, because Redshift resolves an output
    // name only as a bare ORDER BY term. What this test is really about is unchanged and asserted
    // below: the metric's NAME must stay out of the main raw CTE.
    it('PUT report accepts a sort on the metric, and the SQL orders by its cast expression', async () => {
      const putRes = await agent
        .put(`/api/reports/${blendReportId}`)
        .set(AUTH_HEADER)
        .send({
          title: 'Metric sorted on blended',
          dataDestinationId: blendDestinationId,
          destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
          columnConfig: ['ctr'],
          uniqueCountConfig: ['users'],
          sortConfig: [{ column: 'ctr', direction: 'desc' }],
        });
      expect(putRes.status).toBe(200);

      const res = await agent.get(`/api/reports/${blendReportId}/generated-sql`).set(AUTH_HEADER);

      expect(res.status).toBe(200);
      const sql = res.body.sql as string;
      const mainCte = /main AS \(([\s\S]+?)\n {2}\)/m.exec(sql);
      expect(mainCte).not.toBeNull();
      expect(mainCte![1]).not.toContain('ctr');
      expect(sql).toContain(
        'ORDER BY\n  CAST((SUM(main.clicks) / NULLIF(SUM(main.impressions), 0)) AS FLOAT64) DESC'
      );
      expect(sql).not.toContain('ORDER BY\n  `ctr` DESC');
    });

    // The flat path this Data Mart's reports took before still works: same mart, same metric,
    // nothing reaching a joined source.
    it('PUT report accepts the metric when the report reaches no joined source', async () => {
      const res = await agent
        .put(`/api/reports/${blendReportId}`)
        .set(AUTH_HEADER)
        .send({
          title: 'Metric on the flat path',
          dataDestinationId: blendDestinationId,
          destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
          columnConfig: ['clicks', 'ctr'],
        });

      expect(res.status).toBe(200);
    });

    // Filtering by a metric ships. The published reason for the old refusal
    // described an ALIAS, and a predicate's left-hand side here is already an opaque SQL string —
    // the LHS is the field's own formula, measured compiling identically on all five storages.
    // Asserted on the BLENDED shape (the joined Unique Count) because that is the path where the
    // plan has furthest to travel: the rule reaches `renderHaving` through the blended builder,
    // and without the plan the builder refuses by name rather than emitting a wrong predicate.
    it('PUT report accepts a filter on the calculated field, and HAVING compares the formula', async () => {
      const putRes = await agent
        .put(`/api/reports/${blendReportId}`)
        .set(AUTH_HEADER)
        .send({
          title: 'Metric filter',
          dataDestinationId: blendDestinationId,
          destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
          columnConfig: ['clicks', 'ctr'],
          uniqueCountConfig: ['users'],
          filterConfig: [{ column: 'ctr', operator: 'gt', value: 0.5 }],
        });
      expect(putRes.status).toBe(200);

      const res = await agent.get(`/api/reports/${blendReportId}/generated-sql`).set(AUTH_HEADER);

      expect(res.status).toBe(200);
      const sql = res.body.sql as string;
      // Both sides carry the field's DECLARED type — over the whole HTTP path,
      // so the schema's `FLOAT` reaches the comparison rather than the value's JS type deciding it.
      expect(sql).toContain(
        'HAVING CAST((SUM(main.clicks) / NULLIF(SUM(main.impressions), 0)) AS FLOAT64) > ' +
          'CAST(0.5 AS FLOAT64)'
      );
      // Never the field's own name: `ctr` is an outer SELECT alias, not a column of any CTE.
      expect(sql).not.toContain('HAVING main.ctr');
    });
  });

  // `RunReportService` and `GetReportGeneratedSqlService` are the only two callers that opt in;
  // every other caller of the same composition path must keep seeing the raw projection. The
  // HTTP Data test below is that negative pin, on the very same column shape.
  describe('Auto-collapse duplicates on execution', () => {
    let acDataMartId: string;
    let acDataDestinationId: string;

    beforeAll(async () => {
      const prereqs = await setupReportPrerequisites(agent, DataDestinationType.EMAIL);
      acDataMartId = prereqs.dataMartId;
      acDataDestinationId = prereqs.dataDestinationId;

      await setDataMartSchema(agent, app, acDataMartId, {
        type: 'bigquery-data-mart-schema',
        fields: [
          { name: 'landing_page', type: 'STRING', mode: 'NULLABLE', status: 'CONNECTED' },
          { name: 'sessions', type: 'INTEGER', mode: 'NULLABLE', status: 'CONNECTED' },
        ],
      });
    });

    // POST then PUT: the base fields UpdateReportRequestApiDto requires must travel alongside the
    // output controls under test.
    async function createAutoCollapseReport(extra: Record<string, unknown> = {}): Promise<string> {
      const createRes = await agent
        .post('/api/reports')
        .set(AUTH_HEADER)
        .send(
          new ReportBuilder()
            .withDataMartId(acDataMartId)
            .withDataDestinationId(acDataDestinationId)
            .withDestinationConfig(EMAIL_REPORT_DESTINATION_CONFIG)
            .build()
        );
      expect(createRes.status).toBe(201);
      const id = createRes.body.id;
      const put = await agent
        .put(`/api/reports/${id}`)
        .set(AUTH_HEADER)
        .send({
          title: 'Auto-collapse report',
          dataDestinationId: acDataDestinationId,
          destinationConfig: EMAIL_REPORT_DESTINATION_CONFIG,
          columnConfig: ['landing_page', 'sessions'],
          aggregationConfig: null,
          ...extra,
        });
      expect(put.status).toBe(200);
      return id;
    }

    it('collapses duplicates on a run and records what it applied', async () => {
      const reportId = await createAutoCollapseReport();

      const before = await agent.get(`/api/reports/${reportId}`).set(AUTH_HEADER);
      expect(before.status).toBe(200);
      const runsCountBefore = before.body.runsCount as number;

      const trigger = await agent.post(`/api/reports/${reportId}/run`).set(AUTH_HEADER);
      expect(trigger.status).toBe(201);

      await waitForReportCompletion({ agent, reportId, runsCountBefore });

      const runsRes = await agent.get(`/api/data-marts/${acDataMartId}/runs`).set(AUTH_HEADER);
      expect(runsRes.status).toBe(200);
      const run = (runsRes.body.runs as Array<Record<string, unknown>>).find(
        r => r.reportId === reportId
      );
      expect(run).toBeDefined();
      const reportDefinition = run!.reportDefinition as {
        executionSqlQuery?: string;
        outputConfig?: { autoAppliedAggregations?: unknown };
      };
      expect(reportDefinition.executionSqlQuery).toContain('GROUP BY');
      expect(reportDefinition.outputConfig?.autoAppliedAggregations).toEqual([
        { column: 'sessions', function: 'SUM' },
      ]);
    }, 60_000);

    // The second opt-in: the preview and the run must never disagree.
    it('shows the collapsed query in the Generated SQL preview', async () => {
      const reportId = await createAutoCollapseReport();

      const res = await agent.get(`/api/reports/${reportId}/generated-sql`).set(AUTH_HEADER);

      expect(res.status).toBe(200);
      expect(res.body.sql as string).toContain('GROUP BY');
    });

    // A dimensions-only projection collapses via `SELECT DISTINCT` — the sibling branch of
    // `AutoCollapsePlan` the two tests above never exercise.
    it('collapses via SELECT DISTINCT for a dimensions-only projection, on the run', async () => {
      const reportId = await createAutoCollapseReport({ columnConfig: ['landing_page'] });

      const before = await agent.get(`/api/reports/${reportId}`).set(AUTH_HEADER);
      expect(before.status).toBe(200);
      const runsCountBefore = before.body.runsCount as number;

      const trigger = await agent.post(`/api/reports/${reportId}/run`).set(AUTH_HEADER);
      expect(trigger.status).toBe(201);

      await waitForReportCompletion({ agent, reportId, runsCountBefore });

      const runsRes = await agent.get(`/api/data-marts/${acDataMartId}/runs`).set(AUTH_HEADER);
      expect(runsRes.status).toBe(200);
      const run = (runsRes.body.runs as Array<Record<string, unknown>>).find(
        r => r.reportId === reportId
      );
      expect(run).toBeDefined();
      const reportDefinition = run!.reportDefinition as {
        executionSqlQuery?: string;
        outputConfig?: unknown;
      };
      expect(reportDefinition.executionSqlQuery).toContain('SELECT DISTINCT');
      // A DISTINCT collapse renames nothing and aggregates nothing, but it did change the
      // delivered row count — so it is recorded, and with a real field rather than the empty
      // container that would read as "output controls in force".
      expect(reportDefinition.outputConfig).toEqual({ autoAppliedDistinct: true });
    }, 60_000);

    // A sort outside the projection is valid SQL only while the report stays ungrouped, and both
    // the validator and the picker deliberately permit it. Collapsing would emit
    // `SELECT DISTINCT landing_page … ORDER BY src.sessions`, which every dialect rejects — so the
    // resolver refuses the collapse and the run still succeeds.
    it('keeps a report whose sort names an unprojected column running, uncollapsed', async () => {
      const reportId = await createAutoCollapseReport({
        columnConfig: ['landing_page'],
        sortConfig: [{ column: 'sessions', direction: 'desc' }],
      });

      const before = await agent.get(`/api/reports/${reportId}`).set(AUTH_HEADER);
      expect(before.status).toBe(200);
      const runsCountBefore = before.body.runsCount as number;

      const trigger = await agent.post(`/api/reports/${reportId}/run`).set(AUTH_HEADER);
      expect(trigger.status).toBe(201);

      const completed = await waitForReportCompletion({ agent, reportId, runsCountBefore });
      expect(completed.lastRunStatus).toBe('SUCCESS');

      const runsRes = await agent.get(`/api/data-marts/${acDataMartId}/runs`).set(AUTH_HEADER);
      expect(runsRes.status).toBe(200);
      const run = (runsRes.body.runs as Array<Record<string, unknown>>).find(
        r => r.reportId === reportId
      );
      expect(run).toBeDefined();
      const reportDefinition = run!.reportDefinition as {
        executionSqlQuery?: string;
        outputConfig?: { autoAppliedAggregations?: unknown };
      };
      // The sort itself is untouched — refusing the collapse must not also reorder the rows.
      expect(reportDefinition.executionSqlQuery).toContain('ORDER BY');
      expect(reportDefinition.executionSqlQuery).not.toContain('SELECT DISTINCT');
      expect(reportDefinition.executionSqlQuery).not.toContain('GROUP BY');
      expect(reportDefinition.outputConfig?.autoAppliedAggregations).toBeUndefined();
    }, 60_000);

    it('leaves an ad-hoc HTTP Data stream of the same report shape uncollapsed', async () => {
      // Report-level HTTP Data records `executionSqlQuery` for every read. The `limitConfig`
      // makes the composed SQL here come from the composer without auto-collapse's help.
      const reportId = await createAutoCollapseReport({ limitConfig: 1000 });

      const res = await agent
        .get(`/api/external/http-data/reports/${reportId}.ndjson`)
        .set(AUTH_HEADER);
      expect(res.status).toBe(200);
      const runId = res.headers['x-owox-run-id'];
      expect(runId).toBeDefined();

      const run = await agent.get(`/api/data-marts/${acDataMartId}/runs/${runId}`).set(AUTH_HEADER);
      expect(run.status).toBe(200);
      const executedSql = run.body.additionalParams?.httpData?.executionSqlQuery as
        | string
        | undefined;
      expect(executedSql).toEqual(expect.any(String));
      expect(executedSql).not.toContain('GROUP BY');
      expect(executedSql).not.toContain('SELECT DISTINCT');
    });
  });
});
