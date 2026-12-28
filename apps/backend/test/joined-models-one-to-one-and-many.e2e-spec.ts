import {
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
  ref,
  relate,
  ReportControls,
  ReportExpectation,
  reportOn,
  Row,
  runRefusalCodesOf,
  saveCalculatedFields,
  setJoinAggregate,
  trySaveCalculatedFields,
  validationCodesOf,
  valuesSql,
} from './utils/joined-models-duckdb.harness';
import { AggregateFunction } from '../src/data-marts/dto/schemas/aggregate-function.schema';

// 1:1 customers → profiles and 1:M customers → orders; orphan and NULL-key rows must never join.

const CUSTOMERS_SQL = valuesSql(
  [
    ['customer_id', 'VARCHAR'],
    ['region', 'VARCHAR'],
    ['created_at', 'DATE'],
    ['credit', 'DOUBLE'],
  ],
  [
    ['c1', 'EU', '2026-01-15', 100],
    ['c2', 'EU', '2026-04-02', 200],
    ['c3', 'US', '2026-04-20', 300],
    ['c4', 'US', '2026-05-05', 400],
    [null, 'US', '2026-06-01', 50],
    ['c5', 'APAC', '2026-07-10', 500],
  ]
);

const PROFILES_SQL = valuesSql(
  [
    ['profile_id', 'VARCHAR'],
    ['customer_id', 'VARCHAR'],
    ['score', 'DOUBLE'],
    ['is_verified', 'BOOLEAN'],
    ['tier', 'VARCHAR'],
  ],
  [
    ['p1', 'c1', 10, true, 'gold'],
    ['p2', 'c2', null, false, null],
    ['p3', 'c3', 30, true, 'silver'],
    ['p5', 'c5', 40, true, 'gold'],
    ['p9', 'c9', 1000, true, 'gold'],
    ['p0', null, 500, true, 'bronze'],
  ]
);

const ORDERS_SQL = valuesSql(
  [
    ['order_id', 'VARCHAR'],
    ['customer_id', 'VARCHAR'],
    ['amount', 'DOUBLE'],
    ['is_paid', 'BOOLEAN'],
    ['order_date', 'DATE'],
    ['qty', 'BIGINT'],
    ['status', 'VARCHAR'],
  ],
  [
    ['o1', 'c1', 10, true, '2026-01-20', 1, 'new'],
    ['o2', 'c1', 30, false, '2026-03-05', 2, 'done'],
    ['o3', 'c1', 20, false, '2026-01-28', 1, 'done'],
    ['o4', 'c2', null, true, '2026-02-12', 3, 'done'],
    ['o5', 'c2', 50, true, '2026-02-25', 1, 'done'],
    ['o6', 'c3', 70, false, '2026-04-22', 4, 'new'],
    ['o7', 'c3', 70, true, '2026-05-01', 1, 'done'],
    ['o8', 'c9', 1000, true, '2026-01-01', 9, 'done'],
    ['o9', null, 500, true, '2026-01-02', 9, 'done'],
    ['o10', 'c5', null, false, '2026-07-12', 2, null],
  ]
);

const CUSTOMER_ID = 'customer_id';
const REGION = 'region';
const CREATED_AT = 'created_at';
const CREDIT = 'credit';
const N = NULL_KEY;

const P = 'profile';
const O = 'orders';
const p = (field: string): string => joined(P, field);
const o = (field: string): string => joined(O, field);

const CREDIT_TOTAL = 'credit_total';

describe('Joined calculated fields on DuckDB: 1:1 and 1:M models (e2e)', () => {
  let h: Harness;
  let profileMain: string;
  // Separate mains for tests that change Join Settings, so the others keep the defaults.
  let profileTuned: string;
  let ordersMain: string;
  let ordersTuned: string;

  const read = (
    name: string,
    martId: string,
    controls: ReportControls,
    expectation: ReportExpectation
  ): Promise<Row[]> =>
    reportOn(h, martId, controls).then(report => expectReport(h, name, report, expectation));

  beforeAll(async () => {
    h = await bootHarness();

    const profiles = await createSqlMart(h, 'profiles', PROFILES_SQL, {
      primaryKey: ['profile_id'],
    });
    await saveCalculatedFields(
      h,
      profiles.id,
      [
        calculatedField('score_x2', 'DOUBLE', `${ref('score')} * 2`),
        calculatedField('is_high', 'BOOLEAN', `${ref('score')} >= 30`),
        calculatedField('score_total', 'DOUBLE', `SUM(${ref('score')})`),
        calculatedField('profile_count', 'BIGINT', `COUNT(${ref('profile_id')})`),
        calculatedField('distinct_scores', 'BIGINT', `COUNT(DISTINCT ${ref('score')})`),
        calculatedField('avg_score', 'DOUBLE', `AVG(${ref('score')})`),
        calculatedField(
          'score_per_profile',
          'DOUBLE',
          `SUM(${ref('score')}) * 1.0 / NULLIF(COUNT(${ref('profile_id')}), 0)`
        ),
        calculatedField(
          'verified_share',
          'DOUBLE',
          `AVG(CASE WHEN ${ref('is_verified')} THEN 1.0 ELSE 0.0 END)`
        ),
      ],
      {
        score_x2: 'column',
        is_high: 'column',
        score_total: 'metric',
        profile_count: 'metric',
        distinct_scores: 'metric',
        avg_score: 'metric',
        score_per_profile: 'metric',
        verified_share: 'metric',
      }
    );

    const orders = await createSqlMart(h, 'orders', ORDERS_SQL, { primaryKey: ['order_id'] });
    await saveCalculatedFields(
      h,
      orders.id,
      [
        calculatedField('amount_x2', 'DOUBLE', `${ref('amount')} * 2`),
        calculatedField('is_big', 'BOOLEAN', `${ref('amount')} >= 30`),
        calculatedField('ship_date', 'DATE', `${ref('order_date')} + 2`),
        calculatedField('status_label', 'VARCHAR', `UPPER(${ref('status')})`),
        calculatedField('revenue', 'DOUBLE', `SUM(${ref('amount')})`),
        calculatedField('order_count', 'BIGINT', `COUNT(${ref('order_id')})`),
        calculatedField('status_kinds', 'BIGINT', `COUNT(DISTINCT ${ref('status')})`),
        calculatedField('avg_amount', 'DOUBLE', `AVG(${ref('amount')})`),
        calculatedField(
          'amount_per_unit',
          'DOUBLE',
          `SUM(${ref('amount')}) / NULLIF(SUM(${ref('qty')}), 0)`
        ),
        calculatedField(
          'paid_share',
          'DOUBLE',
          `AVG(CASE WHEN ${ref('is_paid')} THEN 1.0 ELSE 0.0 END)`
        ),
      ],
      {
        amount_x2: 'column',
        is_big: 'column',
        ship_date: 'column',
        status_label: 'column',
        revenue: 'metric',
        order_count: 'metric',
        status_kinds: 'metric',
        avg_amount: 'metric',
        amount_per_unit: 'metric',
        paid_share: 'metric',
      }
    );

    const customersOf = async (title: string, alias: string, targetId: string) => {
      const mart = await createSqlMart(h, title, CUSTOMERS_SQL);
      await relate(h, mart.id, targetId, alias, CUSTOMER_ID);
      return mart.id;
    };
    profileMain = await customersOf('customers with profile', P, profiles.id);
    profileTuned = await customersOf('customers with profile, tuned', P, profiles.id);
    ordersMain = await customersOf('customers with orders', O, orders.id);
    ordersTuned = await customersOf('customers with orders, tuned', O, orders.id);

    await saveCalculatedFields(
      h,
      profileMain,
      [
        calculatedField(CREDIT_TOTAL, 'DOUBLE', `SUM(${ref(CREDIT)})`),
        calculatedField(
          'score_per_credit',
          'DOUBLE',
          `${ref('score_total', P)} * 1.0 / NULLIF(SUM(${ref(CREDIT)}), 0)`
        ),
        calculatedField('profile_avg_score', 'DOUBLE', `AVG(${ref('score', P)})`),
        calculatedField('profile_score_x2', 'DOUBLE', `SUM(${ref('score_x2', P)})`),
        calculatedField('tier_count', 'BIGINT', `COUNT(${ref('tier', P)})`),
        calculatedField('tier_filled', 'BIGINT', `COUNT(COALESCE(${ref('tier', P)}, 'none'))`),
      ],
      {
        [CREDIT_TOTAL]: 'metric',
        score_per_credit: 'metric',
        profile_avg_score: 'metric',
        profile_score_x2: 'metric',
        tier_count: 'metric',
        tier_filled: 'metric',
      }
    );
    await saveCalculatedFields(
      h,
      ordersMain,
      [
        calculatedField(CREDIT_TOTAL, 'DOUBLE', `SUM(${ref(CREDIT)})`),
        calculatedField(
          'revenue_per_credit',
          'DOUBLE',
          `${ref('revenue', O)} * 1.0 / NULLIF(SUM(${ref(CREDIT)}), 0)`
        ),
        calculatedField('customer_amount_avg', 'DOUBLE', `AVG(${ref('amount', O)})`),
        calculatedField('customer_amount_x2', 'DOUBLE', `SUM(${ref('amount_x2', O)})`),
        calculatedField('status_count', 'BIGINT', `COUNT(${ref('status', O)})`),
        calculatedField('status_filled', 'BIGINT', `COUNT(COALESCE(${ref('status', O)}, 'none'))`),
      ],
      {
        [CREDIT_TOTAL]: 'metric',
        revenue_per_credit: 'metric',
        customer_amount_avg: 'metric',
        customer_amount_x2: 'metric',
        status_count: 'metric',
        status_filled: 'metric',
      }
    );
    await saveCalculatedFields(
      h,
      ordersTuned,
      [calculatedField('customer_amount_avg', 'DOUBLE', `AVG(${ref('amount', O)})`)],
      { customer_amount_avg: 'metric' }
    );
  }, 600_000);

  afterAll(async () => {
    await closeHarness(h);
  }, 120_000);

  // ── 1:1 ──

  // score_x2: p1 20, p2 NULL, p3 60, p5 80; is_high (score >= 30): p1 false, p2 NULL, p3, p5 true.

  describe('1:1 customers and profiles', () => {
    it('collapses the joined row-level fields per customer under the defaults', async () => {
      await read(
        'one-to-one-row-level-defaults',
        profileMain,
        { columnConfig: [CUSTOMER_ID, p('score_x2'), p('is_high')] },
        {
          key: CUSTOMER_ID,
          rows: {
            c1: { [p('score_x2')]: 20, [p('is_high')]: 'false' },
            c2: { [p('score_x2')]: null, [p('is_high')]: null },
            c3: { [p('score_x2')]: 60, [p('is_high')]: 'true' },
            c4: { [p('score_x2')]: null, [p('is_high')]: null },
            [N]: { [p('score_x2')]: null, [p('is_high')]: null },
            c5: { [p('score_x2')]: 80, [p('is_high')]: 'true' },
          },
          // Linked profiles only: 20 + 60 + 80; p9 (2000) and p0 (1000) do not count.
          totals: {
            [aggregated(p('score_x2'), 'SUM')]: 160,
            [aggregated(p('score_x2'), 'MIN')]: 20,
            [aggregated(p('score_x2'), 'MAX')]: 80,
            // (20 + 60 + 80) / 3
            [aggregated(p('score_x2'), 'AVG')]: 160 / 3,
          },
        }
      );
    });

    // No profile means no joined row, so even COUNT gives NULL, as for a real joined column.
    const oneToOneOverrides: [AggregateFunction, string, Record<string, unknown>][] = [
      ['SUM', 'score_x2', { c1: 20, c2: null, c3: 60, c4: null, [N]: null, c5: 80 }],
      ['MIN', 'score_x2', { c1: 20, c2: null, c3: 60, c4: null, [N]: null, c5: 80 }],
      ['MAX', 'score_x2', { c1: 20, c2: null, c3: 60, c4: null, [N]: null, c5: 80 }],
      ['AVG', 'score_x2', { c1: 20, c2: null, c3: 60, c4: null, [N]: null, c5: 80 }],
      ['ANY_VALUE', 'score_x2', { c1: 20, c2: null, c3: 60, c4: null, [N]: null, c5: 80 }],
      // p2's score_x2 is NULL, so c2 counts 0.
      ['COUNT', 'score_x2', { c1: 1, c2: 0, c3: 1, c4: null, [N]: null, c5: 1 }],
      ['COUNT_DISTINCT', 'score_x2', { c1: 1, c2: 0, c3: 1, c4: null, [N]: null, c5: 1 }],
      ['BOOL_OR', 'is_high', { c1: false, c2: null, c3: true, c4: null, [N]: null, c5: true }],
      ['BOOL_AND', 'is_high', { c1: false, c2: null, c3: true, c4: null, [N]: null, c5: true }],
    ];

    it.each(oneToOneOverrides)(
      'collapses the joined row-level field under %s in Join Settings (%s)',
      async (fn, field, expected) => {
        await setJoinAggregate(h, profileTuned, P, field, fn);
        await read(
          `one-to-one-row-level-${fn.toLowerCase()}`,
          profileTuned,
          { columnConfig: [CUSTOMER_ID, p(field)] },
          {
            key: CUSTOMER_ID,
            rows: Object.fromEntries(
              Object.entries(expected).map(([key, value]) => [key, { [p(field)]: value }])
            ),
          }
        );
      }
    );

    const profileMetrics = [
      p('score_total'),
      p('profile_count'),
      p('distinct_scores'),
      p('avg_score'),
      p('score_per_profile'),
      p('verified_share'),
    ];
    const profileMetricsOf = (values: readonly (number | null)[]): Record<string, number | null> =>
      Object.fromEntries(profileMetrics.map((name, i) => [name, values[i]]));
    // Over the four linked profiles. p9 and p0 would make score_total 1580 and the count 6.
    const profileTotals = profileMetricsOf([
      80, // 10 + 30 + 40
      4,
      3, // {10, 30, 40}
      80 / 3, // p2's NULL score is not averaged
      20, // 80 / 4; the mean of the per-customer values is 26.67, of the regions 25
      0.75, // (1 + 0 + 1 + 1) / 4; the mean of the regions is 0.83
    ]);

    it('computes the joined metrics per customer, NULL or 0 with no profile, and pooled in Totals', async () => {
      await read(
        'one-to-one-metrics-per-customer',
        profileMain,
        { columnConfig: [CUSTOMER_ID, ...profileMetrics] },
        {
          key: CUSTOMER_ID,
          // [score_total, profile_count, distinct_scores, avg_score, score_per_profile, verified_share]
          rows: {
            c1: profileMetricsOf([10, 1, 1, 10, 10, 1]),
            // p2: NULL score; SUM and AVG of NULL are NULL, NULL * 1.0 / 1 is NULL, not verified.
            c2: profileMetricsOf([null, 1, 0, null, null, 0]),
            c3: profileMetricsOf([30, 1, 1, 30, 30, 1]),
            // No profile: a count gives 0, every other aggregation NULL.
            c4: profileMetricsOf([null, 0, 0, null, null, null]),
            // A NULL key matches no profile, p0's NULL key included.
            [N]: profileMetricsOf([null, 0, 0, null, null, null]),
            c5: profileMetricsOf([40, 1, 1, 40, 40, 1]),
          },
          totals: profileTotals,
        }
      );
    });

    it('computes the joined metrics at the coarser region grain', async () => {
      await read(
        'one-to-one-metrics-per-region',
        profileMain,
        { columnConfig: [REGION, ...profileMetrics] },
        {
          key: REGION,
          rows: {
            // c1 + c2: p1, p2. score_per_profile 10 / 2; verified_share (1 + 0) / 2.
            EU: profileMetricsOf([10, 2, 1, 10, 5, 0.5]),
            // c3, c4, NULL key: p3 only. Counting the two empty customers gives verified 1 / 3.
            US: profileMetricsOf([30, 1, 1, 30, 30, 1]),
            APAC: profileMetricsOf([40, 1, 1, 40, 40, 1]),
          },
          totals: profileTotals,
        }
      );
    });

    it("keeps A's native metric beside the joined metric", async () => {
      await read(
        'one-to-one-native-metric',
        profileMain,
        {
          columnConfig: [REGION, CREDIT, CREDIT_TOTAL, p('score_total')],
          aggregationConfig: [{ column: CREDIT, function: 'SUM' }],
        },
        {
          key: REGION,
          rows: {
            // c1 100 + c2 200; scores p1 10 + p2 NULL.
            EU: { [aggregated(CREDIT, 'SUM')]: 300, [CREDIT_TOTAL]: 300, [p('score_total')]: 10 },
            // c3 300 + c4 400 + NULL key 50.
            US: { [aggregated(CREDIT, 'SUM')]: 750, [CREDIT_TOTAL]: 750, [p('score_total')]: 30 },
            APAC: {
              [aggregated(CREDIT, 'SUM')]: 500,
              [CREDIT_TOTAL]: 500,
              [p('score_total')]: 40,
            },
          },
          // 100 + 200 + 300 + 400 + 50 + 500
          totals: {
            [aggregated(CREDIT, 'SUM')]: 1550,
            [CREDIT_TOTAL]: 1550,
            [p('score_total')]: 80,
          },
        }
      );
    });

    const ownFormulas = [
      'score_per_credit',
      'profile_avg_score',
      'profile_score_x2',
      'tier_count',
      'tier_filled',
    ];
    const ownOf = (values: readonly (number | null)[]): Record<string, number | null> =>
      Object.fromEntries(ownFormulas.map((name, i) => [name, values[i]]));
    // Totals: 80 / 1550; (10 + 30 + 40) / 3; 20 + 60 + 80; tiers c1, c3, c5, filled adds c2.
    const ownTotals = ownOf([80 / 1550, 80 / 3, 160, 3, 4]);

    it("computes A's formulas over a joined metric, a joined raw column and a joined row-level field, per customer", async () => {
      await read(
        'one-to-one-own-formulas-per-customer',
        profileMain,
        { columnConfig: [CUSTOMER_ID, ...ownFormulas] },
        {
          key: CUSTOMER_ID,
          // [score_per_credit, profile_avg_score, profile_score_x2, tier_count, tier_filled]
          rows: {
            c1: ownOf([10 / 100, 10, 20, 1, 1]),
            // p2 has a NULL score and tier: COUNT skips the tier, COALESCE fills it.
            c2: ownOf([null, null, null, 0, 1]),
            c3: ownOf([30 / 300, 30, 60, 1, 1]),
            // No profile: not counted, also inside COALESCE.
            c4: ownOf([null, null, null, 0, 0]),
            [N]: ownOf([null, null, null, 0, 0]),
            c5: ownOf([40 / 500, 40, 80, 1, 1]),
          },
          totals: ownTotals,
        }
      );
    });

    it("computes A's formulas over joined fields at the region grain", async () => {
      await read(
        'one-to-one-own-formulas-per-region',
        profileMain,
        { columnConfig: [REGION, ...ownFormulas] },
        {
          key: REGION,
          rows: {
            // score 10 / credit 300; c2's NULL score is not averaged; c1 + c2 filled.
            EU: ownOf([10 / 300, 10, 20, 1, 2]),
            // 30 / 750; c4 and the NULL key are not counted in tier_filled (3 without the guard).
            US: ownOf([30 / 750, 30, 60, 1, 1]),
            APAC: ownOf([40 / 500, 40, 80, 1, 1]),
          },
          totals: ownTotals,
        }
      );
    });

    it("refuses A's row-level formula that reads a joined column or a joined row-level field", async () => {
      for (const [name, formula] of [
        ['credit_plus_score', `${ref(CREDIT)} + ${ref('score', P)}`],
        ['tier_upper', `UPPER(${ref('tier', P)})`],
        ['score_x4', `${ref('score_x2', P)} * 2`],
      ]) {
        const res = await trySaveCalculatedFields(h, profileMain, [
          calculatedField(name, 'DOUBLE', formula),
        ]);
        expect(`${name}: ${res.status}`).toBe(`${name}: 400`);
        expect(errorCodesOf(res.body)).toContain('FORMULA_JOINED_REFERENCE_ROW_LEVEL');
        const schema = await currentSchemaOf(h, profileMain);
        expect(schema.fields.map(f => f.name)).not.toContain(name);
      }
    });

    it('groups by a joined row-level field beside a native and a joined metric', async () => {
      await read(
        'one-to-one-group-by-joined-row-level',
        profileMain,
        {
          columnConfig: [p('is_high'), CREDIT, p('score_total'), p('profile_count')],
          aggregationConfig: [{ column: CREDIT, function: 'SUM' }],
        },
        {
          key: p('is_high'),
          rows: {
            // c1 (p1).
            false: {
              [aggregated(CREDIT, 'SUM')]: 100,
              [p('score_total')]: 10,
              [p('profile_count')]: 1,
            },
            // c3 + c5: credit 300 + 500, scores 30 + 40.
            true: {
              [aggregated(CREDIT, 'SUM')]: 800,
              [p('score_total')]: 70,
              [p('profile_count')]: 2,
            },
            // c2 (p2, NULL score), c4 and the NULL key: credit 200 + 400 + 50.
            [N]: {
              [aggregated(CREDIT, 'SUM')]: 650,
              [p('score_total')]: null,
              [p('profile_count')]: 1,
            },
          },
        }
      );
    });

    const bucketKey = (row: Row): Row => ({ ...row, [CREATED_AT]: dateOf(row[CREATED_AT]) });
    const bucketMetrics = [p('score_total'), p('profile_count'), p('verified_share')];
    const bucketOf = (values: readonly (number | null)[]): Record<string, number | null> =>
      Object.fromEntries(bucketMetrics.map((name, i) => [name, values[i]]));

    it.each([
      [
        'QUARTER' as const,
        {
          '2026-01-01': bucketOf([10, 1, 1]), // c1
          // c2, c3, c4, NULL key: p2 + p3. verified (0 + 1) / 2; 1 / 4 without the guard.
          '2026-04-01': bucketOf([30, 2, 0.5]),
          '2026-07-01': bucketOf([40, 1, 1]), // c5
        },
      ],
      [
        'MONTH' as const,
        {
          '2026-01-01': bucketOf([10, 1, 1]), // c1
          '2026-04-01': bucketOf([30, 2, 0.5]), // c2 + c3
          '2026-05-01': bucketOf([null, 0, null]), // c4
          '2026-06-01': bucketOf([null, 0, null]), // NULL key
          '2026-07-01': bucketOf([40, 1, 1]), // c5
        },
      ],
    ])('buckets the customer date by %s beside the joined metrics', async (unit, expected) => {
      await read(
        `one-to-one-date-bucket-${unit.toLowerCase()}`,
        profileMain,
        {
          columnConfig: [CREATED_AT, ...bucketMetrics],
          dateTruncConfig: [{ column: CREATED_AT, unit }],
        },
        {
          key: CREATED_AT,
          mapRow: bucketKey,
          rows: expected,
          // 10 + 30 + 40; 4 profiles; (1 + 0 + 1 + 1) / 4.
          totals: bucketOf([80, 4, 0.75]),
        }
      );
    });

    it('computes the joined metrics of an ungrouped report as one pooled row', async () => {
      const rows = await read(
        'one-to-one-ungrouped-metrics',
        profileMain,
        { columnConfig: profileMetrics },
        { totals: profileTotals }
      );
      expect(rows).toHaveLength(1);
      expect(
        Object.fromEntries(profileMetrics.map(name => [name, Number(rows[0][name]).toFixed(4)]))
      ).toEqual(
        Object.fromEntries(
          Object.entries(profileTotals).map(([name, value]) => [name, Number(value).toFixed(4)])
        )
      );
    });

    it('filters on the collapsed joined row-level field after the join', async () => {
      await read(
        'one-to-one-post-join-filter',
        profileMain,
        {
          columnConfig: [CUSTOMER_ID, p('score_x2')],
          filterConfig: [
            { column: p('score_x2'), operator: 'gt', value: 50, placement: 'post-join' },
          ],
        },
        {
          key: CUSTOMER_ID,
          // c1 20 fails; c2, c4 and the NULL key have NULL.
          rows: { c3: { [p('score_x2')]: 60 }, c5: { [p('score_x2')]: 80 } },
          totals: { [aggregated(p('score_x2'), 'SUM')]: 140 }, // 60 + 80
        }
      );
    });

    it('slices the profiles before the join and keeps every customer', async () => {
      await read(
        'one-to-one-pre-join-slice',
        profileMain,
        {
          columnConfig: [CUSTOMER_ID, p('profile_count'), p('score_total')],
          filterConfig: [
            { column: p('score_x2'), operator: 'gte', value: 30, placement: 'pre-join' },
          ],
        },
        {
          key: CUSTOMER_ID,
          // score_x2 >= 30 keeps p3 (60) and p5 (80); p1 (20) and p2 (NULL) go before the join.
          rows: {
            c1: { [p('profile_count')]: 0, [p('score_total')]: null },
            c2: { [p('profile_count')]: 0, [p('score_total')]: null },
            c3: { [p('profile_count')]: 1, [p('score_total')]: 30 },
            c4: { [p('profile_count')]: 0, [p('score_total')]: null },
            [N]: { [p('profile_count')]: 0, [p('score_total')]: null },
            c5: { [p('profile_count')]: 1, [p('score_total')]: 40 },
          },
          totals: { [p('profile_count')]: 2, [p('score_total')]: 70 },
        }
      );
    });

    const scoreAtLeast30 = { column: p('score_total'), operator: 'gte' as const, value: 30 };

    it('keeps the customers a metric filter on a selected joined metric passes, and restricts Totals', async () => {
      await read(
        'one-to-one-having-selected',
        profileMain,
        {
          columnConfig: [CUSTOMER_ID, p('score_total'), p('profile_count')],
          filterConfig: [scoreAtLeast30],
        },
        {
          key: CUSTOMER_ID,
          // c1 10 fails; NULLs pass no comparison.
          rows: {
            c3: { [p('score_total')]: 30, [p('profile_count')]: 1 },
            c5: { [p('score_total')]: 40, [p('profile_count')]: 1 },
          },
          // Kept customers only: 30 + 40, p3 + p5.
          totals: { [p('score_total')]: 70, [p('profile_count')]: 2 },
        }
      );
    });

    it('applies the metric filter on a joined metric that is not selected', async () => {
      await read(
        'one-to-one-having-not-selected',
        profileMain,
        { columnConfig: [CUSTOMER_ID, p('profile_count')], filterConfig: [scoreAtLeast30] },
        {
          key: CUSTOMER_ID,
          rows: { c3: { [p('profile_count')]: 1 }, c5: { [p('profile_count')]: 1 } },
          totals: { [p('profile_count')]: 2 },
        }
      );
    });

    it('checks a metric filter on a joined metric at the region grain with havingGroupBy', async () => {
      await read(
        'one-to-one-having-group-by',
        profileMain,
        {
          columnConfig: [CUSTOMER_ID, p('score_total')],
          filterConfig: [{ column: p('score_total'), operator: 'lt', value: 35 }],
          havingGroupBy: { column: [REGION] },
        },
        {
          key: CUSTOMER_ID,
          // By region: EU 10 and US 30 pass, APAC 40 fails. Their customers stay, NULL ones too.
          rows: {
            c1: { [p('score_total')]: 10 },
            c2: { [p('score_total')]: null },
            c3: { [p('score_total')]: 30 },
            c4: { [p('score_total')]: null },
            [N]: { [p('score_total')]: null },
          },
          // The profiles of the kept regions: p1 + p2 + p3.
          totals: { [p('score_total')]: 40 },
        }
      );
    });

    it('computes a joined metric over the customers a post-join filter on a joined row-level field keeps', async () => {
      await read(
        'one-to-one-post-join-filter-metric',
        profileMain,
        {
          columnConfig: [REGION, p('score_total'), p('profile_count')],
          filterConfig: [
            { column: p('score_x2'), operator: 'gte', value: 30, placement: 'post-join' },
          ],
        },
        {
          key: REGION,
          // score_x2 >= 30 keeps c3 (60, US) and c5 (80, APAC); EU keeps no customer.
          rows: {
            US: { [p('score_total')]: 30, [p('profile_count')]: 1 },
            APAC: { [p('score_total')]: 40, [p('profile_count')]: 1 },
          },
          totals: { [p('score_total')]: 70, [p('profile_count')]: 2 },
        }
      );
    });

    it("filters on A's formula over a joined metric", async () => {
      await read(
        'one-to-one-filter-own-formula',
        profileMain,
        {
          columnConfig: [CUSTOMER_ID, 'score_per_credit'],
          filterConfig: [{ column: 'score_per_credit', operator: 'gte', value: 0.09 }],
        },
        {
          key: CUSTOMER_ID,
          // c1 10 / 100, c3 30 / 300 pass; c5 40 / 500 = 0.08 fails.
          rows: { c1: { score_per_credit: 0.1 }, c3: { score_per_credit: 0.1 } },
          // (10 + 30) / (100 + 300)
          totals: { score_per_credit: 0.1 },
        }
      );
    });

    it('sorts by a joined metric and limits the rows', async () => {
      await read(
        'one-to-one-sort-limit',
        profileMain,
        {
          columnConfig: [CUSTOMER_ID, p('score_total')],
          sortConfig: [{ column: p('score_total'), direction: 'desc' }],
          limitConfig: 2,
        },
        {
          key: CUSTOMER_ID,
          rows: { c5: { [p('score_total')]: 40 }, c3: { [p('score_total')]: 30 } },
          order: ['c5', 'c3'],
        }
      );
    });
  });

  // ── 1:M ──

  // Orders: c1 o1..o3, c2 o4 (NULL amount), o5, c3 o6, o7, c5 o10 (NULL); o8 and o9 link to nothing.

  describe('1:M customers and orders', () => {
    it('collapses the joined row-level fields per customer under the defaults', async () => {
      await read(
        'one-to-many-row-level-defaults',
        ordersMain,
        {
          columnConfig: [
            CUSTOMER_ID,
            CREDIT,
            o('amount_x2'),
            o('is_big'),
            o('ship_date'),
            o('status_label'),
          ],
        },
        {
          key: CUSTOMER_ID,
          mapRow: row => ({
            ...row,
            [o('is_big')]: partsOf(row[o('is_big')]),
            [o('ship_date')]: dateOf(row[o('ship_date')]),
            [o('status_label')]: partsOf(row[o('status_label')]),
          }),
          // STRING_AGG skips NULL values.
          rows: {
            c1: {
              [o('amount_x2')]: 120, // 20 + 60 + 40
              [o('is_big')]: ['false', 'false', 'true'],
              [o('ship_date')]: '2026-03-07',
              [o('status_label')]: ['DONE', 'DONE', 'NEW'],
            },
            c2: {
              [o('amount_x2')]: 100, // NULL + 100
              [o('is_big')]: ['true'],
              [o('ship_date')]: '2026-02-27',
              [o('status_label')]: ['DONE', 'DONE'],
            },
            c3: {
              [o('amount_x2')]: 280, // 140 + 140: two orders with the same value
              [o('is_big')]: ['true', 'true'],
              [o('ship_date')]: '2026-05-03',
              [o('status_label')]: ['DONE', 'NEW'],
            },
            c4: {
              [o('amount_x2')]: null,
              [o('is_big')]: null,
              [o('ship_date')]: null,
              [o('status_label')]: null,
            },
            [N]: {
              [o('amount_x2')]: null,
              [o('is_big')]: null,
              [o('ship_date')]: null,
              [o('status_label')]: null,
            },
            c5: {
              [o('amount_x2')]: null,
              [o('is_big')]: null,
              [o('ship_date')]: '2026-07-14',
              [o('status_label')]: null,
            },
          },
          totals: {
            // One row per customer: 1550, not the fan-out 100*3 + 200*2 + 300*2 + 400 + 50 + 500.
            [aggregated(CREDIT, 'SUM')]: 1550,
            // Linked orders: 20 + 60 + 40 + 100 + 140 + 140; o8 and o9 would add 3000.
            [aggregated(o('amount_x2'), 'SUM')]: 500,
          },
        }
      );
    });

    const anyOfC1 = 'one of 20, 40, 60';
    const oneToManyOverrides: [AggregateFunction, string, Record<string, unknown>][] = [
      ['SUM', 'amount_x2', { c1: 120, c2: 100, c3: 280, c4: null, [N]: null, c5: null }],
      ['MIN', 'amount_x2', { c1: 20, c2: 100, c3: 140, c4: null, [N]: null, c5: null }],
      ['MAX', 'amount_x2', { c1: 60, c2: 100, c3: 140, c4: null, [N]: null, c5: null }],
      // c1 (20 + 60 + 40) / 3; NULLs are not averaged.
      ['AVG', 'amount_x2', { c1: 40, c2: 100, c3: 140, c4: null, [N]: null, c5: null }],
      // c5 has an order with a NULL value: 0, where a customer with no order has no row.
      ['COUNT', 'amount_x2', { c1: 3, c2: 1, c3: 2, c4: null, [N]: null, c5: 0 }],
      // c3's two orders share 140.
      ['COUNT_DISTINCT', 'amount_x2', { c1: 3, c2: 1, c3: 1, c4: null, [N]: null, c5: 0 }],
      // Deterministic except for c1, which has three different values.
      ['ANY_VALUE', 'amount_x2', { c1: anyOfC1, c2: 100, c3: 140, c4: null, [N]: null, c5: null }],
      ['BOOL_OR', 'is_big', { c1: true, c2: true, c3: true, c4: null, [N]: null, c5: null }],
      // c1 has false, true, false; c2's NULL does not make it false.
      ['BOOL_AND', 'is_big', { c1: false, c2: true, c3: true, c4: null, [N]: null, c5: null }],
      [
        'MIN',
        'ship_date',
        {
          c1: '2026-01-22',
          c2: '2026-02-14',
          c3: '2026-04-24',
          c4: null,
          [N]: null,
          c5: '2026-07-14',
        },
      ],
      ['COUNT_DISTINCT', 'status_label', { c1: 2, c2: 1, c3: 2, c4: null, [N]: null, c5: 0 }],
    ];

    it.each(oneToManyOverrides)(
      'collapses the joined row-level field under %s in Join Settings (%s)',
      async (fn, field, expected) => {
        await setJoinAggregate(h, ordersTuned, O, field, fn);
        const column = o(field);
        await read(
          `one-to-many-row-level-${fn.toLowerCase()}-${field}`,
          ordersTuned,
          { columnConfig: [CUSTOMER_ID, column] },
          {
            key: CUSTOMER_ID,
            mapRow: row => {
              const value = row[column];
              if (field === 'ship_date') return { ...row, [column]: dateOf(value) };
              if (
                fn === 'ANY_VALUE' &&
                row[CUSTOMER_ID] === 'c1' &&
                [20, 40, 60].includes(Number(value))
              ) {
                return { ...row, [column]: anyOfC1 };
              }
              return row;
            },
            rows: Object.fromEntries(
              Object.entries(expected).map(([key, value]) => [key, { [column]: value }])
            ),
          }
        );
        await setJoinAggregate(h, ordersTuned, O, field, undefined);
      }
    );

    const orderMetrics = [
      o('revenue'),
      o('order_count'),
      o('status_kinds'),
      o('avg_amount'),
      o('amount_per_unit'),
      o('paid_share'),
    ];
    const orderMetricsOf = (values: readonly (number | null)[]): Record<string, number | null> =>
      Object.fromEntries(orderMetrics.map((name, i) => [name, values[i]]));
    // Over the eight linked orders; o8 and o9 would make revenue 1750 and the count 10.
    const orderTotals = orderMetricsOf([
      250, // 60 + 50 + 140
      8,
      2, // {new, done}
      250 / 6, // six non-NULL amounts; the mean of the per-customer averages is 46.67
      250 / 15, // qty 4 + 4 + 5 + 2
      0.5, // paid o1, o4, o5, o7 of 8; the mean of the customers is 0.46, 0.4 without the guard
    ]);

    it('computes the joined metrics per customer, NULL or 0 with no order, and pooled in Totals', async () => {
      await read(
        'one-to-many-metrics-per-customer',
        ordersMain,
        { columnConfig: [CUSTOMER_ID, ...orderMetrics] },
        {
          key: CUSTOMER_ID,
          // [revenue, order_count, status_kinds, avg_amount, amount_per_unit, paid_share]
          rows: {
            // 10 + 30 + 20; 3 orders; {new, done}; 60 / 3; 60 / (1 + 2 + 1); paid 1 of 3.
            c1: orderMetricsOf([60, 3, 2, 20, 15, 1 / 3]),
            // o4's NULL amount is skipped: avg 50, not 25; 50 / (3 + 1); both paid.
            c2: orderMetricsOf([50, 2, 1, 50, 12.5, 1]),
            // Two orders of 70 count twice: 140, not 70.
            c3: orderMetricsOf([140, 2, 2, 70, 28, 0.5]),
            c4: orderMetricsOf([null, 0, 0, null, null, null]),
            // o9's NULL key does not join the NULL-key customer.
            [N]: orderMetricsOf([null, 0, 0, null, null, null]),
            // o10 is a real order with NULL amount and status: NULL sums, a 0 paid share.
            c5: orderMetricsOf([null, 1, 0, null, null, 0]),
          },
          totals: orderTotals,
        }
      );
    });

    it('computes the joined metrics at the coarser region grain', async () => {
      await read(
        'one-to-many-metrics-per-region',
        ordersMain,
        { columnConfig: [REGION, ...orderMetrics] },
        {
          key: REGION,
          rows: {
            // o1..o5: 10 + 30 + 20 + 50; 110 / 4 (mean of customers 35); 110 / 8; paid 3 of 5.
            EU: orderMetricsOf([110, 5, 2, 27.5, 13.75, 0.6]),
            // o6, o7 only; c4 and the NULL key add no row (paid would read 1 / 4 if they did).
            US: orderMetricsOf([140, 2, 2, 70, 28, 0.5]),
            APAC: orderMetricsOf([null, 1, 0, null, null, 0]),
          },
          totals: orderTotals,
        }
      );
    });

    it("keeps A's native metrics beside a 1:M join, unmultiplied", async () => {
      const cells = (
        credit: number,
        customers: number,
        revenue: number | null
      ): Record<string, number | null> => ({
        [aggregated(CREDIT, 'SUM')]: credit,
        [aggregated(CUSTOMER_ID, 'COUNT')]: customers,
        [CREDIT_TOTAL]: credit,
        [o('revenue')]: revenue,
        [aggregated(o('amount'), 'SUM')]: revenue,
      });
      await read(
        'one-to-many-native-metrics',
        ordersMain,
        {
          columnConfig: [REGION, CREDIT, CUSTOMER_ID, CREDIT_TOTAL, o('revenue'), o('amount')],
          aggregationConfig: [
            { column: CREDIT, function: 'SUM' },
            { column: CUSTOMER_ID, function: 'COUNT' },
            { column: o('amount'), function: 'SUM' },
          ],
        },
        {
          key: REGION,
          rows: {
            // 100 + 200, two customers; the fan-out would give 100*3 + 200*2 = 700 and 5.
            EU: cells(300, 2, 110),
            // 300 + 400 + 50; COUNT skips the NULL key; fan-out 300*2 + 400 + 50 = 1050.
            US: cells(750, 2, 140),
            APAC: cells(500, 1, null),
          },
          totals: cells(1550, 5, 250),
        }
      );
    });

    const ownFormulas = [
      'revenue_per_credit',
      'customer_amount_avg',
      'customer_amount_x2',
      'status_count',
      'status_filled',
    ];
    const ownOf = (values: readonly (number | null)[]): Record<string, number | null> =>
      Object.fromEntries(ownFormulas.map((name, i) => [name, values[i]]));
    // Read once per customer: 250 / 1550; (60 + 50 + 140) / 3; 120 + 100 + 280; 3; 4.
    const ownTotals = ownOf([250 / 1550, 250 / 3, 500, 3, 4]);

    it("computes A's formulas over a joined metric, a joined raw column and a joined row-level field, per customer", async () => {
      await read(
        'one-to-many-own-formulas-per-customer',
        ordersMain,
        { columnConfig: [CUSTOMER_ID, ...ownFormulas] },
        {
          key: CUSTOMER_ID,
          // [revenue_per_credit, customer_amount_avg, customer_amount_x2, status_count, status_filled]
          rows: {
            c1: ownOf([60 / 100, 60, 120, 1, 1]),
            c2: ownOf([50 / 200, 50, 100, 1, 1]),
            c3: ownOf([140 / 300, 140, 280, 1, 1]),
            c4: ownOf([null, null, null, 0, 0]),
            [N]: ownOf([null, null, null, 0, 0]),
            // o10 has a NULL status: plain COUNT skips it, COALESCE counts it.
            c5: ownOf([null, null, null, 0, 1]),
          },
          totals: ownTotals,
        }
      );
    });

    it("computes A's formulas over joined fields at the region grain", async () => {
      await read(
        'one-to-many-own-formulas-per-region',
        ordersMain,
        { columnConfig: [REGION, ...ownFormulas] },
        {
          key: REGION,
          rows: {
            // 110 / 300; (60 + 50) / 2; 120 + 100.
            EU: ownOf([110 / 300, 55, 220, 2, 2]),
            // 140 / 750; c4 and the NULL key are not counted (status_filled 3 without the guard).
            US: ownOf([140 / 750, 140, 280, 1, 1]),
            APAC: ownOf([null, null, null, 0, 1]),
          },
          totals: ownTotals,
        }
      );
    });

    it('groups by a joined row-level field collapsed with All True', async () => {
      await setJoinAggregate(h, ordersTuned, O, 'is_big', 'BOOL_AND');
      const cells = (credit: number, revenue: number | null, count: number) => ({
        [aggregated(CREDIT, 'SUM')]: credit,
        [o('revenue')]: revenue,
        [o('order_count')]: count,
      });
      await read(
        'one-to-many-group-by-joined-row-level',
        ordersTuned,
        {
          columnConfig: [o('is_big'), CREDIT, o('revenue'), o('order_count')],
          aggregationConfig: [{ column: CREDIT, function: 'SUM' }],
        },
        {
          key: o('is_big'),
          rows: {
            false: cells(100, 60, 3), // c1
            true: cells(500, 190, 4), // c2 + c3: 50 + 140
            [N]: cells(950, null, 1), // c4, NULL key, c5 (o10): 400 + 50 + 500
          },
        }
      );
      await setJoinAggregate(h, ordersTuned, O, 'is_big', undefined);
    });

    const bucketMetrics = [o('revenue'), o('order_count'), o('avg_amount'), o('paid_share')];
    const bucketOf = (values: readonly (number | null)[]): Record<string, number | null> =>
      Object.fromEntries(bucketMetrics.map((name, i) => [name, values[i]]));

    it.each([
      [
        'QUARTER' as const,
        {
          '2026-01-01': bucketOf([60, 3, 20, 1 / 3]), // c1
          // c2, c3, c4, NULL key: o4..o7. 190 / 3 amounts; paid 3 of 4 (3 / 6 without the guard).
          '2026-04-01': bucketOf([190, 4, 190 / 3, 0.75]),
          '2026-07-01': bucketOf([null, 1, null, 0]), // c5
        },
      ],
      [
        'MONTH' as const,
        {
          '2026-01-01': bucketOf([60, 3, 20, 1 / 3]), // c1
          '2026-04-01': bucketOf([190, 4, 190 / 3, 0.75]), // c2 + c3
          '2026-05-01': bucketOf([null, 0, null, null]), // c4
          '2026-06-01': bucketOf([null, 0, null, null]), // NULL key
          '2026-07-01': bucketOf([null, 1, null, 0]), // c5
        },
      ],
    ])('buckets the customer date by %s beside the joined metrics', async (unit, expected) => {
      await read(
        `one-to-many-date-bucket-${unit.toLowerCase()}`,
        ordersMain,
        {
          columnConfig: [CREATED_AT, ...bucketMetrics],
          dateTruncConfig: [{ column: CREATED_AT, unit }],
        },
        {
          key: CREATED_AT,
          mapRow: row => ({ ...row, [CREATED_AT]: dateOf(row[CREATED_AT]) }),
          rows: expected,
          totals: bucketOf([250, 8, 250 / 6, 0.5]),
        }
      );
    });

    it('computes the joined metrics of an ungrouped report as one pooled row', async () => {
      const rows = await read(
        'one-to-many-ungrouped-metrics',
        ordersMain,
        { columnConfig: orderMetrics },
        { totals: orderTotals }
      );
      expect(rows).toHaveLength(1);
      expect(
        Object.fromEntries(orderMetrics.map(name => [name, Number(rows[0][name]).toFixed(4)]))
      ).toEqual(
        Object.fromEntries(
          Object.entries(orderTotals).map(([name, value]) => [name, Number(value).toFixed(4)])
        )
      );
    });

    it('filters on the collapsed joined row-level field after the join', async () => {
      await read(
        'one-to-many-post-join-filter',
        ordersMain,
        {
          columnConfig: [CUSTOMER_ID, o('amount_x2')],
          filterConfig: [
            { column: o('amount_x2'), operator: 'gte', value: 110, placement: 'post-join' },
          ],
        },
        {
          key: CUSTOMER_ID,
          // The per-customer SUM is compared, not each order: c1 120 passes with no order >= 110.
          rows: { c1: { [o('amount_x2')]: 120 }, c3: { [o('amount_x2')]: 280 } },
          totals: { [aggregated(o('amount_x2'), 'SUM')]: 400 }, // 120 + 280
        }
      );
    });

    it('slices the orders before the join on a joined row-level field and keeps every customer', async () => {
      await read(
        'one-to-many-pre-join-slice',
        ordersMain,
        {
          columnConfig: [CUSTOMER_ID, o('revenue'), o('order_count')],
          filterConfig: [
            { column: o('amount_x2'), operator: 'gte', value: 60, placement: 'pre-join' },
          ],
        },
        {
          key: CUSTOMER_ID,
          // amount_x2 >= 60 keeps o2 (60), o5 (100), o6 (140), o7 (140).
          rows: {
            c1: { [o('revenue')]: 30, [o('order_count')]: 1 },
            c2: { [o('revenue')]: 50, [o('order_count')]: 1 },
            c3: { [o('revenue')]: 140, [o('order_count')]: 2 },
            c4: { [o('revenue')]: null, [o('order_count')]: 0 },
            [N]: { [o('revenue')]: null, [o('order_count')]: 0 },
            c5: { [o('revenue')]: null, [o('order_count')]: 0 },
          },
          totals: { [o('revenue')]: 220, [o('order_count')]: 4 }, // 30 + 50 + 140
        }
      );
    });

    it('slices the orders on a BOOLEAN joined row-level field with Any True', async () => {
      await setJoinAggregate(h, ordersTuned, O, 'is_big', 'BOOL_OR');
      await read(
        'one-to-many-pre-join-slice-boolean',
        ordersTuned,
        {
          columnConfig: [CUSTOMER_ID, o('is_big'), o('order_count')],
          filterConfig: [{ column: o('is_big'), operator: 'is_true', placement: 'pre-join' }],
        },
        {
          key: CUSTOMER_ID,
          // is_big keeps o2, o5, o6, o7; c5's o10 (NULL) goes, so c5 joins nothing.
          rows: {
            c1: { [o('is_big')]: true, [o('order_count')]: 1 },
            c2: { [o('is_big')]: true, [o('order_count')]: 1 },
            c3: { [o('is_big')]: true, [o('order_count')]: 2 },
            c4: { [o('is_big')]: null, [o('order_count')]: 0 },
            [N]: { [o('is_big')]: null, [o('order_count')]: 0 },
            c5: { [o('is_big')]: null, [o('order_count')]: 0 },
          },
        }
      );
      await setJoinAggregate(h, ordersTuned, O, 'is_big', undefined);
    });

    const revenueAtLeast55 = { column: o('revenue'), operator: 'gte' as const, value: 55 };

    it('keeps the customers a metric filter on a selected joined metric passes, and restricts Totals', async () => {
      await read(
        'one-to-many-having-selected',
        ordersMain,
        {
          columnConfig: [CUSTOMER_ID, o('revenue'), o('order_count')],
          filterConfig: [revenueAtLeast55],
        },
        {
          key: CUSTOMER_ID,
          // c2 50 fails; NULLs pass no comparison.
          rows: {
            c1: { [o('revenue')]: 60, [o('order_count')]: 3 },
            c3: { [o('revenue')]: 140, [o('order_count')]: 2 },
          },
          // Orders of the kept customers only: 60 + 140, 3 + 2.
          totals: { [o('revenue')]: 200, [o('order_count')]: 5 },
        }
      );
    });

    it('applies the metric filter on a joined metric that is not selected', async () => {
      await read(
        'one-to-many-having-not-selected',
        ordersMain,
        { columnConfig: [CUSTOMER_ID, o('order_count')], filterConfig: [revenueAtLeast55] },
        {
          key: CUSTOMER_ID,
          rows: { c1: { [o('order_count')]: 3 }, c3: { [o('order_count')]: 2 } },
          totals: { [o('order_count')]: 5 },
        }
      );
    });

    it('keeps the regions a metric filter on a joined metric passes, and restricts Totals', async () => {
      await read(
        'one-to-many-having-per-region',
        ordersMain,
        {
          columnConfig: [REGION, o('revenue'), CREDIT_TOTAL],
          filterConfig: [{ column: o('revenue'), operator: 'gt', value: 120 }],
        },
        {
          key: REGION,
          // EU 110 fails, APAC NULL fails.
          rows: { US: { [o('revenue')]: 140, [CREDIT_TOTAL]: 750 } },
          totals: { [o('revenue')]: 140, [CREDIT_TOTAL]: 750 },
        }
      );
    });

    it('checks a metric filter on a joined metric at the region grain with havingGroupBy', async () => {
      await read(
        'one-to-many-having-group-by',
        ordersMain,
        {
          columnConfig: [CUSTOMER_ID, o('revenue')],
          filterConfig: [{ column: o('revenue'), operator: 'lt', value: 120 }],
          havingGroupBy: { column: [REGION] },
        },
        {
          key: CUSTOMER_ID,
          // By region: EU 110 passes, US 140 and APAC NULL fail.
          rows: { c1: { [o('revenue')]: 60 }, c2: { [o('revenue')]: 50 } },
          // The orders of the kept region: o1..o5.
          totals: { [o('revenue')]: 110 },
        }
      );
    });

    it('computes the joined metrics over the customers a post-join filter on a joined row-level field keeps', async () => {
      const amountX2AtLeast110 = {
        column: o('amount_x2'),
        operator: 'gte' as const,
        value: 110,
        placement: 'post-join' as const,
      };
      // amount_x2 per customer: c1 120 and c3 280 pass, c2 100 fails, the rest are NULL.
      await read(
        'one-to-many-post-join-filter-metric-per-customer',
        ordersMain,
        {
          columnConfig: [CUSTOMER_ID, o('revenue'), o('avg_amount')],
          filterConfig: [amountX2AtLeast110],
        },
        {
          key: CUSTOMER_ID,
          rows: {
            c1: { [o('revenue')]: 60, [o('avg_amount')]: 20 },
            c3: { [o('revenue')]: 140, [o('avg_amount')]: 70 },
          },
          // o1, o2, o3, o6, o7: 200 / 5; the mean of the two customers is 45.
          totals: { [o('revenue')]: 200, [o('avg_amount')]: 40 },
        }
      );
      await read(
        'one-to-many-post-join-filter-metric-per-region',
        ordersMain,
        {
          columnConfig: [REGION, o('revenue'), o('order_count')],
          filterConfig: [amountX2AtLeast110],
        },
        {
          key: REGION,
          // EU keeps c1 only (not c2's 50), US keeps c3, APAC keeps nothing.
          rows: {
            EU: { [o('revenue')]: 60, [o('order_count')]: 3 },
            US: { [o('revenue')]: 140, [o('order_count')]: 2 },
          },
          totals: { [o('revenue')]: 200, [o('order_count')]: 5 },
        }
      );
    });

    it('computes the joined metrics over the customers a filter on a main column keeps', async () => {
      await read(
        'one-to-many-main-filter-metric',
        ordersMain,
        {
          columnConfig: [CUSTOMER_ID, o('revenue'), o('avg_amount')],
          filterConfig: [{ column: REGION, operator: 'eq', value: 'EU' }],
        },
        {
          key: CUSTOMER_ID,
          rows: {
            c1: { [o('revenue')]: 60, [o('avg_amount')]: 20 },
            c2: { [o('revenue')]: 50, [o('avg_amount')]: 50 },
          },
          // o1..o5: (10 + 30 + 20 + 50) / 4; the mean of the customers is 35.
          totals: { [o('revenue')]: 110, [o('avg_amount')]: 27.5 },
        }
      );
    });

    it('applies a metric filter on a joined metric after a pre-join slice', async () => {
      await read(
        'one-to-many-slice-and-having',
        ordersMain,
        {
          columnConfig: [CUSTOMER_ID, o('revenue')],
          filterConfig: [
            { column: o('amount_x2'), operator: 'gte', value: 60, placement: 'pre-join' },
            { column: o('revenue'), operator: 'gte', value: 50 },
          ],
        },
        {
          key: CUSTOMER_ID,
          // Sliced revenue: c1 30 (o2), c2 50 (o5), c3 140 (o6 + o7). c1 now fails.
          rows: { c2: { [o('revenue')]: 50 }, c3: { [o('revenue')]: 140 } },
          totals: { [o('revenue')]: 190 },
        }
      );
    });

    it.each([
      [
        'MONTH' as const,
        {
          // ship_date is collapsed by MAX first: c1 03-07, c2 02-27, c3 05-03, c5 07-14.
          '2026-02-01': [200, 50, 2], // c2
          '2026-03-01': [100, 60, 3], // c1
          '2026-05-01': [300, 140, 2], // c3
          '2026-07-01': [500, null, 1], // c5
          [N]: [450, null, 0], // c4 + NULL key: 400 + 50
        },
      ],
      [
        'QUARTER' as const,
        {
          '2026-01-01': [300, 110, 5], // c1 + c2
          '2026-04-01': [300, 140, 2], // c3
          '2026-07-01': [500, null, 1], // c5
          [N]: [450, null, 0],
        },
      ],
    ])('buckets a joined row-level DATE field by %s', async (unit, expected) => {
      const shipDate = o('ship_date');
      await read(
        `one-to-many-joined-date-bucket-${unit.toLowerCase()}`,
        ordersMain,
        {
          columnConfig: [shipDate, CREDIT, o('revenue'), o('order_count')],
          aggregationConfig: [{ column: CREDIT, function: 'SUM' }],
          dateTruncConfig: [{ column: shipDate, unit }],
        },
        {
          key: shipDate,
          mapRow: row => ({ ...row, [shipDate]: dateOf(row[shipDate]) }),
          rows: Object.fromEntries(
            Object.entries(expected).map(([key, [credit, revenue, count]]) => [
              key,
              {
                [aggregated(CREDIT, 'SUM')]: credit,
                [o('revenue')]: revenue,
                [o('order_count')]: count,
              },
            ])
          ),
          totals: {
            [aggregated(CREDIT, 'SUM')]: 1550,
            [o('revenue')]: 250,
            [o('order_count')]: 8,
          },
        }
      );
    });

    // Report SUM/AVG/MIN/MAX read one collapsed value per customer, or the joined rows under ANY_VALUE.
    const regionFns = ['SUM', 'AVG', 'MIN', 'MAX'] as const;
    it.each([
      [
        'a real joined column over the collapsed values',
        'amount',
        undefined,
        {
          EU: [110, 55, 50, 60], // c1 60, c2 50
          US: [140, 140, 140, 140], // c3
          APAC: [null, null, null, null], // c5's SUM is NULL
          totals: [250, 250 / 3, 50, 140],
        },
      ],
      [
        'a real joined column over the joined rows with ANY_VALUE',
        'amount',
        'ANY_VALUE' as const,
        {
          EU: [110, 110 / 4, 10, 50], // o1..o5: 10, 30, 20, NULL, 50
          US: [140, 70, 70, 70], // o6, o7
          APAC: [null, null, null, null], // o10
          totals: [250, 250 / 6, 10, 70],
        },
      ],
      [
        'a joined row-level field over the collapsed values',
        'amount_x2',
        undefined,
        {
          EU: [220, 110, 100, 120], // c1 120, c2 100
          US: [280, 280, 280, 280], // c3
          APAC: [null, null, null, null],
          totals: [500, 500 / 3, 100, 280],
        },
      ],
      [
        'a joined row-level field over the joined rows with ANY_VALUE',
        'amount_x2',
        'ANY_VALUE' as const,
        {
          EU: [220, 220 / 4, 20, 100], // o1..o5: 20, 60, 40, NULL, 100
          US: [280, 140, 140, 140], // o6, o7: 140 twice
          APAC: [null, null, null, null],
          totals: [500, 500 / 6, 20, 140],
        },
      ],
    ])('aggregates %s at the region grain', async (_name, field, dedup, expected) => {
      const column = o(field);
      const cellsOf = (values: readonly (number | null)[]) =>
        Object.fromEntries(regionFns.map((fn, i) => [aggregated(column, fn), values[i]]));
      await setJoinAggregate(h, ordersTuned, O, field, dedup);
      const { totals, ...regions } = expected;
      await read(
        `one-to-many-report-aggregation-${field}-${dedup ?? 'default'}`.toLowerCase(),
        ordersTuned,
        {
          columnConfig: [REGION, column],
          aggregationConfig: regionFns.map(fn => ({ column, function: fn })),
        },
        {
          key: REGION,
          rows: Object.fromEntries(Object.entries(regions).map(([k, v]) => [k, cellsOf(v)])),
          totals: cellsOf(totals),
        }
      );
      await setJoinAggregate(h, ordersTuned, O, field, undefined);
    });

    it('counts unique joined values from the joined rows and counts customers with a value', async () => {
      const label = o('status_label');
      await read(
        'one-to-many-report-count-unique-on-joined-row-level',
        ordersMain,
        {
          columnConfig: [REGION, label],
          aggregationConfig: [{ column: label, function: 'COUNT_DISTINCT' }],
        },
        {
          key: REGION,
          rows: {
            EU: { [aggregated(label, 'COUNT_DISTINCT')]: 2 }, // NEW, DONE ×4
            // NEW, DONE: 2, where c3's one collapsed value would give 1.
            US: { [aggregated(label, 'COUNT_DISTINCT')]: 2 },
            APAC: { [aggregated(label, 'COUNT_DISTINCT')]: 0 }, // o10: NULL
          },
          // {NEW, DONE}, where the three collapsed values would give 3.
          totals: { [aggregated(label, 'COUNT_DISTINCT')]: 2 },
        }
      );
      // COUNT is not recomputed from the joined rows: it counts the customers with a value.
      await read(
        'one-to-many-report-count-on-joined-row-level',
        ordersMain,
        {
          columnConfig: [REGION, label],
          aggregationConfig: [{ column: label, function: 'COUNT' }],
        },
        {
          key: REGION,
          rows: {
            EU: { [aggregated(label, 'COUNT')]: 2 }, // c1, c2; not the 5 orders
            US: { [aggregated(label, 'COUNT')]: 1 }, // c3; c4 and the NULL key have NULL
            APAC: { [aggregated(label, 'COUNT')]: 0 }, // c5's only label is NULL
          },
          // Totals drop a joined COUNT beside COUNT_DISTINCT: {NEW, DONE}.
          totals: {
            [aggregated(label, 'COUNT')]: undefined,
            [aggregated(label, 'COUNT_DISTINCT')]: 2,
          },
        }
      );
    });

    it('keeps the month a metric filter on a joined metric passes, though no day of it does', async () => {
      await read(
        'one-to-many-having-month-bucket',
        ordersMain,
        {
          columnConfig: [CREATED_AT, o('revenue'), o('order_count')],
          dateTruncConfig: [{ column: CREATED_AT, unit: 'MONTH' }],
          filterConfig: [{ column: o('revenue'), operator: 'gte', value: 150 }],
        },
        {
          key: CREATED_AT,
          mapRow: row => ({ ...row, [CREATED_AT]: dateOf(row[CREATED_AT]) }),
          // April: c2 (04-02) 50 + c3 (04-20) 140. Neither day reaches 150 on its own.
          rows: { '2026-04-01': { [o('revenue')]: 190, [o('order_count')]: 4 } },
          totals: { [o('revenue')]: 190, [o('order_count')]: 4 },
        }
      );
    });

    it('applies a metric filter on a joined metric while grouping by a joined row-level field', async () => {
      await setJoinAggregate(h, ordersTuned, O, 'is_big', 'BOOL_AND');
      await read(
        'one-to-many-group-by-joined-row-level-having',
        ordersTuned,
        {
          columnConfig: [o('is_big'), CREDIT, o('revenue')],
          aggregationConfig: [{ column: CREDIT, function: 'SUM' }],
          filterConfig: [{ column: o('revenue'), operator: 'gte', value: 100 }],
        },
        {
          key: o('is_big'),
          // false (c1) 60 and NULL (c4, NULL key, c5) NULL fail; true is c2 + c3.
          rows: { true: { [aggregated(CREDIT, 'SUM')]: 500, [o('revenue')]: 190 } },
          totals: { [aggregated(CREDIT, 'SUM')]: 500, [o('revenue')]: 190 },
        }
      );
      await setJoinAggregate(h, ordersTuned, O, 'is_big', undefined);
    });

    it("reads a joined raw column in A's formula as the Join Settings roll it up", async () => {
      await setJoinAggregate(h, ordersTuned, O, 'amount', 'MAX');
      await read(
        'one-to-many-own-formula-join-settings-max',
        ordersTuned,
        { columnConfig: [REGION, 'customer_amount_avg'] },
        {
          key: REGION,
          // MAX amount per customer: c1 30, c2 50, c3 70, c5 NULL. Under the default SUM EU is 55.
          rows: {
            EU: { customer_amount_avg: 40 }, // (30 + 50) / 2
            US: { customer_amount_avg: 70 },
            APAC: { customer_amount_avg: null },
          },
          totals: { customer_amount_avg: 50 }, // (30 + 50 + 70) / 3
        }
      );
      await setJoinAggregate(h, ordersTuned, O, 'amount', undefined);
    });

    it('slices the orders before the join on a joined raw column and narrows the joined metrics', async () => {
      await read(
        'one-to-many-pre-join-slice-raw-column',
        ordersMain,
        {
          columnConfig: [CUSTOMER_ID, o('revenue'), o('order_count')],
          filterConfig: [
            { column: o('status'), operator: 'eq', value: 'done', placement: 'pre-join' },
          ],
        },
        {
          key: CUSTOMER_ID,
          // status 'done' keeps o2, o3, o4, o5, o7; o10's NULL status goes.
          rows: {
            c1: { [o('revenue')]: 50, [o('order_count')]: 2 }, // 30 + 20
            c2: { [o('revenue')]: 50, [o('order_count')]: 2 }, // NULL + 50
            c3: { [o('revenue')]: 70, [o('order_count')]: 1 },
            c4: { [o('revenue')]: null, [o('order_count')]: 0 },
            [N]: { [o('revenue')]: null, [o('order_count')]: 0 },
            c5: { [o('revenue')]: null, [o('order_count')]: 0 },
          },
          totals: { [o('revenue')]: 170, [o('order_count')]: 5 },
        }
      );
    });

    it("narrows A's formulas over joined columns with a pre-join slice", async () => {
      await read(
        'one-to-many-pre-join-slice-own-formulas',
        ordersMain,
        {
          columnConfig: [REGION, 'customer_amount_avg', 'status_filled'],
          filterConfig: [
            { column: o('amount_x2'), operator: 'gte', value: 60, placement: 'pre-join' },
          ],
        },
        {
          key: REGION,
          // The slice keeps o2 (c1 30 done), o5 (c2 50 done), o6 and o7 (c3 70 + 70).
          rows: {
            EU: { customer_amount_avg: 40, status_filled: 2 }, // (30 + 50) / 2
            US: { customer_amount_avg: 140, status_filled: 1 },
            // c5's o10 is sliced away, so c5 has no joined row: not counted, where it was 1.
            APAC: { customer_amount_avg: null, status_filled: 0 },
          },
          totals: { customer_amount_avg: (30 + 50 + 140) / 3, status_filled: 3 },
        }
      );
    });

    it("keeps the regions a metric filter on A's own metric passes, beside a joined metric", async () => {
      await read(
        'one-to-many-having-own-metric',
        ordersMain,
        {
          columnConfig: [REGION, CREDIT_TOTAL, o('revenue')],
          filterConfig: [{ column: CREDIT_TOTAL, operator: 'gt', value: 400 }],
        },
        {
          key: REGION,
          // EU 300 fails; US 750 and APAC 500 pass.
          rows: {
            US: { [CREDIT_TOTAL]: 750, [o('revenue')]: 140 },
            APAC: { [CREDIT_TOTAL]: 500, [o('revenue')]: null },
          },
          totals: { [CREDIT_TOTAL]: 1250, [o('revenue')]: 140 },
        }
      );
    });

    it("keeps the regions a metric filter on A's formula over a joined raw column passes", async () => {
      await read(
        'one-to-many-having-own-formula-raw-column',
        ordersMain,
        {
          columnConfig: [REGION, 'customer_amount_avg'],
          filterConfig: [{ column: 'customer_amount_avg', operator: 'gt', value: 100 }],
        },
        {
          key: REGION,
          // EU (60 + 50) / 2 = 55 fails, APAC NULL fails.
          rows: { US: { customer_amount_avg: 140 } },
          totals: { customer_amount_avg: 140 },
        }
      );
    });

    it("filters on A's formula over a joined metric", async () => {
      await read(
        'one-to-many-filter-own-formula',
        ordersMain,
        {
          columnConfig: [CUSTOMER_ID, 'revenue_per_credit'],
          filterConfig: [{ column: 'revenue_per_credit', operator: 'gt', value: 0.3 }],
        },
        {
          key: CUSTOMER_ID,
          // c1 60 / 100 and c3 140 / 300 pass; c2 50 / 200 fails.
          rows: {
            c1: { revenue_per_credit: 0.6 },
            c3: { revenue_per_credit: 140 / 300 },
          },
          // (60 + 140) / (100 + 300)
          totals: { revenue_per_credit: 0.5 },
        }
      );
    });

    it('refuses a report aggregation on a joined metric at save and at run alike', async () => {
      const report = await reportOn(h, ordersMain, {
        columnConfig: [REGION, o('revenue')],
        aggregationConfig: [{ column: o('revenue'), function: 'SUM' }],
      });
      const saveCodes = await validationCodesOf(h, report);
      expect(saveCodes).toContain('AGGREGATION_ON_CALCULATED_FIELD');
      expect(await runRefusalCodesOf(h, report)).toEqual(saveCodes);
    });

    it('sorts by a joined metric and limits the rows', async () => {
      await read(
        'one-to-many-sort-limit',
        ordersMain,
        {
          columnConfig: [CUSTOMER_ID, o('revenue')],
          sortConfig: [{ column: o('revenue'), direction: 'desc' }],
          limitConfig: 2,
        },
        {
          key: CUSTOMER_ID,
          rows: { c3: { [o('revenue')]: 140 }, c1: { [o('revenue')]: 60 } },
          order: ['c3', 'c1'],
        }
      );
      await read(
        'one-to-many-sort-two-keys-limit',
        ordersMain,
        {
          columnConfig: [CUSTOMER_ID, o('order_count')],
          sortConfig: [
            { column: o('order_count'), direction: 'desc' },
            { column: CUSTOMER_ID, direction: 'asc' },
          ],
          limitConfig: 4,
        },
        {
          key: CUSTOMER_ID,
          // 3, then c2 and c3 with 2 each by id, then c5 with 1; c4 and the NULL key have 0.
          rows: {
            c1: { [o('order_count')]: 3 },
            c2: { [o('order_count')]: 2 },
            c3: { [o('order_count')]: 2 },
            c5: { [o('order_count')]: 1 },
          },
          order: ['c1', 'c2', 'c3', 'c5'],
        }
      );
      await read(
        'one-to-many-sort-joined-row-level-limit',
        ordersMain,
        {
          columnConfig: [CUSTOMER_ID, o('amount_x2')],
          sortConfig: [{ column: o('amount_x2'), direction: 'desc' }],
          limitConfig: 3,
        },
        {
          key: CUSTOMER_ID,
          rows: {
            c3: { [o('amount_x2')]: 280 },
            c1: { [o('amount_x2')]: 120 },
            c2: { [o('amount_x2')]: 100 },
          },
          order: ['c3', 'c1', 'c2'],
        }
      );
    });
  });
});
