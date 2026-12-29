import { Test, TestingModule } from '@nestjs/testing';
import { DataStorageType } from '../../enums/data-storage-type.enum';
import {
  createBuildContext,
  makeChain,
  makeRelationship,
} from '../../interfaces/__fixtures__/blended-query-builder-fixtures';
import { RedshiftBlendedQueryBuilder } from './redshift-blended-query-builder';
import { RedshiftClauseRenderer } from './redshift-clause-renderer';
import { BlendedQueryContext } from '../../interfaces/blended-query-builder.interface';
import { buildBlendedFieldIndex } from '../../../services/blended-field-index';
import type { AggregationRule } from '../../../dto/schemas/aggregation-config.schema';

const buildContext = createBuildContext('"myschema"."customers"');

describe('RedshiftBlendedQueryBuilder', () => {
  let builder: RedshiftBlendedQueryBuilder;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [RedshiftBlendedQueryBuilder, RedshiftClauseRenderer],
    }).compile();

    builder = module.get(RedshiftBlendedQueryBuilder);
  });

  it('should have type AWS_REDSHIFT', () => {
    expect(builder.type).toBe(DataStorageType.AWS_REDSHIFT);
  });

  it("uses LISTAGG(CAST(field AS VARCHAR), ', ') for STRING_AGG aggregation", () => {
    const chain = makeChain({
      relationship: makeRelationship(),
      targetTableReference: '"myschema"."orders"',
      parentAlias: 'main',
      blendedFields: [
        {
          targetFieldName: 'order_name',
          outputAlias: 'order_names',
          isHidden: false,
          aggregateFunction: 'STRING_AGG',
        },
      ],
    });

    const { sql } = builder.buildBlendedQuery(buildContext([chain], ['order_names']));

    expect(sql).toContain(
      "CASE WHEN COUNT(order_name) = 0 THEN NULL ELSE LISTAGG(CAST(order_name AS VARCHAR), ', ') WITHIN GROUP (ORDER BY order_name) END AS order_names"
    );
    expect(sql).not.toContain('STRING_AGG');
    expect(sql).not.toContain('ARRAY_JOIN');
    expect(sql).not.toContain('COLLECT_LIST');
  });

  it('uses COUNT(DISTINCT field) for COUNT_DISTINCT aggregation', () => {
    const chain = makeChain({
      relationship: makeRelationship(),
      targetTableReference: '"myschema"."orders"',
      parentAlias: 'main',
      blendedFields: [
        {
          targetFieldName: 'customer_id',
          outputAlias: 'unique_customers',
          isHidden: false,
          aggregateFunction: 'COUNT_DISTINCT',
        },
      ],
    });

    const { sql } = builder.buildBlendedQuery(buildContext([chain], ['unique_customers']));

    expect(sql).toContain('COUNT(DISTINCT customer_id) AS unique_customers');
  });

  it('uses " (double-quote) quoting for identifiers', () => {
    const chain = makeChain({
      relationship: makeRelationship({
        targetAlias: "Product's",
        joinConditions: [{ sourceFieldName: 'product_id', targetFieldName: 'product_id' }],
      }),
      targetTableReference: '"myschema"."products"',
      parentAlias: 'main',
      blendedFields: [
        {
          targetFieldName: 'name',
          outputAlias: 'product_names',
          isHidden: false,
          aggregateFunction: 'STRING_AGG',
        },
      ],
    });

    const { sql } = builder.buildBlendedQuery(buildContext([chain], ['product_names']));

    expect(sql).toContain('"Product\'s_raw" AS (');
    expect(sql).toContain('"Product\'s" AS (');
    // Double-quotes, not backticks
    expect(sql).not.toMatch(/`Product's`/);
  });

  it('uses COUNT function correctly', () => {
    const chain = makeChain({
      relationship: makeRelationship(),
      targetTableReference: '"myschema"."orders"',
      parentAlias: 'main',
      blendedFields: [
        {
          targetFieldName: 'order_id',
          outputAlias: 'order_count',
          isHidden: false,
          aggregateFunction: 'COUNT',
        },
      ],
    });

    const { sql } = builder.buildBlendedQuery(buildContext([chain], ['order_count']));

    expect(sql).toContain('COUNT(order_id) AS order_count');
  });
});

// C2.1: Redshift's window ORDER BY explicitly rejects constants ("Neither constants nor
// constant expressions can be used as substitutes for column names" — AWS Redshift docs),
// so the base class's default `ROW_NUMBER() OVER (ORDER BY 1)` fails to compile here.
// RedshiftBlendedQueryBuilder overrides buildRowSurrogate() to omit ORDER BY entirely
// (optional for ROW_NUMBER on Redshift) — this asserts that override actually reaches SQL.
describe('RedshiftBlendedQueryBuilder — row surrogate (__owox_rid) for value-sleeve owners', () => {
  let builder: RedshiftBlendedQueryBuilder;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [RedshiftBlendedQueryBuilder, RedshiftClauseRenderer],
    }).compile();
    builder = module.get(RedshiftBlendedQueryBuilder);
  });

  it('partitions the ORDER-BY-less row surrogate by the chain own join key', () => {
    const chain = makeChain({
      relationship: makeRelationship({
        targetAlias: 'orders',
        joinConditions: [{ sourceFieldName: 'customer_id', targetFieldName: 'customer_id' }],
      }),
      targetTableReference: '"myschema"."orders"',
      parentAlias: 'main',
      blendedFields: [
        {
          targetFieldName: 'amount',
          outputAlias: 'orders__amount',
          isHidden: false,
          aggregateFunction: 'ANY_VALUE',
        },
      ],
    });
    const fieldIndex = buildBlendedFieldIndex({
      blendedFields: [
        {
          name: 'orders__amount',
          aliasPath: 'orders',
          originalFieldName: 'amount',
          type: 'FLOAT8',
        },
      ],
      availableSources: [{ aliasPath: 'orders', isIncluded: true }],
    } as never);

    const ctx: BlendedQueryContext = {
      ...buildContext([chain], ['orders__amount']),
      fieldIndex,
      aggregations: [{ column: 'orders__amount', function: 'SUM' } as AggregationRule],
    };

    const { sql } = builder.buildBlendedQuery(ctx);

    expect(sql).toContain('ROW_NUMBER() OVER (PARTITION BY customer_id) AS __owox_rid');
    // The base class's default (invalid on Redshift) must not leak through.
    expect(sql).not.toContain('ORDER BY 1');
  });

  it('spells a joined percentile as an ordered-set aggregate inside the value sleeve', () => {
    const chain = makeChain({
      relationship: makeRelationship({
        targetAlias: 'orders',
        joinConditions: [{ sourceFieldName: 'customer_id', targetFieldName: 'customer_id' }],
      }),
      targetTableReference: '"myschema"."orders"',
      parentAlias: 'main',
      blendedFields: [
        {
          targetFieldName: 'amount',
          outputAlias: 'orders__amount',
          isHidden: false,
          aggregateFunction: 'ANY_VALUE',
        },
      ],
    });
    const fieldIndex = buildBlendedFieldIndex({
      blendedFields: [
        {
          name: 'orders__amount',
          aliasPath: 'orders',
          originalFieldName: 'amount',
          type: 'FLOAT8',
        },
      ],
      availableSources: [{ aliasPath: 'orders', isIncluded: true }],
    } as never);

    const { sql } = builder.buildBlendedQuery({
      ...buildContext([chain], ['orders__amount']),
      fieldIndex,
      aggregations: [{ column: 'orders__amount', function: 'P75' } as AggregationRule],
    });
    const s = sql.replace(/\s+/g, ' ');

    expect(s).toContain(
      'PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY _val) AS "orders__amount | P75"'
    );
    expect(s).toContain('orders_raw.amount AS _val');
  });
});

// Redshift: "within group ORDER BY clauses for aggregate functions must be the same".
describe('RedshiftBlendedQueryBuilder — one WITHIN GROUP order per SELECT', () => {
  let builder: RedshiftBlendedQueryBuilder;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [RedshiftBlendedQueryBuilder, RedshiftClauseRenderer],
    }).compile();
    builder = module.get(RedshiftBlendedQueryBuilder);
  });

  const listagg = (arg: string): string =>
    `CASE WHEN COUNT(${arg}) = 0 THEN NULL ELSE LISTAGG(CAST(${arg} AS VARCHAR), ', ') WITHIN GROUP (ORDER BY ${arg}) END`;

  // A SELECT's list comes before any subquery in its FROM, so each scope holds one SELECT's calls.
  function withinGroupOrdersPerSelect(sql: string): string[][] {
    return sql
      .split(/\bSELECT\b/)
      .map(scope => [
        ...new Set([...scope.matchAll(/WITHIN GROUP \(ORDER BY ([^)]*)\)/g)].map(m => m[1])),
      ]);
  }

  const ordersChain = makeChain({
    relationship: makeRelationship({
      targetAlias: 'orders',
      joinConditions: [{ sourceFieldName: 'customer_id', targetFieldName: 'customer_id' }],
    }),
    targetTableReference: '"myschema"."orders"',
    parentAlias: 'main',
    blendedFields: [
      {
        targetFieldName: 'order_name',
        outputAlias: 'orders__order_name',
        isHidden: false,
        aggregateFunction: 'STRING_AGG',
      },
      {
        targetFieldName: 'status',
        outputAlias: 'orders__status',
        isHidden: false,
        aggregateFunction: 'STRING_AGG',
      },
      {
        targetFieldName: 'amount',
        outputAlias: 'orders__amount',
        isHidden: false,
        aggregateFunction: 'MAX',
      },
    ],
  });
  const itemsChain = makeChain({
    relationship: makeRelationship({
      id: 'rel-items',
      targetAlias: 'items',
      joinConditions: [{ sourceFieldName: 'order_id', targetFieldName: 'order_id' }],
    }),
    targetTableReference: '"myschema"."items"',
    parentAlias: 'orders',
    blendedFields: [
      {
        targetFieldName: 'sku',
        outputAlias: 'orders_items__sku',
        isHidden: false,
        aggregateFunction: 'STRING_AGG',
      },
    ],
  });

  it('rolls up each text field of one dedup CTE in its own SELECT, ordered by its own values', () => {
    const { sql } = builder.buildBlendedQuery(
      buildContext([ordersChain], ['orders__order_name', 'orders__status', 'orders__amount'])
    );

    expect(sql).toContain(
      '  orders AS (\n' +
        '    SELECT g.*, t0.orders__order_name, t1.orders__status\n' +
        '    FROM (SELECT customer_id, MAX(amount) AS orders__amount FROM orders_raw GROUP BY customer_id) g\n' +
        `    LEFT JOIN (SELECT customer_id, ${listagg('order_name')} AS orders__order_name FROM orders_raw GROUP BY customer_id) t0\n` +
        '      ON g.customer_id = t0.customer_id\n' +
        `    LEFT JOIN (SELECT customer_id, ${listagg('status')} AS orders__status FROM orders_raw GROUP BY customer_id) t1\n` +
        '      ON g.customer_id = t1.customer_id\n' +
        '  )'
    );
  });

  it('rolls up a deeper text field passed through in its own SELECT too', () => {
    const { sql } = builder.buildBlendedQuery(
      buildContext(
        [ordersChain, itemsChain],
        ['orders__order_name', 'orders__status', 'orders_items__sku']
      )
    );

    expect(sql).toContain(
      `    LEFT JOIN (SELECT customer_id, ${listagg('orders_items__sku')} AS orders_items__sku FROM orders_joined GROUP BY customer_id) t2\n` +
        '      ON g.customer_id = t2.customer_id\n'
    );
    // The deeper CTE holds one LISTAGG, so it keeps its one SELECT.
    expect(sql).toContain(
      '  orders_items AS (\n' +
        '    SELECT\n' +
        '      order_id,\n' +
        `      ${listagg('sku')} AS orders_items__sku\n` +
        '    FROM orders_items_raw\n'
    );
  });

  it('keeps one order in every SELECT of a report that also aggregates text and percentiles', () => {
    const fieldIndex = buildBlendedFieldIndex({
      blendedFields: [
        {
          name: 'orders__order_name',
          aliasPath: 'orders',
          originalFieldName: 'order_name',
          type: 'VARCHAR',
        },
        {
          name: 'orders__status',
          aliasPath: 'orders',
          originalFieldName: 'status',
          type: 'VARCHAR',
        },
        {
          name: 'orders__amount',
          aliasPath: 'orders',
          originalFieldName: 'amount',
          type: 'FLOAT8',
        },
        {
          name: 'orders_items__sku',
          aliasPath: 'orders.items',
          originalFieldName: 'sku',
          type: 'VARCHAR',
        },
      ],
      availableSources: [
        { aliasPath: 'orders', isIncluded: true },
        { aliasPath: 'orders.items', isIncluded: true },
      ],
    } as never);

    const { sql } = builder.buildBlendedQuery({
      ...buildContext(
        [ordersChain, itemsChain],
        [
          'region',
          'orders__order_name',
          'orders__status',
          'orders_items__sku',
          'orders__amount',
          'campaign',
        ]
      ),
      fieldIndex,
      aggregations: [
        { column: 'orders__status', function: 'STRING_AGG' },
        { column: 'orders__amount', function: 'P50' },
        { column: 'campaign', function: 'STRING_AGG' },
      ] as AggregationRule[],
    });

    const orders = withinGroupOrdersPerSelect(sql);
    // Not vacuous: the dedup CTE, two value sleeves and the deeper CTE each order something.
    expect(orders.filter(o => o.length > 0).length).toBeGreaterThanOrEqual(4);
    for (const selectOrders of orders) {
      expect(selectOrders.length).toBeLessThanOrEqual(1);
    }
    // The report-level roll-up of a main column has no WITHIN GROUP at all.
    expect(sql).toContain(
      `LISTAGG(CAST(main.campaign AS VARCHAR), ', ') AS "campaign | STRINGAGG"`
    );
  });
});

describe('RedshiftBlendedQueryBuilder — output controls', () => {
  let builder: RedshiftBlendedQueryBuilder;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [RedshiftBlendedQueryBuilder, RedshiftClauseRenderer],
    }).compile();
    builder = module.get(RedshiftBlendedQueryBuilder);
  });

  function ctx(over: Partial<BlendedQueryContext>): BlendedQueryContext {
    return {
      mainTableReference: '"myschema"."customers"',
      mainDataMartTitle: 'M',
      mainDataMartUrl: 'http://x',
      chains: [],
      columns: ['a'],
      ...over,
    };
  }

  it('applies a post-join filter as an inlined literal predicate with no params (implicit placement defaults to post-join)', () => {
    const { sql, params } = builder.buildBlendedQuery(
      ctx({ filters: [{ column: 'a', operator: 'eq', value: 1 }] })
    );
    expect(sql).toContain('WHERE main.a = 1');
    expect(params).toEqual([]);
  });

  it('inlines a pre-join slice filter as a literal inside the subsidiary raw CTE with no params', () => {
    const chain = makeChain({
      relationship: makeRelationship({
        targetAlias: 'users',
        joinConditions: [{ sourceFieldName: 'user_id', targetFieldName: 'user_id' }],
      }),
      targetTableReference: '"myschema"."users"',
      parentAlias: 'main',
      blendedFields: [
        { targetFieldName: 'role', outputAlias: 'role', isHidden: true, aggregateFunction: 'MAX' },
      ],
    });
    const fieldIndex = buildBlendedFieldIndex({
      blendedFields: [
        { name: 'users__role', aliasPath: 'users', originalFieldName: 'role', type: 'STRING' },
      ],
      availableSources: [{ aliasPath: 'users', isIncluded: true }],
    } as never);
    const { sql, params } = builder.buildBlendedQuery(
      ctx({
        chains: [chain],
        columns: ['a'],
        filters: [
          {
            column: 'users__role',
            operator: 'eq',
            value: 'admin',
            placement: 'pre-join',
          },
        ],
        fieldIndex,
      })
    );
    // The inlined literal predicate must appear inside the subsidiary raw CTE.
    // Verify structural ordering: "users_raw AS (" comes before "role = 'admin'",
    // which itself comes before the outer SELECT (proving it's in the raw CTE, not outer WHERE).
    const rawCteStart = sql.indexOf('users_raw AS (');
    const predicatePos = sql.indexOf("role = 'admin'");
    const outerSelectPos = sql.lastIndexOf('\nSELECT\n');
    expect(rawCteStart).toBeGreaterThanOrEqual(0);
    expect(predicatePos).toBeGreaterThan(rawCteStart);
    expect(predicatePos).toBeLessThan(outerSelectPos);
    // The outer WHERE must not reference the pre-join column
    expect(sql).not.toContain('WHERE main.role');
    // Redshift uses inlined literals — no bound params
    expect(params).toEqual([]);
  });

  it('renders ORDER BY and LIMIT', () => {
    const { sql } = builder.buildBlendedQuery(
      ctx({ sort: [{ column: 'a', direction: 'desc' }], limit: 10 })
    );
    expect(sql).toContain('ORDER BY\n  main.a DESC');
    expect(sql).toContain('LIMIT 10');
  });

  it('multiple post-join filters combine with AND (inlined, no params)', () => {
    const { sql, params } = builder.buildBlendedQuery(
      ctx({
        columns: ['a'],
        filters: [
          { column: 'a', operator: 'eq', value: 'x', placement: 'post-join' },
          { column: 'a', operator: 'neq', value: 'y', placement: 'post-join' },
        ],
      })
    );
    expect(sql).toContain("WHERE main.a = 'x'\n  AND (main.a IS NULL OR main.a <> 'y')");
    expect(params).toEqual([]);
  });
});
