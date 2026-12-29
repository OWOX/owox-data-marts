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

// M:1 orders → customers, and students ↔ courses through the enrollments bridge, both directions.

// ── Seeds ──

const CUSTOMERS_SQL = valuesSql(
  [
    ['customer_id', 'VARCHAR'],
    ['segment', 'VARCHAR'],
    ['tier', 'VARCHAR'],
    ['credit_limit', 'DOUBLE'],
    ['score', 'DOUBLE'],
  ],
  [
    ['c1', 'retail', 'gold', 100, 10],
    ['c2', 'retail', 'silver', 200, null],
    ['c3', 'b2b', null, 300, 30],
    ['c4', 'b2b', 'gold', 400, 40],
    [null, 'retail', 'gold', 1000, 1000],
  ]
);

const ORDERS_SQL = valuesSql(
  [
    ['order_id', 'VARCHAR'],
    ['customer_id', 'VARCHAR'],
    ['channel', 'VARCHAR'],
    ['order_date', 'DATE'],
    ['amount', 'DOUBLE'],
  ],
  [
    ['o1', 'c1', 'web', '2026-01-05', 10],
    ['o2', 'c1', 'web', '2026-01-20', 20],
    ['o3', 'c1', 'shop', '2026-02-03', 30],
    ['o4', 'c2', 'web', '2026-02-10', 40],
    ['o5', 'c2', 'shop', '2026-03-01', 50],
    ['o6', 'c3', 'shop', '2026-03-15', 60],
    ['o7', 'c9', 'web', '2026-01-25', 70],
    ['o8', null, 'shop', '2026-02-28', 80],
  ]
);

const STUDENTS_SQL = valuesSql(
  [
    ['student_id', 'VARCHAR'],
    ['cohort', 'VARCHAR'],
    ['enrolled_on', 'DATE'],
    ['fee', 'DOUBLE'],
  ],
  [
    ['s1', 'A', '2026-01-10', 100],
    ['s2', 'B', '2026-02-05', 200],
    ['s3', 'A', '2026-02-20', 300],
    ['s4', 'B', '2026-03-01', 400],
    [null, 'B', '2026-03-15', 50],
    ['s5', 'C', '2026-04-02', 500],
    ['s6', 'C', '2026-04-20', 600],
  ]
);

const ENROLLMENTS_SQL = valuesSql(
  [
    ['enrollment_id', 'VARCHAR'],
    ['student_id', 'VARCHAR'],
    ['course_id', 'VARCHAR'],
    ['grade', 'DOUBLE'],
    ['enrolled_at', 'DATE'],
  ],
  [
    ['e1', 's1', 'k1', 80, '2026-01-15'],
    ['e2', 's1', 'k1', 90, '2026-03-10'],
    ['e3', 's1', 'k2', 70, '2026-01-20'],
    ['e4', 's2', 'k2', null, '2026-02-10'],
    ['e5', 's2', 'k3', 60, '2026-02-12'],
    ['e6', 's3', 'k9', 50, '2026-02-25'],
    ['e7', 's3', 'k1', 100, '2026-03-05'],
    ['e8', 's9', 'k2', 40, '2026-01-30'],
    ['e9', null, 'k3', 30, '2026-02-01'],
    ['e10', 's5', 'k5', 65, '2026-03-20'],
    ['e11', 's3', null, 20, '2026-03-25'],
    ['e12', 's6', 'k9', 45, '2026-03-28'],
  ]
);

const COURSES_SQL = valuesSql(
  [
    ['course_id', 'VARCHAR'],
    ['dept', 'VARCHAR'],
    ['credits', 'DOUBLE'],
  ],
  [
    ['k1', 'math', 4],
    ['k2', 'math', 3],
    ['k3', 'art', 5],
    ['k4', 'art', 2],
    ['k5', null, null],
    [null, 'bio', 100],
  ]
);

// No key, and (s1, k1) twice.
const LINKS_SQL = valuesSql(
  [
    ['student_id', 'VARCHAR'],
    ['course_id', 'VARCHAR'],
  ],
  [
    ['s1', 'k1'],
    ['s1', 'k1'],
    ['s1', 'k2'],
    ['s2', 'k2'],
    ['s2', 'k3'],
    ['s3', 'k1'],
  ]
);

const N = NULL_KEY;

// M:1
const ORDER_ID = 'order_id';
const CUSTOMER_ID = 'customer_id';
const CHANNEL = 'channel';
const ORDER_DATE = 'order_date';
const AMOUNT = 'amount';
const C = 'customer';
const cu = (field: string): string => joined(C, field);

// Bridge
const STUDENT_ID = 'student_id';
const COHORT = 'cohort';
const ENROLLED_ON = 'enrolled_on';
const FEE = 'fee';
const COURSE_ID = 'course_id';
const DEPT = 'dept';
const E = 'enrollments';
const EC = 'enrollments.courses';
const ES = 'enrollments.students';
const L = 'links';
const LC = 'links.courses';
const en = (field: string): string => joined(E, field);
const co = (field: string): string => joined(EC, field);
const st = (field: string): string => joined(ES, field);

const cellsOf =
  (names: readonly string[]) =>
  (values: readonly unknown[]): Record<string, unknown> =>
    Object.fromEntries(names.map((name, i) => [name, values[i]]));

const tableOf = (
  names: readonly string[],
  rows: Record<string, readonly unknown[]>
): Record<string, Record<string, unknown>> =>
  Object.fromEntries(Object.entries(rows).map(([key, values]) => [key, cellsOf(names)(values)]));

describe('Joined calculated fields on DuckDB: M:1 and M:M through a bridge (e2e)', () => {
  let h: Harness;
  // Separate mains for tests that change Join Settings, so the others keep the defaults.
  let ordersMain: string;
  let ordersTuned: string;
  let studentsMain: string;
  let studentsTuned: string;
  let coursesMain: string;
  let studentsLinked: string;

  const read = (
    name: string,
    martId: string,
    controls: ReportControls,
    expectation: ReportExpectation
  ): Promise<Row[]> =>
    reportOn(h, martId, controls).then(report => expectReport(h, name, report, expectation));

  beforeAll(async () => {
    h = await bootHarness();

    // ── M:1 ──
    const customers = await createSqlMart(h, 'customers', CUSTOMERS_SQL, {
      primaryKey: ['customer_id'],
    });
    await saveCalculatedFields(
      h,
      customers.id,
      [
        calculatedField('credit_x2', 'DOUBLE', `${ref('credit_limit')} * 2`),
        calculatedField('score_x2', 'DOUBLE', `${ref('score')} * 2`),
        calculatedField('is_gold', 'BOOLEAN', `${ref('tier')} = 'gold'`),
        calculatedField('credit_total', 'DOUBLE', `SUM(${ref('credit_limit')})`),
        calculatedField('customer_count', 'BIGINT', `COUNT(${ref('customer_id')})`),
        calculatedField('score_avg', 'DOUBLE', `AVG(${ref('score')})`),
        calculatedField('tier_kinds', 'BIGINT', `COUNT(DISTINCT ${ref('tier')})`),
        calculatedField(
          'score_per_customer',
          'DOUBLE',
          `SUM(${ref('score')}) * 1.0 / NULLIF(COUNT(${ref('customer_id')}), 0)`
        ),
        calculatedField(
          'gold_share',
          'DOUBLE',
          `AVG(CASE WHEN ${ref('tier')} = 'gold' THEN 1.0 ELSE 0.0 END)`
        ),
      ],
      {
        credit_x2: 'column',
        score_x2: 'column',
        is_gold: 'column',
        credit_total: 'metric',
        customer_count: 'metric',
        score_avg: 'metric',
        tier_kinds: 'metric',
        score_per_customer: 'metric',
        gold_share: 'metric',
      }
    );
    const ordersOf = async (title: string): Promise<string> => {
      const mart = await createSqlMart(h, title, ORDERS_SQL);
      await relate(h, mart.id, customers.id, C, CUSTOMER_ID);
      return mart.id;
    };
    ordersMain = await ordersOf('orders with customer');
    ordersTuned = await ordersOf('orders with customer, tuned');
    await saveCalculatedFields(
      h,
      ordersMain,
      [
        calculatedField('amount_total', 'DOUBLE', `SUM(${ref(AMOUNT)})`),
        calculatedField(
          'amount_per_credit',
          'DOUBLE',
          `SUM(${ref(AMOUNT)}) * 1.0 / NULLIF(${ref('credit_total', C)}, 0)`
        ),
        calculatedField('customer_credit_avg', 'DOUBLE', `AVG(${ref('credit_limit', C)})`),
        calculatedField('customer_credit_x2', 'DOUBLE', `SUM(${ref('credit_x2', C)})`),
        calculatedField('tier_count', 'BIGINT', `COUNT(${ref('tier', C)})`),
        calculatedField('tier_filled', 'BIGINT', `COUNT(COALESCE(${ref('tier', C)}, 'none'))`),
      ],
      {
        amount_total: 'metric',
        amount_per_credit: 'metric',
        customer_credit_avg: 'metric',
        customer_credit_x2: 'metric',
        tier_count: 'metric',
        tier_filled: 'metric',
      }
    );

    // ── Bridge, students → enrollments → courses ──
    const courses = await createSqlMart(h, 'courses', COURSES_SQL, { primaryKey: ['course_id'] });
    await saveCalculatedFields(
      h,
      courses.id,
      [
        calculatedField('is_heavy', 'BOOLEAN', `${ref('credits')} >= 4`),
        calculatedField('credits_x10', 'DOUBLE', `${ref('credits')} * 10`),
        calculatedField('credit_sum', 'DOUBLE', `SUM(${ref('credits')})`),
        calculatedField('dept_kinds', 'BIGINT', `COUNT(DISTINCT ${ref('dept')})`),
        calculatedField('course_count', 'BIGINT', `COUNT(${ref('course_id')})`),
        calculatedField(
          'heavy_share',
          'DOUBLE',
          `AVG(CASE WHEN ${ref('credits')} >= 4 THEN 1.0 ELSE 0.0 END)`
        ),
        calculatedField(
          'credits_per_course',
          'DOUBLE',
          `SUM(${ref('credits')}) * 1.0 / NULLIF(COUNT(${ref('course_id')}), 0)`
        ),
      ],
      {
        is_heavy: 'column',
        credits_x10: 'column',
        credit_sum: 'metric',
        dept_kinds: 'metric',
        course_count: 'metric',
        heavy_share: 'metric',
        credits_per_course: 'metric',
      }
    );
    const enrollmentMetricFields = [
      calculatedField('grade_avg', 'DOUBLE', `AVG(${ref('grade')})`),
      calculatedField('enrollment_count', 'BIGINT', `COUNT(${ref('enrollment_id')})`),
    ];
    const enrollmentLevels = { grade_avg: 'metric', enrollment_count: 'metric' } as const;
    const enrollments = await createSqlMart(h, 'enrollments', ENROLLMENTS_SQL, {
      primaryKey: ['enrollment_id'],
    });
    await saveCalculatedFields(h, enrollments.id, enrollmentMetricFields, enrollmentLevels);
    await relate(h, enrollments.id, courses.id, 'courses', COURSE_ID);

    const studentsOf = async (title: string): Promise<string> => {
      const mart = await createSqlMart(h, title, STUDENTS_SQL);
      await relate(h, mart.id, enrollments.id, E, STUDENT_ID);
      return mart.id;
    };
    studentsMain = await studentsOf('students with enrollments');
    studentsTuned = await studentsOf('students with enrollments, tuned');
    await saveCalculatedFields(
      h,
      studentsMain,
      [
        calculatedField('fee_total', 'DOUBLE', `SUM(${ref(FEE)})`),
        calculatedField(
          'credits_per_fee',
          'DOUBLE',
          `${ref('credit_sum', EC)} * 1.0 / NULLIF(SUM(${ref(FEE)}), 0)`
        ),
        calculatedField(
          'enrollments_per_student',
          'DOUBLE',
          `${ref('enrollment_count', E)} * 1.0 / NULLIF(COUNT(${ref(STUDENT_ID)}), 0)`
        ),
        calculatedField(
          'courses_per_student',
          'DOUBLE',
          `${ref('course_count', EC)} * 1.0 / NULLIF(COUNT(${ref(STUDENT_ID)}), 0)`
        ),
        calculatedField('dept_count', 'BIGINT', `COUNT(${ref(DEPT, EC)})`),
        calculatedField('dept_filled', 'BIGINT', `COUNT(COALESCE(${ref(DEPT, EC)}, 'none'))`),
        calculatedField('credits_avg_raw', 'DOUBLE', `AVG(${ref('credits', EC)})`),
        calculatedField('credits_x10_sum', 'DOUBLE', `SUM(${ref('credits_x10', EC)})`),
        calculatedField('grade_avg_pct', 'DOUBLE', `${ref('grade_avg', E)} / 100.0`),
        calculatedField(
          'depts_per_student',
          'DOUBLE',
          `${ref('dept_kinds', EC)} * 1.0 / NULLIF(COUNT(${ref(STUDENT_ID)}), 0)`
        ),
      ],
      {
        fee_total: 'metric',
        credits_per_fee: 'metric',
        enrollments_per_student: 'metric',
        courses_per_student: 'metric',
        dept_count: 'metric',
        dept_filled: 'metric',
        credits_avg_raw: 'metric',
        credits_x10_sum: 'metric',
        grade_avg_pct: 'metric',
        depts_per_student: 'metric',
      }
    );

    // ── Keyless link table → the same courses ──
    const links = await createSqlMart(h, 'student course links', LINKS_SQL);
    await saveCalculatedFields(
      h,
      links.id,
      [calculatedField('link_count', 'BIGINT', `COUNT(${ref(COURSE_ID)})`)],
      { link_count: 'metric' }
    );
    await relate(h, links.id, courses.id, 'courses', COURSE_ID);
    studentsLinked = (await createSqlMart(h, 'students with links', STUDENTS_SQL)).id;
    await relate(h, studentsLinked, links.id, L, STUDENT_ID);

    // ── Bridge, reverse: courses → enrollments → students (own marts, so no join loops back) ──
    const studentsJoined = await createSqlMart(h, 'students (joined)', STUDENTS_SQL, {
      primaryKey: ['student_id'],
    });
    await saveCalculatedFields(
      h,
      studentsJoined.id,
      [
        calculatedField('student_count', 'BIGINT', `COUNT(${ref(STUDENT_ID)})`),
        calculatedField('fee_sum', 'DOUBLE', `SUM(${ref(FEE)})`),
        calculatedField('fee_avg', 'DOUBLE', `AVG(${ref(FEE)})`),
        calculatedField('cohort_kinds', 'BIGINT', `COUNT(DISTINCT ${ref(COHORT)})`),
      ],
      { student_count: 'metric', fee_sum: 'metric', fee_avg: 'metric', cohort_kinds: 'metric' }
    );
    const enrollmentsToStudents = await createSqlMart(
      h,
      'enrollments to students',
      ENROLLMENTS_SQL,
      { primaryKey: ['enrollment_id'] }
    );
    await saveCalculatedFields(
      h,
      enrollmentsToStudents.id,
      enrollmentMetricFields,
      enrollmentLevels
    );
    await relate(h, enrollmentsToStudents.id, studentsJoined.id, 'students', STUDENT_ID);
    const coursesMart = await createSqlMart(h, 'courses with enrollments', COURSES_SQL);
    coursesMain = coursesMart.id;
    await relate(h, coursesMain, enrollmentsToStudents.id, E, COURSE_ID);
    await saveCalculatedFields(
      h,
      coursesMain,
      [
        calculatedField('credits_total', 'DOUBLE', `SUM(${ref('credits')})`),
        calculatedField(
          'fee_per_credit',
          'DOUBLE',
          `${ref('fee_sum', ES)} * 1.0 / NULLIF(SUM(${ref('credits')}), 0)`
        ),
        calculatedField(
          'students_per_course',
          'DOUBLE',
          `${ref('student_count', ES)} * 1.0 / NULLIF(COUNT(${ref(COURSE_ID)}), 0)`
        ),
      ],
      { credits_total: 'metric', fee_per_credit: 'metric', students_per_course: 'metric' }
    );
  }, 600_000);

  afterAll(async () => {
    await closeHarness(h);
  }, 120_000);

  // ── M:1 ──

  // c1 has o1..o3, c2 o4, o5, c3 o6; a metric counts each linked customer once per report group.

  describe('M:1 orders and customers', () => {
    const perOrder = (c1: unknown, c2: unknown, c3: unknown): Record<string, unknown> => ({
      o1: c1,
      o2: c1,
      o3: c1,
      o4: c2,
      o5: c2,
      o6: c3,
      o7: null,
      o8: null,
    });

    it('repeats the customer row-level fields on each of its orders under the defaults', async () => {
      const rowLevel = [cu('credit_x2'), cu('score_x2'), cu('is_gold'), cu('segment')];
      const c1 = [200, 20, 'true', 'retail'];
      const c2 = [400, null, 'false', 'retail'];
      const none = [null, null, null, null];
      await read(
        'many-to-one-row-level-defaults',
        ordersMain,
        { columnConfig: [ORDER_ID, AMOUNT, ...rowLevel] },
        {
          key: ORDER_ID,
          // credit_x2 and score_x2 SUM over one row; is_gold and segment STRING_AGG of one value.
          rows: tableOf(rowLevel, {
            o1: c1,
            o2: c1,
            o3: c1,
            o4: c2,
            o5: c2,
            o6: [600, 60, null, 'b2b'],
            o7: none,
            o8: none,
          }),
          totals: {
            [aggregated(AMOUNT, 'SUM')]: 360, // 10 + 20 + ... + 80, every order once
            // Once per linked customer: 200 + 400 + 600, not the per-order 200*3 + 400*2 + 600.
            [aggregated(cu('credit_x2'), 'SUM')]: 1200,
            [aggregated(cu('credit_x2'), 'AVG')]: 400, // 1200 / 3, not 2000 / 6
            [aggregated(cu('score_x2'), 'SUM')]: 80, // 20 + 60, not 20*3 + 60
          },
        }
      );
    });

    // No customer means no joined row, so COUNT gives NULL; c2's NULL score_x2 counts 0.
    const manyToOneOverrides: [AggregateFunction, string, Record<string, unknown>][] = [
      ['MIN', 'credit_x2', perOrder(200, 400, 600)],
      ['MAX', 'credit_x2', perOrder(200, 400, 600)],
      ['AVG', 'credit_x2', perOrder(200, 400, 600)],
      ['ANY_VALUE', 'credit_x2', perOrder(200, 400, 600)],
      ['COUNT', 'score_x2', perOrder(1, 0, 1)],
      ['COUNT_DISTINCT', 'score_x2', perOrder(1, 0, 1)],
      ['BOOL_OR', 'is_gold', perOrder(true, false, null)],
      ['BOOL_AND', 'is_gold', perOrder(true, false, null)],
    ];

    it.each(manyToOneOverrides)(
      'collapses the customer row-level field under %s in Join Settings (%s)',
      async (fn, field, expected) => {
        await setJoinAggregate(h, ordersTuned, C, field, fn);
        await read(
          `many-to-one-row-level-${fn.toLowerCase()}-${field}`,
          ordersTuned,
          { columnConfig: [ORDER_ID, cu(field)] },
          {
            key: ORDER_ID,
            rows: Object.fromEntries(
              Object.entries(expected).map(([key, value]) => [key, { [cu(field)]: value }])
            ),
          }
        );
        await setJoinAggregate(h, ordersTuned, C, field, undefined);
      }
    );

    const customerMetrics = [
      cu('credit_total'),
      cu('customer_count'),
      cu('score_avg'),
      cu('tier_kinds'),
      cu('score_per_customer'),
      cu('gold_share'),
    ];
    // [credit_total, customer_count, score_avg, tier_kinds, score_per_customer, gold_share]
    const C1 = [100, 1, 10, 1, 10, 1];
    const C2 = [200, 1, null, 1, null, 0]; // NULL score; silver is not gold
    const C3 = [300, 1, 30, 0, 30, 0]; // a NULL tier is not counted, and is not gold
    const NO_CUSTOMER = [null, 0, null, 0, null, null];
    // c1, c2, c3 once each; c4 and the NULL key would give 2000 and 5, per order 1100 and 6.
    const customerTotals = [
      600, // 100 + 200 + 300
      3,
      20, // (10 + 30) / 2; c2's NULL is not averaged
      2, // {gold, silver}
      40 / 3, // (10 + 30) / 3
      1 / 3, // c1 only of three; per order 3 / 6 = 0.5
    ];

    it('repeats the customer metrics on each of its orders, 0 or NULL with no customer', async () => {
      await read(
        'many-to-one-metrics-per-order',
        ordersMain,
        { columnConfig: [ORDER_ID, ...customerMetrics] },
        {
          key: ORDER_ID,
          rows: tableOf(customerMetrics, {
            o1: C1,
            o2: C1,
            o3: C1,
            o4: C2,
            o5: C2,
            o6: C3,
            o7: NO_CUSTOMER,
            o8: NO_CUSTOMER,
          }),
          totals: cellsOf(customerMetrics)(customerTotals),
        }
      );
    });

    it("counts each customer once per group when grouping by the order's customer_id", async () => {
      await read(
        'many-to-one-metrics-per-customer-id',
        ordersMain,
        { columnConfig: [CUSTOMER_ID, ...customerMetrics] },
        {
          key: CUSTOMER_ID,
          // c1 has three orders: credit 100 and count 1, not 300 and 3.
          rows: tableOf(customerMetrics, {
            c1: C1,
            c2: C2,
            c3: C3,
            c9: NO_CUSTOMER,
            [N]: NO_CUSTOMER,
          }),
          totals: cellsOf(customerMetrics)(customerTotals),
        }
      );
    });

    it('counts each customer once per group when grouping by a customer dimension', async () => {
      await read(
        'many-to-one-metrics-per-segment',
        ordersMain,
        { columnConfig: [cu('segment'), ...customerMetrics] },
        {
          key: cu('segment'),
          rows: tableOf(customerMetrics, {
            // 100 + 200, not 700; 2, not 5; 10 / 2, not 30 / 5; (1 + 0) / 2, not 3 / 5.
            retail: [300, 2, 10, 2, 5, 0.5],
            b2b: C3,
            // o7 and o8 have no customer, so no segment.
            [N]: NO_CUSTOMER,
          }),
          totals: cellsOf(customerMetrics)(customerTotals),
        }
      );
    });

    it('pools the customers of each channel, so the groups do not add up to Totals', async () => {
      await read(
        'many-to-one-metrics-per-channel',
        ordersMain,
        { columnConfig: [CHANNEL, ...customerMetrics] },
        {
          key: CHANNEL,
          rows: tableOf(customerMetrics, {
            web: [300, 2, 10, 2, 5, 0.5], // c1 (o1, o2) + c2 (o4); o7 none
            // c1 (o3) + c2 (o5) + c3 (o6): 600; score (10 + 30) / 2; gold 1 of 3.
            shop: [600, 3, 20, 2, 40 / 3, 1 / 3],
          }),
          // c1 and c2 are in both channels: 300 + 600 = 900 on screen, 600 in Totals.
          totals: cellsOf(customerMetrics)(customerTotals),
        }
      );
    });

    it("keeps the orders' native metrics beside the customer join, unchanged", async () => {
      const cells = cellsOf([
        aggregated(AMOUNT, 'SUM'),
        aggregated(ORDER_ID, 'COUNT'),
        'amount_total',
        cu('credit_total'),
      ]);
      await read(
        'many-to-one-native-metrics',
        ordersMain,
        {
          columnConfig: [cu('segment'), AMOUNT, ORDER_ID, 'amount_total', cu('credit_total')],
          aggregationConfig: [
            { column: AMOUNT, function: 'SUM' },
            { column: ORDER_ID, function: 'COUNT' },
          ],
        },
        {
          key: cu('segment'),
          rows: {
            retail: cells([150, 5, 150, 300]), // o1..o5: 10 + 20 + 30 + 40 + 50
            b2b: cells([60, 1, 60, 300]), // o6
            [N]: cells([150, 2, 150, null]), // o7 + o8: 70 + 80
          },
          totals: cells([360, 8, 360, 600]),
        }
      );
    });

    const ownFormulas = [
      'amount_total',
      'amount_per_credit',
      'customer_credit_avg',
      'customer_credit_x2',
      'tier_count',
      'tier_filled',
    ];
    // COUNT counts orders (5, or 6 with COALESCE); customer columns once each: 360 / 600; 600 / 3.
    const ownTotals = cellsOf(ownFormulas)([360, 0.6, 200, 1200, 5, 6]);

    it("computes the orders' formulas over customer fields, per customer_id", async () => {
      await read(
        'many-to-one-own-formulas-per-customer-id',
        ordersMain,
        { columnConfig: [CUSTOMER_ID, ...ownFormulas] },
        {
          key: CUSTOMER_ID,
          rows: tableOf(ownFormulas, {
            // 10 + 20 + 30 = 60; 60 / 100; the credit once, not 100*3; three orders with a tier.
            c1: [60, 0.6, 100, 200, 3, 3],
            c2: [90, 0.45, 200, 400, 2, 2], // 40 + 50; 90 / 200
            c3: [60, 0.2, 300, 600, 0, 1], // NULL tier: COUNT skips it, COALESCE fills it
            c9: [70, null, null, null, 0, 0], // no customer: not counted, also inside COALESCE
            [N]: [80, null, null, null, 0, 0],
          }),
          totals: ownTotals,
        }
      );
    });

    it("computes the orders' formulas over customer fields, per customer segment", async () => {
      await read(
        'many-to-one-own-formulas-per-segment',
        ordersMain,
        { columnConfig: [cu('segment'), ...ownFormulas] },
        {
          key: cu('segment'),
          rows: tableOf(ownFormulas, {
            // 150 / (100 + 200); (100 + 200) / 2, not the per-order 700 / 5; 200 + 400, not 1400.
            retail: [150, 0.5, 150, 600, 5, 5],
            b2b: [60, 0.2, 300, 600, 0, 1],
            [N]: [150, null, null, null, 0, 0],
          }),
          totals: ownTotals,
        }
      );
    });

    it("refuses the orders' row-level formula that reads a customer field", async () => {
      const res = await trySaveCalculatedFields(h, ordersMain, [
        calculatedField('tier_upper', 'VARCHAR', `UPPER(${ref('tier', C)})`),
      ]);
      expect(res.status).toBe(400);
      expect(errorCodesOf(res.body)).toContain('FORMULA_JOINED_REFERENCE_ROW_LEVEL');
      const schema = await currentSchemaOf(h, ordersMain);
      expect(schema.fields.map(f => f.name)).not.toContain('tier_upper');
    });

    // One value per customer and group, both with the default Dedup and with ANY_VALUE.
    it.each([undefined, 'ANY_VALUE' as const])(
      'aggregates a customer row-level field per channel once per customer (Dedup %s)',
      async dedup => {
        const column = cu('credit_x2');
        const fns = ['SUM', 'AVG', 'MIN', 'MAX'] as const;
        const cells = cellsOf(fns.map(fn => aggregated(column, fn)));
        await setJoinAggregate(h, ordersTuned, C, 'credit_x2', dedup);
        await read(
          `many-to-one-report-aggregation-${dedup ?? 'default'}`.toLowerCase(),
          ordersTuned,
          {
            columnConfig: [CHANNEL, column],
            aggregationConfig: fns.map(fn => ({ column, function: fn })),
          },
          {
            key: CHANNEL,
            rows: {
              // c1 200 + c2 400; per order it would be 200*2 + 400 = 800.
              web: cells([600, 300, 200, 400]),
              // c1 + c2 + c3; per order 200 + 400 + 600 = 1200 happens to match, AVG 400 too.
              shop: cells([1200, 400, 200, 600]),
            },
            totals: cells([1200, 400, 200, 600]),
          }
        );
        await setJoinAggregate(h, ordersTuned, C, 'credit_x2', undefined);
      }
    );

    it('groups by a customer row-level field collapsed with Any True', async () => {
      await setJoinAggregate(h, ordersTuned, C, 'is_gold', 'BOOL_OR');
      const cells = cellsOf([aggregated(AMOUNT, 'SUM'), cu('credit_total'), cu('customer_count')]);
      await read(
        'many-to-one-group-by-joined-row-level',
        ordersTuned,
        {
          columnConfig: [cu('is_gold'), AMOUNT, cu('credit_total'), cu('customer_count')],
          aggregationConfig: [{ column: AMOUNT, function: 'SUM' }],
        },
        {
          key: cu('is_gold'),
          rows: {
            true: cells([60, 100, 1]), // c1: o1..o3
            false: cells([90, 200, 1]), // c2: o4, o5
            [N]: cells([210, 300, 1]), // c3's NULL tier (o6) + o7 + o8: 60 + 70 + 80
          },
          totals: cells([360, 600, 3]),
        }
      );
      await setJoinAggregate(h, ordersTuned, C, 'is_gold', undefined);
    });

    it('buckets the order date by MONTH beside the customer metrics', async () => {
      const names = [cu('credit_total'), cu('customer_count'), 'amount_total'];
      await read(
        'many-to-one-date-bucket-month',
        ordersMain,
        {
          columnConfig: [ORDER_DATE, ...names],
          dateTruncConfig: [{ column: ORDER_DATE, unit: 'MONTH' }],
        },
        {
          key: ORDER_DATE,
          mapRow: row => ({ ...row, [ORDER_DATE]: dateOf(row[ORDER_DATE]) }),
          rows: tableOf(names, {
            '2026-01-01': [100, 1, 100], // o1, o2 (c1), o7: 10 + 20 + 70
            '2026-02-01': [300, 2, 150], // o3 (c1), o4 (c2), o8: 30 + 40 + 80
            '2026-03-01': [500, 2, 110], // o5 (c2), o6 (c3): 50 + 60
          }),
          // c1 and c2 fall in two months each; Totals count them once.
          totals: cellsOf(names)([600, 3, 360]),
        }
      );
    });

    it('computes the customer metrics of an ungrouped report as one pooled row', async () => {
      const rows = await read(
        'many-to-one-ungrouped-metrics',
        ordersMain,
        { columnConfig: customerMetrics },
        { totals: cellsOf(customerMetrics)(customerTotals) }
      );
      expect(rows).toHaveLength(1);
      expect(customerMetrics.map(name => Number(rows[0][name]).toFixed(4))).toEqual(
        customerTotals.map(value => Number(value).toFixed(4))
      );
    });

    it('filters on a customer field after the join', async () => {
      const cells = cellsOf([aggregated(AMOUNT, 'SUM'), cu('credit_total'), cu('customer_count')]);
      await read(
        'many-to-one-post-join-filter',
        ordersMain,
        {
          columnConfig: [CHANNEL, AMOUNT, cu('credit_total'), cu('customer_count')],
          aggregationConfig: [{ column: AMOUNT, function: 'SUM' }],
          filterConfig: [
            { column: cu('tier'), operator: 'eq', value: 'gold', placement: 'post-join' },
          ],
        },
        {
          key: CHANNEL,
          // Gold keeps c1's orders only.
          rows: {
            web: cells([30, 100, 1]), // o1 + o2
            shop: cells([30, 100, 1]), // o3
          },
          totals: cells([60, 100, 1]),
        }
      );
    });

    it('slices the customers before the join and keeps every order', async () => {
      const names = [
        aggregated(AMOUNT, 'SUM'),
        cu('credit_total'),
        cu('customer_count'),
        'customer_credit_avg',
        'tier_filled',
      ];
      await read(
        'many-to-one-pre-join-slice',
        ordersMain,
        {
          columnConfig: [
            CHANNEL,
            AMOUNT,
            cu('credit_total'),
            cu('customer_count'),
            'customer_credit_avg',
            'tier_filled',
          ],
          aggregationConfig: [{ column: AMOUNT, function: 'SUM' }],
          filterConfig: [
            { column: cu('credit_x2'), operator: 'gte', value: 400, placement: 'pre-join' },
          ],
        },
        {
          key: CHANNEL,
          // credit_x2 >= 400 drops c1 (200) before the join; its orders stay, with no customer.
          rows: tableOf(names, {
            web: [140, 200, 1, 200, 1], // every web order; c2 only; tier_filled o4
            shop: [220, 500, 2, 250, 2], // c2 + c3; (200 + 300) / 2; o5 + o6
          }),
          totals: cellsOf(names)([360, 500, 2, 250, 3]),
        }
      );
    });

    it('keeps the customer_id groups a metric filter on a customer metric passes, and restricts Totals', async () => {
      const filterConfig = [{ column: cu('credit_total'), operator: 'gte' as const, value: 200 }];
      // c1 100 fails; c9 and the NULL key have NULL, which passes no comparison.
      await read(
        'many-to-one-having-selected',
        ordersMain,
        { columnConfig: [CUSTOMER_ID, cu('credit_total'), 'amount_total'], filterConfig },
        {
          key: CUSTOMER_ID,
          rows: {
            c2: { [cu('credit_total')]: 200, amount_total: 90 },
            c3: { [cu('credit_total')]: 300, amount_total: 60 },
          },
          // c2 + c3; their orders o4, o5, o6.
          totals: { [cu('credit_total')]: 500, amount_total: 150 },
        }
      );
      await read(
        'many-to-one-having-not-selected',
        ordersMain,
        { columnConfig: [CUSTOMER_ID, 'amount_total'], filterConfig },
        {
          key: CUSTOMER_ID,
          rows: { c2: { amount_total: 90 }, c3: { amount_total: 60 } },
          totals: { amount_total: 150 },
        }
      );
    });

    it('keeps the channels a metric filter on a customer count passes', async () => {
      await read(
        'many-to-one-having-per-channel',
        ordersMain,
        {
          columnConfig: [CHANNEL, cu('credit_total'), 'amount_total'],
          filterConfig: [{ column: cu('customer_count'), operator: 'gte', value: 3 }],
        },
        {
          key: CHANNEL,
          // web has c1 and c2 (2, though four orders); shop has three customers.
          rows: { shop: { [cu('credit_total')]: 600, amount_total: 220 } },
          totals: { [cu('credit_total')]: 600, amount_total: 220 },
        }
      );
    });

    it('checks a metric filter on a customer metric at the channel grain with havingGroupBy', async () => {
      await read(
        'many-to-one-having-group-by',
        ordersMain,
        {
          columnConfig: [ORDER_ID, cu('credit_total')],
          filterConfig: [{ column: cu('customer_count'), operator: 'gte', value: 3 }],
          havingGroupBy: { column: [CHANNEL] },
        },
        {
          key: ORDER_ID,
          // shop passes (3 customers): its orders stay, o8 with no customer too.
          rows: tableOf([cu('credit_total')], {
            o3: [100],
            o5: [200],
            o6: [300],
            o8: [null],
          }),
          totals: { [cu('credit_total')]: 600 },
        }
      );
    });

    it('keeps the segments a metric filter on a customer metric passes, and restricts Totals', async () => {
      await read(
        'many-to-one-having-per-segment',
        ordersMain,
        {
          columnConfig: [cu('segment'), cu('credit_total'), 'amount_total'],
          filterConfig: [{ column: cu('customer_count'), operator: 'gte', value: 2 }],
        },
        {
          key: cu('segment'),
          // retail has c1 and c2; b2b one customer; the NULL segment none.
          rows: { retail: { [cu('credit_total')]: 300, amount_total: 150 } },
          totals: { [cu('credit_total')]: 300, amount_total: 150 },
        }
      );
    });

    it('checks a metric filter at the grain of a customer column with havingGroupBy', async () => {
      await read(
        'many-to-one-having-group-by-joined-column',
        ordersMain,
        {
          columnConfig: [ORDER_ID, cu('credit_total')],
          filterConfig: [{ column: cu('customer_count'), operator: 'gte', value: 2 }],
          havingGroupBy: { column: [cu('segment')] },
        },
        {
          key: ORDER_ID,
          // retail passes: c1's and c2's orders stay.
          rows: tableOf([cu('credit_total')], {
            o1: [100],
            o2: [100],
            o3: [100],
            o4: [200],
            o5: [200],
          }),
          totals: { [cu('credit_total')]: 300 },
        }
      );
    });

    it("filters on the orders' formula over a customer metric", async () => {
      await read(
        'many-to-one-filter-own-formula',
        ordersMain,
        {
          columnConfig: [CUSTOMER_ID, 'amount_per_credit'],
          filterConfig: [{ column: 'amount_per_credit', operator: 'gt', value: 0.3 }],
        },
        {
          key: CUSTOMER_ID,
          // c1 60 / 100 and c2 90 / 200 pass; c3 60 / 300 fails.
          rows: { c1: { amount_per_credit: 0.6 }, c2: { amount_per_credit: 0.45 } },
          // (60 + 90) / (100 + 200)
          totals: { amount_per_credit: 0.5 },
        }
      );
    });

    it('sorts by a customer metric and limits the rows', async () => {
      await read(
        'many-to-one-sort-limit',
        ordersMain,
        {
          columnConfig: [CUSTOMER_ID, cu('credit_total')],
          sortConfig: [{ column: cu('credit_total'), direction: 'desc' }],
          limitConfig: 2,
        },
        {
          key: CUSTOMER_ID,
          rows: { c3: { [cu('credit_total')]: 300 }, c2: { [cu('credit_total')]: 200 } },
          order: ['c3', 'c2'],
        }
      );
    });
  });

  // ── M:M through a bridge ──

  // s1 is in k1 twice: enrollment metrics count both rows, course metrics once, columns per row.

  describe('M:M students, enrollments and courses', () => {
    const perStudent = (
      s1: unknown,
      s2: unknown,
      s3: unknown,
      s5: unknown,
      s6: unknown
    ): Record<string, unknown> => ({ s1, s2, s3, s4: null, [N]: null, s5, s6 });

    it('collapses the courses row-level fields and columns through two hops under the defaults', async () => {
      const columns = [co('credits'), co('credits_x10'), co(DEPT), co('is_heavy')];
      await read(
        'bridge-row-level-defaults',
        studentsMain,
        { columnConfig: [STUDENT_ID, FEE, ...columns] },
        {
          key: STUDENT_ID,
          mapRow: row => ({
            ...row,
            [co(DEPT)]: partsOf(row[co(DEPT)]),
            [co('is_heavy')]: partsOf(row[co('is_heavy')]),
          }),
          // Number SUM, text and BOOLEAN STRING_AGG, each over s1's three enrollment rows.
          rows: tableOf([FEE, ...columns], {
            s1: [100, 11, 110, ['math', 'math', 'math'], ['false', 'true', 'true']], // k1 twice
            s2: [200, 8, 80, ['art', 'math'], ['false', 'true']],
            s3: [300, 4, 40, ['math'], ['true']], // e6 and e11 reach no course
            s4: [400, null, null, null, null],
            [N]: [50, null, null, null, null],
            s5: [500, null, null, null, null], // k5's values are NULL
            s6: [600, null, null, null, null],
          }),
          totals: {
            [aggregated(FEE, 'SUM')]: 2150, // one row per student
            // Totals read each linked course once: 40 + 30 + 50, while the rows above add up to 230.
            [aggregated(co('credits_x10'), 'SUM')]: 120,
            [aggregated(co('credits_x10'), 'AVG')]: 40,
            [aggregated(co('credits_x10'), 'MIN')]: 30,
            [aggregated(co('credits_x10'), 'MAX')]: 50,
            [aggregated(co('credits'), 'SUM')]: 12,
          },
        }
      );
    });

    // s5's course value is NULL (COUNT 0); s4 and s6 reach no course (COUNT NULL).
    const twoHopOverrides: [AggregateFunction, string, Record<string, unknown>][] = [
      ['MIN', 'credits_x10', perStudent(30, 30, 40, null, null)],
      ['MAX', 'credits_x10', perStudent(40, 50, 40, null, null)],
      // An average over the bridge rows: s1 (40 + 40 + 30) / 3, where its two courses give 35.
      ['AVG', 'credits_x10', perStudent(110 / 3, 40, 40, null, null)],
      // One per enrollment row with a value: s1 3 (k1 twice).
      ['COUNT', 'credits_x10', perStudent(3, 2, 1, 0, null)],
      // Per-course distinct counts added up per enrollment row: s1 3, where {40, 30} gives 2.
      ['COUNT_DISTINCT', 'credits_x10', perStudent(3, 2, 1, 0, null)],
      ['ANY_VALUE', 'credits_x10', perStudent(40, 50, 40, null, null)],
      ['BOOL_OR', 'is_heavy', perStudent(true, true, true, null, null)],
      // s1 has k2 (3 credits), s2 has k2 too; s3's only course is k1.
      ['BOOL_AND', 'is_heavy', perStudent(false, false, true, null, null)],
      ['MIN', DEPT, perStudent('math', 'art', 'math', null, null)],
      // s1: k1 1 + k1 1 + k2 1, where {math} gives 1.
      ['COUNT_DISTINCT', DEPT, perStudent(3, 2, 1, 0, null)],
    ];

    it.each(twoHopOverrides)(
      'collapses the courses field through two hops under %s in Join Settings (%s)',
      async (fn, field, expected) => {
        await setJoinAggregate(h, studentsTuned, EC, field, fn);
        const column = co(field);
        await read(
          `bridge-row-level-${fn.toLowerCase()}-${field}`,
          studentsTuned,
          { columnConfig: [STUDENT_ID, column] },
          {
            key: STUDENT_ID,
            rows: Object.fromEntries(
              Object.entries(expected).map(([key, value]) => [key, { [column]: value }])
            ),
          }
        );
        await setJoinAggregate(h, studentsTuned, EC, field, undefined);
      }
    );

    const bridgeMetrics = [
      co('credit_sum'),
      co('dept_kinds'),
      co('course_count'),
      co('heavy_share'),
      co('credits_per_course'),
      en('grade_avg'),
      en('enrollment_count'),
    ];
    const NO_ENROLLMENT = [null, 0, 0, null, null, null, 0];
    // Courses k1, k2, k3, k5 once each; per enrollment row credits would be 23, not 12.
    const bridgeTotals = [
      12, // 4 + 3 + 5 + NULL
      2, // {math, art}
      4,
      0.5, // (1 + 0 + 1 + 0) / 4; k5's NULL credits are not >= 4
      3, // 12 / 4
      580 / 9, // nine non-NULL grades; e8 40 and e9 30 do not count
      10,
    ];

    it('computes the courses and enrollments metrics per student', async () => {
      await read(
        'bridge-metrics-per-student',
        studentsMain,
        { columnConfig: [STUDENT_ID, ...bridgeMetrics] },
        {
          key: STUDENT_ID,
          rows: tableOf(bridgeMetrics, {
            // k1 + k2 once each: 7, not 11; 2 courses but 3 enrollments; (80 + 90 + 70) / 3.
            s1: [7, 1, 2, 0.5, 3.5, 80, 3],
            // k2 + k3; e4's NULL grade is not averaged.
            s2: [8, 2, 2, 0.5, 4, 60, 2],
            // k1 only; (50 + 100 + 20) / 3 over all three enrollments.
            s3: [4, 1, 1, 1, 4, 170 / 3, 3],
            s4: NO_ENROLLMENT,
            [N]: NO_ENROLLMENT, // e9's NULL key does not join the NULL-key student
            // k5 is a real course with NULL values: counted, 0 heavy, NULL sums.
            s5: [null, 0, 1, 0, null, 65, 1],
            // e12's course does not exist: no course, one enrollment.
            s6: [null, 0, 0, null, null, 45, 1],
          }),
          totals: cellsOf(bridgeMetrics)(bridgeTotals),
        }
      );
    });

    it('computes the courses and enrollments metrics per cohort, each course once per cohort', async () => {
      await read(
        'bridge-metrics-per-cohort',
        studentsMain,
        { columnConfig: [COHORT, ...bridgeMetrics] },
        {
          key: COHORT,
          rows: tableOf(bridgeMetrics, {
            // s1 + s3: k1, k2 → 7, not 11; 2 courses; (80 + 90 + 70 + 50 + 100 + 20) / 6.
            A: [7, 1, 2, 0.5, 3.5, 410 / 6, 6],
            B: [8, 2, 2, 0.5, 4, 60, 2], // s2 only; s4 and the NULL key add nothing
            C: [null, 0, 1, 0, null, 55, 2], // s5 (k5, 65) + s6 (no course, 45)
          }),
          // 7 + 8 = 15 on screen; Totals 12, since k2 is in two cohorts.
          totals: cellsOf(bridgeMetrics)(bridgeTotals),
        }
      );
    });

    it("keeps the students' native metrics beside the bridge join, unmultiplied", async () => {
      const cells = cellsOf([
        aggregated(FEE, 'SUM'),
        aggregated(STUDENT_ID, 'COUNT'),
        'fee_total',
        co('credit_sum'),
        en('enrollment_count'),
      ]);
      await read(
        'bridge-native-metrics',
        studentsMain,
        {
          columnConfig: [
            COHORT,
            FEE,
            STUDENT_ID,
            'fee_total',
            co('credit_sum'),
            en('enrollment_count'),
          ],
          aggregationConfig: [
            { column: FEE, function: 'SUM' },
            { column: STUDENT_ID, function: 'COUNT' },
          ],
        },
        {
          key: COHORT,
          rows: {
            // 100 + 300, two students; per enrollment 100*3 + 300*3 = 1200 and 6.
            A: cells([400, 2, 400, 7, 6]),
            // 200 + 400 + 50; COUNT skips the NULL key.
            B: cells([650, 2, 650, 8, 2]),
            C: cells([1100, 2, 1100, null, 2]),
          },
          totals: cells([2150, 6, 2150, 12, 10]),
        }
      );
    });

    const studentFormulas = [
      'fee_total',
      'credits_per_fee',
      'enrollments_per_student',
      'courses_per_student',
      'dept_count',
      'dept_filled',
      'credits_avg_raw',
      'credits_x10_sum',
      'grade_avg_pct',
      'depts_per_student',
    ];
    // 12 / 2150; 10 / 6; 4 / 6; COALESCE adds s5, not s6; (4 + 3 + 5) / 3; 40 + 30 + 50; 2 / 6.
    const studentTotals = cellsOf(studentFormulas)([
      2150,
      12 / 2150,
      10 / 6,
      4 / 6,
      3,
      4,
      4,
      120,
      580 / 900,
      2 / 6,
    ]);

    it("computes the students' formulas over two-deep and one-deep joined fields, per student", async () => {
      await read(
        'bridge-own-formulas-per-student',
        studentsMain,
        { columnConfig: [STUDENT_ID, ...studentFormulas] },
        {
          key: STUDENT_ID,
          rows: tableOf(studentFormulas, {
            // 7 / 100; 3 / 1; 2 / 1; (4 + 3) / 2, not 11 / 3; 40 + 30, not the column's 110.
            s1: [100, 0.07, 3, 2, 1, 1, 3.5, 70, 0.8, 1],
            s2: [200, 0.04, 2, 2, 1, 1, 4, 80, 0.6, 2], // 8 / 200; (3 + 5) / 2; {math, art}
            s3: [300, 4 / 300, 3, 1, 1, 1, 4, 40, 170 / 300, 1],
            // No joined row: a count gives 0, so 0 / 1.
            s4: [400, null, 0, 0, 0, 0, null, null, null, 0],
            // COUNT(student_id) is 0 for the NULL key, so NULLIF makes the ratios NULL.
            [N]: [50, null, null, null, 0, 0, null, null, null, null],
            // NULL dept: COUNT skips it, COALESCE fills it.
            s5: [500, null, 1, 1, 0, 1, null, null, 0.65, 0],
            // An enrollment with no course: not counted inside COALESCE either.
            s6: [600, null, 1, 0, 0, 0, null, null, 0.45, 0],
          }),
          totals: studentTotals,
        }
      );
    });

    it("computes the students' formulas over joined fields, per cohort", async () => {
      await read(
        'bridge-own-formulas-per-cohort',
        studentsMain,
        { columnConfig: [COHORT, ...studentFormulas] },
        {
          key: COHORT,
          rows: tableOf(studentFormulas, {
            // 7 / 400; 6 / 2; 2 / 2; s1 + s3; (4 + 3) / 2; 40 + 30; (410 / 6) / 100; 1 / 2.
            A: [400, 7 / 400, 3, 1, 2, 2, 3.5, 70, 410 / 600, 0.5],
            // 8 / 650; 2 / 2 (s2, s4); s4 and the NULL key are not counted (3 without the guard).
            B: [650, 8 / 650, 1, 1, 1, 1, 4, 80, 0.6, 1],
            // 2 / 2; 1 / 2; s5 counted, s6 not; (65 + 45) / 2 / 100.
            C: [1100, null, 1, 0.5, 0, 1, null, null, 0.55, 0],
          }),
          totals: studentTotals,
        }
      );
    });

    it("refuses the students' row-level formula that reads a two-deep joined field", async () => {
      const res = await trySaveCalculatedFields(h, studentsMain, [
        calculatedField('fee_plus_credits', 'DOUBLE', `${ref(FEE)} + ${ref('credits', EC)}`),
      ]);
      expect(res.status).toBe(400);
      expect(errorCodesOf(res.body)).toContain('FORMULA_JOINED_REFERENCE_ROW_LEVEL');
      const schema = await currentSchemaOf(h, studentsMain);
      expect(schema.fields.map(f => f.name)).not.toContain('fee_plus_credits');
    });

    it('refuses a report aggregation on a two-deep joined metric at save and at run alike', async () => {
      const report = await reportOn(h, studentsMain, {
        columnConfig: [COHORT, co('credit_sum')],
        aggregationConfig: [{ column: co('credit_sum'), function: 'SUM' }],
      });
      const saveCodes = await validationCodesOf(h, report);
      expect(saveCodes).toContain('AGGREGATION_ON_CALCULATED_FIELD');
      expect(await runRefusalCodesOf(h, report)).toEqual(saveCodes);
    });

    it('groups by a two-deep courses row-level field collapsed with All True', async () => {
      await setJoinAggregate(h, studentsTuned, EC, 'is_heavy', 'BOOL_AND');
      const names = [
        aggregated(FEE, 'SUM'),
        co('credit_sum'),
        co('course_count'),
        en('enrollment_count'),
      ];
      await read(
        'bridge-group-by-joined-row-level',
        studentsTuned,
        {
          columnConfig: [
            co('is_heavy'),
            FEE,
            co('credit_sum'),
            co('course_count'),
            en('enrollment_count'),
          ],
          aggregationConfig: [{ column: FEE, function: 'SUM' }],
        },
        {
          key: co('is_heavy'),
          rows: tableOf(names, {
            false: [300, 12, 3, 5], // s1 + s2: k1, k2, k3; e1..e5
            true: [300, 4, 1, 3], // s3: k1; e6, e7, e11
            [N]: [1550, null, 1, 2], // s4, NULL key, s5 (k5), s6: 400 + 50 + 500 + 600
          }),
          totals: cellsOf(names)([2150, 12, 4, 10]),
        }
      );
      await setJoinAggregate(h, studentsTuned, EC, 'is_heavy', undefined);
    });

    const bucketNames = [co('credit_sum'), co('course_count'), en('enrollment_count')];

    it.each([
      [
        'MONTH' as const,
        {
          '2026-01-01': [7, 2, 3], // s1
          '2026-02-01': [12, 3, 5], // s2 + s3: k2, k3, k1
          '2026-03-01': [null, 0, 0], // s4 + NULL key
          '2026-04-01': [null, 1, 2], // s5 + s6
        },
      ],
      [
        'QUARTER' as const,
        {
          '2026-01-01': [12, 3, 8], // s1..s4 + NULL key: k1, k2, k3 once each
          '2026-04-01': [null, 1, 2],
        },
      ],
    ])('buckets the student date by %s beside the bridge metrics', async (unit, expected) => {
      await read(
        `bridge-date-bucket-${unit.toLowerCase()}`,
        studentsMain,
        {
          columnConfig: [ENROLLED_ON, ...bucketNames],
          dateTruncConfig: [{ column: ENROLLED_ON, unit }],
        },
        {
          key: ENROLLED_ON,
          mapRow: row => ({ ...row, [ENROLLED_ON]: dateOf(row[ENROLLED_ON]) }),
          rows: tableOf(bucketNames, expected),
          totals: cellsOf(bucketNames)([12, 4, 10]),
        }
      );
    });

    it('computes the bridge metrics of an ungrouped report as one pooled row', async () => {
      const rows = await read(
        'bridge-ungrouped-metrics',
        studentsMain,
        { columnConfig: bridgeMetrics },
        { totals: cellsOf(bridgeMetrics)(bridgeTotals) }
      );
      expect(rows).toHaveLength(1);
      expect(bridgeMetrics.map(name => Number(rows[0][name]).toFixed(4))).toEqual(
        bridgeTotals.map(value => Number(value).toFixed(4))
      );
    });

    it('filters on a two-deep courses field after the join, collapsed with Any True', async () => {
      await setJoinAggregate(h, studentsTuned, EC, 'is_heavy', 'BOOL_OR');
      const names = [co('credit_sum'), co('course_count'), en('enrollment_count')];
      await read(
        'bridge-post-join-filter',
        studentsTuned,
        {
          columnConfig: [COHORT, ...names],
          filterConfig: [{ column: co('is_heavy'), operator: 'is_true', placement: 'post-join' }],
        },
        {
          key: COHORT,
          // s1, s2 and s3 have a heavy course; s4, the NULL key, s5 and s6 have NULL.
          rows: tableOf(names, {
            A: [7, 2, 6], // s1 + s3
            B: [8, 2, 2], // s2
          }),
          totals: cellsOf(names)([12, 3, 8]), // k1, k2, k3; e1..e7, e11
        }
      );
      await setJoinAggregate(h, studentsTuned, EC, 'is_heavy', undefined);
    });

    it('slices the courses before the join and keeps every student and enrollment', async () => {
      const names = [co('credit_sum'), co('course_count'), en('enrollment_count'), 'dept_filled'];
      await read(
        'bridge-pre-join-slice-courses',
        studentsMain,
        {
          columnConfig: [STUDENT_ID, ...names],
          filterConfig: [
            { column: co('credits'), operator: 'gte', value: 4, placement: 'pre-join' },
          ],
        },
        {
          key: STUDENT_ID,
          // credits >= 4 slices away k2, k4, k5 only; enrollments stay counted.
          rows: tableOf(names, {
            s1: [4, 1, 3, 1],
            s2: [5, 1, 2, 1],
            s3: [4, 1, 3, 1],
            s4: [null, 0, 0, 0],
            [N]: [null, 0, 0, 0],
            s5: [null, 0, 1, 0], // k5 is sliced away: no course, so not counted inside COALESCE
            s6: [null, 0, 1, 0],
          }),
          totals: cellsOf(names)([9, 2, 10, 3]), // k1 4 + k3 5
        }
      );
    });

    it('slices the bridge before the join and narrows the courses reached through it', async () => {
      const names = [co('credit_sum'), co('course_count'), en('enrollment_count'), en('grade_avg')];
      await read(
        'bridge-pre-join-slice-enrollments',
        studentsMain,
        {
          columnConfig: [STUDENT_ID, ...names],
          filterConfig: [
            { column: en('grade'), operator: 'gte', value: 60, placement: 'pre-join' },
          ],
        },
        {
          key: STUDENT_ID,
          // grade >= 60 keeps e1, e2, e3, e5, e7, e10; e4 (NULL), e6, e11, e12 go.
          rows: tableOf(names, {
            s1: [7, 2, 3, 80],
            s2: [5, 1, 1, 60], // k3 only now
            s3: [4, 1, 1, 100],
            s4: [null, 0, 0, null],
            [N]: [null, 0, 0, null],
            s5: [null, 1, 1, 65],
            s6: [null, 0, 0, null],
          }),
          // k1, k2, k3, k5; (80 + 90 + 70 + 60 + 100 + 65) / 6.
          totals: cellsOf(names)([12, 4, 6, 77.5]),
        }
      );
    });

    it('keeps the cohorts a metric filter on a two-deep courses metric passes, and restricts Totals', async () => {
      const filterConfig = [{ column: co('credit_sum'), operator: 'gte' as const, value: 7 }];
      // A 7 and B 8 pass; C's NULL passes no comparison.
      await read(
        'bridge-having-selected',
        studentsMain,
        { columnConfig: [COHORT, co('credit_sum'), co('course_count')], filterConfig },
        {
          key: COHORT,
          rows: tableOf([co('credit_sum'), co('course_count')], { A: [7, 2], B: [8, 2] }),
          // k1, k2, k3 of the kept cohorts; k5 (C) is out: 3, not 4.
          totals: { [co('credit_sum')]: 12, [co('course_count')]: 3 },
        }
      );
      await read(
        'bridge-having-not-selected',
        studentsMain,
        { columnConfig: [COHORT, co('course_count'), en('enrollment_count')], filterConfig },
        {
          key: COHORT,
          rows: tableOf([co('course_count'), en('enrollment_count')], { A: [2, 6], B: [2, 2] }),
          totals: { [co('course_count')]: 3, [en('enrollment_count')]: 8 },
        }
      );
    });

    it('keeps the students a metric filter on an enrollments metric passes, with pooled Totals', async () => {
      await read(
        'bridge-having-enrollments-metric',
        studentsMain,
        {
          columnConfig: [STUDENT_ID, en('grade_avg'), en('enrollment_count')],
          filterConfig: [{ column: en('grade_avg'), operator: 'gte', value: 60 }],
        },
        {
          key: STUDENT_ID,
          // s3 170 / 3 and s6 45 fail.
          rows: tableOf([en('grade_avg'), en('enrollment_count')], {
            s1: [80, 3],
            s2: [60, 2],
            s5: [65, 1],
          }),
          // (80 + 90 + 70 + 60 + 65) / 5 over the kept enrollments; the mean of the three is 68.33.
          totals: { [en('grade_avg')]: 73, [en('enrollment_count')]: 6 },
        }
      );
    });

    it('checks a metric filter on a two-deep metric at the cohort grain with havingGroupBy', async () => {
      await read(
        'bridge-having-group-by',
        studentsMain,
        {
          columnConfig: [STUDENT_ID, co('credit_sum')],
          filterConfig: [{ column: co('credit_sum'), operator: 'gte', value: 8 }],
          havingGroupBy: { column: [COHORT] },
        },
        {
          key: STUDENT_ID,
          // By cohort: B 8 passes, A 7 and C NULL fail. B's students stay, NULL ones too.
          rows: tableOf([co('credit_sum')], { s2: [8], s4: [null], [N]: [null] }),
          totals: { [co('credit_sum')]: 8 },
        }
      );
    });

    it("filters on the students' formula over a two-deep metric", async () => {
      await read(
        'bridge-filter-own-formula',
        studentsMain,
        {
          columnConfig: [STUDENT_ID, 'credits_per_fee'],
          filterConfig: [{ column: 'credits_per_fee', operator: 'gt', value: 0.03 }],
        },
        {
          key: STUDENT_ID,
          // s1 7 / 100 and s2 8 / 200 pass; s3 4 / 300 fails.
          rows: { s1: { credits_per_fee: 0.07 }, s2: { credits_per_fee: 0.04 } },
          // k1, k2, k3 once each / (100 + 200): 12 / 300.
          totals: { credits_per_fee: 0.04 },
        }
      );
    });

    it('computes the bridge metrics over the students a filter on a main column keeps', async () => {
      const names = [co('credit_sum'), en('enrollment_count'), 'credits_avg_raw'];
      await read(
        'bridge-main-filter-metrics',
        studentsMain,
        {
          columnConfig: [STUDENT_ID, ...names],
          filterConfig: [{ column: COHORT, operator: 'eq', value: 'A' }],
        },
        {
          key: STUDENT_ID,
          rows: tableOf(names, { s1: [7, 3, 3.5], s3: [4, 3, 4] }),
          // k1 and k2 once each: 7, not 4 + 3 + 4; (4 + 3) / 2.
          totals: cellsOf(names)([7, 6, 3.5]),
        }
      );
    });

    it('groups by a two-deep courses column collapsed with MIN, under a metric filter', async () => {
      await setJoinAggregate(h, studentsTuned, EC, DEPT, 'MIN');
      const names = [aggregated(FEE, 'SUM'), co('credit_sum'), co('course_count')];
      const controls: ReportControls = {
        columnConfig: [co(DEPT), FEE, co('credit_sum'), co('course_count')],
        aggregationConfig: [{ column: FEE, function: 'SUM' }],
      };
      // MIN dept per student: s1 math, s2 art (its k2 is math), s3 math; the rest NULL.
      await read('bridge-group-by-joined-column', studentsTuned, controls, {
        key: co(DEPT),
        rows: tableOf(names, {
          math: [400, 7, 2], // s1 + s3: k1, k2
          art: [200, 8, 2], // s2: k2, k3
          [N]: [1550, null, 1], // s4, NULL key, s5 (k5), s6
        }),
        totals: cellsOf(names)([2150, 12, 4]),
      });
      await read(
        'bridge-group-by-joined-column-having',
        studentsTuned,
        {
          ...controls,
          filterConfig: [{ column: co('credit_sum'), operator: 'gte', value: 7 }],
        },
        {
          key: co(DEPT),
          rows: tableOf(names, { math: [400, 7, 2], art: [200, 8, 2] }),
          // s1, s2, s3: 600; k1, k2, k3 once each (the groups add up to 15 and 4).
          totals: cellsOf(names)([600, 12, 3]),
        }
      );
      await setJoinAggregate(h, studentsTuned, EC, DEPT, undefined);
    });

    it('sorts by a two-deep metric and limits the rows', async () => {
      await read(
        'bridge-sort-limit',
        studentsMain,
        {
          columnConfig: [STUDENT_ID, co('credit_sum')],
          sortConfig: [{ column: co('credit_sum'), direction: 'desc' }],
          limitConfig: 3,
        },
        {
          key: STUDENT_ID,
          rows: tableOf([co('credit_sum')], { s2: [8], s1: [7], s3: [4] }),
          order: ['s2', 's1', 's3'],
        }
      );
    });

    // With no primary key the copied (s1, k1) row is a second link, but k1 is still one course.
    it('counts an exact duplicate row of a keyless link table twice, and its course once', async () => {
      const names = [joined(L, 'link_count'), joined(LC, 'credit_sum'), joined(LC, 'course_count')];
      for (const [grain, rows, caseName] of [
        [
          STUDENT_ID,
          {
            s1: [3, 7, 2], // (s1, k1) twice + (s1, k2); k1 + k2 = 4 + 3, not 11
            s2: [2, 8, 2],
            s3: [1, 4, 1],
            s4: [0, null, 0],
            [N]: [0, null, 0],
            s5: [0, null, 0],
            s6: [0, null, 0],
          },
          'bridge-keyless-duplicate-per-student',
        ],
        [
          COHORT,
          { A: [4, 7, 2], B: [2, 8, 2], C: [0, null, 0] }, // A: s1 3 + s3 1 links; k1, k2
          'bridge-keyless-duplicate-per-cohort',
        ],
      ] as const) {
        await read(
          caseName,
          studentsLinked,
          { columnConfig: [grain, ...names] },
          {
            key: grain,
            rows: tableOf(names, rows),
            totals: cellsOf(names)([6, 12, 3]), // six link rows; k1, k2, k3
          }
        );
      }
    });
  });

  // ── M:M, reverse: courses → enrollments → students ──

  // k1: s1 twice, s3; k2: s1, s2, s9 (missing); k3: s2; k5: s5; a students metric counts s1 once.

  describe('M:M reverse, courses to students through enrollments', () => {
    const reverseMetrics = [
      st('student_count'),
      st('fee_sum'),
      st('fee_avg'),
      st('cohort_kinds'),
      en('enrollment_count'),
      en('grade_avg'),
    ];
    const NO_ENROLLMENT = [0, null, null, 0, 0, null];
    // Students s1, s2, s3, s5 once each; enrollments e1..e5, e7..e10.
    const reverseTotals = cellsOf(reverseMetrics)([
      4,
      1100, // 100 + 200 + 300 + 500
      275,
      3, // {A, B, C}
      9,
      535 / 8, // e4's NULL grade is not averaged
    ]);

    it('counts the students per course once each, and the enrollments per row', async () => {
      await read(
        'reverse-metrics-per-course',
        coursesMain,
        { columnConfig: [COURSE_ID, ...reverseMetrics] },
        {
          key: COURSE_ID,
          // [student_count, fee_sum, fee_avg, cohort_kinds, enrollment_count, grade_avg]
          rows: tableOf(reverseMetrics, {
            // s1 + s3: 2 students, not 3; 100 + 300, not 500; 3 enrollments; (80 + 90 + 100) / 3.
            k1: [2, 400, 200, 1, 3, 90],
            // s1 + s2; e8 counts as k2's enrollment though its student does not exist.
            k2: [2, 300, 150, 2, 3, 55], // (70 + 40) / 2
            k3: [1, 200, 200, 1, 2, 45], // s2; e5 60 + e9 30
            k4: NO_ENROLLMENT,
            k5: [1, 500, 500, 1, 1, 65],
            [N]: NO_ENROLLMENT, // e11's NULL course does not join the NULL-key course
          }),
          totals: reverseTotals,
        }
      );
    });

    it('counts each student once per department', async () => {
      await read(
        'reverse-metrics-per-dept',
        coursesMain,
        { columnConfig: [DEPT, ...reverseMetrics] },
        {
          key: DEPT,
          rows: tableOf(reverseMetrics, {
            // k1 + k2 reach s1, s3, s2: 3 (per course 2 + 2); 600 (700); (80+90+100+70+40) / 5.
            math: [3, 600, 200, 2, 6, 76],
            art: [1, 200, 200, 1, 2, 45], // k3; k4 adds nothing
            bio: NO_ENROLLMENT, // the NULL-key course
            [N]: [1, 500, 500, 1, 1, 65], // k5
          }),
          totals: reverseTotals,
        }
      );
    });

    it("computes the courses' formulas over a students metric, per department", async () => {
      const names = ['credits_total', 'fee_per_credit', 'students_per_course'];
      await read(
        'reverse-own-formulas-per-dept',
        coursesMain,
        { columnConfig: [DEPT, ...names] },
        {
          key: DEPT,
          rows: tableOf(names, {
            math: [7, 600 / 7, 1.5], // 4 + 3; 3 students / 2 courses
            art: [7, 200 / 7, 0.5], // 5 + 2; 1 / 2
            // The NULL-key course: COUNT(course_id) is 0, so NULLIF makes the ratio NULL.
            bio: [100, null, null],
            [N]: [null, null, 1], // k5: NULL credits; 1 / 1
          }),
          // 4 + 3 + 5 + 2 + 100; 1100 / 114; 4 students / 5 course ids.
          totals: cellsOf(names)([114, 1100 / 114, 0.8]),
        }
      );
    });

    it('rolls a students column up through the bridge once per enrollment row', async () => {
      await read(
        'reverse-row-level-defaults',
        coursesMain,
        { columnConfig: [COURSE_ID, st(FEE), st(COHORT), st('fee_sum')] },
        {
          key: COURSE_ID,
          mapRow: row => ({ ...row, [st(COHORT)]: partsOf(row[st(COHORT)]) }),
          // The column SUM adds s1's fee once per bridge row; the students metric reads s1 once.
          rows: tableOf([st(FEE), st(COHORT), st('fee_sum')], {
            k1: [500, ['A', 'A', 'A'], 400],
            k2: [300, ['A', 'B'], 300], // s1 + s2; e8 reaches no student
            k3: [200, ['B'], 200],
            k4: [null, null, null],
            k5: [500, ['C'], 500],
            [N]: [null, null, null],
          }),
          // Totals read each linked student once: 100 + 200 + 300 + 500; the rows add up to 1500.
          totals: { [aggregated(st(FEE), 'SUM')]: 1100, [st('fee_sum')]: 1100 },
        }
      );
    });

    it('slices the students before the join and keeps every course and enrollment', async () => {
      const names = [
        st('student_count'),
        st('fee_sum'),
        en('enrollment_count'),
        'fee_per_credit',
        'students_per_course',
      ];
      await read(
        'reverse-pre-join-slice-students',
        coursesMain,
        {
          columnConfig: [COURSE_ID, ...names],
          filterConfig: [{ column: st(COHORT), operator: 'eq', value: 'A', placement: 'pre-join' }],
        },
        {
          key: COURSE_ID,
          // Cohort A keeps s1 and s3. The courses' formulas read the sliced students metrics.
          rows: tableOf(names, {
            k1: [2, 400, 3, 100, 2], // 400 / 4; 2 / 1
            k2: [1, 100, 3, 100 / 3, 1], // s1; s2 is sliced away
            k3: [0, null, 2, null, 0],
            k4: [0, null, 0, null, 0],
            k5: [0, null, 1, null, 0],
            [N]: [0, null, 0, null, null], // COUNT(course_id) is 0
          }),
          totals: cellsOf(names)([2, 400, 9, 400 / 114, 2 / 5]),
        }
      );
    });

    it('keeps the courses a metric filter on a students metric passes, and restricts Totals', async () => {
      const names = [st('student_count'), st('fee_sum'), en('enrollment_count')];
      await read(
        'reverse-having-student-count',
        coursesMain,
        {
          columnConfig: [COURSE_ID, ...names],
          filterConfig: [{ column: st('student_count'), operator: 'gte', value: 2 }],
        },
        {
          key: COURSE_ID,
          rows: tableOf(names, { k1: [2, 400, 3], k2: [2, 300, 3] }),
          // s1, s3, s2 once each (per course 2 + 2); e1, e2, e7, e3, e4, e8.
          totals: cellsOf(names)([3, 600, 6]),
        }
      );
    });
  });
});
