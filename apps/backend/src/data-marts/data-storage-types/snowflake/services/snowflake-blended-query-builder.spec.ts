import { Test, TestingModule } from '@nestjs/testing';
import { DataStorageType } from '../../enums/data-storage-type.enum';
import {
  createBuildContext,
  makeChain,
  makeRelationship,
} from '../../interfaces/__fixtures__/blended-query-builder-fixtures';
import { SnowflakeBlendedQueryBuilder } from './snowflake-blended-query-builder';
import { parseSnowflakeFieldType, SnowflakeFieldType } from '../enums/snowflake-field-type.enum';
import { SnowflakeClauseRenderer } from './snowflake-clause-renderer';
import { BlendedQueryContext } from '../../interfaces/blended-query-builder.interface';
import { buildBlendedFieldIndex } from '../../../services/blended-field-index';
import type { AggregationRule } from '../../../dto/schemas/aggregation-config.schema';

const buildContext = createBuildContext('mydb."myschema"."customers"');

describe('SnowflakeBlendedQueryBuilder', () => {
  it.each(['ARRAY', 'OBJECT', 'VARIANT'])(
    'keeps native %s opaque in existing report schemas',
    type => {
      expect(parseSnowflakeFieldType(type)).toBe(SnowflakeFieldType.VARIANT);
    }
  );

  // Dialect contract for an explicitly supplied array descriptor. Current Snowflake
  // schemas remain VARIANT, so these fixtures do not claim native ARRAY classification.
  describe('JSON transport for a supplied array descriptor', () => {
    const arrayField = {
      targetFieldName: 'payload',
      targetFieldType: 'ARRAY',
      outputAlias: 'payloads',
      isHidden: false,
      aggregateFunction: 'STRING_AGG' as const,
    };

    it('serializes each native row, retaining SQL null as [null] and empty arrays as [[]]', () => {
      const chain = makeChain({
        relationship: makeRelationship(),
        targetTableReference: 'source_table',
        parentAlias: 'main',
        blendedFields: [arrayField],
      });
      const { sql } = builder.buildBlendedQuery(buildContext([chain], ['payloads']));

      expect(sql).toContain('COALESCE(TO_JSON("payload"), \'null\')');
      expect(sql).toContain("CONCAT('[', ");
      expect(sql).toContain(", ']')");
      expect(sql).not.toMatch(/UNNEST|FLATTEN/);
      expect(sql).toContain('LEFT JOIN "orders" ON');
      expect(sql).not.toContain('COALESCE("orders"."payloads"');
    });

    it('wraps JSON fragments through two ancestors and preserves absent-child SQL NULL', () => {
      const parent = makeChain({
        relationship: makeRelationship(),
        targetTableReference: 'parent_table',
        parentAlias: 'main',
        blendedFields: [],
      });
      const middle = makeChain({
        relationship: makeRelationship({ targetAlias: 'items' }),
        targetTableReference: 'middle_table',
        parentAlias: 'orders',
        blendedFields: [],
      });
      const leaf = makeChain({
        relationship: makeRelationship({ targetAlias: 'details' }),
        targetTableReference: 'leaf_table',
        parentAlias: 'orders_items',
        blendedFields: [arrayField],
      });
      const { sql } = builder.buildBlendedQuery(buildContext([parent, middle, leaf], ['payloads']));

      expect(sql).toContain('TO_JSON("payload")');
      expect(sql.match(/CASE WHEN COUNT\("payloads"\) = 0 THEN NULL/g)).toHaveLength(2);
      expect(sql).not.toContain('TO_JSON("payloads")');
      expect(sql).not.toContain(`COALESCE("payloads", 'null')`);
    });
  });

  let builder: SnowflakeBlendedQueryBuilder;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [SnowflakeBlendedQueryBuilder, SnowflakeClauseRenderer],
    }).compile();

    builder = module.get(SnowflakeBlendedQueryBuilder);
  });

  it('should have type SNOWFLAKE', () => {
    expect(builder.type).toBe(DataStorageType.SNOWFLAKE);
  });

  it("uses LISTAGG(CAST(field AS VARCHAR), ', ') for STRING_AGG aggregation", () => {
    const chain = makeChain({
      relationship: makeRelationship(),
      targetTableReference: 'mydb."myschema"."orders"',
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
      'CASE WHEN COUNT("order_name") = 0 THEN NULL ELSE LISTAGG(CAST("order_name" AS VARCHAR), \', \') WITHIN GROUP (ORDER BY "order_name") END AS "order_names"'
    );
    expect(sql).not.toContain('STRING_AGG');
    expect(sql).not.toContain('ARRAY_JOIN');
    expect(sql).not.toContain('COLLECT_LIST');
  });

  it('uses COUNT(DISTINCT field) for COUNT_DISTINCT aggregation', () => {
    const chain = makeChain({
      relationship: makeRelationship(),
      targetTableReference: 'mydb."myschema"."orders"',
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

    expect(sql).toContain('COUNT(DISTINCT "customer_id") AS "unique_customers"');
  });

  it('uses " (double-quote) quoting for identifiers', () => {
    const chain = makeChain({
      relationship: makeRelationship({
        targetAlias: "Product's",
        joinConditions: [{ sourceFieldName: 'product_id', targetFieldName: 'product_id' }],
      }),
      targetTableReference: 'mydb."myschema"."products"',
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

  it('always quotes simple lowercase identifiers (Snowflake folds unquoted to UPPERCASE)', () => {
    // The base builder returns simple names bare — safe for lowercase-folding engines but
    // NOT Snowflake: a bare `campaign_id` resolves to CAMPAIGN_ID and misses the lowercase
    // column the OWOX connector creates (as quoted) → "invalid identifier".
    const chain = makeChain({
      relationship: makeRelationship(),
      targetTableReference: 'mydb."myschema"."orders"',
      parentAlias: 'main',
      blendedFields: [
        {
          targetFieldName: 'campaign_id',
          outputAlias: 'campaign_ids',
          isHidden: false,
          aggregateFunction: 'STRING_AGG',
        },
      ],
    });

    const { sql } = builder.buildBlendedQuery(buildContext([chain], ['campaign_ids']));

    expect(sql).toContain('LISTAGG(CAST("campaign_id" AS VARCHAR)');
    expect(sql).toContain('AS "campaign_ids"');
    expect(sql).not.toContain('CAST(campaign_id AS'); // never bare
  });

  it('uses COUNT function correctly', () => {
    const chain = makeChain({
      relationship: makeRelationship(),
      targetTableReference: 'mydb."myschema"."orders"',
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

    expect(sql).toContain('COUNT("order_id") AS "order_count"');
  });
});

// C2.1: Snowflake's own docs say a window ORDER BY integer literal is interpreted as a
// constant, not an ordinal reference into the outer SELECT list ("OVER (PARTITION BY 1
// ORDER BY 2)... `2` is interpreted as the constant `2`") — so the base class's default
// surrogate compiles as-is here — no override needed.
describe('SnowflakeBlendedQueryBuilder — row surrogate (__owox_rid) for value-sleeve owners', () => {
  let builder: SnowflakeBlendedQueryBuilder;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [SnowflakeBlendedQueryBuilder, SnowflakeClauseRenderer],
    }).compile();
    builder = module.get(SnowflakeBlendedQueryBuilder);
  });

  it('partitions the row surrogate by the chain own join key when the chain owns a joined SUM metric', () => {
    const chain = makeChain({
      relationship: makeRelationship({
        targetAlias: 'orders',
        joinConditions: [{ sourceFieldName: 'customer_id', targetFieldName: 'customer_id' }],
      }),
      targetTableReference: 'mydb."myschema"."orders"',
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
        { name: 'orders__amount', aliasPath: 'orders', originalFieldName: 'amount', type: 'FLOAT' },
      ],
      availableSources: [{ aliasPath: 'orders', isIncluded: true }],
    } as never);

    const ctx: BlendedQueryContext = {
      ...buildContext([chain], ['orders__amount']),
      fieldIndex,
      aggregations: [{ column: 'orders__amount', function: 'SUM' } as AggregationRule],
    };

    const { sql } = builder.buildBlendedQuery(ctx);

    // Snowflake's quoteIdentifier override always quotes — including the reserved surrogate alias.
    expect(sql).toContain(
      'ROW_NUMBER() OVER (PARTITION BY "customer_id" ORDER BY 1) AS "__owox_rid"'
    );

    // (tester): the sleeve BODY was only ever asserted on the always-quoting
    // dialects through the abstract spec's test double. Pin the real Snowflake rendering.
    const s = sql.replace(/\s+/g, ' ');
    expect(s).toContain('"sleeve_orders__amount" AS (');
    expect(s).toContain('SUM("_val") AS "orders__amount | SUM"');
    expect(s).toContain('"orders_raw"."__owox_rid" AS "_oid"');
    expect(s).toContain('"orders_raw"."amount" AS "_val"');
    expect(s).toContain('ANY_VALUE("sleeve_orders__amount"."orders__amount | SUM")');
  });

  it('spells a joined percentile as an ordered-set aggregate inside the value sleeve', () => {
    const chain = makeChain({
      relationship: makeRelationship({
        targetAlias: 'orders',
        joinConditions: [{ sourceFieldName: 'customer_id', targetFieldName: 'customer_id' }],
      }),
      targetTableReference: 'mydb."myschema"."orders"',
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
        { name: 'orders__amount', aliasPath: 'orders', originalFieldName: 'amount', type: 'FLOAT' },
      ],
      availableSources: [{ aliasPath: 'orders', isIncluded: true }],
    } as never);

    const { sql } = builder.buildBlendedQuery({
      ...buildContext([chain], ['orders__amount']),
      fieldIndex,
      aggregations: [{ column: 'orders__amount', function: 'P95' } as AggregationRule],
    });
    const s = sql.replace(/\s+/g, ' ');

    expect(s).toContain(
      'PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY "_val") AS "orders__amount | P95"'
    );
    expect(s).toContain('"orders_raw"."amount" AS "_val"');
    expect(s).toContain('ANY_VALUE("sleeve_orders__amount"."orders__amount | P95")');
  });
});

describe('SnowflakeBlendedQueryBuilder — output controls', () => {
  let builder: SnowflakeBlendedQueryBuilder;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [SnowflakeBlendedQueryBuilder, SnowflakeClauseRenderer],
    }).compile();
    builder = module.get(SnowflakeBlendedQueryBuilder);
  });

  function ctx(over: Partial<BlendedQueryContext>): BlendedQueryContext {
    return {
      mainTableReference: 'mydb."myschema"."customers"',
      mainDataMartTitle: 'M',
      mainDataMartUrl: 'http://x',
      chains: [],
      columns: ['a'],
      ...over,
    };
  }

  it('applies a post-join filter as an inlined literal predicate with no bound params', () => {
    const { sql, params } = builder.buildBlendedQuery(
      ctx({ filters: [{ column: 'a', operator: 'eq', value: 1 }] })
    );
    expect(sql).toContain('WHERE "main"."a" = 1');
    expect(params).toEqual([]);
  });

  it('quotes the main CTE alias consistently in its definition AND references', () => {
    // Snowflake folds a bare `main` to MAIN, which cannot resolve the lowercase-quoted
    // "main" CTE. The definition (always quoted) and every reference (FROM / qualifier)
    // must use the same "main" form, or blended OC reports fail at runtime.
    const { sql } = builder.buildBlendedQuery(
      ctx({ filters: [{ column: 'a', operator: 'eq', value: 1 }] })
    );
    expect(sql).toContain('"main" AS (');
    expect(sql).toContain('FROM "main"');
    expect(sql).not.toContain('FROM main');
  });

  it('uses CONTAINS for string contains operator (no ? / @p placeholders)', () => {
    const { sql, params } = builder.buildBlendedQuery(
      ctx({ filters: [{ column: 'status', operator: 'contains', value: 'active' }] })
    );
    expect(sql).toContain('CONTAINS("main"."status", \'active\')');
    expect(sql).not.toMatch(/[?]|@p\d/);
    expect(params).toEqual([]);
  });

  it('renders ORDER BY and LIMIT', () => {
    const { sql } = builder.buildBlendedQuery(
      ctx({ sort: [{ column: 'a', direction: 'desc' }], limit: 10 })
    );
    expect(sql).toContain('ORDER BY\n  "main"."a" DESC');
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
    expect(sql).toContain(
      'WHERE "main"."a" = \'x\'\n  AND ("main"."a" IS NULL OR "main"."a" <> \'y\')'
    );
    expect(params).toEqual([]);
  });

  it('inlines a pre-join slice filter as a literal inside the subsidiary raw CTE with no params', () => {
    const chain = makeChain({
      relationship: makeRelationship({
        targetAlias: 'users',
        joinConditions: [{ sourceFieldName: 'user_id', targetFieldName: 'user_id' }],
      }),
      targetTableReference: 'mydb."myschema"."users"',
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
    const rawCteStart = sql.indexOf('"users_raw" AS (');
    const predicatePos = sql.indexOf('"role" = \'admin\'');
    const outerSelectPos = sql.lastIndexOf('\nSELECT\n');
    expect(rawCteStart).toBeGreaterThanOrEqual(0);
    expect(predicatePos).toBeGreaterThan(rawCteStart);
    expect(predicatePos).toBeLessThan(outerSelectPos);
    // The outer WHERE must not reference the pre-join column
    expect(sql).not.toContain('"main"."role"');
    // Snowflake uses inlined literals — no bound params
    expect(params).toEqual([]);
  });
});
