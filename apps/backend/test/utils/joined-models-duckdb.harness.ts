import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { BadRequestException, INestApplication } from '@nestjs/common';
import * as supertest from 'supertest';
import { AUTH_HEADER, closeTestApp, createTestApp } from '@owox/test-utils';
import { TypeResolver } from '../../src/common/resolver/type-resolver';
import { columnFilterWithoutCalculatedFields } from '../../src/data-marts/calculated-fields/calculated-field.utils';
import { DATA_STORAGE_REPORT_READER_RESOLVER } from '../../src/data-marts/data-storage-types/data-storage-providers';
import { DataMartSchemaField } from '../../src/data-marts/data-storage-types/data-mart-schema.type';
import { DataStorageType } from '../../src/data-marts/data-storage-types/enums/data-storage-type.enum';
import { DataStorageReportReader } from '../../src/data-marts/data-storage-types/interfaces/data-storage-report-reader.interface';
import { ReportLikeReadPlan } from '../../src/data-marts/dto/domain/report-like-read-plan';
import { AggregateFunction } from '../../src/data-marts/dto/schemas/aggregate-function.schema';
import { ReportAggregateFunction } from '../../src/data-marts/dto/schemas/aggregate-function.schema';
import { aggregatedColumnLabel } from '../../src/data-marts/dto/schemas/aggregation-labels';
import { BlendedFieldsConfig } from '../../src/data-marts/dto/schemas/blended-fields-config.schema';
import { BlendableSchemaAccessor } from '../../src/data-marts/services/blendable-schema.service';
import { buildBlendedFieldUnifiedName } from '../../src/data-marts/services/blended-field-name';
import { BlendedReportDataService } from '../../src/data-marts/services/blended-report-data.service';
import { DataMartService } from '../../src/data-marts/services/data-mart.service';
import { OutputControlsValidatorService } from '../../src/data-marts/services/output-controls-validator.service';
import { ReportSqlComposerService } from '../../src/data-marts/services/report-sql-composer.service';

// The test token's identity: what the real run path builds as its accessor.
export const PROJECT_ID = '0';
export const ACCESSOR: BlendableSchemaAccessor = { userId: '0', roles: ['admin'] };
export const NULL_KEY = 'null';

export type Row = Record<string, unknown>;
export type DuckType = 'VARCHAR' | 'BIGINT' | 'DOUBLE' | 'BOOLEAN' | 'DATE' | 'TIMESTAMP';
export type Cell = string | number | boolean | null;
export interface MartSchema {
  type: string;
  fields: DataMartSchemaField[];
}
export interface Mart {
  id: string;
  schema: MartSchema;
}
export type ReportControls = Partial<Omit<ReportLikeReadPlan, 'dataMart'>>;

export interface Harness {
  app: INestApplication;
  agent: supertest.Agent;
  storageId: string;
  duckDataDir: string;
  composer: ReportSqlComposerService;
  blendedReportData: BlendedReportDataService;
  validator: OutputControlsValidatorService;
  dataMartService: DataMartService;
  readerResolver: TypeResolver<DataStorageType, DataStorageReportReader>;
}

// ── App and storage ──

// Call once per spec file.
export async function bootHarness(tempPrefix = 'owox-joined-models-e2e-'): Promise<Harness> {
  // Read at boot by ConfigService, so it must be set before createTestApp().
  const duckDataDir = fs.mkdtempSync(path.join(os.tmpdir(), tempPrefix));
  process.env.DUCKDB_DATA_DIR = duckDataDir;
  const { app, agent } = await createTestApp();
  // supertest's own listen(0) binds all interfaces but calls 127.0.0.1, where a local process can own that port.
  await app.listen(0, '127.0.0.1');
  const storageId = await createDuckDbStorage(agent);
  return {
    app,
    agent,
    storageId,
    duckDataDir,
    composer: app.get(ReportSqlComposerService),
    blendedReportData: app.get(BlendedReportDataService),
    validator: app.get(OutputControlsValidatorService),
    dataMartService: app.get(DataMartService),
    readerResolver: app.get(DATA_STORAGE_REPORT_READER_RESOLVER),
  };
}

// Safe after a failed boot.
export async function closeHarness(h: Harness | undefined): Promise<void> {
  if (h?.app) await closeTestApp(h.app);
  if (h?.duckDataDir) fs.rmSync(h.duckDataDir, { recursive: true, force: true });
  delete process.env.DUCKDB_DATA_DIR;
}

export async function createDuckDbStorage(agent: supertest.Agent): Promise<string> {
  const storage = await agent.post('/api/data-storages').set(AUTH_HEADER).send({ type: 'DUCKDB' });
  expect(storage.status).toBe(201);
  await agent
    .put(`/api/data-storages/${storage.body.id}/availability`)
    .set(AUTH_HEADER)
    .send({ availableForUse: true, availableForMaintenance: true })
    .expect(204);
  return storage.body.id;
}

// ── Data Marts, relationships, calculated fields, Join Settings ──

function literalOf(cell: Cell): string {
  if (cell === null) return 'NULL';
  if (typeof cell === 'boolean') return cell ? 'TRUE' : 'FALSE';
  if (typeof cell === 'number') return String(cell);
  return `'${cell.replace(/'/g, "''")}'`;
}

// Every cell is cast, so a NULL or an integer literal keeps the declared column type.
export function valuesSql(
  columns: readonly (readonly [string, DuckType])[],
  rows: readonly (readonly Cell[])[]
): string {
  const tuples = rows.map(row => {
    expect(row).toHaveLength(columns.length);
    return `(${row.map((cell, i) => `CAST(${literalOf(cell)} AS ${columns[i][1]})`).join(', ')})`;
  });
  return `SELECT * FROM (VALUES ${tuples.join(', ')}) t(${columns.map(c => c[0]).join(', ')})`;
}

export async function currentSchemaOf(h: Harness, martId: string): Promise<MartSchema> {
  const entity = await h.dataMartService.getByIdAndProjectId(martId, PROJECT_ID);
  return JSON.parse(JSON.stringify(entity.schema)) as MartSchema;
}

// The schema is actualized from the warehouse, as for a user's SQL Data Mart.
export async function createSqlMart(
  h: Harness,
  title: string,
  sqlQuery: string,
  options: { primaryKey?: readonly string[] } = {}
): Promise<Mart> {
  const created = await h.agent
    .post('/api/data-marts')
    .set(AUTH_HEADER)
    .send({ title, storageId: h.storageId });
  expect(created.status).toBe(201);
  const id: string = created.body.id;

  const definition = await h.agent
    .put(`/api/data-marts/${id}/definition`)
    .set(AUTH_HEADER)
    .send({ definitionType: 'SQL', definition: { sqlQuery } });
  expect(definition.status).toBe(200);
  const published = await h.agent.put(`/api/data-marts/${id}/publish`).set(AUTH_HEADER);
  expect(published.status).toBe(200);
  await h.agent
    .put(`/api/data-marts/${id}/availability`)
    .set(AUTH_HEADER)
    .send({ availableForReporting: true, availableForMaintenance: true })
    .expect(204);

  const entity = await h.dataMartService.getByIdAndProjectId(id, PROJECT_ID);
  await h.dataMartService.actualizeSchemaInEntity(entity);
  await h.dataMartService.save(entity);
  let schema = await currentSchemaOf(h, id);
  expect(schema.fields.length).toBeGreaterThan(0);

  if (options.primaryKey?.length) {
    const keys = new Set(options.primaryKey);
    const res = await putSchema(h, id, {
      ...schema,
      fields: schema.fields.map(f => ({ ...f, isPrimaryKey: keys.has(f.name) })),
    });
    expect(res.status).toBe(200);
    schema = await currentSchemaOf(h, id);
  }
  return { id, schema };
}

// [source field, target field]
export type JoinPair = readonly [string, string];

export async function relate(
  h: Harness,
  sourceId: string,
  targetId: string,
  alias: string,
  keys: string | readonly JoinPair[]
): Promise<string> {
  const pairs: readonly JoinPair[] = typeof keys === 'string' ? [[keys, keys]] : keys;
  const res = await h.agent
    .post(`/api/data-marts/${sourceId}/relationships`)
    .set(AUTH_HEADER)
    .send({
      targetDataMartId: targetId,
      targetAlias: alias,
      joinConditions: pairs.map(([sourceFieldName, targetFieldName]) => ({
        sourceFieldName,
        targetFieldName,
      })),
    });
  if (res.status !== 201) console.error('relationship failed:', JSON.stringify(res.body));
  expect(res.status).toBe(201);
  return res.body.id;
}

// No `level`: the backend derives it from the formula.
export function calculatedField(
  name: string,
  type: DuckType,
  formula: string,
  extra: Partial<DataMartSchemaField> = {}
): DataMartSchemaField {
  return {
    name,
    type,
    status: 'CONNECTED',
    isPrimaryKey: false,
    isHiddenForReporting: false,
    ...extra,
    calculated: { formula },
  } as DataMartSchemaField;
}

export async function putSchema(
  h: Harness,
  martId: string,
  schema: MartSchema
): Promise<supertest.Response> {
  return h.agent.put(`/api/data-marts/${martId}/schema`).set(AUTH_HEADER).send({ schema });
}

export async function saveCalculatedFields(
  h: Harness,
  martId: string,
  fields: readonly DataMartSchemaField[],
  levels: Record<string, 'column' | 'metric'>
): Promise<DataMartSchemaField[]> {
  const res = await trySaveCalculatedFields(h, martId, fields);
  if (res.status !== 200) console.error('schema save failed:', JSON.stringify(res.body, null, 2));
  expect(res.status).toBe(200);
  const saved = res.body.schema.fields as DataMartSchemaField[];
  for (const [name, level] of Object.entries(levels)) {
    const calculated = saved.find(f => f.name === name)?.calculated;
    expect(`${name}: ${calculated?.level}, ${calculated?.warehouseValidation}`).toBe(
      `${name}: ${level}, passed`
    );
  }
  return saved;
}

export async function trySaveCalculatedFields(
  h: Harness,
  martId: string,
  fields: readonly DataMartSchemaField[]
): Promise<supertest.Response> {
  const current = await currentSchemaOf(h, martId);
  const names = new Set(fields.map(f => f.name));
  return putSchema(h, martId, {
    ...current,
    fields: [...current.fields.filter(f => !names.has(f.name)), ...fields],
  });
}

export function errorCodesOf(body: unknown): string[] {
  const codes: string[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') {
      for (const [key, inner] of Object.entries(value)) {
        if (key === 'code' && typeof inner === 'string') codes.push(inner);
        else walk(inner);
      }
    }
  };
  walk(body);
  return codes;
}

export async function setJoinSettings(
  h: Harness,
  mainId: string,
  config: BlendedFieldsConfig
): Promise<void> {
  const res = await h.agent
    .put(`/api/data-marts/${mainId}/blended-fields-config`)
    .set(AUTH_HEADER)
    .send({ blendedFieldsConfig: config });
  if (res.status !== 200) console.error('Join Settings failed:', JSON.stringify(res.body));
  expect(res.status).toBe(200);
}

// Keeps every other setting; `undefined` removes the override, so the type default applies.
export async function setJoinAggregate(
  h: Harness,
  mainId: string,
  aliasPath: string,
  field: string,
  aggregateFunction: AggregateFunction | undefined
): Promise<void> {
  const entity = await h.dataMartService.getByIdAndProjectId(mainId, PROJECT_ID);
  const config: BlendedFieldsConfig = JSON.parse(
    JSON.stringify(entity.blendedFieldsConfig ?? { sources: [] })
  );
  let source = config.sources.find(s => s.path === aliasPath);
  if (!source) {
    source = { path: aliasPath };
    config.sources.push(source);
  }
  const override = { ...(source.fields?.[field] ?? {}) };
  delete override.aggregateFunction;
  if (aggregateFunction) override.aggregateFunction = aggregateFunction;
  source.fields = { ...(source.fields ?? {}), [field]: override };
  await setJoinSettings(h, mainId, config);
}

// ── The read path: the same services and option pairing RunReportService uses ──

export async function reportOn(
  h: Harness,
  martId: string,
  controls: ReportControls
): Promise<ReportLikeReadPlan> {
  const dataMart = await h.dataMartService.getByIdAndProjectId(martId, PROJECT_ID);
  return { dataMart, ...controls };
}

export async function readReportRows(h: Harness, report: ReportLikeReadPlan): Promise<Row[]> {
  const decision = await h.blendedReportData.resolveBlendingDecision(report, ACCESSOR);
  const composed = await h.composer.compose(report, ACCESSOR, decision);
  const reader = await h.readerResolver.resolve(DataStorageType.DUCKDB);
  const rows: Row[] = [];
  try {
    const description = await reader.prepareReportData(report, {
      sqlOverride: composed.sql,
      sqlOverrideParams: composed.params,
      columnFilter: columnFilterWithoutCalculatedFields(
        decision.columnFilter,
        composed.calculatedFields
      ),
      blendedDataHeaders: decision.blendedDataHeaders,
      aggregationConfig: decision.aggregations ?? report.aggregationConfig ?? undefined,
      calculatedFields: composed.calculatedFields,
    });
    const headerNames = description.dataHeaders.map(header => header.name);
    let nextBatchId: string | undefined = undefined;
    do {
      const batch = await reader.readReportDataBatch(nextBatchId);
      for (const dataRow of batch.dataRows) {
        rows.push(Object.fromEntries(headerNames.map((name, i) => [name, dataRow[i]])));
      }
      nextBatchId = batch.nextDataBatchId ?? undefined;
    } while (nextBatchId);
  } finally {
    await reader.finalize();
  }
  return rows;
}

export async function readTotals(h: Harness, report: ReportLikeReadPlan): Promise<Row | null> {
  const totals = await h.composer.composeTotals(report, ACCESSOR);
  if (!totals) return null;
  const reader = await h.readerResolver.resolve(DataStorageType.DUCKDB);
  try {
    const description = await reader.prepareReportData(report, {
      sqlOverride: totals.sql,
      sqlOverrideParams: totals.params,
      columnFilter: columnFilterWithoutCalculatedFields(totals.columns, totals.calculatedFields),
      aggregationConfig: totals.aggregations,
      blendedDataHeaders: totals.blendedDataHeaders,
      calculatedFields: totals.calculatedFields,
    });
    const batch = await reader.readReportDataBatch(undefined, 1);
    const row = batch.dataRows[0];
    if (!row) return null;
    return Object.fromEntries(description.dataHeaders.map((header, i) => [header.name, row[i]]));
  } finally {
    await reader.finalize();
  }
}

export async function composeReportSql(h: Harness, report: ReportLikeReadPlan): Promise<string> {
  const decision = await h.blendedReportData.resolveBlendingDecision(report, ACCESSOR);
  const composed = await h.composer.compose(report, ACCESSOR, decision);
  return composed.sql;
}

export async function composeTotalsSql(
  h: Harness,
  report: ReportLikeReadPlan
): Promise<string | null> {
  return (await h.composer.composeTotals(report, ACCESSOR))?.sql ?? null;
}

export async function validationCodesOf(h: Harness, report: ReportLikeReadPlan): Promise<string[]> {
  try {
    await h.validator.validateForReport({
      storageType: DataStorageType.DUCKDB,
      dataMartId: report.dataMart.id,
      projectId: PROJECT_ID,
      columnConfig: report.columnConfig,
      filterConfig: report.filterConfig,
      sortConfig: report.sortConfig,
      limitConfig: report.limitConfig,
      aggregationConfig: report.aggregationConfig,
      dateTruncConfig: report.dateTruncConfig,
      uniqueCountConfig: report.uniqueCountConfig,
      accessor: ACCESSOR,
      dataMartSchemaFields: report.dataMart.schema?.fields,
      havingGroupBy: report.havingGroupBy,
    });
    return [];
  } catch (error) {
    return codesOfException(error);
  }
}

export async function runRefusalCodesOf(h: Harness, report: ReportLikeReadPlan): Promise<string[]> {
  try {
    await readReportRows(h, report);
    return [];
  } catch (error) {
    return codesOfException(error);
  }
}

function codesOfException(error: unknown): string[] {
  if (error instanceof BadRequestException) {
    const codes = errorCodesOf(error.getResponse());
    if (codes.length > 0) return codes;
  }
  const codes = errorCodesOf((error as { errorDetails?: unknown })?.errorDetails);
  if (codes.length > 0) return codes;
  throw error;
}

// `JOINED_MODELS_SQL_DIR` keeps the composed SQL of a failed case for debugging.
export async function checkCase(
  h: Harness,
  caseName: string,
  report: ReportLikeReadPlan,
  assertions: () => Promise<void> | void
): Promise<void> {
  try {
    await assertions();
  } catch (error) {
    const dir = process.env.JOINED_MODELS_SQL_DIR;
    if (dir) {
      const file = path.join(dir, `${process.env.JOINED_MODELS_SQL_PREFIX ?? ''}${caseName}.sql`);
      const parts = [`-- report\n${await composeReportSql(h, report).catch(e => `-- ${e}`)};`];
      const totalsSql = await composeTotalsSql(h, report).catch(e => `-- ${e}`);
      if (totalsSql) parts.push(`-- totals\n${totalsSql};`);
      fs.writeFileSync(file, `${parts.join('\n\n')}\n`);
    }
    throw error;
  }
}

// ── Names and assertions ──

export function joined(aliasPath: string, field: string): string {
  return buildBlendedFieldUnifiedName(aliasPath, field);
}

export function aggregated(column: string, fn: ReportAggregateFunction): string {
  return aggregatedColumnLabel(column, fn);
}

export function ref(field: string, aliasPath?: string): string {
  return aliasPath ? `{{ref path="${aliasPath}" field="${field}"}}` : `{{ref field="${field}"}}`;
}

export function keyOf(value: unknown): string {
  const cell = normalizeCell(value);
  return cell === null ? NULL_KEY : String(cell);
}

// A fan-out shows only in `rows.length`.
export function byKey(rows: readonly Row[], keyField: string): Map<string, Row> {
  return new Map(rows.map(row => [keyOf(row[keyField]), row]));
}

export function booleanOf(value: unknown): boolean | null {
  if (value === null || value === undefined) return null;
  const text = String(value).toLowerCase();
  if (text !== 'true' && text !== 'false') throw new Error(`'${String(value)}' is not a BOOLEAN`);
  return text === 'true';
}

export function dateOf(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(value));
  if (!match) throw new Error(`'${String(value)}' does not read as a date`);
  return match[1];
}

// Sorted, because the order of STRING_AGG parts is not defined.
export function partsOf(value: unknown): string[] | null {
  if (value === null || value === undefined) return null;
  return String(value).split(', ').sort();
}

export function normalizeCell(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number') return Math.round(value * 1e4) / 1e4 + 0;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(normalizeCell);
  return value;
}

export function normalizeRecord(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).map(([k, v]) => [k, normalizeCell(v)]));
}

// SQL NULL must not pass as 0.
export function expectMetricValue(label: string, cell: unknown, expected: number | null): void {
  const actual = cell === null || cell === undefined ? null : Number(cell);
  if (expected === null) {
    expect(`${label}: ${actual}`).toBe(`${label}: null`);
    return;
  }
  expect(actual).not.toBeNull();
  expect(actual!).toBeCloseTo(expected, 4);
}

// One comparison, so the diff shows every wrong cell at once.
export function expectByKey(
  rows: readonly Row[],
  keyField: string,
  expected: Record<string, Record<string, unknown>>
): void {
  const columns = [...new Set(Object.values(expected).flatMap(cells => Object.keys(cells)))];
  const actual: Record<string, Record<string, unknown>> = {};
  for (const row of rows) {
    actual[keyOf(row[keyField])] = normalizeRecord(
      Object.fromEntries(columns.map(column => [column, row[column]]))
    );
  }
  expect({
    keys: rows.map(row => keyOf(row[keyField])).sort(),
    values: actual,
  }).toEqual({
    keys: Object.keys(expected).sort(),
    values: Object.fromEntries(
      Object.entries(expected).map(([key, cells]) => [key, normalizeRecord(cells)])
    ),
  });
}

export function expectPerKey(
  rows: readonly Row[],
  keyField: string,
  column: string,
  expected: Record<string, unknown>
): void {
  expectByKey(
    rows,
    keyField,
    Object.fromEntries(Object.entries(expected).map(([key, value]) => [key, { [column]: value }]))
  );
}

export function columnOf(rows: readonly Row[], column: string): unknown[] {
  return rows.map(row => normalizeCell(row[column]));
}

export interface ReportExpectation {
  key?: string;
  rows?: Record<string, Record<string, unknown>>;
  order?: string[];
  // `undefined` marks a cell that must be absent; `null` totals mean no Totals block.
  totals?: Record<string, unknown> | null;
  mapRow?: (row: Row) => Row;
}

// One `toEqual` for everything, so a failure shows every wrong cell.
export async function expectReport(
  h: Harness,
  caseName: string,
  report: ReportLikeReadPlan,
  expectation: ReportExpectation
): Promise<Row[]> {
  let rows: Row[] = [];
  await checkCase(h, caseName, report, async () => {
    const { key, mapRow } = expectation;
    rows = (await readReportRows(h, report)).map(row => (mapRow ? mapRow(row) : row));
    const actual: Record<string, unknown> = {};
    const wanted: Record<string, unknown> = {};
    if (expectation.rows) {
      const columns = [...new Set(Object.values(expectation.rows).flatMap(c => Object.keys(c)))];
      actual.keys = rows.map(row => keyOf(row[key!])).sort();
      wanted.keys = Object.keys(expectation.rows).sort();
      actual.rows = Object.fromEntries(
        rows.map(row => [
          keyOf(row[key!]),
          normalizeRecord(Object.fromEntries(columns.map(c => [c, row[c]]))),
        ])
      );
      wanted.rows = Object.fromEntries(
        Object.entries(expectation.rows).map(([k, cells]) => [k, normalizeRecord(cells)])
      );
    }
    if (expectation.order) {
      actual.order = rows.map(row => keyOf(row[key!]));
      wanted.order = expectation.order;
    }
    if (expectation.totals !== undefined) {
      const totals = await readTotals(h, report);
      const names = Object.keys(expectation.totals ?? {});
      // A missing cell must stay missing: `normalizeCell` would turn it into NULL.
      actual.totals =
        totals && expectation.totals
          ? normalizeRecord(
              Object.fromEntries(names.filter(n => n in totals).map(n => [n, totals[n]]))
            )
          : totals;
      wanted.totals =
        expectation.totals &&
        normalizeRecord(
          Object.fromEntries(
            Object.entries(expectation.totals).filter(([, value]) => value !== undefined)
          )
        );
    }
    expect(actual).toEqual(wanted);
  });
  return rows;
}
