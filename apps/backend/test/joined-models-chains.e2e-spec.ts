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
  keyOf,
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

// A 3-join chain, two sibling 1:M joins, one mart under two aliases, and a composite join key.

const N = NULL_KEY;
const CUSTOMER_ID = 'customer_id';
const REGION = 'region';
const SIGNUP = 'signup_date';
const CREDIT = 'credit';

const CUSTOMERS_SQL = valuesSql(
  [
    [CUSTOMER_ID, 'VARCHAR'],
    [REGION, 'VARCHAR'],
    [SIGNUP, 'DATE'],
    [CREDIT, 'DOUBLE'],
  ],
  [
    ['c1', 'EU', '2026-01-10', 100],
    ['c2', 'EU', '2026-02-15', 200],
    ['c3', 'US', '2026-02-20', 300],
    ['c4', 'US', '2026-03-05', 400],
    [null, 'US', '2026-03-10', 50],
  ]
);

// o3 has no items. o8 belongs to no customer, o9 has a NULL key.
const ORDERS_SQL = valuesSql(
  [
    ['order_id', 'VARCHAR'],
    [CUSTOMER_ID, 'VARCHAR'],
    ['order_date', 'DATE'],
    ['amount', 'DOUBLE'],
  ],
  [
    ['o1', 'c1', '2026-01-12', 30],
    ['o2', 'c1', '2026-01-20', 50],
    ['o3', 'c2', '2026-02-16', 20],
    ['o4', 'c2', '2026-02-18', null],
    ['o5', 'c3', '2026-02-21', 70],
    ['o8', 'c9', '2026-01-01', 1000],
    ['o9', null, '2026-01-02', 500],
  ]
);

// p9 does not exist; i8's order o8 is unlinked; i9 has a NULL order key; order o77 does not exist.
const ORDER_ITEMS_SQL = valuesSql(
  [
    ['item_id', 'VARCHAR'],
    ['order_id', 'VARCHAR'],
    ['product_id', 'VARCHAR'],
    ['qty', 'DOUBLE'],
    ['unit_price', 'DOUBLE'],
  ],
  [
    ['i1', 'o1', 'p1', 2, 9],
    ['i2', 'o1', 'p2', 1, 25],
    ['i3', 'o2', 'p1', 3, 10],
    ['i4', 'o4', 'p3', 1, 40],
    ['i5', 'o4', 'p9', 4, 5],
    ['i6', 'o5', 'p2', null, 20],
    ['i7', 'o5', null, 2, 8],
    ['i8', 'o8', 'p1', 100, 10],
    ['i9', null, 'p2', 50, 25],
    ['i10', 'o77', 'p1', 7, 10],
  ]
);

// p3 has a NULL price, p4 is in no item, the last product has a NULL key.
const PRODUCTS_SQL = valuesSql(
  [
    ['product_id', 'VARCHAR'],
    ['category', 'VARCHAR'],
    ['price', 'DOUBLE'],
  ],
  [
    ['p1', 'toys', 10],
    ['p2', 'books', 25],
    ['p3', 'toys', null],
    ['p4', 'games', 99],
    [null, 'misc', 1],
  ]
);

// t8 belongs to no customer, t9 has a NULL key.
const TICKETS_SQL = valuesSql(
  [
    ['ticket_id', 'VARCHAR'],
    [CUSTOMER_ID, 'VARCHAR'],
    ['minutes', 'DOUBLE'],
    ['is_urgent', 'BOOLEAN'],
  ],
  [
    ['t1', 'c1', 10, true],
    ['t2', 'c1', 20, false],
    ['t3', 'c1', 30, false],
    ['t4', 'c3', null, true],
    ['t5', 'c4', 15, false],
    ['t8', 'c9', 500, true],
    ['t9', null, 700, true],
  ]
);

// c2 has two accounts. a0 has a NULL customer key, a5 is referenced by no order.
const ACCOUNTS_SQL = valuesSql(
  [
    ['account_id', 'VARCHAR'],
    [CUSTOMER_ID, 'VARCHAR'],
    ['segment', 'VARCHAR'],
    [CREDIT, 'DOUBLE'],
  ],
  [
    ['a1', 'c1', 'gold', 100],
    ['a2', 'c2', 'silver', 200],
    ['a3', 'c2', 'gold', 50],
    ['a4', 'c3', 'bronze', 300],
    ['a0', null, 'bronze', 999],
    ['a5', 'c5', 'gold', 500],
  ]
);

// r3's buyer is its referrer, r4's referrer c9 does not exist, r5 has no referrer, r6 no buyer.
const REFERRED_ORDERS_SQL = valuesSql(
  [
    ['order_id', 'VARCHAR'],
    ['buyer_id', 'VARCHAR'],
    ['referrer_id', 'VARCHAR'],
    ['amount', 'DOUBLE'],
    ['channel', 'VARCHAR'],
  ],
  [
    ['r1', 'c1', 'c2', 40, 'web'],
    ['r2', 'c2', 'c1', 60, 'shop'],
    ['r3', 'c1', 'c1', 30, 'web'],
    ['r4', 'c3', 'c9', 20, 'shop'],
    ['r5', 'c3', null, 10, 'web'],
    ['r6', null, 'c2', 5, 'shop'],
  ]
);

const SPEND_DATE = 'spend_date';
const CAMPAIGN = 'campaign_id';

// S5 has a NULL campaign, S6 has no clicks.
const DAILY_SPEND_SQL = valuesSql(
  [
    [SPEND_DATE, 'DATE'],
    [CAMPAIGN, 'VARCHAR'],
    ['cost', 'DOUBLE'],
    ['impressions', 'DOUBLE'],
  ],
  [
    ['2026-01-05', 'k1', 100, 1000], // S1
    ['2026-01-05', 'k2', 50, 500], // S2
    ['2026-01-20', 'k1', 80, 800], // S3
    ['2026-02-03', 'k1', 60, 400], // S4
    ['2026-02-03', null, 40, 300], // S5
    ['2026-02-10', 'k2', 30, 600], // S6
  ]
);

// x4 matches only a date, x5 only a campaign, x7 has a NULL campaign: none of them may join.
const DAILY_CLICKS_SQL = valuesSql(
  [
    ['click_id', 'VARCHAR'],
    ['click_date', 'DATE'],
    [CAMPAIGN, 'VARCHAR'],
    ['clicks', 'DOUBLE'],
    ['is_brand', 'BOOLEAN'],
  ],
  [
    ['x1', '2026-01-05', 'k1', 10, true],
    ['x2', '2026-01-05', 'k1', 5, false],
    ['x3', '2026-01-05', 'k2', 20, false],
    ['x4', '2026-01-20', 'k2', 7, true],
    ['x5', '2026-01-21', 'k1', 9, false],
    ['x6', '2026-01-20', 'k1', null, true],
    ['x7', '2026-02-03', null, 30, false],
    ['x8', '2026-02-03', 'k1', 12, true],
  ]
);

const O = 'orders';
const OI = 'orders.order_items';
const PR = 'orders.order_items.products';
const T = 'tickets';
const B = 'buyer';
const R = 'referrer';
const C = 'clicks';
const o = (field: string): string => joined(O, field);
const oi = (field: string): string => joined(OI, field);
const pr = (field: string): string => joined(PR, field);
const t = (field: string): string => joined(T, field);
const b = (field: string): string => joined(B, field);
const r = (field: string): string => joined(R, field);
const c = (field: string): string => joined(C, field);

const cellsOf = (names: readonly string[], values: readonly unknown[]): Record<string, unknown> => {
  expect(values).toHaveLength(names.length);
  return Object.fromEntries(names.map((name, i) => [name, values[i]]));
};

describe('Joined calculated fields on DuckDB: chains, siblings, aliases and composite keys (e2e)', () => {
  let h: Harness;
  let chainMain: string;
  // Separate mains for tests that change Join Settings, so the others keep the defaults.
  let chainTuned: string;
  let siblingsMain: string;
  let aliasesMain: string;
  let aliasesTuned: string;
  let spendMain: string;
  let ordersId: string;
  let orderItemsId: string;

  const read = (
    name: string,
    martId: string,
    controls: ReportControls,
    expectation: ReportExpectation
  ): Promise<Row[]> =>
    reportOn(h, martId, controls).then(report => expectReport(h, name, report, expectation));

  beforeAll(async () => {
    h = await bootHarness('owox-joined-chains-e2e-');

    // ── chain ──
    const products = await createSqlMart(h, 'products', PRODUCTS_SQL, {
      primaryKey: ['product_id'],
    });
    await saveCalculatedFields(
      h,
      products.id,
      [
        calculatedField('price_x2', 'DOUBLE', `${ref('price')} * 2`),
        calculatedField(
          'price_band',
          'VARCHAR',
          `CASE WHEN ${ref('price')} >= 20 THEN 'high' ELSE 'low' END`
        ),
        calculatedField('is_toy', 'BOOLEAN', `${ref('category')} = 'toys'`),
        calculatedField('product_kinds', 'BIGINT', `COUNT(DISTINCT ${ref('product_id')})`),
        calculatedField('avg_price', 'DOUBLE', `AVG(${ref('price')})`),
        calculatedField(
          'toy_share',
          'DOUBLE',
          `AVG(CASE WHEN ${ref('category')} = 'toys' THEN 1.0 ELSE 0.0 END)`
        ),
      ],
      {
        price_x2: 'column',
        price_band: 'column',
        is_toy: 'column',
        product_kinds: 'metric',
        avg_price: 'metric',
        toy_share: 'metric',
      }
    );

    const orderItems = await createSqlMart(h, 'order items', ORDER_ITEMS_SQL, {
      primaryKey: ['item_id'],
    });
    orderItemsId = orderItems.id;
    await relate(h, orderItems.id, products.id, 'products', 'product_id');
    await saveCalculatedFields(
      h,
      orderItems.id,
      [
        calculatedField('line_amount', 'DOUBLE', `${ref('qty')} * ${ref('unit_price')}`),
        calculatedField('qty_total', 'DOUBLE', `SUM(${ref('qty')})`),
        calculatedField('item_count', 'BIGINT', `COUNT(${ref('item_id')})`),
        calculatedField('line_revenue', 'DOUBLE', `SUM(${ref('qty')} * ${ref('unit_price')})`),
        // B's formulas over C: a COUNT, a SUM of a raw column, and C's metric.
        calculatedField('priced_items', 'BIGINT', `COUNT(${ref('product_id', 'products')})`),
        calculatedField('catalog_value', 'DOUBLE', `SUM(${ref('price', 'products')})`),
        calculatedField('kinds_seen', 'BIGINT', ref('product_kinds', 'products')),
        calculatedField(
          'bulk_share',
          'DOUBLE',
          `AVG(CASE WHEN ${ref('qty')} >= 2 THEN 1.0 ELSE 0.0 END)`
        ),
      ],
      {
        line_amount: 'column',
        qty_total: 'metric',
        item_count: 'metric',
        line_revenue: 'metric',
        priced_items: 'metric',
        catalog_value: 'metric',
        kinds_seen: 'metric',
        bulk_share: 'metric',
      }
    );

    const orders = await createSqlMart(h, 'orders', ORDERS_SQL, { primaryKey: ['order_id'] });
    ordersId = orders.id;
    await relate(h, orders.id, orderItems.id, 'order_items', 'order_id');
    await saveCalculatedFields(
      h,
      orders.id,
      [
        calculatedField('amount_x2', 'DOUBLE', `${ref('amount')} * 2`),
        calculatedField('order_count', 'BIGINT', `COUNT(${ref('order_id')})`),
        calculatedField('revenue', 'DOUBLE', `SUM(${ref('amount')})`),
        // Formula over formula: B reads C's metric, and C's metric that reads D.
        calculatedField('items_qty', 'DOUBLE', ref('qty_total', 'order_items')),
        calculatedField('priced_lines', 'BIGINT', ref('priced_items', 'order_items')),
        calculatedField('units', 'DOUBLE', `SUM(${ref('qty', 'order_items')})`),
        calculatedField('line_total', 'DOUBLE', `SUM(${ref('line_amount', 'order_items')})`),
        calculatedField('with_items', 'BIGINT', `COUNT(${ref('item_id', 'order_items')})`),
        calculatedField(
          'product_ids_seen',
          'BIGINT',
          `COUNT(DISTINCT ${ref('product_id', 'order_items')})`
        ),
        calculatedField(
          'qty_per_order',
          'DOUBLE',
          `${ref('qty_total', 'order_items')} * 1.0 / NULLIF(COUNT(${ref('order_id')}), 0)`
        ),
      ],
      {
        amount_x2: 'column',
        order_count: 'metric',
        revenue: 'metric',
        items_qty: 'metric',
        priced_lines: 'metric',
        units: 'metric',
        line_total: 'metric',
        with_items: 'metric',
        product_ids_seen: 'metric',
        qty_per_order: 'metric',
      }
    );

    const customersFormulas = [
      calculatedField('credit_total', 'DOUBLE', `SUM(${ref(CREDIT)})`),
      calculatedField(
        'kinds_per_order',
        'DOUBLE',
        `${ref('product_kinds', PR)} * 1.0 / NULLIF(${ref('order_count', O)}, 0)`
      ),
      calculatedField(
        'qty_per_credit',
        'DOUBLE',
        `${ref('items_qty', O)} * 1.0 / NULLIF(SUM(${ref(CREDIT)}), 0)`
      ),
      calculatedField(
        'priced_share',
        'DOUBLE',
        `${ref('priced_lines', O)} * 1.0 / NULLIF(${ref('item_count', OI)}, 0)`
      ),
      calculatedField('customer_units', 'DOUBLE', `SUM(${ref('qty', OI)})`),
      // A's own COUNT three joins deep, plain and over COALESCE.
      calculatedField('priced_customers', 'BIGINT', `COUNT(${ref('price', PR)})`),
      calculatedField('product_customers', 'BIGINT', `COUNT(COALESCE(${ref('price', PR)}, 0))`),
    ];
    const customersLevels = Object.fromEntries(
      customersFormulas.map(f => [f.name, 'metric' as const])
    );
    for (const title of ['customers with a chain', 'customers with a chain, tuned']) {
      const mart = await createSqlMart(h, title, CUSTOMERS_SQL);
      await relate(h, mart.id, orders.id, O, CUSTOMER_ID);
      await saveCalculatedFields(h, mart.id, customersFormulas, customersLevels);
      if (chainMain) chainTuned = mart.id;
      else chainMain = mart.id;
    }

    // ── siblings ──
    const tickets = await createSqlMart(h, 'tickets', TICKETS_SQL, { primaryKey: ['ticket_id'] });
    await saveCalculatedFields(
      h,
      tickets.id,
      [
        calculatedField('hours', 'DOUBLE', `${ref('minutes')} / 60.0`),
        calculatedField('ticket_count', 'BIGINT', `COUNT(${ref('ticket_id')})`),
        calculatedField('minutes_total', 'DOUBLE', `SUM(${ref('minutes')})`),
        calculatedField(
          'urgent_share',
          'DOUBLE',
          `AVG(CASE WHEN ${ref('is_urgent')} THEN 1.0 ELSE 0.0 END)`
        ),
      ],
      { hours: 'column', ticket_count: 'metric', minutes_total: 'metric', urgent_share: 'metric' }
    );
    const siblings = await createSqlMart(h, 'customers with orders and tickets', CUSTOMERS_SQL);
    siblingsMain = siblings.id;
    await relate(h, siblingsMain, orders.id, O, CUSTOMER_ID);
    await relate(h, siblingsMain, tickets.id, T, CUSTOMER_ID);
    await saveCalculatedFields(
      h,
      siblingsMain,
      [
        calculatedField('credit_total', 'DOUBLE', `SUM(${ref(CREDIT)})`),
        calculatedField(
          'revenue_per_ticket',
          'DOUBLE',
          `${ref('revenue', O)} / NULLIF(${ref('ticket_count', T)}, 0)`
        ),
      ],
      { credit_total: 'metric', revenue_per_ticket: 'metric' }
    );

    // ── aliases ──
    const accounts = await createSqlMart(h, 'accounts', ACCOUNTS_SQL, {
      primaryKey: ['account_id'],
    });
    await saveCalculatedFields(
      h,
      accounts.id,
      [
        calculatedField('credit_k', 'DOUBLE', `${ref(CREDIT)} / 100`),
        calculatedField('segment_label', 'VARCHAR', `UPPER(${ref('segment')})`),
        calculatedField('account_count', 'BIGINT', `COUNT(${ref('account_id')})`),
        calculatedField('credit_sum', 'DOUBLE', `SUM(${ref(CREDIT)})`),
      ],
      { credit_k: 'column', segment_label: 'column', account_count: 'metric', credit_sum: 'metric' }
    );
    for (const title of ['referred orders', 'referred orders, tuned']) {
      const mart = await createSqlMart(h, title, REFERRED_ORDERS_SQL, {
        primaryKey: ['order_id'],
      });
      await relate(h, mart.id, accounts.id, B, [['buyer_id', CUSTOMER_ID]]);
      await relate(h, mart.id, accounts.id, R, [['referrer_id', CUSTOMER_ID]]);
      await saveCalculatedFields(
        h,
        mart.id,
        [
          calculatedField('amount_total', 'DOUBLE', `SUM(${ref('amount')})`),
          calculatedField(
            'referred_credit_ratio',
            'DOUBLE',
            `${ref('credit_sum', R)} / NULLIF(${ref('credit_sum', B)}, 0)`
          ),
        ],
        { amount_total: 'metric', referred_credit_ratio: 'metric' }
      );
      if (aliasesMain) aliasesTuned = mart.id;
      else aliasesMain = mart.id;
    }

    // ── composite key ──

    // No primary key: a row's identity is its surrogate within its (date, campaign_id) pair.
    const clicks = await createSqlMart(h, 'daily clicks', DAILY_CLICKS_SQL);
    await saveCalculatedFields(
      h,
      clicks.id,
      [
        calculatedField('clicks_x2', 'DOUBLE', `${ref('clicks')} * 2`),
        calculatedField('clicks_total', 'DOUBLE', `SUM(${ref('clicks')})`),
        calculatedField('click_rows', 'BIGINT', `COUNT(${ref('click_id')})`),
        calculatedField(
          'brand_clicks',
          'DOUBLE',
          `SUM(CASE WHEN ${ref('is_brand')} THEN ${ref('clicks')} ELSE 0 END)`
        ),
      ],
      { clicks_x2: 'column', clicks_total: 'metric', click_rows: 'metric', brand_clicks: 'metric' }
    );
    const spend = await createSqlMart(h, 'daily spend', DAILY_SPEND_SQL);
    spendMain = spend.id;
    await relate(h, spendMain, clicks.id, C, [
      [SPEND_DATE, 'click_date'],
      [CAMPAIGN, CAMPAIGN],
    ]);
    await saveCalculatedFields(
      h,
      spendMain,
      [
        calculatedField(
          'ctr',
          'DOUBLE',
          `${ref('clicks_total', C)} * 1.0 / NULLIF(SUM(${ref('impressions')}), 0)`
        ),
        calculatedField(
          'cpc',
          'DOUBLE',
          `SUM(${ref('cost')}) / NULLIF(${ref('clicks_total', C)}, 0)`
        ),
        calculatedField('matched_rows', 'BIGINT', `COUNT(${ref('click_id', C)})`),
        calculatedField('distinct_clicks', 'BIGINT', `COUNT(DISTINCT ${ref('click_id', C)})`),
      ],
      { ctr: 'metric', cpc: 'metric', matched_rows: 'metric', distinct_clicks: 'metric' }
    );
  }, 600_000);

  afterAll(async () => {
    await closeHarness(h);
  }, 120_000);

  // ── chain ──

  // line_amount: i1 18, i2 25 (o1), i3 30 (o2), i4 40, i5 20 (o4), i6 NULL, i7 16 (o5).

  describe('chain customers → orders → order_items → products', () => {
    const depthMetrics = [
      o('order_count'),
      oi('qty_total'),
      oi('item_count'),
      oi('line_revenue'),
      pr('product_kinds'),
      pr('avg_price'),
    ];
    const depthTotals = cellsOf(depthMetrics, [
      5, // o1..o5; with o8 and o9 7
      13, // 6 + 5 + 2; with i8, i9, i10 170
      7,
      149, // 73 + 60 + 16
      3, // {p1, p2, p3}; the sum of the customers is 4
      17.5, // (10 + 25) / 2 over the distinct products; p3's NULL price is not averaged
    ]);

    it('computes a metric at each depth per customer, 0 or NULL with no joined row', async () => {
      await read(
        'chain-metrics-per-customer',
        chainMain,
        { columnConfig: [CUSTOMER_ID, ...depthMetrics] },
        {
          key: CUSTOMER_ID,
          rows: {
            // product_kinds {p1, p2}, not 3 by items; avg_price (10 + 25) / 2, not 15 by items.
            c1: cellsOf(depthMetrics, [2, 6, 3, 73, 2, 17.5]),
            // o3 has no item; p9 does not exist; p3's price is NULL.
            c2: cellsOf(depthMetrics, [2, 5, 2, 60, 1, null]),
            // i6's qty is NULL; i7 has no product.
            c3: cellsOf(depthMetrics, [1, 2, 2, 16, 1, 25]),
            c4: cellsOf(depthMetrics, [0, null, 0, null, 0, null]),
            [N]: cellsOf(depthMetrics, [0, null, 0, null, 0, null]),
          },
          totals: depthTotals,
        }
      );
    });

    it('computes a metric at each depth at the coarser region grain', async () => {
      await read(
        'chain-metrics-per-region',
        chainMain,
        { columnConfig: [REGION, ...depthMetrics] },
        {
          key: REGION,
          rows: {
            // c1 + c2: products {p1, p2, p3}; avg over p1 and p2.
            EU: cellsOf(depthMetrics, [4, 11, 5, 133, 3, 17.5]),
            US: cellsOf(depthMetrics, [1, 2, 2, 16, 1, 25]), // c3 only
          },
          totals: depthTotals,
        }
      );
    });

    it("does not multiply A's native SUM by the fan-out of two 1:M hops", async () => {
      await read(
        'chain-native-sum',
        chainMain,
        {
          columnConfig: [REGION, CREDIT, 'credit_total', pr('product_kinds'), oi('qty_total')],
          aggregationConfig: [{ column: CREDIT, function: 'SUM' }],
        },
        {
          key: REGION,
          rows: {
            // 100 + 200; by items it would be 100 × 3 + 200 × 2.
            EU: {
              [aggregated(CREDIT, 'SUM')]: 300,
              credit_total: 300,
              [pr('product_kinds')]: 3,
              [oi('qty_total')]: 11,
            },
            US: {
              [aggregated(CREDIT, 'SUM')]: 750,
              credit_total: 750,
              [pr('product_kinds')]: 1,
              [oi('qty_total')]: 2,
            },
          },
          totals: {
            [aggregated(CREDIT, 'SUM')]: 1050,
            credit_total: 1050,
            [pr('product_kinds')]: 3,
            [oi('qty_total')]: 13,
          },
        }
      );
    });

    const overFormulas = [
      oi('priced_items'),
      oi('catalog_value'),
      oi('kinds_seen'),
      o('items_qty'),
      o('priced_lines'),
      o('units'),
      o('line_total'),
      o('with_items'),
      o('product_ids_seen'),
      o('qty_per_order'),
    ];
    const overFormulaTotals = cellsOf(overFormulas, [
      5, // items with a product: i1, i2, i3, i4, i6
      35, // {p1 10, p2 25, p3 NULL}, once each
      3,
      13,
      5,
      13,
      149,
      4, // orders with an item: o1, o2, o4, o5
      4, // {p1, p2, p3, p9}
      2.6, // 13 / 5; the mean of the customers is 2.5
    ]);

    it('computes formulas over formulas across the chain per customer', async () => {
      await read(
        'chain-formula-over-formula-per-customer',
        chainMain,
        { columnConfig: [CUSTOMER_ID, ...overFormulas] },
        {
          key: CUSTOMER_ID,
          rows: {
            // catalog_value p1 + p2 = 35, not 45 by items; qty_per_order 6 / 2.
            c1: cellsOf(overFormulas, [3, 35, 2, 6, 3, 6, 73, 2, 2, 3]),
            // Only i4 has a product; p3's price is NULL; only o4 has items; {p3, p9}; 5 / 2.
            c2: cellsOf(overFormulas, [1, null, 1, 5, 1, 5, 60, 1, 2, 2.5]),
            // i7 has no product; {p2}; 2 / 1.
            c3: cellsOf(overFormulas, [1, 25, 1, 2, 1, 2, 16, 1, 1, 2]),
            c4: cellsOf(overFormulas, [0, null, 0, null, 0, null, null, 0, 0, null]),
            [N]: cellsOf(overFormulas, [0, null, 0, null, 0, null, null, 0, 0, null]),
          },
          totals: overFormulaTotals,
        }
      );
    });

    it('computes formulas over formulas across the chain per region', async () => {
      await read(
        'chain-formula-over-formula-per-region',
        chainMain,
        { columnConfig: [REGION, ...overFormulas] },
        {
          key: REGION,
          rows: {
            // c1 + c2: {p1, p2, p3} prices 10 + 25; {p1, p2, p3, p9}; 11 / 4.
            EU: cellsOf(overFormulas, [4, 35, 3, 11, 4, 11, 133, 3, 4, 2.75]),
            US: cellsOf(overFormulas, [1, 25, 1, 2, 1, 2, 16, 1, 1, 2]),
          },
          totals: overFormulaTotals,
        }
      );
    });

    const ownFormulas = [
      'kinds_per_order',
      'qty_per_credit',
      'priced_share',
      'customer_units',
      'credit_total',
    ];
    const ownTotals = cellsOf(ownFormulas, [
      0.6, // 3 / 5
      13 / 1050, // credit of every customer, once each
      5 / 7,
      13,
      1050,
    ]);

    it("computes A's formulas over metrics two and three joins deep", async () => {
      await read(
        'chain-own-formulas-per-customer',
        chainMain,
        { columnConfig: [CUSTOMER_ID, ...ownFormulas] },
        {
          key: CUSTOMER_ID,
          rows: {
            c1: cellsOf(ownFormulas, [1, 0.06, 1, 6, 100]), // 2 / 2; 6 / 100; 3 / 3
            c2: cellsOf(ownFormulas, [0.5, 0.025, 0.5, 5, 200]), // 1 / 2; 5 / 200; 1 / 2
            c3: cellsOf(ownFormulas, [1, 2 / 300, 0.5, 2, 300]), // 1 / 1; 2 / 300; 1 / 2
            c4: cellsOf(ownFormulas, [null, null, null, null, 400]),
            [N]: cellsOf(ownFormulas, [null, null, null, null, 50]),
          },
          totals: ownTotals,
        }
      );
      await read(
        'chain-own-formulas-per-region',
        chainMain,
        { columnConfig: [REGION, ...ownFormulas] },
        {
          key: REGION,
          rows: {
            // 3 / 4; 11 / 300; 4 / 5
            EU: cellsOf(ownFormulas, [0.75, 11 / 300, 0.8, 11, 300]),
            // 1 / 1; 2 / 750; 1 / 2
            US: cellsOf(ownFormulas, [1, 2 / 750, 0.5, 2, 750]),
          },
          totals: ownTotals,
        }
      );
    });

    it('computes metrics three joins deep in an ungrouped report as one pooled row', async () => {
      const columns = [pr('product_kinds'), oi('qty_total'), 'kinds_per_order'];
      const rows = await read(
        'chain-ungrouped',
        chainMain,
        { columnConfig: columns },
        { totals: cellsOf(columns, [3, 13, 0.6]) }
      );
      expect(rows.map(row => columns.map(name => Number(row[name]).toFixed(4)))).toEqual([
        ['3.0000', '13.0000', '0.6000'],
      ]);
    });

    // price_x2: p1 20, p2 50, p3 NULL; only p2 is price_band high; p1 and p3 are toys.
    it('collapses the row-level fields two and three joins deep through every hop', async () => {
      await read(
        'chain-row-level-defaults',
        chainMain,
        {
          columnConfig: [
            CUSTOMER_ID,
            CREDIT,
            oi('line_amount'),
            pr('price_x2'),
            pr('price_band'),
            pr('is_toy'),
          ],
        },
        {
          key: CUSTOMER_ID,
          mapRow: row => ({
            ...row,
            [pr('price_band')]: partsOf(row[pr('price_band')]),
            [pr('is_toy')]: partsOf(row[pr('is_toy')]),
          }),
          // A product in two items is added once per item: c1 price_x2 = 20 + 50 + 20.
          rows: {
            c1: {
              [oi('line_amount')]: 73, // 18 + 25 + 30
              [pr('price_x2')]: 90,
              [pr('price_band')]: ['high', 'low', 'low'],
              [pr('is_toy')]: ['false', 'true', 'true'],
            },
            c2: {
              [oi('line_amount')]: 60, // 40 + 20
              [pr('price_x2')]: null, // p3 NULL, p9 missing
              [pr('price_band')]: ['low'],
              [pr('is_toy')]: ['true'],
            },
            c3: {
              [oi('line_amount')]: 16, // NULL + 16
              [pr('price_x2')]: 50,
              [pr('price_band')]: ['high'],
              [pr('is_toy')]: ['false'],
            },
            c4: {
              [oi('line_amount')]: null,
              [pr('price_x2')]: null,
              [pr('price_band')]: null,
              [pr('is_toy')]: null,
            },
            [N]: {
              [oi('line_amount')]: null,
              [pr('price_x2')]: null,
              [pr('price_band')]: null,
              [pr('is_toy')]: null,
            },
          },
          // Totals per join key: line_amount per order 43, 30, 60, 16; price_x2 per product 20, 50.
          totals: {
            [aggregated(CREDIT, 'SUM')]: 1050,
            [aggregated(oi('line_amount'), 'SUM')]: 149,
            [aggregated(oi('line_amount'), 'MIN')]: 16,
            [aggregated(oi('line_amount'), 'MAX')]: 60,
            [aggregated(oi('line_amount'), 'AVG')]: 37.25, // 149 / 4
            [aggregated(pr('price_x2'), 'SUM')]: 70,
            [aggregated(pr('price_x2'), 'MIN')]: 20,
            [aggregated(pr('price_x2'), 'MAX')]: 50,
            [aggregated(pr('price_x2'), 'AVG')]: 35,
          },
        }
      );
    });

    // Each hop re-applies the function, so AVG is an average of averages (joinable-data-marts.md).
    const chainOverrides: [string, string, AggregateFunction, Record<string, unknown>][] = [
      // Per order: o1 max(18, 25), o2 30, o4 max(40, 20), o5 16.
      [OI, 'line_amount', 'MAX', { c1: 30, c2: 40, c3: 16, c4: null, [N]: null }],
      [OI, 'line_amount', 'MIN', { c1: 18, c2: 20, c3: 16, c4: null, [N]: null }],
      // Per order 2 + 1; o4 2; o5 1 (i6 is NULL). No order: NULL, as for a real joined column.
      [OI, 'line_amount', 'COUNT', { c1: 3, c2: 2, c3: 1, c4: null, [N]: null }],
      // c1: avg(21.5, 30), not the item average 24.33; c2: o4 (40 + 20) / 2.
      [OI, 'line_amount', 'AVG', { c1: 25.75, c2: 30, c3: 16, c4: null, [N]: null }],
      [PR, 'price_x2', 'MAX', { c1: 50, c2: null, c3: 50, c4: null, [N]: null }],
      [PR, 'price_x2', 'MIN', { c1: 20, c2: null, c3: 50, c4: null, [N]: null }],
      // Products counted once per item: c1 3, not 2; p3's NULL counts 0.
      [PR, 'price_x2', 'COUNT', { c1: 3, c2: 0, c3: 1, c4: null, [N]: null }],
      // Per product 1, then added per item: c1 3, though it has two bands.
      [PR, 'price_band', 'COUNT_DISTINCT', { c1: 3, c2: 1, c3: 1, c4: null, [N]: null }],
      [PR, 'is_toy', 'BOOL_OR', { c1: true, c2: true, c3: false, c4: null, [N]: null }],
      [PR, 'is_toy', 'BOOL_AND', { c1: false, c2: true, c3: false, c4: null, [N]: null }],
    ];

    it.each(chainOverrides)(
      'collapses %s.%s under %s in Join Settings through every hop',
      async (path, field, fn, expected) => {
        await setJoinAggregate(h, chainTuned, path, field, fn);
        await read(
          `chain-row-level-${field}-${fn.toLowerCase()}`,
          chainTuned,
          { columnConfig: [CUSTOMER_ID, joined(path, field)] },
          {
            key: CUSTOMER_ID,
            rows: Object.fromEntries(
              Object.entries(expected).map(([key, value]) => [
                key,
                { [joined(path, field)]: value },
              ])
            ),
          }
        );
        await setJoinAggregate(h, chainTuned, path, field, undefined);
      }
    );

    it('reads a report SUM of a field three joins deep once per product', async () => {
      await read(
        'chain-report-sum-deep',
        chainMain,
        {
          columnConfig: [REGION, CREDIT, pr('price_x2')],
          aggregationConfig: [
            { column: CREDIT, function: 'SUM' },
            { column: pr('price_x2'), function: 'SUM' },
          ],
        },
        {
          key: REGION,
          rows: {
            // c1 + c2: p1 20 + p2 50 + p3 NULL; the collapsed column adds up to 90.
            EU: { [aggregated(CREDIT, 'SUM')]: 300, [aggregated(pr('price_x2'), 'SUM')]: 70 },
            US: { [aggregated(CREDIT, 'SUM')]: 750, [aggregated(pr('price_x2'), 'SUM')]: 50 },
          },
          totals: {
            [aggregated(CREDIT, 'SUM')]: 1050,
            [aggregated(pr('price_x2'), 'SUM')]: 70,
          },
        }
      );
    });

    it("keeps a joined formula's own meaning when Join Settings change the deeper roll-up", async () => {
      await setJoinAggregate(h, chainTuned, OI, 'qty', 'MAX');
      await read(
        'chain-join-settings-inside-formulas',
        chainTuned,
        { columnConfig: [CUSTOMER_ID, oi('qty'), o('units'), o('items_qty'), 'customer_units'] },
        {
          key: CUSTOMER_ID,
          rows: {
            // MAX applies at each hop for the column; A's formula reads it once per order: 2 + 3.
            c1: { [oi('qty')]: 3, [o('units')]: 6, [o('items_qty')]: 6, customer_units: 5 },
            // o4 max(1, 4).
            c2: { [oi('qty')]: 4, [o('units')]: 5, [o('items_qty')]: 5, customer_units: 4 },
            c3: { [oi('qty')]: 2, [o('units')]: 2, [o('items_qty')]: 2, customer_units: 2 },
            c4: {
              [oi('qty')]: null,
              [o('units')]: null,
              [o('items_qty')]: null,
              customer_units: null,
            },
            [N]: {
              [oi('qty')]: null,
              [o('units')]: null,
              [o('items_qty')]: null,
              customer_units: null,
            },
          },
          // 2 + 3 + 4 + 2 for A's formula; 13 for the joined formulas.
          totals: { [o('units')]: 13, [o('items_qty')]: 13, customer_units: 11 },
        }
      );
      await setJoinAggregate(h, chainTuned, OI, 'qty', undefined);
    });

    it('groups by a row-level field three joins deep collapsed with Any True', async () => {
      await setJoinAggregate(h, chainTuned, PR, 'is_toy', 'BOOL_OR');
      const cells = (credit: number, kinds: number, qty: number | null) => ({
        [aggregated(CREDIT, 'SUM')]: credit,
        [pr('product_kinds')]: kinds,
        [oi('qty_total')]: qty,
      });
      await read(
        'chain-group-by-deep-row-level',
        chainTuned,
        {
          columnConfig: [pr('is_toy'), CREDIT, pr('product_kinds'), oi('qty_total')],
          aggregationConfig: [{ column: CREDIT, function: 'SUM' }],
        },
        {
          key: pr('is_toy'),
          rows: {
            true: cells(300, 3, 11), // c1 + c2: {p1, p2, p3}
            false: cells(300, 1, 2), // c3: {p2}
            [N]: cells(450, 0, null), // c4 + the NULL key
          },
          totals: cells(1050, 3, 13),
        }
      );
      await setJoinAggregate(h, chainTuned, PR, 'is_toy', undefined);
    });

    it('buckets the customer date by MONTH beside metrics three joins deep', async () => {
      const columns = [pr('product_kinds'), oi('qty_total'), 'kinds_per_order'];
      await read(
        'chain-date-bucket-month',
        chainMain,
        {
          columnConfig: [SIGNUP, ...columns],
          dateTruncConfig: [{ column: SIGNUP, unit: 'MONTH' }],
        },
        {
          key: SIGNUP,
          mapRow: row => ({ ...row, [SIGNUP]: dateOf(row[SIGNUP]) }),
          rows: {
            '2026-01-01': cellsOf(columns, [2, 6, 1]), // c1: 2 / 2
            '2026-02-01': cellsOf(columns, [2, 7, 2 / 3]), // c2 + c3: {p3, p2}, 3 orders
            '2026-03-01': cellsOf(columns, [0, null, null]), // c4 + the NULL key
          },
          totals: cellsOf(columns, [3, 13, 0.6]),
        }
      );
    });

    it('slices the products before the join and keeps every item and customer', async () => {
      const columns = [
        pr('product_kinds'),
        oi('priced_items'),
        oi('qty_total'),
        o('priced_lines'),
        'priced_share',
      ];
      await read(
        'chain-pre-join-slice-deep',
        chainMain,
        {
          columnConfig: [CUSTOMER_ID, ...columns],
          filterConfig: [
            { column: pr('price_band'), operator: 'eq', value: 'high', placement: 'pre-join' },
          ],
        },
        {
          key: CUSTOMER_ID,
          // Only p2 is high. Items stay, so qty_total does not move; priced_share divides by all.
          rows: {
            c1: cellsOf(columns, [1, 1, 6, 1, 1 / 3]), // i2
            c2: cellsOf(columns, [0, 0, 5, 0, 0]),
            c3: cellsOf(columns, [1, 1, 2, 1, 0.5]), // i6
            c4: cellsOf(columns, [0, 0, null, 0, null]),
            [N]: cellsOf(columns, [0, 0, null, 0, null]),
          },
          totals: cellsOf(columns, [1, 2, 13, 2, 2 / 7]),
        }
      );
    });

    it('computes metrics over the customers a post-join filter two joins deep keeps', async () => {
      await read(
        'chain-post-join-filter-deep',
        chainMain,
        {
          columnConfig: [REGION, pr('product_kinds'), oi('qty_total')],
          filterConfig: [
            { column: oi('line_amount'), operator: 'gt', value: 50, placement: 'post-join' },
          ],
        },
        {
          key: REGION,
          // line_amount c1 73, c2 60 pass; c3 16 fails; c4 and the NULL key have NULL.
          rows: { EU: { [pr('product_kinds')]: 3, [oi('qty_total')]: 11 } },
          totals: { [pr('product_kinds')]: 3, [oi('qty_total')]: 11 },
        }
      );
    });

    const kindsAtLeast2 = { column: pr('product_kinds'), operator: 'gte' as const, value: 2 };

    it('keeps the customers a metric filter three joins deep passes, selected or not', async () => {
      await read(
        'chain-having-deep-selected',
        chainMain,
        {
          columnConfig: [CUSTOMER_ID, pr('product_kinds'), oi('qty_total')],
          filterConfig: [kindsAtLeast2],
        },
        {
          key: CUSTOMER_ID,
          rows: { c1: { [pr('product_kinds')]: 2, [oi('qty_total')]: 6 } },
          totals: { [pr('product_kinds')]: 2, [oi('qty_total')]: 6 },
        }
      );
      await read(
        'chain-having-deep-not-selected',
        chainMain,
        { columnConfig: [CUSTOMER_ID, oi('qty_total')], filterConfig: [kindsAtLeast2] },
        {
          key: CUSTOMER_ID,
          rows: { c1: { [oi('qty_total')]: 6 } },
          totals: { [oi('qty_total')]: 6 },
        }
      );
    });

    it("keeps the empty customers a metric filter on B's formula over C lets through", async () => {
      await read(
        'chain-having-formula-over-formula',
        chainMain,
        {
          columnConfig: [CUSTOMER_ID, oi('priced_items'), o('qty_per_order')],
          filterConfig: [{ column: oi('priced_items'), operator: 'lt', value: 2 }],
        },
        {
          key: CUSTOMER_ID,
          // c1 has 3 priced items; a customer with no item counts 0 and passes.
          rows: {
            c2: { [oi('priced_items')]: 1, [o('qty_per_order')]: 2.5 },
            c3: { [oi('priced_items')]: 1, [o('qty_per_order')]: 2 },
            c4: { [oi('priced_items')]: 0, [o('qty_per_order')]: null },
            [N]: { [oi('priced_items')]: 0, [o('qty_per_order')]: null },
          },
          // (5 + 2) / (2 + 1) over the kept customers.
          totals: { [oi('priced_items')]: 2, [o('qty_per_order')]: 7 / 3 },
        }
      );
    });

    it("filters on A's formula over a metric three joins deep", async () => {
      await read(
        'chain-filter-own-formula',
        chainMain,
        {
          columnConfig: [CUSTOMER_ID, 'kinds_per_order', o('order_count')],
          filterConfig: [{ column: 'kinds_per_order', operator: 'gte', value: 1 }],
        },
        {
          key: CUSTOMER_ID,
          // c1 2 / 2 and c3 1 / 1 pass; c2 1 / 2 fails.
          rows: {
            c1: { kinds_per_order: 1, [o('order_count')]: 2 },
            c3: { kinds_per_order: 1, [o('order_count')]: 1 },
          },
          // {p1, p2} ∪ {p2} over 2 + 1 orders.
          totals: { kinds_per_order: 2 / 3, [o('order_count')]: 3 },
        }
      );
    });

    it('checks a metric filter two joins deep at the region grain with havingGroupBy', async () => {
      await read(
        'chain-having-group-by',
        chainMain,
        {
          columnConfig: [CUSTOMER_ID, oi('qty_total'), pr('product_kinds')],
          filterConfig: [{ column: oi('qty_total'), operator: 'lt', value: 5 }],
          havingGroupBy: { column: [REGION] },
        },
        {
          key: CUSTOMER_ID,
          // By region: EU 11 fails, US 2 passes, with all of its customers.
          rows: {
            c3: { [oi('qty_total')]: 2, [pr('product_kinds')]: 1 },
            c4: { [oi('qty_total')]: null, [pr('product_kinds')]: 0 },
            [N]: { [oi('qty_total')]: null, [pr('product_kinds')]: 0 },
          },
          totals: { [oi('qty_total')]: 2, [pr('product_kinds')]: 1 },
        }
      );
    });

    it('sorts by a metric three joins deep and limits the rows', async () => {
      await read(
        'chain-sort-limit',
        chainMain,
        {
          columnConfig: [CUSTOMER_ID, pr('avg_price')],
          sortConfig: [{ column: pr('avg_price'), direction: 'desc' }],
          limitConfig: 2,
        },
        {
          key: CUSTOMER_ID,
          rows: { c3: { [pr('avg_price')]: 25 }, c1: { [pr('avg_price')]: 17.5 } },
          order: ['c3', 'c1'],
        }
      );
    });

    it('computes AVG(CASE …) two and three joins deep, pooled, with no row for an empty group', async () => {
      const columns = [oi('bulk_share'), pr('toy_share')];
      const totals = cellsOf(columns, [
        4 / 7, // i1, i3, i5, i7 of 7 items; the mean of the customers is 0.56
        2 / 3, // p1, p3 of {p1, p2, p3}; the mean of the customers is 0.5
      ]);
      await read(
        'chain-avg-case-per-customer',
        chainMain,
        { columnConfig: [CUSTOMER_ID, ...columns] },
        {
          key: CUSTOMER_ID,
          rows: {
            c1: cellsOf(columns, [2 / 3, 0.5]), // i1, i3 of 3; {p1, p2}
            c2: cellsOf(columns, [0.5, 1]), // i5 of 2; {p3}
            c3: cellsOf(columns, [0.5, 0]), // i7 of 2 (i6's NULL qty is 0); {p2}
            c4: cellsOf(columns, [null, null]),
            [N]: cellsOf(columns, [null, null]),
          },
          totals,
        }
      );
      await read(
        'chain-avg-case-per-region',
        chainMain,
        { columnConfig: [REGION, ...columns] },
        {
          key: REGION,
          rows: {
            EU: cellsOf(columns, [3 / 5, 2 / 3]),
            // c4 and the NULL key have no item: 1 / 2, not 1 / 4.
            US: cellsOf(columns, [0.5, 0]),
          },
          totals,
        }
      );
    });

    it("counts A's matched customers three joins deep, plain and over COALESCE", async () => {
      const columns = ['priced_customers', 'product_customers'];
      const totals = cellsOf(columns, [2, 3]);
      // Collapsed price: c1 45, c2 NULL (p3), c3 25. c2 has a product, c4 and the NULL key none.
      await read(
        'chain-own-count-deep-per-customer',
        chainMain,
        { columnConfig: [CUSTOMER_ID, ...columns] },
        {
          key: CUSTOMER_ID,
          rows: {
            c1: cellsOf(columns, [1, 1]),
            c2: cellsOf(columns, [0, 1]),
            c3: cellsOf(columns, [1, 1]),
            c4: cellsOf(columns, [0, 0]),
            [N]: cellsOf(columns, [0, 0]),
          },
          totals,
        }
      );
      await read(
        'chain-own-count-deep-per-region',
        chainMain,
        { columnConfig: [REGION, ...columns] },
        {
          key: REGION,
          rows: { EU: cellsOf(columns, [1, 2]), US: cellsOf(columns, [1, 1]) },
          totals,
        }
      );
    });

    it('narrows the deeper metrics with a slice on the middle hop', async () => {
      const columns = [
        o('order_count'),
        o('with_items'),
        oi('qty_total'),
        oi('priced_items'),
        oi('catalog_value'),
        pr('product_kinds'),
        'kinds_per_order',
      ];
      await read(
        'chain-pre-join-slice-middle',
        chainMain,
        {
          columnConfig: [CUSTOMER_ID, ...columns],
          filterConfig: [{ column: oi('qty'), operator: 'gte', value: 2, placement: 'pre-join' }],
        },
        {
          key: CUSTOMER_ID,
          // Kept items: i1, i3, i5, i7; every order stays.
          rows: {
            c1: cellsOf(columns, [2, 2, 5, 2, 10, 1, 0.5]),
            c2: cellsOf(columns, [2, 1, 4, 0, null, 0, 0]),
            c3: cellsOf(columns, [1, 1, 2, 0, null, 0, 0]),
            c4: cellsOf(columns, [0, 0, null, 0, null, 0, null]),
            [N]: cellsOf(columns, [0, 0, null, 0, null, 0, null]),
          },
          totals: cellsOf(columns, [5, 4, 11, 2, 10, 1, 0.2]),
        }
      );
    });

    it('narrows every deeper metric with a slice on the first hop', async () => {
      const columns = [
        o('order_count'),
        oi('qty_total'),
        oi('priced_items'),
        pr('product_kinds'),
        'kinds_per_order',
      ];
      await read(
        'chain-pre-join-slice-first',
        chainMain,
        {
          columnConfig: [CUSTOMER_ID, ...columns],
          filterConfig: [
            { column: o('amount'), operator: 'gte', value: 50, placement: 'pre-join' },
          ],
        },
        {
          key: CUSTOMER_ID,
          // Kept orders: o2 (c1: i3 → p1) and o5 (c3: i6 → p2, i7).
          rows: {
            c1: cellsOf(columns, [1, 3, 1, 1, 1]),
            c2: cellsOf(columns, [0, null, 0, 0, null]),
            c3: cellsOf(columns, [1, 2, 1, 1, 1]),
            c4: cellsOf(columns, [0, null, 0, 0, null]),
            [N]: cellsOf(columns, [0, null, 0, 0, null]),
          },
          totals: cellsOf(columns, [2, 5, 2, 2, 1]),
        }
      );
    });

    it("applies a metric filter on B's formula over C after a slice on C", async () => {
      await read(
        'chain-slice-and-having',
        chainMain,
        {
          columnConfig: [CUSTOMER_ID, oi('priced_items'), pr('product_kinds')],
          filterConfig: [
            { column: pr('price_band'), operator: 'eq', value: 'high', placement: 'pre-join' },
            { column: oi('priced_items'), operator: 'gte', value: 1 },
          ],
        },
        {
          key: CUSTOMER_ID,
          // Only p2 is high: i2 of c1 and i6 of c3.
          rows: {
            c1: { [oi('priced_items')]: 1, [pr('product_kinds')]: 1 },
            c3: { [oi('priced_items')]: 1, [pr('product_kinds')]: 1 },
          },
          totals: { [oi('priced_items')]: 2, [pr('product_kinds')]: 1 },
        }
      );
    });

    it('sorts by a formula over a formula and limits the rows', async () => {
      await read(
        'chain-sort-formula-over-formula',
        chainMain,
        {
          columnConfig: [CUSTOMER_ID, o('qty_per_order')],
          sortConfig: [{ column: o('qty_per_order'), direction: 'desc' }],
          limitConfig: 3,
        },
        {
          key: CUSTOMER_ID,
          rows: {
            c1: { [o('qty_per_order')]: 3 },
            c2: { [o('qty_per_order')]: 2.5 },
            c3: { [o('qty_per_order')]: 2 },
          },
          order: ['c1', 'c2', 'c3'],
        }
      );
    });

    it('restricts Totals at the MONTH grain for a metric filter two joins deep', async () => {
      const columns = [oi('qty_total'), pr('product_kinds'), 'kinds_per_order'];
      await read(
        'chain-having-month-bucket',
        chainMain,
        {
          columnConfig: [SIGNUP, ...columns],
          dateTruncConfig: [{ column: SIGNUP, unit: 'MONTH' }],
          filterConfig: [{ column: oi('qty_total'), operator: 'gte', value: 7 }],
        },
        {
          key: SIGNUP,
          mapRow: row => ({ ...row, [SIGNUP]: dateOf(row[SIGNUP]) }),
          // February: c2 5 + c3 2 passes, though neither day does; January 6 fails.
          rows: { '2026-02-01': cellsOf(columns, [7, 2, 2 / 3]) },
          totals: cellsOf(columns, [7, 2, 2 / 3]),
        }
      );
    });

    it('reads one deep metric through three formulas in one report', async () => {
      const columns = [oi('qty_total'), o('items_qty'), o('units'), 'qty_per_credit'];
      await read(
        'chain-shared-deep-call',
        chainMain,
        { columnConfig: [CUSTOMER_ID, ...columns] },
        {
          key: CUSTOMER_ID,
          rows: {
            c1: cellsOf(columns, [6, 6, 6, 0.06]),
            c2: cellsOf(columns, [5, 5, 5, 0.025]),
            c3: cellsOf(columns, [2, 2, 2, 2 / 300]),
            c4: cellsOf(columns, [null, null, null, null]),
            [N]: cellsOf(columns, [null, null, null, null]),
          },
          totals: cellsOf(columns, [13, 13, 13, 13 / 1050]),
        }
      );
    });

    it('refuses an aggregation that mixes two Data Marts of the chain', async () => {
      const cases: [string, string, string][] = [
        // B: qty is on order_items, price on products.
        ['order items', 'revenue_at_list', `SUM(${ref('qty')} * ${ref('price', 'products')})`],
        // A: both are joined, on two Data Marts.
        ['customers', 'revenue_at_list', `SUM(${ref('qty', OI)} * ${ref('price', PR)})`],
      ];
      for (const [mart, name, formula] of cases) {
        const id = mart === 'customers' ? chainMain : orderItemsId;
        const res = await trySaveCalculatedFields(h, id, [
          calculatedField(name, 'DOUBLE', formula),
        ]);
        expect(`${mart}: ${res.status}`).toBe(`${mart}: 400`);
        expect(errorCodesOf(res.body)).toContain('FORMULA_AGGREGATE_MIXES_OWNERS');
        expect((await currentSchemaOf(h, id)).fields.map(f => f.name)).not.toContain(name);
      }
    });

    it('refuses an aggregation over a joined metric deeper in the chain', async () => {
      const cases: [string, string, string][] = [
        [ordersId, 'qty_sum', `SUM(${ref('qty_total', 'order_items')})`],
        [chainMain, 'kinds_sum', `SUM(${ref('product_kinds', PR)})`],
      ];
      for (const [id, name, formula] of cases) {
        const res = await trySaveCalculatedFields(h, id, [
          calculatedField(name, 'DOUBLE', formula),
        ]);
        expect(`${name}: ${res.status}`).toBe(`${name}: 400`);
        expect(errorCodesOf(res.body)).toContain('FORMULA_AGGREGATE_ON_AGGREGATE');
        expect((await currentSchemaOf(h, id)).fields.map(f => f.name)).not.toContain(name);
      }
    });

    it("refuses B's row-level formula that reads C", async () => {
      const res = await trySaveCalculatedFields(h, orderItemsId, [
        calculatedField('list_amount', 'DOUBLE', `${ref('qty')} * ${ref('price', 'products')}`),
      ]);
      expect(res.status).toBe(400);
      expect(errorCodesOf(res.body)).toContain('FORMULA_JOINED_REFERENCE_ROW_LEVEL');
    });

    it('refuses a report aggregation on a metric three joins deep at save and at run alike', async () => {
      const report = await reportOn(h, chainMain, {
        columnConfig: [REGION, pr('product_kinds')],
        aggregationConfig: [{ column: pr('product_kinds'), function: 'SUM' }],
      });
      const saveCodes = await validationCodesOf(h, report);
      expect(saveCodes).toContain('AGGREGATION_ON_CALCULATED_FIELD');
      expect(await runRefusalCodesOf(h, report)).toEqual(saveCodes);
    });
  });

  // ── siblings ──

  // Revenue c1 80, c2 20, c3 70; a cross join of orders and tickets would give c1 6 rows.

  describe('sibling joins customers → orders and customers → tickets', () => {
    const siblingMetrics = [
      o('revenue'),
      o('order_count'),
      t('ticket_count'),
      t('minutes_total'),
      t('urgent_share'),
      aggregated(CREDIT, 'SUM'),
      'credit_total',
      'revenue_per_ticket',
    ];
    const siblingColumns = siblingMetrics.map(name =>
      name === aggregated(CREDIT, 'SUM') ? CREDIT : name
    );
    const siblingTotals = cellsOf(siblingMetrics, [
      170, // o8 and o9 do not count
      5,
      5, // t8 and t9 do not count
      75,
      0.4, // (1 + 0 + 0 + 1 + 0) / 5
      1050,
      1050,
      34, // 170 / 5
    ]);

    it('does not multiply one sibling by the other or A by either, per customer', async () => {
      await read(
        'siblings-per-customer',
        siblingsMain,
        {
          columnConfig: [CUSTOMER_ID, ...siblingColumns],
          aggregationConfig: [{ column: CREDIT, function: 'SUM' }],
        },
        {
          key: CUSTOMER_ID,
          rows: {
            // Not 240 revenue, 6 tickets or 600 credit.
            c1: cellsOf(siblingMetrics, [80, 2, 3, 60, 1 / 3, 100, 100, 80 / 3]),
            c2: cellsOf(siblingMetrics, [20, 2, 0, null, null, 200, 200, null]),
            c3: cellsOf(siblingMetrics, [70, 1, 1, null, 1, 300, 300, 70]),
            c4: cellsOf(siblingMetrics, [null, 0, 1, 15, 0, 400, 400, null]),
            [N]: cellsOf(siblingMetrics, [null, 0, 0, null, null, 50, 50, null]),
          },
          totals: siblingTotals,
        }
      );
    });

    it('does not multiply the siblings at the region grain', async () => {
      await read(
        'siblings-per-region',
        siblingsMain,
        {
          columnConfig: [REGION, ...siblingColumns],
          aggregationConfig: [{ column: CREDIT, function: 'SUM' }],
        },
        {
          key: REGION,
          rows: {
            // c1 + c2: 100 / 3 tickets.
            EU: cellsOf(siblingMetrics, [100, 4, 3, 60, 1 / 3, 300, 300, 100 / 3]),
            // c3 + c4 + NULL key: 70 / 2 tickets; urgent t4 of t4, t5.
            US: cellsOf(siblingMetrics, [70, 1, 2, 15, 0.5, 750, 750, 35]),
          },
          totals: siblingTotals,
        }
      );
    });

    it('collapses a row-level field of each sibling per customer, Totals not multiplied', async () => {
      await read(
        'siblings-row-level',
        siblingsMain,
        { columnConfig: [CUSTOMER_ID, CREDIT, o('amount_x2'), t('hours')] },
        {
          key: CUSTOMER_ID,
          rows: {
            c1: { [CREDIT]: 100, [o('amount_x2')]: 160, [t('hours')]: 1 }, // 60 + 100; 60 / 60
            c2: { [CREDIT]: 200, [o('amount_x2')]: 40, [t('hours')]: null },
            c3: { [CREDIT]: 300, [o('amount_x2')]: 140, [t('hours')]: null }, // t4 NULL
            c4: { [CREDIT]: 400, [o('amount_x2')]: null, [t('hours')]: 0.25 },
            [N]: { [CREDIT]: 50, [o('amount_x2')]: null, [t('hours')]: null },
          },
          totals: {
            [aggregated(CREDIT, 'SUM')]: 1050,
            [aggregated(o('amount_x2'), 'SUM')]: 340,
            [aggregated(t('hours'), 'SUM')]: 1.25,
          },
        }
      );
    });

    it("keeps the customers a metric filter on one sibling passes, with the other's metric", async () => {
      await read(
        'siblings-having-one-sibling',
        siblingsMain,
        {
          columnConfig: [CUSTOMER_ID, o('revenue'), t('ticket_count')],
          filterConfig: [{ column: t('ticket_count'), operator: 'gte', value: 1 }],
        },
        {
          key: CUSTOMER_ID,
          rows: {
            c1: { [o('revenue')]: 80, [t('ticket_count')]: 3 },
            c3: { [o('revenue')]: 70, [t('ticket_count')]: 1 },
            c4: { [o('revenue')]: null, [t('ticket_count')]: 1 },
          },
          totals: { [o('revenue')]: 150, [t('ticket_count')]: 5 },
        }
      );
      await read(
        'siblings-having-other-sibling-not-selected',
        siblingsMain,
        {
          columnConfig: [CUSTOMER_ID, t('ticket_count'), t('minutes_total')],
          filterConfig: [{ column: o('revenue'), operator: 'gte', value: 50 }],
        },
        {
          key: CUSTOMER_ID,
          // revenue c1 80 and c3 70 pass.
          rows: {
            c1: { [t('ticket_count')]: 3, [t('minutes_total')]: 60 },
            c3: { [t('ticket_count')]: 1, [t('minutes_total')]: null },
          },
          totals: { [t('ticket_count')]: 4, [t('minutes_total')]: 60 },
        }
      );
    });

    it('slices one sibling before the join without narrowing the other', async () => {
      const columns = [o('revenue'), t('ticket_count'), 'revenue_per_ticket'];
      await read(
        'siblings-pre-join-slice',
        siblingsMain,
        {
          columnConfig: [CUSTOMER_ID, ...columns],
          filterConfig: [
            { column: t('minutes'), operator: 'gte', value: 20, placement: 'pre-join' },
          ],
        },
        {
          key: CUSTOMER_ID,
          // The slice keeps t2 and t3 of c1; every order stays.
          rows: {
            c1: cellsOf(columns, [80, 2, 40]),
            c2: cellsOf(columns, [20, 0, null]),
            c3: cellsOf(columns, [70, 0, null]),
            c4: cellsOf(columns, [null, 0, null]),
            [N]: cellsOf(columns, [null, 0, null]),
          },
          totals: cellsOf(columns, [170, 2, 85]),
        }
      );
    });

    it('buckets the customer date by MONTH beside both siblings', async () => {
      const columns = [o('revenue'), t('ticket_count'), 'revenue_per_ticket'];
      await read(
        'siblings-date-bucket-month',
        siblingsMain,
        {
          columnConfig: [SIGNUP, ...columns],
          dateTruncConfig: [{ column: SIGNUP, unit: 'MONTH' }],
        },
        {
          key: SIGNUP,
          mapRow: row => ({ ...row, [SIGNUP]: dateOf(row[SIGNUP]) }),
          rows: {
            '2026-01-01': cellsOf(columns, [80, 3, 80 / 3]), // c1
            '2026-02-01': cellsOf(columns, [90, 1, 90]), // c2 + c3
            '2026-03-01': cellsOf(columns, [null, 1, null]), // c4 + the NULL key
          },
          totals: cellsOf(columns, [170, 5, 34]),
        }
      );
    });
    it("groups by one sibling's row-level field beside the other sibling's metrics", async () => {
      const cells = (revenue: number | null, orders: number, credit: number) => ({
        [o('revenue')]: revenue,
        [o('order_count')]: orders,
        [aggregated(CREDIT, 'SUM')]: credit,
      });
      await read(
        'siblings-group-by-sibling-row-level',
        siblingsMain,
        {
          columnConfig: [t('hours'), CREDIT, o('revenue'), o('order_count')],
          aggregationConfig: [{ column: CREDIT, function: 'SUM' }],
        },
        {
          key: t('hours'),
          rows: {
            '1': cells(80, 2, 100), // c1
            '0.25': cells(null, 0, 400), // c4
            [N]: cells(90, 3, 550), // c2, c3 (t4 NULL) and the NULL key
          },
          totals: cells(170, 5, 1050),
        }
      );
    });

    it('filters on the formula that reads both siblings', async () => {
      await read(
        'siblings-filter-own-formula',
        siblingsMain,
        {
          columnConfig: [CUSTOMER_ID, 'revenue_per_ticket', o('revenue')],
          filterConfig: [{ column: 'revenue_per_ticket', operator: 'gte', value: 30 }],
        },
        {
          key: CUSTOMER_ID,
          // c1 80 / 3 = 26.67 fails; c3 70 / 1 passes.
          rows: { c3: { revenue_per_ticket: 70, [o('revenue')]: 70 } },
          totals: { revenue_per_ticket: 70, [o('revenue')]: 70 },
        }
      );
      await read(
        'siblings-filter-own-formula-having-group-by',
        siblingsMain,
        {
          columnConfig: [CUSTOMER_ID, 'revenue_per_ticket'],
          filterConfig: [{ column: 'revenue_per_ticket', operator: 'gt', value: 34 }],
          havingGroupBy: { column: [REGION] },
        },
        {
          key: CUSTOMER_ID,
          // By region: EU 100 / 3 fails, US 70 / 2 passes with all of its customers.
          rows: {
            c3: { revenue_per_ticket: 70 },
            c4: { revenue_per_ticket: null },
            [N]: { revenue_per_ticket: null },
          },
          totals: { revenue_per_ticket: 35 },
        }
      );
    });
  });

  // ── aliases ──

  // Buyer/referrer: r1 c1/c2, r2 c2/c1, r3 c1/c1, r4 c3/c9, r5 c3/NULL, r6 NULL/c2.

  describe('one Data Mart under two aliases: buyer and referrer', () => {
    it('collapses the row-level fields of each alias per order under the defaults', async () => {
      await read(
        'aliases-row-level-defaults',
        aliasesMain,
        {
          columnConfig: [
            'order_id',
            b('credit_k'),
            r('credit_k'),
            b('segment_label'),
            r('segment_label'),
          ],
        },
        {
          key: 'order_id',
          mapRow: row => ({
            ...row,
            [b('segment_label')]: partsOf(row[b('segment_label')]),
            [r('segment_label')]: partsOf(row[r('segment_label')]),
          }),
          rows: {
            r1: {
              [b('credit_k')]: 1,
              [r('credit_k')]: 2.5,
              [b('segment_label')]: ['GOLD'],
              [r('segment_label')]: ['GOLD', 'SILVER'],
            },
            r2: {
              [b('credit_k')]: 2.5,
              [r('credit_k')]: 1,
              [b('segment_label')]: ['GOLD', 'SILVER'],
              [r('segment_label')]: ['GOLD'],
            },
            r3: {
              [b('credit_k')]: 1,
              [r('credit_k')]: 1,
              [b('segment_label')]: ['GOLD'],
              [r('segment_label')]: ['GOLD'],
            },
            r4: {
              [b('credit_k')]: 3,
              [r('credit_k')]: null,
              [b('segment_label')]: ['BRONZE'],
              [r('segment_label')]: null,
            },
            r5: {
              [b('credit_k')]: 3,
              [r('credit_k')]: null,
              [b('segment_label')]: ['BRONZE'],
              [r('segment_label')]: null,
            },
            r6: {
              [b('credit_k')]: null,
              [r('credit_k')]: 2.5,
              [b('segment_label')]: null,
              [r('segment_label')]: ['GOLD', 'SILVER'],
            },
          },
          // Once per customer key: buyers c1 1 + c2 2.5 + c3 3; referrers c2 2.5 + c1 1.
          totals: {
            [aggregated(b('credit_k'), 'SUM')]: 6.5,
            [aggregated(r('credit_k'), 'SUM')]: 3.5,
          },
        }
      );
    });

    it('collapses each alias by its own Join Settings', async () => {
      await setJoinAggregate(h, aliasesTuned, B, 'credit_k', 'MAX');
      await setJoinAggregate(h, aliasesTuned, R, 'credit_k', 'MIN');
      await setJoinAggregate(h, aliasesTuned, R, 'segment_label', 'COUNT');
      const cells = (buyer: number | null, referrer: number | null, labels: number | null) => ({
        [b('credit_k')]: buyer,
        [r('credit_k')]: referrer,
        [r('segment_label')]: labels,
      });
      await read(
        'aliases-row-level-per-alias-settings',
        aliasesTuned,
        { columnConfig: ['order_id', b('credit_k'), r('credit_k'), r('segment_label')] },
        {
          key: 'order_id',
          // c2: buyer MAX(2, 0.5), referrer MIN(2, 0.5) and 2 labels.
          rows: {
            r1: cells(1, 0.5, 2),
            r2: cells(2, 1, 1),
            r3: cells(1, 1, 1),
            r4: cells(3, null, null),
            r5: cells(3, null, null),
            r6: cells(null, 0.5, 2),
          },
        }
      );
      await setJoinAggregate(h, aliasesTuned, B, 'credit_k', undefined);
      await setJoinAggregate(h, aliasesTuned, R, 'credit_k', undefined);
      await setJoinAggregate(h, aliasesTuned, R, 'segment_label', undefined);
    });

    const aliasMetrics = [
      b('account_count'),
      b('credit_sum'),
      r('account_count'),
      r('credit_sum'),
      'referred_credit_ratio',
      'amount_total',
    ];
    const aliasTotals = cellsOf(aliasMetrics, [
      4, // {a1, a2, a3, a4}; the sum of the channels is 5
      650,
      3, // {a1, a2, a3}
      350,
      350 / 650,
      165, // not multiplied by c2's two accounts
    ]);

    it('computes the metrics of each alias per order', async () => {
      await read(
        'aliases-metrics-per-order',
        aliasesMain,
        { columnConfig: ['order_id', ...aliasMetrics] },
        {
          key: 'order_id',
          rows: {
            r1: cellsOf(aliasMetrics, [1, 100, 2, 250, 2.5, 40]),
            r2: cellsOf(aliasMetrics, [2, 250, 1, 100, 0.4, 60]),
            r3: cellsOf(aliasMetrics, [1, 100, 1, 100, 1, 30]), // a1 once in each alias
            r4: cellsOf(aliasMetrics, [1, 300, 0, null, null, 20]),
            r5: cellsOf(aliasMetrics, [1, 300, 0, null, null, 10]),
            r6: cellsOf(aliasMetrics, [0, null, 2, 250, null, 5]),
          },
          totals: aliasTotals,
        }
      );
    });

    it('counts each account once per alias at the channel grain', async () => {
      await read(
        'aliases-metrics-per-channel',
        aliasesMain,
        { columnConfig: ['channel', ...aliasMetrics] },
        {
          key: 'channel',
          rows: {
            // r1, r3, r5: buyers {a1, a4}, not 3 by orders; referrers {a2, a3, a1}.
            web: cellsOf(aliasMetrics, [2, 400, 3, 350, 350 / 400, 80]),
            // r2, r4, r6: buyers {a2, a3, a4}; referrers {a1, a2, a3}.
            shop: cellsOf(aliasMetrics, [3, 550, 3, 350, 350 / 550, 85]),
          },
          totals: aliasTotals,
        }
      );
    });

    it('slices one alias before the join without narrowing the other', async () => {
      await read(
        'aliases-pre-join-slice',
        aliasesMain,
        {
          columnConfig: ['order_id', b('account_count'), r('account_count')],
          filterConfig: [
            { column: b('segment'), operator: 'eq', value: 'gold', placement: 'pre-join' },
          ],
        },
        {
          key: 'order_id',
          // Buyers keep gold a1 and a3 only; referrers keep every account.
          rows: {
            r1: { [b('account_count')]: 1, [r('account_count')]: 2 },
            r2: { [b('account_count')]: 1, [r('account_count')]: 1 },
            r3: { [b('account_count')]: 1, [r('account_count')]: 1 },
            r4: { [b('account_count')]: 0, [r('account_count')]: 0 },
            r5: { [b('account_count')]: 0, [r('account_count')]: 0 },
            r6: { [b('account_count')]: 0, [r('account_count')]: 2 },
          },
          totals: { [b('account_count')]: 2, [r('account_count')]: 3 },
        }
      );
    });

    it("keeps the orders a metric filter on one alias passes, with the other alias's metric", async () => {
      await read(
        'aliases-having-one-alias',
        aliasesMain,
        {
          columnConfig: ['order_id', b('account_count'), b('credit_sum')],
          filterConfig: [{ column: r('account_count'), operator: 'gte', value: 2 }],
        },
        {
          key: 'order_id',
          // Referred by c2 (2 accounts): r1 and r6.
          rows: {
            r1: { [b('account_count')]: 1, [b('credit_sum')]: 100 },
            r6: { [b('account_count')]: 0, [b('credit_sum')]: null },
          },
          totals: { [b('account_count')]: 1, [b('credit_sum')]: 100 },
        }
      );
    });

    it("groups by one alias's row-level field beside the other alias's metric", async () => {
      await read(
        'aliases-group-by-alias-row-level',
        aliasesMain,
        { columnConfig: [b('segment_label'), r('account_count'), 'amount_total'] },
        {
          key: b('segment_label'),
          rows: {
            GOLD: { [r('account_count')]: 3, amount_total: 70 }, // r1, r3: {a2, a3} ∪ {a1}
            'GOLD, SILVER': { [r('account_count')]: 1, amount_total: 60 }, // r2
            BRONZE: { [r('account_count')]: 0, amount_total: 30 }, // r4, r5
            [N]: { [r('account_count')]: 2, amount_total: 5 }, // r6
          },
          totals: { [r('account_count')]: 3, amount_total: 165 },
        }
      );
    });
    it('filters on the formula that reads both aliases', async () => {
      await read(
        'aliases-filter-own-formula',
        aliasesMain,
        {
          columnConfig: ['order_id', 'referred_credit_ratio', 'amount_total'],
          filterConfig: [{ column: 'referred_credit_ratio', operator: 'gte', value: 1 }],
        },
        {
          key: 'order_id',
          rows: {
            r1: { referred_credit_ratio: 2.5, amount_total: 40 },
            r3: { referred_credit_ratio: 1, amount_total: 30 },
          },
          // Referrers {a2, a3} ∪ {a1} over the buyer a1.
          totals: { referred_credit_ratio: 3.5, amount_total: 70 },
        }
      );
    });

    it('checks a metric filter on one alias at the channel grain with havingGroupBy', async () => {
      await read(
        'aliases-having-group-by',
        aliasesMain,
        {
          columnConfig: ['order_id', b('account_count'), r('account_count')],
          filterConfig: [{ column: b('account_count'), operator: 'lt', value: 3 }],
          havingGroupBy: { column: ['channel'] },
        },
        {
          key: 'order_id',
          // By channel: web 2 passes, shop 3 fails.
          rows: {
            r1: { [b('account_count')]: 1, [r('account_count')]: 2 },
            r3: { [b('account_count')]: 1, [r('account_count')]: 1 },
            r5: { [b('account_count')]: 1, [r('account_count')]: 0 },
          },
          totals: { [b('account_count')]: 2, [r('account_count')]: 3 },
        }
      );
    });

    it("sorts by one alias's metric and limits the rows", async () => {
      await read(
        'aliases-sort-limit',
        aliasesMain,
        {
          columnConfig: ['order_id', b('credit_sum')],
          sortConfig: [
            { column: b('credit_sum'), direction: 'desc' },
            { column: 'order_id', direction: 'asc' },
          ],
          limitConfig: 3,
        },
        {
          key: 'order_id',
          rows: {
            r4: { [b('credit_sum')]: 300 },
            r5: { [b('credit_sum')]: 300 },
            r2: { [b('credit_sum')]: 250 },
          },
          order: ['r4', 'r5', 'r2'],
        }
      );
    });
    it("slices one alias on its row-level field and keeps the other alias's rows", async () => {
      await read(
        'aliases-pre-join-slice-row-level',
        aliasesMain,
        {
          columnConfig: ['order_id', b('credit_k'), r('credit_k'), b('credit_sum')],
          filterConfig: [
            { column: b('credit_k'), operator: 'gte', value: 1, placement: 'pre-join' },
          ],
        },
        {
          key: 'order_id',
          // Buyers lose a3 (0.5); c2 keeps a2. Referrers keep a3.
          rows: {
            r1: { [b('credit_k')]: 1, [r('credit_k')]: 2.5, [b('credit_sum')]: 100 },
            r2: { [b('credit_k')]: 2, [r('credit_k')]: 1, [b('credit_sum')]: 200 },
            r3: { [b('credit_k')]: 1, [r('credit_k')]: 1, [b('credit_sum')]: 100 },
            r4: { [b('credit_k')]: 3, [r('credit_k')]: null, [b('credit_sum')]: 300 },
            r5: { [b('credit_k')]: 3, [r('credit_k')]: null, [b('credit_sum')]: 300 },
            r6: { [b('credit_k')]: null, [r('credit_k')]: 2.5, [b('credit_sum')]: null },
          },
          // a1 + a2 + a4.
          totals: { [b('credit_sum')]: 600 },
        }
      );
    });
  });

  // ── composite key ──

  // S1 x1, x2; S2 x3; S3 x6 (NULL clicks); S4 x8; S5, S6 none. Stray x4, x5, x7 would give 93, not 47.

  describe('composite join key daily_spend → daily_clicks', () => {
    const spendKey = (row: Row): Row => ({
      ...row,
      _key: `${dateOf(row[SPEND_DATE])}|${keyOf(row[CAMPAIGN])}`,
    });
    const spendMetrics = [c('clicks_total'), c('click_rows'), 'ctr', 'cpc'];
    const spendTotals = cellsOf(spendMetrics, [47, 5, 47 / 3600, 360 / 47]);

    it('joins on both key parts per spend row', async () => {
      await read(
        'composite-per-row',
        spendMain,
        { columnConfig: [SPEND_DATE, CAMPAIGN, ...spendMetrics] },
        {
          key: '_key',
          mapRow: spendKey,
          rows: {
            '2026-01-05|k1': cellsOf(spendMetrics, [15, 2, 15 / 1000, 100 / 15]),
            '2026-01-05|k2': cellsOf(spendMetrics, [20, 1, 20 / 500, 50 / 20]),
            '2026-01-20|k1': cellsOf(spendMetrics, [null, 1, null, null]), // x6 NULL clicks
            '2026-02-03|k1': cellsOf(spendMetrics, [12, 1, 12 / 400, 60 / 12]),
            [`2026-02-03|${N}`]: cellsOf(spendMetrics, [null, 0, null, null]),
            '2026-02-10|k2': cellsOf(spendMetrics, [null, 0, null, null]),
          },
          totals: spendTotals,
        }
      );
    });

    it('computes the CTR-style formulas per day', async () => {
      await read(
        'composite-per-day',
        spendMain,
        { columnConfig: [SPEND_DATE, ...spendMetrics] },
        {
          key: SPEND_DATE,
          mapRow: row => ({ ...row, [SPEND_DATE]: dateOf(row[SPEND_DATE]) }),
          rows: {
            // S1 + S2: 35 clicks over 1500 impressions, not 2500 by S1's two click rows.
            '2026-01-05': cellsOf(spendMetrics, [35, 3, 35 / 1500, 150 / 35]),
            '2026-01-20': cellsOf(spendMetrics, [null, 1, null, null]),
            '2026-02-03': cellsOf(spendMetrics, [12, 1, 12 / 700, 100 / 12]), // S4 + S5
            '2026-02-10': cellsOf(spendMetrics, [null, 0, null, null]),
          },
          totals: spendTotals,
        }
      );
    });

    it('computes the CTR-style formulas per campaign', async () => {
      const columns = [...spendMetrics, c('brand_clicks')];
      await read(
        'composite-per-campaign',
        spendMain,
        { columnConfig: [CAMPAIGN, ...columns] },
        {
          key: CAMPAIGN,
          rows: {
            // S1, S3, S4: 15 + 12 over 2200; brand x1 10 + x6 NULL + x8 12.
            k1: cellsOf(columns, [27, 4, 27 / 2200, 240 / 27, 22]),
            k2: cellsOf(columns, [20, 1, 20 / 1100, 80 / 20, 0]), // S2, S6
            [N]: cellsOf(columns, [null, 0, null, null, null]), // S5
          },
          totals: { ...spendTotals, [c('brand_clicks')]: 22 },
        }
      );
    });

    it('buckets the spend date by MONTH beside the joined metric and the formulas', async () => {
      await read(
        'composite-date-bucket-month',
        spendMain,
        {
          columnConfig: [SPEND_DATE, ...spendMetrics],
          dateTruncConfig: [{ column: SPEND_DATE, unit: 'MONTH' }],
        },
        {
          key: SPEND_DATE,
          mapRow: row => ({ ...row, [SPEND_DATE]: dateOf(row[SPEND_DATE]) }),
          rows: {
            '2026-01-01': cellsOf(spendMetrics, [35, 4, 35 / 2300, 230 / 35]), // S1, S2, S3
            '2026-02-01': cellsOf(spendMetrics, [12, 1, 12 / 1300, 130 / 12]), // S4, S5, S6
          },
          totals: spendTotals,
        }
      );
    });

    it('collapses a joined row-level field per spend row, Totals not multiplied', async () => {
      await read(
        'composite-row-level',
        spendMain,
        { columnConfig: [SPEND_DATE, CAMPAIGN, 'cost', c('clicks_x2')] },
        {
          key: '_key',
          mapRow: spendKey,
          rows: {
            '2026-01-05|k1': { cost: 100, [c('clicks_x2')]: 30 },
            '2026-01-05|k2': { cost: 50, [c('clicks_x2')]: 40 },
            '2026-01-20|k1': { cost: 80, [c('clicks_x2')]: null },
            '2026-02-03|k1': { cost: 60, [c('clicks_x2')]: 24 },
            [`2026-02-03|${N}`]: { cost: 40, [c('clicks_x2')]: null },
            '2026-02-10|k2': { cost: 30, [c('clicks_x2')]: null },
          },
          // 460 if S1 were counted once per click row.
          totals: {
            [aggregated('cost', 'SUM')]: 360,
            [aggregated(c('clicks_x2'), 'SUM')]: 94,
          },
        }
      );
    });

    it('slices the clicks before the join and keeps every spend row', async () => {
      await read(
        'composite-pre-join-slice',
        spendMain,
        {
          columnConfig: [SPEND_DATE, c('clicks_total'), 'ctr'],
          filterConfig: [
            { column: c('clicks'), operator: 'gte', value: 10, placement: 'pre-join' },
          ],
        },
        {
          key: SPEND_DATE,
          mapRow: row => ({ ...row, [SPEND_DATE]: dateOf(row[SPEND_DATE]) }),
          // Keeps x1 10, x3 20, x8 12 (and the unlinked x7).
          rows: {
            '2026-01-05': { [c('clicks_total')]: 30, ctr: 30 / 1500 },
            '2026-01-20': { [c('clicks_total')]: null, ctr: null },
            '2026-02-03': { [c('clicks_total')]: 12, ctr: 12 / 700 },
            '2026-02-10': { [c('clicks_total')]: null, ctr: null },
          },
          totals: { [c('clicks_total')]: 42, ctr: 42 / 3600 },
        }
      );
    });

    it("filters on A's CTR-style formula per campaign", async () => {
      await read(
        'composite-filter-own-formula',
        spendMain,
        {
          columnConfig: [CAMPAIGN, c('clicks_total'), 'ctr'],
          filterConfig: [{ column: 'ctr', operator: 'gt', value: 0.015 }],
        },
        {
          key: CAMPAIGN,
          // k1 27 / 2200 = 0.0123 fails, k2 20 / 1100 = 0.0182 passes.
          rows: { k2: { [c('clicks_total')]: 20, ctr: 20 / 1100 } },
          totals: { [c('clicks_total')]: 20, ctr: 20 / 1100 },
        }
      );
    });
    it.each([
      ['MAX' as const, [20, 40, null, 24, null, null]],
      // S3's x6 has NULL clicks: 0. No joined row: NULL.
      ['COUNT' as const, [2, 1, 0, 1, null, null]],
    ])('collapses the joined row-level field under %s in Join Settings', async (fn, values) => {
      await setJoinAggregate(h, spendMain, C, 'clicks_x2', fn);
      const keys = [
        '2026-01-05|k1',
        '2026-01-05|k2',
        '2026-01-20|k1',
        '2026-02-03|k1',
        `2026-02-03|${N}`,
        '2026-02-10|k2',
      ];
      await read(
        `composite-row-level-${fn.toLowerCase()}`,
        spendMain,
        { columnConfig: [SPEND_DATE, CAMPAIGN, c('clicks_x2')] },
        {
          key: '_key',
          mapRow: spendKey,
          rows: Object.fromEntries(keys.map((key, i) => [key, { [c('clicks_x2')]: values[i] }])),
        }
      );
      await setJoinAggregate(h, spendMain, C, 'clicks_x2', undefined);
    });

    it("counts A's matched spend rows and the distinct clicks on the composite key", async () => {
      const columns = ['matched_rows', 'distinct_clicks'];
      await read(
        'composite-own-counts',
        spendMain,
        { columnConfig: [CAMPAIGN, ...columns] },
        {
          key: CAMPAIGN,
          rows: {
            k1: cellsOf(columns, [3, 4]), // S1, S3, S4; x1, x2, x6, x8
            k2: cellsOf(columns, [1, 1]), // S2; x3
            [N]: cellsOf(columns, [0, 0]),
          },
          totals: cellsOf(columns, [4, 5]),
        }
      );
    });

    it('keeps the days a metric filter on the joined metric passes', async () => {
      await read(
        'composite-having-per-day',
        spendMain,
        {
          columnConfig: [SPEND_DATE, c('clicks_total'), 'ctr'],
          filterConfig: [{ column: c('clicks_total'), operator: 'gte', value: 15 }],
        },
        {
          key: SPEND_DATE,
          mapRow: row => ({ ...row, [SPEND_DATE]: dateOf(row[SPEND_DATE]) }),
          // 01-05 35 passes, 02-03 12 fails.
          rows: { '2026-01-05': { [c('clicks_total')]: 35, ctr: 35 / 1500 } },
          totals: { [c('clicks_total')]: 35, ctr: 35 / 1500 },
        }
      );
    });

    it("checks A's CTR-style formula at the campaign grain with havingGroupBy", async () => {
      await read(
        'composite-having-group-by',
        spendMain,
        {
          columnConfig: [SPEND_DATE, CAMPAIGN, c('clicks_total')],
          filterConfig: [{ column: 'ctr', operator: 'gt', value: 0.015 }],
          havingGroupBy: { column: [CAMPAIGN] },
        },
        {
          key: '_key',
          mapRow: spendKey,
          // By campaign only k2 passes: S2 and S6.
          rows: {
            '2026-01-05|k2': { [c('clicks_total')]: 20 },
            '2026-02-10|k2': { [c('clicks_total')]: null },
          },
          totals: { [c('clicks_total')]: 20 },
        }
      );
    });
  });
});
