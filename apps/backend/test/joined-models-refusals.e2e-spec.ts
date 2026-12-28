import { HttpException } from '@nestjs/common';
import type * as supertest from 'supertest';
import {
  AUTH_HEADER,
  DataDestinationBuilder,
  EMAIL_REPORT_DESTINATION_CONFIG,
} from '@owox/test-utils';
import {
  ACCESSOR,
  aggregated,
  bootHarness,
  calculatedField,
  closeHarness,
  createSqlMart,
  currentSchemaOf,
  dateOf,
  errorCodesOf,
  expectReport,
  Harness,
  joined,
  NULL_KEY,
  partsOf,
  PROJECT_ID,
  putSchema,
  readReportRows,
  ref,
  relate,
  ReportControls,
  ReportExpectation,
  reportOn,
  Row,
  saveCalculatedFields,
  setJoinAggregate,
  setJoinSettings,
  trySaveCalculatedFields,
  valuesSql,
} from './utils/joined-models-duckdb.harness';
import { BusinessViolationException } from '../src/common/exceptions/business-violation.exception';
import { DataDestinationType } from '../src/data-marts/data-destination-types/enums/data-destination-type.enum';
import { DataStorageType } from '../src/data-marts/data-storage-types/enums/data-storage-type.enum';
import type { ReportLikeReadPlan } from '../src/data-marts/dto/domain/report-like-read-plan';

// Picker, report save and run must agree on every refusal; chain customers → orders → items, 1:M.

const CUSTOMERS_SQL = valuesSql(
  [
    ['customer_id', 'VARCHAR'],
    ['region', 'VARCHAR'],
    ['created_at', 'DATE'],
    ['credit', 'DOUBLE'],
  ],
  [
    ['c1', 'EU', '2026-01-15', 100],
    ['c2', 'EU', '2026-02-10', 200],
    ['c3', 'US', '2026-03-05', 300],
    ['c4', 'US', '2026-03-20', 400],
    [null, 'APAC', '2026-04-01', 50],
  ]
);

const ORDERS_SQL = valuesSql(
  [
    ['order_id', 'VARCHAR'],
    ['customer_id', 'VARCHAR'],
    ['amount', 'DOUBLE'],
    ['status', 'VARCHAR'],
    ['order_date', 'DATE'],
  ],
  [
    ['o1', 'c1', 10, 'new', '2026-01-20'],
    ['o2', 'c1', 30, 'done', '2026-02-05'],
    ['o3', 'c2', 50, 'done', '2026-02-15'],
    ['o4', 'c2', null, 'done', '2026-02-25'],
    ['o5', 'c3', 70, 'new', '2026-03-10'],
    ['o6', 'c9', 1000, 'done', '2026-01-01'],
    ['o7', null, 500, 'done', '2026-01-02'],
  ]
);

const ITEM_COLUMNS = [
  ['item_id', 'VARCHAR'],
  ['order_id', 'VARCHAR'],
  ['qty', 'BIGINT'],
  ['price', 'DOUBLE'],
  ['cost', 'DOUBLE'],
] as const;
const ITEM_ROWS = [
  ['i1', 'o1', 1, 10, 1],
  ['i2', 'o1', 2, 5, 2],
  ['i3', 'o2', 3, 10, 3],
  ['i4', 'o3', 1, 50, 4],
  ['i5', 'o3', null, 20, 5],
  ['i6', 'o5', 4, 7, 6],
  ['i7', 'o9', 100, 100, 100],
  ['i8', null, 50, 1, 50],
  ['i9', 'o6', 7, 1000, 7],
] as const;
const ITEMS_SQL = valuesSql(ITEM_COLUMNS, ITEM_ROWS);
// The same items after C's owner renames `qty` to `quantity` and deletes `price` and `cost`.
const ITEMS_RENAMED_SQL = valuesSql(
  [
    ['item_id', 'VARCHAR'],
    ['order_id', 'VARCHAR'],
    ['quantity', 'BIGINT'],
  ],
  ITEM_ROWS.map(([id, order, qty]) => [id, order, qty])
);

const CUSTOMER_ID = 'customer_id';
const REGION = 'region';
const CREDIT = 'credit';
const N = NULL_KEY;
const O = 'orders';
const I = 'items';
const OI = 'orders.items';
const o = (field: string): string => joined(O, field);
const oi = (field: string): string => joined(OI, field);

const JOINED_UNSUPPORTED = 'JOINED_CALCULATED_FIELD_UNSUPPORTED';

interface Refusal {
  code: string;
  column?: string;
  message?: string;
  placement?: string;
  source?: string;
}

const REFUSAL_KEYS = ['code', 'column', 'message', 'placement', 'source'] as const;

function refusalOf(entry: Record<string, unknown>): Refusal {
  return Object.fromEntries(
    REFUSAL_KEYS.filter(key => entry[key] !== undefined).map(key => [key, entry[key]])
  ) as unknown as Refusal;
}

function refusalsOf(error: unknown): Refusal[] {
  if (error instanceof HttpException) {
    const response = error.getResponse() as { details?: { errors?: unknown[] } };
    const errors = response?.details?.errors;
    if (Array.isArray(errors)) return errors.map(e => refusalOf(e as Record<string, unknown>));
  }
  if (error instanceof BusinessViolationException) {
    const details = (error.errorDetails ?? {}) as Record<string, unknown>;
    const columns = (details.joinedCalculatedColumns ?? details.unknownColumns) as
      | string[]
      | undefined;
    // A disconnected-columns refusal carries no code; it is named so the verdicts can be compared.
    const code = error.code ?? 'NO_CODE';
    return (columns ?? [undefined]).map(column =>
      refusalOf({ code, column, message: error.message })
    );
  }
  throw error;
}

function violationsOf(body: unknown): { code: string; subject?: string; message?: string }[] {
  const found: { code: string; subject?: string; message?: string }[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') {
      const entry = value as Record<string, unknown>;
      if (typeof entry.code === 'string') {
        found.push({
          code: entry.code,
          ...(typeof entry.subject === 'string' ? { subject: entry.subject } : {}),
          ...(typeof entry.message === 'string' ? { message: entry.message } : {}),
        });
      }
      Object.values(entry).forEach(walk);
    }
  };
  walk(body);
  return found;
}

interface PickerField {
  name: string;
  unavailableReason?: string;
  calculated?: { level: string };
  postJoinAggregations?: string[];
  aggregateFunction?: string;
}

interface PickerSchema {
  blendedFields: PickerField[];
  calculatedFieldIssues?: { field: string; missing: string[] }[];
}

describe('Joined calculated fields on DuckDB: refusals (e2e)', () => {
  let h: Harness;
  let customers: string;
  // A separate main for Join Settings tests, so `customers` keeps the defaults.
  let customersTuned: string;
  let orders: string;
  let destinationId: string;

  // ── seats ──

  const picker = async (martId: string): Promise<PickerSchema> => {
    const res = await h.agent.get(`/api/data-marts/${martId}/blendable-schema`).set(AUTH_HEADER);
    if (res.status !== 200) console.error('picker failed:', res.status, JSON.stringify(res.body));
    expect(res.status).toBe(200);
    return res.body as PickerSchema;
  };

  const pickerField = async (martId: string, name: string): Promise<PickerField> => {
    const field = (await picker(martId)).blendedFields.find(f => f.name === name);
    expect(`${name}: ${field ? 'listed' : 'missing'}`).toBe(`${name}: listed`);
    return field!;
  };

  const atSave = async (report: ReportLikeReadPlan): Promise<Refusal[]> => {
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
      return refusalsOf(error);
    }
  };

  const atRun = async (report: ReportLikeReadPlan): Promise<Refusal[]> => {
    try {
      await readReportRows(h, report);
      return [];
    } catch (error) {
      return refusalsOf(error);
    }
  };

  // The run must refuse with the validator's list.
  const expectRefused = async (
    martId: string,
    controls: ReportControls,
    expected: Refusal[]
  ): Promise<Refusal[]> => {
    const report = await reportOn(h, martId, controls);
    const saved = await atSave(report);
    expect(saved).toEqual(expected.map(e => expect.objectContaining(e)));
    expect(await atRun(report)).toEqual(saved);
    return saved;
  };

  const expectAllowed = async (
    name: string,
    martId: string,
    controls: ReportControls,
    expectation: ReportExpectation
  ): Promise<Row[]> => {
    const report = await reportOn(h, martId, controls);
    expect(await atSave(report)).toEqual([]);
    return expectReport(h, name, report, expectation);
  };

  const expectPickerMetric = async (martId: string, name: string): Promise<void> => {
    const field = await pickerField(martId, name);
    expect({
      level: field.calculated?.level,
      reason: field.unavailableReason,
      aggregations: field.postJoinAggregations,
    }).toEqual({ level: 'metric', reason: undefined, aggregations: [] });
  };

  // ── reports over HTTP: the persisted save and the HTTP Data read ─────────────────────────

  const reportBody = (title: string, controls: ReportControls) => ({
    title,
    dataDestinationId: destinationId,
    destinationConfig: EMAIL_REPORT_DESTINATION_CONFIG,
    columnConfig: controls.columnConfig ?? null,
    filterConfig: controls.filterConfig ?? null,
    sortConfig: controls.sortConfig ?? null,
    aggregationConfig: controls.aggregationConfig ?? null,
    dateTruncConfig: controls.dateTruncConfig ?? null,
  });

  const createReport = async (
    martId: string,
    title: string,
    controls: ReportControls
  ): Promise<string> => {
    const res = await h.agent
      .post('/api/reports')
      .set(AUTH_HEADER)
      .send({ ...reportBody(title, controls), dataMartId: martId });
    if (res.status !== 201) console.error('report save failed:', JSON.stringify(res.body));
    expect(res.status).toBe(201);
    return res.body.id;
  };

  const resaveReport = (
    reportId: string,
    title: string,
    controls: ReportControls
  ): Promise<supertest.Response> =>
    h.agent.put(`/api/reports/${reportId}`).set(AUTH_HEADER).send(reportBody(title, controls));

  const httpRead = (reportId: string): Promise<supertest.Response> =>
    h.agent.get(`/api/external/http-data/reports/${reportId}.ndjson`).set(AUTH_HEADER);

  const ndjsonRows = (res: supertest.Response): Row[] =>
    res.text
      .split('\n')
      .filter(line => line.length > 0)
      .map(line => JSON.parse(line) as Row);

  const expectStoredReportRefused = async (
    reportId: string,
    title: string,
    controls: ReportControls,
    code: string
  ): Promise<void> => {
    const saved = await resaveReport(reportId, title, controls);
    expect(`${saved.status} ${errorCodesOf(saved.body).join(',')}`).toBe(`400 ${code}`);
    const read = await httpRead(reportId);
    expect(read.status).toBe(400);
    expect(errorCodesOf(JSON.parse(read.text))).toContain(code);
  };

  // ── models ───────────────────────────────────────────────────────────────────────────────

  const chain = async (
    title: string,
    withItems: boolean
  ): Promise<{ a: string; b: string; c?: string; ab: string; bc?: string }> => {
    const c = withItems
      ? (await createSqlMart(h, `${title} items`, ITEMS_SQL, { primaryKey: ['item_id'] })).id
      : undefined;
    const b = (await createSqlMart(h, `${title} orders`, ORDERS_SQL, { primaryKey: ['order_id'] }))
      .id;
    const bc = c ? await relate(h, b, c, I, 'order_id') : undefined;
    const a = (await createSqlMart(h, `${title} customers`, CUSTOMERS_SQL)).id;
    const ab = await relate(h, a, b, O, CUSTOMER_ID);
    return { a, b, c, ab, bc };
  };

  beforeAll(async () => {
    h = await bootHarness('owox-joined-refusals-e2e-');

    const destination = await h.agent
      .post('/api/data-destinations')
      .set(AUTH_HEADER)
      .send(
        new DataDestinationBuilder()
          .withType(DataDestinationType.EMAIL)
          .withCredentials({ type: 'email-credentials', to: ['reports@example.com'] })
          .build()
      );
    expect(destination.status).toBe(201);
    destinationId = destination.body.id;
    await h.agent
      .put(`/api/data-destinations/${destinationId}/availability`)
      .set(AUTH_HEADER)
      .send({ availableForUse: true, availableForMaintenance: true })
      .expect(204);

    const items = await createSqlMart(h, 'items', ITEMS_SQL, { primaryKey: ['item_id'] });
    await saveCalculatedFields(
      h,
      items.id,
      [
        calculatedField('line_total', 'DOUBLE', `${ref('qty')} * ${ref('price')}`),
        calculatedField('units', 'BIGINT', `SUM(${ref('qty')})`),
      ],
      { line_total: 'column', units: 'metric' }
    );

    orders = (await createSqlMart(h, 'orders', ORDERS_SQL, { primaryKey: ['order_id'] })).id;
    await relate(h, orders, items.id, I, 'order_id');
    await saveCalculatedFields(
      h,
      orders,
      [
        calculatedField('amount_x2', 'DOUBLE', `${ref('amount')} * 2`),
        calculatedField('status_label', 'VARCHAR', `UPPER(${ref('status')})`),
        calculatedField('is_done', 'BOOLEAN', `${ref('status')} = 'done'`),
        calculatedField('ship_date', 'DATE', `${ref('order_date')} + 2`),
        calculatedField('ship_ts', 'TIMESTAMP', `CAST(${ref('order_date')} AS TIMESTAMP)`),
        calculatedField('revenue', 'DOUBLE', `SUM(${ref('amount')})`),
        calculatedField('order_count', 'BIGINT', `COUNT(${ref('order_id')})`),
        calculatedField('last_order', 'DATE', `MAX(${ref('order_date')})`),
        calculatedField('item_units', 'BIGINT', `SUM(${ref('qty', I)})`),
        calculatedField('line_revenue', 'DOUBLE', `SUM(${ref('line_total', I)})`),
        calculatedField(
          'units_per_order',
          'DOUBLE',
          `${ref('units', I)} * 1.0 / NULLIF(COUNT(${ref('order_id')}), 0)`
        ),
        // Usable in B's own reports, unavailable through a join.
        calculatedField('distinct_amount_sum', 'DOUBLE', `SUM(DISTINCT ${ref('amount')})`),
        calculatedField('status_list', 'VARCHAR', `STRING_AGG(${ref('status')}, '|')`),
        calculatedField(
          'done_revenue_bare',
          'DOUBLE',
          `SUM(CASE WHEN status = 'done' THEN ${ref('amount')} END)`
        ),
        // Their closest usable neighbours.
        calculatedField('distinct_amounts', 'BIGINT', `COUNT(DISTINCT ${ref('amount')})`),
        calculatedField('status_concat', 'VARCHAR', `STRING_AGG(${ref('status')})`),
        calculatedField(
          'done_revenue',
          'DOUBLE',
          `SUM(CASE WHEN ${ref('status')} = 'done' THEN ${ref('amount')} END)`
        ),
      ],
      {
        amount_x2: 'column',
        status_label: 'column',
        is_done: 'column',
        ship_date: 'column',
        ship_ts: 'column',
        revenue: 'metric',
        order_count: 'metric',
        last_order: 'metric',
        item_units: 'metric',
        line_revenue: 'metric',
        units_per_order: 'metric',
        distinct_amount_sum: 'metric',
        status_list: 'metric',
        done_revenue_bare: 'metric',
        distinct_amounts: 'metric',
        status_concat: 'metric',
        done_revenue: 'metric',
      }
    );

    customers = (await createSqlMart(h, 'customers', CUSTOMERS_SQL)).id;
    await relate(h, customers, orders, O, CUSTOMER_ID);
    customersTuned = (await createSqlMart(h, 'customers, tuned', CUSTOMERS_SQL)).id;
    await relate(h, customersTuned, orders, O, CUSTOMER_ID);

    await saveCalculatedFields(
      h,
      customers,
      [
        calculatedField(
          'revenue_per_credit',
          'DOUBLE',
          `${ref('revenue', O)} / NULLIF(SUM(${ref(CREDIT)}), 0)`
        ),
        calculatedField('amount_avg', 'DOUBLE', `AVG(${ref('amount', O)})`),
        calculatedField('units_deep', 'BIGINT', `SUM(${ref('qty', OI)})`),
        calculatedField(
          'credit_plus_amount',
          'DOUBLE',
          `SUM(${ref(CREDIT)}) + SUM(${ref('amount', O)})`
        ),
        calculatedField('amount_x2_total', 'DOUBLE', `SUM(${ref('amount_x2', O)})`),
        calculatedField(
          'revenue_plus_credit',
          'DOUBLE',
          `${ref('revenue', O)} + SUM(${ref(CREDIT)})`
        ),
        calculatedField('distinct_amount_count', 'BIGINT', `COUNT(DISTINCT ${ref('amount', O)})`),
      ],
      {
        revenue_per_credit: 'metric',
        amount_avg: 'metric',
        units_deep: 'metric',
        credit_plus_amount: 'metric',
        amount_x2_total: 'metric',
        revenue_plus_credit: 'metric',
        distinct_amount_count: 'metric',
      }
    );
  }, 600_000);

  afterAll(async () => {
    await closeHarness(h);
  }, 120_000);

  // ── 1. Unavailable joined calculated fields ──────────────────────────────────────────────

  describe('a joined metric that the join cannot compute', () => {
    const unavailable: [string, string][] = [
      [
        'distinct_amount_sum',
        '`orders.distinct_amount_sum` uses SUM(DISTINCT ...). ' +
          'Over a joined Data Mart, only COUNT(DISTINCT ...) is possible.',
      ],
      [
        'status_list',
        '`orders.status_list` gives STRING_AGG more than one argument. ' +
          'An aggregation over a joined Data Mart takes one argument.',
      ],
      ['done_revenue_bare', '`orders.done_revenue_bare` reads a column without a field reference.'],
    ];

    it.each(unavailable)(
      'refuses %s with the same reason in the picker, at save and at run, on every surface',
      async (field, reason) => {
        expect((await pickerField(customers, o(field))).unavailableReason).toBe(reason);
        const refusal = { code: JOINED_UNSUPPORTED, column: o(field), message: reason };
        // Selected alone: a column-only save reaches the check.
        await expectRefused(customers, { columnConfig: [CUSTOMER_ID, o(field)] }, [refusal]);
        // Sorted by, filtered on, sliced on, aggregated, used as a havingGroupBy key.
        await expectRefused(
          customers,
          {
            columnConfig: [CUSTOMER_ID, o('revenue')],
            sortConfig: [{ column: o(field), direction: 'desc' }],
          },
          [refusal]
        );
        await expectRefused(
          customers,
          {
            columnConfig: [CUSTOMER_ID, o('revenue')],
            filterConfig: [{ column: o(field), operator: 'is_not_blank' }],
          },
          [refusal]
        );
        await expectRefused(
          customers,
          {
            columnConfig: [CUSTOMER_ID, o('revenue')],
            filterConfig: [{ column: o(field), operator: 'is_not_blank', placement: 'pre-join' }],
          },
          [refusal]
        );
        await expectRefused(
          customers,
          {
            columnConfig: [REGION, o(field)],
            aggregationConfig: [{ column: o(field), function: 'MAX' }],
          },
          [refusal]
        );
        await expectRefused(
          customers,
          {
            columnConfig: [CUSTOMER_ID, o('revenue')],
            filterConfig: [{ column: o('revenue'), operator: 'gt', value: 0 }],
            havingGroupBy: { column: [o(field)] },
          },
          [refusal]
        );
      }
    );

    it('serves the closest usable neighbours with the right numbers', async () => {
      for (const field of ['distinct_amounts', 'status_concat', 'done_revenue']) {
        const f = await pickerField(customers, o(field));
        expect(`${field}: ${f.unavailableReason}`).toBe(`${field}: undefined`);
      }
      await expectAllowed(
        'neighbours-of-unavailable',
        customers,
        {
          columnConfig: [CUSTOMER_ID, o('distinct_amounts'), o('status_concat'), o('done_revenue')],
        },
        {
          key: CUSTOMER_ID,
          // STRING_AGG's order is not part of the rule: compare its parts.
          mapRow: row => ({ ...row, [o('status_concat')]: partsOf(row[o('status_concat')]) }),
          rows: {
            // c1: amounts 10, 30; statuses new, done; done amount 30.
            c1: {
              [o('distinct_amounts')]: 2,
              [o('status_concat')]: ['done', 'new'],
              [o('done_revenue')]: 30,
            },
            // c2: amounts 50 and NULL (not counted); two 'done' rows, not one; 50 + NULL.
            c2: {
              [o('distinct_amounts')]: 1,
              [o('status_concat')]: ['done', 'done'],
              [o('done_revenue')]: 50,
            },
            // c3: one 'new' order, no done amount.
            c3: {
              [o('distinct_amounts')]: 1,
              [o('status_concat')]: ['new'],
              [o('done_revenue')]: null,
            },
            // No order: a count gives 0, every other aggregation NULL.
            c4: {
              [o('distinct_amounts')]: 0,
              [o('status_concat')]: null,
              [o('done_revenue')]: null,
            },
            [N]: {
              [o('distinct_amounts')]: 0,
              [o('status_concat')]: null,
              [o('done_revenue')]: null,
            },
          },
          // Pooled over o1..o5: distinct 10, 30, 50, 70; done 30 + 50.
          totals: { [o('distinct_amounts')]: 4, [o('done_revenue')]: 80 },
        }
      );
    });

    it("refuses A's formula that reads an unavailable joined metric at schema save, with its reason", async () => {
      const res = await trySaveCalculatedFields(h, customers, [
        calculatedField('distinct_x2', 'DOUBLE', `${ref('distinct_amount_sum', O)} * 2`),
      ]);
      expect(res.status).toBe(400);
      expect(violationsOf(res.body)).toContainEqual({
        code: 'FORMULA_CALCULATED_REFERENCE',
        subject: 'orders.distinct_amount_sum',
        message: unavailable[0][1],
      });
      expect((await currentSchemaOf(h, customers)).fields.map(f => f.name)).not.toContain(
        'distinct_x2'
      );
    });
  });

  // ── 2. Schema save of formulas that read joined fields ───────────────────────────────────

  describe("A's and B's formulas at schema save", () => {
    const refusedAtSave: [string, string, string, string][] = [
      // [case, field, formula, code]
      [
        "an aggregation over a joined metric in A's formula",
        'revenue_sum',
        `SUM(${ref('revenue', O)})`,
        'FORMULA_AGGREGATE_ON_AGGREGATE',
      ],
      [
        "an aggregation over a joined metric two joins deep in A's formula",
        'units_sum',
        `SUM(${ref('units', OI)})`,
        'FORMULA_AGGREGATE_ON_AGGREGATE',
      ],
      [
        'an aggregation nested in another over a joined column',
        'nested_avg',
        `SUM(AVG(${ref('amount', O)}))`,
        'FORMULA_NESTED_AGGREGATE',
      ],
      [
        "one aggregation over A's and B's columns",
        'mixed',
        `SUM(${ref(CREDIT)} + ${ref('amount', O)})`,
        'FORMULA_AGGREGATE_MIXES_OWNERS',
      ],
      [
        "A's row-level formula over a joined row-level field",
        'credit_plus_x2',
        `${ref(CREDIT)} + ${ref('amount_x2', O)}`,
        'FORMULA_JOINED_REFERENCE_ROW_LEVEL',
      ],
      [
        "A's row-level formula over a column two joins deep",
        'qty_plus_one',
        `${ref('qty', OI)} + 1`,
        'FORMULA_JOINED_REFERENCE_ROW_LEVEL',
      ],
      [
        'a joined row-level field outside an aggregation in a metric',
        'x2_plus_credit',
        `${ref('amount_x2', O)} + SUM(${ref(CREDIT)})`,
        'FORMULA_LEVEL_MIXING',
      ],
      [
        'a join alias that does not exist',
        'no_path',
        `SUM(${ref('amount', 'nope')})`,
        'FORMULA_JOINED_PATH_NOT_FOUND',
      ],
      [
        'a joined field that does not exist',
        'no_field',
        `SUM(${ref('nope', O)})`,
        'FORMULA_JOINED_FIELD_NOT_AVAILABLE',
      ],
      [
        "a joined Data Mart's Unique Count",
        'joined_uc',
        `${ref('unique_count', O)} * 1`,
        'FORMULA_JOINED_UNIQUE_COUNT_REFERENCE_NOT_SUPPORTED',
      ],
    ];

    it.each(refusedAtSave)('refuses %s', async (_, name, formula, code) => {
      const res = await trySaveCalculatedFields(h, customers, [
        calculatedField(name, 'DOUBLE', formula),
      ]);
      expect(`${res.status} ${errorCodesOf(res.body).includes(code)}`).toBe('400 true');
      expect((await currentSchemaOf(h, customers)).fields.map(f => f.name)).not.toContain(name);
    });

    // No FORMULA_* rule covers these; the save's dry run refuses them, with a code only for calculated fields.
    it.each([
      [
        'SUM(DISTINCT) over a joined column',
        'sum_distinct',
        'DOUBLE',
        `SUM(DISTINCT ${ref('amount', O)})`,
        undefined,
        "Calculated field 'sum_distinct': SUM(DISTINCT ...) reads the joined source 'orders'. " +
          'Only COUNT(DISTINCT ...) can be de-duplicated over a joined Data Mart',
      ],
      [
        'SUM(DISTINCT) over a joined row-level field',
        'sum_distinct_x2',
        'DOUBLE',
        `SUM(DISTINCT ${ref('amount_x2', O)})`,
        JOINED_UNSUPPORTED,
        '`sum_distinct_x2` uses SUM(DISTINCT ...). ' +
          'Over a joined Data Mart, only COUNT(DISTINCT ...) is possible.',
      ],
      [
        'a two-argument STRING_AGG over a joined column',
        'joined_list',
        'VARCHAR',
        `STRING_AGG(${ref('status', O)}, '|')`,
        undefined,
        "Calculated field 'joined_list': STRING_AGG(...) reads the joined source 'orders' and was " +
          'given more than one argument.',
      ],
      [
        'a two-argument STRING_AGG over a joined row-level field',
        'label_list',
        'VARCHAR',
        `STRING_AGG(${ref('status_label', O)}, '|')`,
        JOINED_UNSUPPORTED,
        '`label_list` gives STRING_AGG more than one argument. ' +
          'An aggregation over a joined Data Mart takes one argument.',
      ],
    ] as const)(
      "refuses %s in A's formula at schema save",
      async (_, name, type, formula, code, message) => {
        const res = await trySaveCalculatedFields(h, customers, [
          calculatedField(name, type, formula),
        ]);
        expect({
          status: res.status,
          code: res.body.code,
          formulaCodes: errorCodesOf(res.body).filter(c => c.startsWith('FORMULA_')),
          message: String(res.body.message).slice(0, message.length),
        }).toEqual({ status: 400, code, formulaCodes: [], message });
        expect((await currentSchemaOf(h, customers)).fields.map(f => f.name)).not.toContain(name);
      }
    );

    it("refuses B's formula that aggregates C's metric", async () => {
      const res = await trySaveCalculatedFields(h, orders, [
        calculatedField('units_sum', 'BIGINT', `SUM(${ref('units', I)})`),
      ]);
      expect(
        `${res.status} ${errorCodesOf(res.body).includes('FORMULA_AGGREGATE_ON_AGGREGATE')}`
      ).toBe('400 true');
    });

    it('serves the allowed neighbours of the refused formulas', async () => {
      await expectAllowed(
        'neighbours-of-refused-formulas',
        customers,
        {
          columnConfig: [
            CUSTOMER_ID,
            'revenue_per_credit',
            'amount_avg',
            'units_deep',
            'credit_plus_amount',
            'amount_x2_total',
            'revenue_plus_credit',
            'distinct_amount_count',
            o('units_per_order'),
            oi('units'),
            // B's formulas over C: a raw column and a row-level field (qty * price).
            o('item_units'),
            o('line_revenue'),
          ],
        },
        {
          key: CUSTOMER_ID,
          rows: {
            // 40 / 100; 10 + 30; 1 + 2 + 3; 100 + 40; (10 + 30) * 2; 40 + 100; 6 / 2; 1*10 + 2*5 + 3*10.
            c1: {
              revenue_per_credit: 0.4,
              amount_avg: 40,
              units_deep: 6,
              credit_plus_amount: 140,
              amount_x2_total: 80,
              revenue_plus_credit: 140,
              distinct_amount_count: 2,
              [o('units_per_order')]: 3,
              [oi('units')]: 6,
              [o('item_units')]: 6,
              [o('line_revenue')]: 50,
            },
            // 50 / 200; 50 + NULL; 1 + NULL; 200 + 50; 50 * 2; 50 + 200; 1 / 2; 1*50 + NULL*20.
            c2: {
              revenue_per_credit: 0.25,
              amount_avg: 50,
              units_deep: 1,
              credit_plus_amount: 250,
              amount_x2_total: 100,
              revenue_plus_credit: 250,
              distinct_amount_count: 1,
              [o('units_per_order')]: 0.5,
              [oi('units')]: 1,
              [o('item_units')]: 1,
              [o('line_revenue')]: 50,
            },
            c3: {
              revenue_per_credit: 70 / 300,
              amount_avg: 70,
              units_deep: 4,
              credit_plus_amount: 370,
              amount_x2_total: 140,
              revenue_plus_credit: 370,
              distinct_amount_count: 1,
              [o('units_per_order')]: 4,
              [oi('units')]: 4,
              [o('item_units')]: 4,
              [o('line_revenue')]: 28,
            },
            // No order: the joined part is NULL, a count 0, so A's sums over it are NULL too.
            c4: {
              revenue_per_credit: null,
              amount_avg: null,
              units_deep: null,
              credit_plus_amount: null,
              amount_x2_total: null,
              revenue_plus_credit: null,
              distinct_amount_count: 0,
              [o('units_per_order')]: null,
              [oi('units')]: null,
              [o('item_units')]: null,
              [o('line_revenue')]: null,
            },
            [N]: {
              revenue_per_credit: null,
              amount_avg: null,
              units_deep: null,
              credit_plus_amount: null,
              amount_x2_total: null,
              revenue_plus_credit: null,
              distinct_amount_count: 0,
              [o('units_per_order')]: null,
              [oi('units')]: null,
              [o('item_units')]: null,
              [o('line_revenue')]: null,
            },
          },
        }
      );
    });
  });

  // ── 3. Report controls on joined metrics ─────────────────────────────────────────────────

  describe('report controls that a joined metric does not allow', () => {
    it('offers the joined metrics as metrics with no report aggregation', async () => {
      for (const name of [o('revenue'), o('last_order'), o('order_count'), oi('units')]) {
        await expectPickerMetric(customers, name);
      }
    });

    it('refuses a report aggregation on a joined metric, a 2-deep metric and an own metric over one', async () => {
      for (const [column, fn] of [
        [o('revenue'), 'MAX'],
        [oi('units'), 'SUM'],
        ['revenue_per_credit', 'AVG'],
      ] as const) {
        await expectRefused(
          customers,
          { columnConfig: [REGION, column], aggregationConfig: [{ column, function: fn }] },
          [{ code: 'AGGREGATION_ON_CALCULATED_FIELD', column }]
        );
      }
    });

    it('aggregates a joined row-level field in the report', async () => {
      await expectAllowed(
        'neighbour-aggregation-on-joined-row-level',
        customers,
        {
          columnConfig: [REGION, o('amount_x2')],
          aggregationConfig: [{ column: o('amount_x2'), function: 'SUM' }],
        },
        {
          key: REGION,
          // Collapsed per customer: c1 80, c2 100, c3 140, c4 and the NULL key NULL.
          rows: {
            EU: { [aggregated(o('amount_x2'), 'SUM')]: 180 },
            US: { [aggregated(o('amount_x2'), 'SUM')]: 140 },
            APAC: { [aggregated(o('amount_x2'), 'SUM')]: null },
          },
        }
      );
    });

    it('refuses a metric filter that names a function on a joined metric', async () => {
      await expectRefused(
        customers,
        {
          columnConfig: [REGION, o('revenue')],
          filterConfig: [{ column: o('revenue'), function: 'SUM', operator: 'gt', value: 0 }],
        },
        [{ code: 'AGGREGATION_ON_CALCULATED_FIELD', column: o('revenue') }]
      );
    });

    it('refuses a date bucket on a joined metric', async () => {
      await expectRefused(
        customers,
        {
          columnConfig: [CUSTOMER_ID, o('last_order')],
          dateTruncConfig: [{ column: o('last_order'), unit: 'MONTH' }],
        },
        [{ code: 'CALCULATED_FIELD_AS_DIMENSION', column: o('last_order') }]
      );
    });

    it('buckets a joined row-level date and serves a joined date metric as a column', async () => {
      await expectAllowed(
        'neighbour-bucket-joined-row-level-date',
        customers,
        {
          columnConfig: [o('ship_date'), o('revenue')],
          dateTruncConfig: [{ column: o('ship_date'), unit: 'MONTH' }],
        },
        {
          key: o('ship_date'),
          mapRow: row => ({ ...row, [o('ship_date')]: dateOf(row[o('ship_date')]) }),
          // ship_date is order_date + 2, MAX per customer: c1 02-07, c2 02-27, c3 03-12.
          rows: {
            '2026-02-01': { [o('revenue')]: 90 }, // c1 10 + 30, c2 50 + NULL
            '2026-03-01': { [o('revenue')]: 70 },
            [N]: { [o('revenue')]: null }, // c4 and the NULL key: no order
          },
        }
      );
      await expectAllowed(
        'neighbour-joined-date-metric-column',
        customers,
        { columnConfig: [CUSTOMER_ID, o('last_order')] },
        {
          key: CUSTOMER_ID,
          mapRow: row => ({ ...row, [o('last_order')]: dateOf(row[o('last_order')]) }),
          rows: {
            c1: { [o('last_order')]: '2026-02-05' },
            c2: { [o('last_order')]: '2026-02-25' },
            c3: { [o('last_order')]: '2026-03-10' },
            c4: { [o('last_order')]: null },
            [N]: { [o('last_order')]: null },
          },
        }
      );
    });

    it('refuses a time zone on a bucket of a joined row-level timestamp, and buckets it without one', async () => {
      await expectRefused(
        customers,
        {
          columnConfig: [o('ship_ts'), o('revenue')],
          dateTruncConfig: [{ column: o('ship_ts'), unit: 'MONTH', timeZone: 'Europe/Kyiv' }],
        },
        [{ code: 'DATE_TRUNC_TIMEZONE_ON_CALCULATED_FIELD', column: o('ship_ts') }]
      );
      await expectAllowed(
        'neighbour-bucket-joined-row-level-timestamp',
        customers,
        {
          columnConfig: [o('ship_ts'), o('revenue')],
          dateTruncConfig: [{ column: o('ship_ts'), unit: 'MONTH' }],
        },
        {
          key: o('ship_ts'),
          mapRow: row => ({ ...row, [o('ship_ts')]: dateOf(row[o('ship_ts')]) }),
          // MAX order_date per customer: c1 02-05, c2 02-25, c3 03-10.
          rows: {
            '2026-02-01': { [o('revenue')]: 90 },
            '2026-03-01': { [o('revenue')]: 70 },
            [N]: { [o('revenue')]: null },
          },
        }
      );
    });

    it('refuses a slice on a joined metric, on a 2-deep metric, and on own metric over one', async () => {
      for (const column of [o('revenue'), oi('units')]) {
        await expectRefused(
          customers,
          {
            columnConfig: [CUSTOMER_ID, o('order_count')],
            filterConfig: [{ column, operator: 'gt', value: 10, placement: 'pre-join' }],
          },
          [{ code: JOINED_UNSUPPORTED, column, placement: 'pre-join' }]
        );
      }
      // A's own metric: the rule every own metric gets.
      await expectRefused(
        customers,
        {
          columnConfig: [CUSTOMER_ID, o('order_count')],
          filterConfig: [
            { column: 'revenue_per_credit', operator: 'gt', value: 0.3, placement: 'pre-join' },
          ],
        },
        [{ code: 'HAVING_FILTER_INVALID_PLACEMENT', column: 'revenue_per_credit' }]
      );
    });

    it('slices on a joined row-level field and filters a joined metric after the join', async () => {
      await expectAllowed(
        'neighbour-slice-joined-row-level',
        customers,
        {
          columnConfig: [CUSTOMER_ID, o('revenue'), o('order_count')],
          filterConfig: [
            { column: o('amount_x2'), operator: 'gte', value: 60, placement: 'pre-join' },
          ],
        },
        {
          key: CUSTOMER_ID,
          // amount_x2 >= 60 keeps o2 (60), o3 (100), o5 (140); every customer stays.
          rows: {
            c1: { [o('revenue')]: 30, [o('order_count')]: 1 },
            c2: { [o('revenue')]: 50, [o('order_count')]: 1 },
            c3: { [o('revenue')]: 70, [o('order_count')]: 1 },
            c4: { [o('revenue')]: null, [o('order_count')]: 0 },
            [N]: { [o('revenue')]: null, [o('order_count')]: 0 },
          },
          totals: { [o('revenue')]: 150, [o('order_count')]: 3 },
        }
      );
      await expectAllowed(
        'neighbour-metric-filter-own-over-joined',
        customers,
        {
          columnConfig: [CUSTOMER_ID, o('order_count')],
          filterConfig: [{ column: 'revenue_per_credit', operator: 'gt', value: 0.3 }],
        },
        {
          key: CUSTOMER_ID,
          // 40 / 100 passes; 50 / 200 and 70 / 300 fail; c4 and the NULL key are NULL.
          rows: { c1: { [o('order_count')]: 2 } },
        }
      );
    });

    it('refuses a filter on a joined metric with no column list', async () => {
      for (const column of [o('revenue'), 'revenue_per_credit']) {
        await expectRefused(customers, { filterConfig: [{ column, operator: 'gt', value: 50 }] }, [
          { code: 'CALCULATED_FIELD_FILTER_REQUIRES_COLUMN_CONFIG', column },
        ]);
      }
    });

    it('filters on a joined metric that is not selected', async () => {
      await expectAllowed(
        'neighbour-metric-filter-unselected',
        customers,
        {
          columnConfig: [CUSTOMER_ID],
          filterConfig: [{ column: o('revenue'), operator: 'gt', value: 50 }],
        },
        // revenue: c1 40, c2 50, c3 70, c4 and the NULL key NULL.
        { key: CUSTOMER_ID, rows: { c3: {} } }
      );
    });

    it('refuses a metric filter on a report SUM of a joined row-level field', async () => {
      await expectRefused(
        customers,
        {
          columnConfig: [REGION, o('amount_x2')],
          aggregationConfig: [{ column: o('amount_x2'), function: 'SUM' }],
          filterConfig: [{ column: o('amount_x2'), function: 'SUM', operator: 'gt', value: 150 }],
        },
        [{ code: 'HAVING_ON_BLENDED_SLEEVE_METRIC_NOT_SUPPORTED', column: o('amount_x2') }]
      );
    });

    it('filters a joined metric and a report COUNT of a joined row-level field after the join', async () => {
      await expectAllowed(
        'neighbour-having-joined-metric',
        customers,
        {
          columnConfig: [REGION, o('revenue')],
          filterConfig: [{ column: o('revenue'), operator: 'gt', value: 80 }],
        },
        {
          key: REGION,
          // EU: o1..o4 = 10 + 30 + 50 + NULL = 90 passes; US: o5 70 fails; APAC: no order.
          rows: { EU: { [o('revenue')]: 90 } },
          totals: { [o('revenue')]: 90 },
        }
      );
      await expectAllowed(
        'neighbour-having-count-joined-row-level',
        customers,
        {
          columnConfig: [REGION, o('status_label')],
          aggregationConfig: [{ column: o('status_label'), function: 'COUNT' }],
          filterConfig: [
            { column: o('status_label'), function: 'COUNT', operator: 'gte', value: 2 },
          ],
        },
        {
          key: REGION,
          // Customers with a label: EU c1, c2 = 2; US c3 = 1 (c4 none); APAC 0.
          rows: { EU: { [aggregated(o('status_label'), 'COUNT')]: 2 } },
        }
      );
    });

    it('refuses a joined metric as a havingGroupBy key, and havingGroupBy with no metric filter', async () => {
      await expectRefused(
        customers,
        {
          columnConfig: [CUSTOMER_ID, o('revenue')],
          filterConfig: [{ column: o('revenue'), operator: 'gt', value: 0 }],
          havingGroupBy: { column: [o('order_count')] },
        },
        [
          {
            code: 'CALCULATED_FIELD_AS_DIMENSION',
            column: o('order_count'),
            source: 'havingGroupBy',
          },
        ]
      );
      await expectRefused(
        customers,
        {
          columnConfig: [CUSTOMER_ID, o('revenue')],
          havingGroupBy: { column: [o('ship_date')] },
        },
        [{ code: 'HAVING_GROUP_BY_REQUIRES_METRIC_FILTER', source: 'havingGroupBy' }]
      );
    });

    it('keeps the customers whose month of a joined row-level date passes the metric filter', async () => {
      await expectAllowed(
        'neighbour-having-group-by-joined-row-level',
        customers,
        {
          columnConfig: [CUSTOMER_ID, o('revenue')],
          filterConfig: [{ column: o('revenue'), operator: 'gt', value: 80 }],
          havingGroupBy: {
            column: [o('ship_date')],
            dateTrunc: [{ column: o('ship_date'), unit: 'MONTH' }],
          },
        },
        {
          key: CUSTOMER_ID,
          // By ship month February passes (90), March fails (70); each kept customer is below 80 alone.
          rows: { c1: { [o('revenue')]: 40 }, c2: { [o('revenue')]: 50 } },
          totals: { [o('revenue')]: 90 },
        }
      );
    });
  });

  // ── 4. Join Settings ─────────────────────────────────────────────────────────────────────

  describe('Join Settings', () => {
    it.each([
      ['a joined row-level DOUBLE field', O, 'amount_x2', 'BOOL_OR'],
      ['a joined VARCHAR column', O, 'status', 'BOOL_AND'],
      ['a row-level field two joins deep', OI, 'line_total', 'BOOL_OR'],
    ] as const)('refuses %s with %s', async (_, path, field, fn) => {
      const res = await h.agent
        .put(`/api/data-marts/${customersTuned}/blended-fields-config`)
        .set(AUTH_HEADER)
        .send({
          blendedFieldsConfig: {
            sources: [{ path, fields: { [field]: { aggregateFunction: fn } } }],
          },
        });
      expect({ status: res.status, codes: errorCodesOf(res.body) }).toEqual({
        status: 400,
        codes: ['BLENDED_FIELD_FUNCTION_TYPE_INVALID'],
      });
    });

    it('collapses a joined row-level BOOLEAN field with BOOL_OR and BOOL_AND', async () => {
      // is_done per order: o1 false, o2 true, o3 true, o4 true, o5 false.
      for (const [fn, c1, c2, c3] of [
        ['BOOL_OR', true, true, false],
        ['BOOL_AND', false, true, false],
      ] as const) {
        await setJoinAggregate(h, customersTuned, O, 'is_done', fn);
        await expectAllowed(
          `neighbour-join-settings-${fn.toLowerCase()}`,
          customersTuned,
          { columnConfig: [CUSTOMER_ID, o('is_done')] },
          {
            key: CUSTOMER_ID,
            rows: {
              c1: { [o('is_done')]: c1 },
              c2: { [o('is_done')]: c2 },
              c3: { [o('is_done')]: c3 },
              c4: { [o('is_done')]: null },
              [N]: { [o('is_done')]: null },
            },
          }
        );
      }
      await setJoinAggregate(h, customersTuned, O, 'is_done', undefined);
    });

    it('accepts an aggregate on a joined metric and ignores it', async () => {
      await setJoinSettings(h, customersTuned, {
        sources: [{ path: O, fields: { revenue: { aggregateFunction: 'MAX' } } }],
      });
      const field = await pickerField(customersTuned, o('revenue'));
      expect(field.aggregateFunction).toBe('SUM');
      await expectAllowed(
        'join-settings-on-joined-metric',
        customersTuned,
        { columnConfig: [REGION, o('revenue')] },
        {
          key: REGION,
          // Still the formula over the joined rows: EU 10 + 30 + 50, US 70.
          rows: {
            EU: { [o('revenue')]: 90 },
            US: { [o('revenue')]: 70 },
            APAC: { [o('revenue')]: null },
          },
        }
      );
      await setJoinSettings(h, customersTuned, { sources: [] });
    });

    it('uses the default when a field with a saved BOOL_AND stops being BOOLEAN', async () => {
      const { a, b } = await chain('join settings type change', false);
      await saveCalculatedFields(
        h,
        b,
        [calculatedField('flag', 'BOOLEAN', `${ref('status')} = 'done'`)],
        { flag: 'column' }
      );
      await setJoinAggregate(h, a, O, 'flag', 'BOOL_AND');
      const controls: ReportControls = { columnConfig: [CUSTOMER_ID, o('flag')] };
      // flag per order: o1 false, o2 true, o3 true, o4 true, o5 false.
      await expectAllowed('join-settings-bool-and-before', a, controls, {
        key: CUSTOMER_ID,
        rows: {
          c1: { [o('flag')]: false },
          c2: { [o('flag')]: true },
          c3: { [o('flag')]: false },
          c4: { [o('flag')]: null },
          [N]: { [o('flag')]: null },
        },
      });

      await saveCalculatedFields(
        h,
        b,
        [
          calculatedField(
            'flag',
            'DOUBLE',
            `CASE WHEN ${ref('status')} = 'done' THEN 1.0 ELSE 0.0 END`
          ),
        ],
        { flag: 'column' }
      );
      expect((await pickerField(a, o('flag'))).aggregateFunction).toBe('SUM');
      // The saved BOOL_AND stays, the DOUBLE default SUM applies: c1 0 + 1, c2 1 + 1, c3 0.
      await expectAllowed('join-settings-bool-and-after-type-change', a, controls, {
        key: CUSTOMER_ID,
        rows: {
          c1: { [o('flag')]: 1 },
          c2: { [o('flag')]: 2 },
          c3: { [o('flag')]: 0 },
          c4: { [o('flag')]: null },
          [N]: { [o('flag')]: null },
        },
      });
    });
  });

  // ── 5. State changes after the report was saved ──────────────────────────────────────────

  describe('a joined Data Mart changes after the report was saved', () => {
    it("refuses the controls a B row-level field loses when it becomes a metric, and A's formula over it", async () => {
      const { a, b } = await chain('level change', false);
      await saveCalculatedFields(
        h,
        b,
        [
          calculatedField('pay_day', 'DATE', `${ref('order_date')} + 1`),
          calculatedField('revenue', 'DOUBLE', `SUM(${ref('amount')})`),
        ],
        { pay_day: 'column', revenue: 'metric' }
      );
      await saveCalculatedFields(
        h,
        a,
        [calculatedField('last_pay', 'DATE', `MAX(${ref('pay_day', O)})`)],
        { last_pay: 'metric' }
      );
      const pay = o('pay_day');
      const bucket: ReportControls = {
        columnConfig: [pay, o('revenue')],
        dateTruncConfig: [{ column: pay, unit: 'MONTH' }],
      };
      const aggregation: ReportControls = {
        columnConfig: [REGION, pay],
        aggregationConfig: [{ column: pay, function: 'MAX' }],
      };
      const slice: ReportControls = {
        columnConfig: [CUSTOMER_ID, o('revenue')],
        filterConfig: [
          { column: pay, operator: 'gte', value: '2026-02-10', placement: 'pre-join' },
        ],
      };
      const ownFormula: ReportControls = { columnConfig: [CUSTOMER_ID, 'last_pay'] };
      const columnOnly: ReportControls = { columnConfig: [CUSTOMER_ID, pay] };
      const byDate = (column: string) => (row: Row) => ({ ...row, [column]: dateOf(row[column]) });

      // Before: pay_day is order_date + 1, MAX per customer: c1 02-06, c2 02-26, c3 03-11.
      await expectAllowed('level-before-bucket', a, bucket, {
        key: pay,
        mapRow: byDate(pay),
        rows: {
          '2026-02-01': { [o('revenue')]: 90 },
          '2026-03-01': { [o('revenue')]: 70 },
          [N]: { [o('revenue')]: null },
        },
      });
      await expectAllowed('level-before-aggregation', a, aggregation, {
        key: REGION,
        mapRow: byDate(aggregated(pay, 'MAX')),
        rows: {
          EU: { [aggregated(pay, 'MAX')]: '2026-02-26' },
          US: { [aggregated(pay, 'MAX')]: '2026-03-11' },
          APAC: { [aggregated(pay, 'MAX')]: null },
        },
      });
      await expectAllowed('level-before-slice', a, slice, {
        key: CUSTOMER_ID,
        // pay_day >= 02-10 keeps o3, o4, o5.
        rows: {
          c1: { [o('revenue')]: null },
          c2: { [o('revenue')]: 50 },
          c3: { [o('revenue')]: 70 },
          c4: { [o('revenue')]: null },
          [N]: { [o('revenue')]: null },
        },
      });
      await expectAllowed('level-before-own-formula', a, ownFormula, {
        key: CUSTOMER_ID,
        mapRow: byDate('last_pay'),
        rows: {
          c1: { last_pay: '2026-02-06' },
          c2: { last_pay: '2026-02-26' },
          c3: { last_pay: '2026-03-11' },
          c4: { last_pay: null },
          [N]: { last_pay: null },
        },
      });
      const bucketReport = await createReport(a, 'pay day by month', bucket);
      const columnReport = await createReport(a, 'pay day per customer', columnOnly);
      const perCustomer = (rows: Row[]) =>
        Object.fromEntries(rows.map(r => [String(r[CUSTOMER_ID]), dateOf(r[pay])]));
      expect(perCustomer(ndjsonRows(await httpRead(columnReport)))).toEqual({
        c1: '2026-02-06',
        c2: '2026-02-26',
        c3: '2026-03-11',
        c4: null,
        null: null,
      });

      // B's owner turns pay_day into a metric.
      await saveCalculatedFields(
        h,
        b,
        [calculatedField('pay_day', 'DATE', `MAX(${ref('order_date')})`)],
        { pay_day: 'metric' }
      );

      await expectPickerMetric(a, pay);
      expect((await picker(a)).calculatedFieldIssues).toEqual([
        { field: 'last_pay', missing: ['orders.pay_day'] },
      ]);
      await expectRefused(a, bucket, [{ code: 'CALCULATED_FIELD_AS_DIMENSION', column: pay }]);
      await expectRefused(a, aggregation, [
        { code: 'AGGREGATION_ON_CALCULATED_FIELD', column: pay },
      ]);
      await expectRefused(a, slice, [
        { code: JOINED_UNSUPPORTED, column: pay, placement: 'pre-join' },
      ]);
      await expectRefused(a, ownFormula, [
        { code: 'CALCULATED_FIELD_BROKEN_REFERENCES', column: 'last_pay' },
      ]);
      await expectStoredReportRefused(
        bucketReport,
        'pay day by month',
        bucket,
        'CALCULATED_FIELD_AS_DIMENSION'
      );

      // A column alone follows the new level (documented): MAX order_date over the joined rows.
      expect(perCustomer(ndjsonRows(await httpRead(columnReport)))).toEqual({
        c1: '2026-02-05',
        c2: '2026-02-25',
        c3: '2026-03-10',
        c4: null,
        null: null,
      });
      await expectAllowed('level-after-column-only', a, columnOnly, {
        key: CUSTOMER_ID,
        mapRow: byDate(pay),
        rows: {
          c1: { [pay]: '2026-02-05' },
          c2: { [pay]: '2026-02-25' },
          c3: { [pay]: '2026-03-10' },
          c4: { [pay]: null },
          [N]: { [pay]: null },
        },
      });
    });

    it("refuses B's metrics over a C column that was renamed or deleted, also in a column-only save", async () => {
      const { a, b, c } = await chain('column rename', true);
      await saveCalculatedFields(
        h,
        b,
        [
          calculatedField('item_units', 'BIGINT', `SUM(${ref('qty', I)})`),
          calculatedField('item_value', 'DOUBLE', `SUM(${ref('price', I)})`),
        ],
        { item_units: 'metric', item_value: 'metric' }
      );
      await saveCalculatedFields(
        h,
        a,
        [
          calculatedField(
            'units_per_credit',
            'DOUBLE',
            `${ref('item_units', O)} / NULLIF(SUM(${ref(CREDIT)}), 0)`
          ),
        ],
        { units_per_credit: 'metric' }
      );
      const columns: ReportControls = {
        columnConfig: [CUSTOMER_ID, o('item_units'), o('item_value')],
      };
      await expectAllowed('rename-before', a, columns, {
        key: CUSTOMER_ID,
        rows: {
          c1: { [o('item_units')]: 6, [o('item_value')]: 25 }, // 1 + 2 + 3; 10 + 5 + 10
          c2: { [o('item_units')]: 1, [o('item_value')]: 70 }, // 1 + NULL; 50 + 20
          c3: { [o('item_units')]: 4, [o('item_value')]: 7 },
          c4: { [o('item_units')]: null, [o('item_value')]: null },
          [N]: { [o('item_units')]: null, [o('item_value')]: null },
        },
      });
      const columnOnly: ReportControls = { columnConfig: [CUSTOMER_ID, o('item_units')] };
      const report = await createReport(a, 'item units', columnOnly);
      expect((await httpRead(report)).status).toBe(200);

      // C's owner renames qty to quantity and deletes price.
      const definition = await h.agent
        .put(`/api/data-marts/${c}/definition`)
        .set(AUTH_HEADER)
        .send({ definitionType: 'SQL', definition: { sqlQuery: ITEMS_RENAMED_SQL } });
      expect(definition.status).toBe(200);
      const entity = await h.dataMartService.getByIdAndProjectId(c!, PROJECT_ID);
      await h.dataMartService.actualizeSchemaInEntity(entity);
      await h.dataMartService.save(entity);

      const reasons = {
        [o('item_units')]: '`orders.item_units` reads a field that does not exist.',
        [o('item_value')]: '`orders.item_value` reads a field that does not exist.',
      };
      for (const [name, reason] of Object.entries(reasons)) {
        expect((await pickerField(a, name)).unavailableReason).toBe(reason);
      }
      await expectRefused(
        a,
        columns,
        Object.entries(reasons).map(([column, message]) => ({
          code: JOINED_UNSUPPORTED,
          column,
          message,
        }))
      );
      await expectRefused(a, columnOnly, [
        { code: JOINED_UNSUPPORTED, column: o('item_units'), message: reasons[o('item_units')] },
      ]);
      await expectStoredReportRefused(report, 'item units', columnOnly, JOINED_UNSUPPORTED);
      expect((await picker(a)).calculatedFieldIssues).toEqual([
        { field: 'units_per_credit', missing: ['orders.item_units'] },
      ]);
      await expectRefused(a, { columnConfig: [CUSTOMER_ID, 'units_per_credit'] }, [
        { code: 'CALCULATED_FIELD_BROKEN_REFERENCES', column: 'units_per_credit' },
      ]);
      // B's own report over its broken formula.
      await expectRefused(b, { columnConfig: ['order_id', 'item_units'] }, [
        { code: 'CALCULATED_FIELD_BROKEN_REFERENCES', column: 'item_units' },
      ]);
    });

    it("refuses B's metric over C once the relationship B → C is removed, also in a column-only save", async () => {
      const { a, b, bc } = await chain('relationship removal', true);
      await saveCalculatedFields(
        h,
        b,
        [
          calculatedField('item_units', 'BIGINT', `SUM(${ref('qty', I)})`),
          calculatedField('revenue', 'DOUBLE', `SUM(${ref('amount')})`),
        ],
        { item_units: 'metric', revenue: 'metric' }
      );
      await saveCalculatedFields(
        h,
        a,
        [
          calculatedField(
            'units_per_credit',
            'DOUBLE',
            `${ref('item_units', O)} / NULLIF(SUM(${ref(CREDIT)}), 0)`
          ),
          calculatedField(
            'revenue_per_credit',
            'DOUBLE',
            `${ref('revenue', O)} / NULLIF(SUM(${ref(CREDIT)}), 0)`
          ),
        ],
        { units_per_credit: 'metric', revenue_per_credit: 'metric' }
      );
      const columnOnly: ReportControls = { columnConfig: [CUSTOMER_ID, o('item_units')] };
      await expectAllowed('relationship-before', a, columnOnly, {
        key: CUSTOMER_ID,
        rows: {
          c1: { [o('item_units')]: 6 },
          c2: { [o('item_units')]: 1 },
          c3: { [o('item_units')]: 4 },
          c4: { [o('item_units')]: null },
          [N]: { [o('item_units')]: null },
        },
      });
      const report = await createReport(a, 'units after B → C removal', columnOnly);

      await h.agent.delete(`/api/data-marts/${b}/relationships/${bc}`).set(AUTH_HEADER).expect(204);

      const reason =
        '`orders.item_units` reads `orders.items`, a join path that this report cannot use.';
      expect((await pickerField(a, o('item_units'))).unavailableReason).toBe(reason);
      await expectRefused(a, columnOnly, [
        { code: JOINED_UNSUPPORTED, column: o('item_units'), message: reason },
      ]);
      await expectStoredReportRefused(
        report,
        'units after B → C removal',
        columnOnly,
        JOINED_UNSUPPORTED
      );
      expect((await picker(a)).calculatedFieldIssues).toEqual([
        { field: 'units_per_credit', missing: ['orders.item_units'] },
      ]);
      await expectRefused(a, { columnConfig: [CUSTOMER_ID, 'units_per_credit'] }, [
        { code: 'CALCULATED_FIELD_BROKEN_REFERENCES', column: 'units_per_credit' },
      ]);
      // B's metric that reads only B is untouched.
      await expectAllowed(
        'relationship-after-b-c-revenue',
        a,
        { columnConfig: [CUSTOMER_ID, o('revenue'), 'revenue_per_credit'] },
        {
          key: CUSTOMER_ID,
          rows: {
            c1: { [o('revenue')]: 40, revenue_per_credit: 0.4 },
            c2: { [o('revenue')]: 50, revenue_per_credit: 0.25 },
            c3: { [o('revenue')]: 70, revenue_per_credit: 70 / 300 },
            c4: { [o('revenue')]: null, revenue_per_credit: null },
            [N]: { [o('revenue')]: null, revenue_per_credit: null },
          },
        }
      );
    });

    it("drops a lost joined field from the picker and refuses A's formula over it once A → B is removed", async () => {
      const { a, b, ab } = await chain('main relationship removal', false);
      await saveCalculatedFields(
        h,
        b,
        [calculatedField('revenue', 'DOUBLE', `SUM(${ref('amount')})`)],
        { revenue: 'metric' }
      );
      await saveCalculatedFields(
        h,
        a,
        [
          calculatedField(
            'revenue_per_credit',
            'DOUBLE',
            `${ref('revenue', O)} / NULLIF(SUM(${ref(CREDIT)}), 0)`
          ),
        ],
        { revenue_per_credit: 'metric' }
      );

      await h.agent.delete(`/api/data-marts/${a}/relationships/${ab}`).set(AUTH_HEADER).expect(204);

      expect((await picker(a)).blendedFields).toEqual([]);
      expect((await picker(a)).calculatedFieldIssues).toEqual([
        { field: 'revenue_per_credit', missing: ['orders.revenue'] },
      ]);
      await expectRefused(a, { columnConfig: [CUSTOMER_ID, 'revenue_per_credit'] }, [
        { code: 'CALCULATED_FIELD_BROKEN_REFERENCES', column: 'revenue_per_credit' },
      ]);
    });

    it("makes B's metrics unavailable when C's fields they read change level or are hidden", async () => {
      const { a, b, c } = await chain('C changes', true);
      await saveCalculatedFields(
        h,
        c!,
        [
          calculatedField('price_x', 'DOUBLE', `${ref('price')} * 1`),
          calculatedField('units_m', 'BIGINT', `SUM(${ref('qty')})`),
        ],
        { price_x: 'column', units_m: 'metric' }
      );
      await saveCalculatedFields(
        h,
        b,
        [
          calculatedField('nested_after', 'DOUBLE', `SUM(${ref('price_x', I)})`),
          calculatedField(
            'bare_after',
            'DOUBLE',
            `${ref('units_m', I)} * 1.0 / NULLIF(COUNT(${ref('order_id')}), 0)`
          ),
          calculatedField('secret_sum', 'DOUBLE', `SUM(${ref('cost', I)})`),
        ],
        { nested_after: 'metric', bare_after: 'metric', secret_sum: 'metric' }
      );
      const columns: ReportControls = {
        columnConfig: [CUSTOMER_ID, o('nested_after'), o('bare_after'), o('secret_sum')],
      };
      await expectAllowed('c-changes-before', a, columns, {
        key: CUSTOMER_ID,
        rows: {
          // prices 10 + 5 + 10; 6 units / 2 orders; costs 1 + 2 + 3.
          c1: { [o('nested_after')]: 25, [o('bare_after')]: 3, [o('secret_sum')]: 6 },
          // 50 + 20; 1 unit / 2 orders; 4 + 5.
          c2: { [o('nested_after')]: 70, [o('bare_after')]: 0.5, [o('secret_sum')]: 9 },
          c3: { [o('nested_after')]: 7, [o('bare_after')]: 4, [o('secret_sum')]: 6 },
          c4: { [o('nested_after')]: null, [o('bare_after')]: null, [o('secret_sum')]: null },
          [N]: { [o('nested_after')]: null, [o('bare_after')]: null, [o('secret_sum')]: null },
        },
      });

      // C's owner makes price_x a metric, units_m row-level, and hides cost.
      await saveCalculatedFields(
        h,
        c!,
        [
          calculatedField('price_x', 'DOUBLE', `AVG(${ref('price')})`),
          calculatedField('units_m', 'BIGINT', `${ref('qty')} * 1`),
        ],
        { price_x: 'metric', units_m: 'column' }
      );
      const schema = await currentSchemaOf(h, c!);
      const hidden = await putSchema(h, c!, {
        ...schema,
        fields: schema.fields.map(f =>
          f.name === 'cost' ? { ...f, isHiddenForReporting: true } : f
        ),
      });
      expect(hidden.status).toBe(200);

      const reasons: [string, string][] = [
        [o('nested_after'), '`orders.nested_after` puts AVG inside another aggregation.'],
        [o('bare_after'), '`orders.bare_after` reads a field outside an aggregation.'],
        [o('secret_sum'), '`orders.secret_sum` reads a field that this report cannot use.'],
      ];
      for (const [column, reason] of reasons) {
        expect((await pickerField(a, column)).unavailableReason).toBe(reason);
        await expectRefused(a, { columnConfig: [CUSTOMER_ID, column] }, [
          { code: JOINED_UNSUPPORTED, column, message: reason },
        ]);
      }
      // B's own report over the same formulas: a broken reference, as for any own formula.
      for (const field of ['nested_after', 'bare_after', 'secret_sum']) {
        await expectRefused(b, { columnConfig: ['order_id', field] }, [
          { code: 'CALCULATED_FIELD_BROKEN_REFERENCES', column: field },
        ]);
      }
    });
  });
});
