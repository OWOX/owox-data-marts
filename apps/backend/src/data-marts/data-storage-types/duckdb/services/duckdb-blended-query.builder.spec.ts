import type { DuckDBConnection, DuckDBInstance } from '@duckdb/node-api';
import { Test, TestingModule } from '@nestjs/testing';
import type { RoutedFilterRule } from '../../../dto/domain/filter-clause';
import { DataStorageType } from '../../enums/data-storage-type.enum';
import type {
  BlendedQueryContext,
  ResolvedRelationshipChain,
} from '../../interfaces/blended-query-builder.interface';
import type { CalculatedFieldPlan } from '../../utils/sql-clause-renderer';
import {
  createBuildContext,
  makeChain,
  makeRelationship,
  routedRules,
} from '../../interfaces/__fixtures__/blended-query-builder-fixtures';
import { buildBlendedFieldIndex } from '../../../services/blended-field-index';
import { buildFormulaOwnerPlan } from '../../../calculated-fields/formula-owner-plan';
import { isCalculatedField } from '../../../calculated-fields/calculated-field.utils';
import {
  expandJoinedCalculatedField,
  type JoinedFormulaTree,
} from '../../../calculated-fields/joined-formula-expansion';
import type { DataMartSchemaField } from '../../data-mart-schema.type';
import { DataMartSchemaFieldStatus } from '../../enums/data-mart-schema-field-status.enum';
import { createFormulaFunctionDialectRegistry } from '../../../calculated-fields/formula-function-dialect';
import { DuckDbBlendedQueryBuilder } from './duckdb-blended-query.builder';
import { DuckDbClauseRenderer } from './duckdb-clause-renderer';
import {
  createProductionDuckDbInstance,
  readSerializedRows,
} from '../__fixtures__/production-duckdb-instance';

const buildContext = createBuildContext('"mydb"."customers"');

/**
 * Contacts (A) join Users (B, alias `user`) on contact_id. Users join Orgs (C, alias `org`) on
 * user_id. c1 has an activated admin u1 and a not activated u2. c2 has no User. c3 has an
 * activated u3. Only u1 has Orgs (o1, o2). c1 and c2 are in EU, c3 is in US.
 */
const CONTACTS_TABLE = '"main"."contacts"';

async function seedContactsUsersOrgs(connection: DuckDBConnection): Promise<void> {
  await connection.run(
    `CREATE TABLE main.contacts (contact_id VARCHAR, region VARCHAR);` +
      `INSERT INTO main.contacts VALUES ('c1', 'EU'), ('c2', 'EU'), ('c3', 'US');` +
      `CREATE TABLE main.users (user_id VARCHAR, contact_id VARCHAR, activated_at TIMESTAMP, is_admin BOOLEAN);` +
      `INSERT INTO main.users VALUES ('u1', 'c1', TIMESTAMP '2026-01-05 10:00:00', true), ` +
      `('u2', 'c1', NULL, false), ('u3', 'c3', TIMESTAMP '2026-02-01 09:00:00', false);` +
      `CREATE TABLE main.orgs (org_id VARCHAR, user_id VARCHAR);` +
      `INSERT INTO main.orgs VALUES ('o1', 'u1'), ('o2', 'u1');`
  );
}

/** B's row-level `is_activated`, relative to Users. */
const isActivatedPlan = (): CalculatedFieldPlan => ({
  outputName: 'is_activated',
  type: 'BOOLEAN',
  formula: '{{ref field="activated_at"}} IS NOT NULL',
  level: 'column',
});

/** The `user` chain, with `is_activated` computed in `user_raw`. */
function usersChain(
  blendedFields: ResolvedRelationshipChain['blendedFields'],
  overrides: Partial<ResolvedRelationshipChain> = {}
): ResolvedRelationshipChain {
  return makeChain({
    relationship: makeRelationship({
      id: 'rel-user',
      targetAlias: 'user',
      joinConditions: [{ sourceFieldName: 'contact_id', targetFieldName: 'contact_id' }],
    }),
    targetTableReference: '"main"."users"',
    parentAlias: 'main',
    blendedFields,
    calculatedColumns: [isActivatedPlan()],
    rawColumns: ['activated_at'],
    ...overrides,
  });
}

const usersFieldIndex = buildBlendedFieldIndex({
  blendedFields: [
    {
      name: 'user__is_activated',
      aliasPath: 'user',
      originalFieldName: 'is_activated',
      type: 'BOOLEAN',
      sourceFieldType: 'BOOLEAN',
    },
    { name: 'user__user_id', aliasPath: 'user', originalFieldName: 'user_id', type: 'VARCHAR' },
  ],
  availableSources: [{ aliasPath: 'user', isIncluded: true }],
} as never);

/** Users at `user` and Orgs at `user.org`, with the raw fields each Data Mart owns. */
function contactsTree(isAggregateFunction: (name: string) => boolean): JoinedFormulaTree {
  const col = (name: string): DataMartSchemaField =>
    ({ name, type: 'STRING', status: DataMartSchemaFieldStatus.CONNECTED }) as DataMartSchemaField;
  const metric = (name: string, formula: string): DataMartSchemaField =>
    ({
      name,
      type: 'FLOAT',
      status: DataMartSchemaFieldStatus.CONNECTED,
      calculated: { formula, level: 'metric' },
    }) as unknown as DataMartSchemaField;
  const fields: Record<string, DataMartSchemaField[]> = {
    user: [
      col('user_id'),
      col('contact_id'),
      col('activated_at'),
      metric(
        'activation_rate',
        'COUNT({{ref field="activated_at"}}) * 1.0 / NULLIF(COUNT({{ref field="user_id"}}), 0)'
      ),
      metric(
        'activated_share',
        'AVG(CASE WHEN {{ref field="activated_at"}} IS NOT NULL THEN 1 ELSE 0 END)'
      ),
      metric(
        'activated_count',
        'SUM(CASE WHEN {{ref field="activated_at"}} IS NOT NULL THEN 1 ELSE 0 END)'
      ),
      metric('with_org', 'COUNT({{ref path="org" field="org_id"}})'),
      metric('with_org_filled', `COUNT(COALESCE({{ref path="org" field="org_id"}}, 'none'))`),
      metric('orgs_filled', `COUNT(DISTINCT COALESCE({{ref path="org" field="org_id"}}, 'none'))`),
      metric('orgs_seen', '{{ref path="org" field="org_count"}}'),
    ],
    'user.org': [
      col('org_id'),
      col('user_id'),
      metric('org_count', 'COUNT({{ref field="org_id"}})'),
    ],
  };
  return {
    index: new Map(
      Object.entries(fields).map(([path, list]) => [
        path,
        {
          isAccessible: true,
          fields: new Map(list.map(f => [f.name, isCalculatedField(f) ? 'metric' : 'ok'])),
          reasons: new Map(),
        },
      ])
    ),
    rawFieldsByPath: new Map(Object.entries(fields)),
    isAggregateFunction,
    storageType: DataStorageType.DUCKDB,
  };
}

/** The `org` chain under `user`, joined on user_id. */
const orgsChain = (rawColumns: string[]): ResolvedRelationshipChain =>
  makeChain({
    relationship: makeRelationship({
      id: 'rel-org',
      targetAlias: 'org',
      joinConditions: [{ sourceFieldName: 'user_id', targetFieldName: 'user_id' }],
    }),
    targetTableReference: '"main"."orgs"',
    parentAlias: 'user',
    blendedFields: [],
    rawColumns,
  });

describe('DuckDbBlendedQueryBuilder', () => {
  let builder: DuckDbBlendedQueryBuilder;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [DuckDbBlendedQueryBuilder, DuckDbClauseRenderer],
    }).compile();

    builder = module.get(DuckDbBlendedQueryBuilder);
  });

  it('should have type DUCKDB', () => {
    expect(builder.type).toBe(DataStorageType.DUCKDB);
  });

  it('uses an ordered string_agg for STRING_AGG aggregation, and joins both mart references via CTE + JOIN', () => {
    const chain = makeChain({
      relationship: makeRelationship(),
      targetTableReference: '"mydb"."orders"',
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
      "string_agg(CAST(order_name AS VARCHAR), ', ' ORDER BY CAST(order_name AS VARCHAR)) AS order_names"
    );
    expect(sql).not.toContain('ARRAY_JOIN');
    expect(sql).not.toContain('ARRAY_AGG');
    expect(sql).not.toContain('LISTAGG');
    expect(sql).not.toContain('COLLECT_LIST');

    // Single-connection CTE + JOIN referencing both the main mart and the subsidiary mart.
    // (Simple identifiers like `orders` match the unquoted fast-path in quoteIdentifier,
    // so only identifiers needing escaping — covered by the dedicated quoting test below —
    // actually surface the `"` quote char here.)
    expect(sql).toContain('WITH');
    expect(sql).toContain('"mydb"."customers"'); // main mart reference
    expect(sql).toContain('"mydb"."orders"'); // subsidiary mart reference
    expect(sql).toContain('LEFT JOIN orders ON main.id = orders.customer_id');
  });

  it('uses COUNT(DISTINCT field) for COUNT_DISTINCT aggregation', () => {
    const chain = makeChain({
      relationship: makeRelationship(),
      targetTableReference: '"mydb"."orders"',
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
      targetTableReference: '"mydb"."products"',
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
      targetTableReference: '"mydb"."orders"',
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

  it('rolls the joined orders up per customer when DuckDB runs the SQL', async () => {
    const instance = await createProductionDuckDbInstance();
    const connection = await instance.connect();
    try {
      await connection.run(
        `CREATE TABLE main.customers AS SELECT * FROM (VALUES (1, 'Ann'), (2, 'Bob'), (3, 'Cy')) AS v(id, name)`
      );
      await connection.run(
        `CREATE TABLE main.orders AS SELECT * FROM (VALUES ` +
          `(1, 'b', 10.0), (1, 'a', 5.0), (2, 'c', 7.0)) AS v(customer_id, order_name, amount)`
      );
      const chain = makeChain({
        relationship: makeRelationship(),
        targetTableReference: '"main"."orders"',
        parentAlias: 'main',
        blendedFields: [
          {
            targetFieldName: 'order_name',
            outputAlias: 'order_names',
            isHidden: false,
            aggregateFunction: 'STRING_AGG',
          },
          {
            targetFieldName: 'amount',
            outputAlias: 'total_amount',
            isHidden: false,
            aggregateFunction: 'SUM',
          },
        ],
      });
      const { sql } = builder.buildBlendedQuery(
        createBuildContext('"main"."customers"')(
          [chain],
          ['id', 'name', 'order_names', 'total_amount']
        )
      );

      const rows = await readSerializedRows(connection, `${sql}\nORDER BY main.id`);
      expect(rows).toEqual([
        { id: 1, name: 'Ann', order_names: 'a, b', total_amount: 15 },
        { id: 2, name: 'Bob', order_names: 'c', total_amount: 7 },
        { id: 3, name: 'Cy', order_names: null, total_amount: null },
      ]);
    } finally {
      connection.closeSync();
      instance.closeSync();
    }
  });

  it('computes a row-level and a joined aggregate calculated field when DuckDB runs the SQL', async () => {
    const instance = await createProductionDuckDbInstance();
    const connection = await instance.connect();
    try {
      await connection.run(
        `CREATE TABLE main.customers AS SELECT * FROM (VALUES ` +
          `(1, 'A', 10.0, 4.0), (2, 'A', 10.0, 4.0), (3, 'B', 5.0, 1.0)) AS v(id, segment, revenue, cost)`
      );
      await connection.run(
        `CREATE TABLE main.orders AS SELECT * FROM (VALUES ` +
          `(1, 10.0), (1, 5.0), (2, 7.0), (3, 1.0)) AS v(customer_id, amount)`
      );
      const chain = makeChain({
        relationship: makeRelationship(),
        targetTableReference: '"main"."orders"',
        parentAlias: 'main',
        blendedFields: [
          {
            targetFieldName: 'amount',
            outputAlias: 'orders__amount',
            isHidden: false,
            aggregateFunction: 'SUM',
          },
        ],
      });
      const roiFormula = 'SUM({{ref path="orders" field="amount"}}) * 2';
      const dialect = await createFormulaFunctionDialectRegistry().resolve(DataStorageType.DUCKDB);
      const { sql } = builder.buildBlendedQuery({
        ...createBuildContext('"main"."customers"')([chain], ['segment']),
        fieldIndex: buildBlendedFieldIndex({
          blendedFields: [
            {
              name: 'orders__amount',
              aliasPath: 'orders',
              originalFieldName: 'amount',
              type: 'DOUBLE',
            },
          ],
          availableSources: [{ aliasPath: 'orders', isIncluded: true }],
        } as never),
        calculatedFields: [
          {
            outputName: 'margin',
            type: 'DOUBLE',
            formula: '{{ref field="revenue"}} - {{ref field="cost"}}',
            level: 'column',
          },
          {
            outputName: 'roi',
            type: 'DOUBLE',
            formula: roiFormula,
            level: 'metric',
            formulaOwnership: buildFormulaOwnerPlan(roiFormula, n =>
              dialect.isAggregateFunction(n)
            ),
          },
        ],
      });

      expect(sql).toContain('sleeve_fx_roi_0');
      const rows = await readSerializedRows(connection, sql);
      expect(rows.sort((a, b) => String(a.segment).localeCompare(String(b.segment)))).toEqual([
        { segment: 'A', margin: 6, roi: 44 },
        { segment: 'B', margin: 4, roi: 2 },
      ]);
    } finally {
      connection.closeSync();
      instance.closeSync();
    }
  });

  // DuckDB has native ANY_VALUE support, so the base AbstractBlendedQueryBuilder default
  // must be inherited as-is (unlike Athena/Trino, which overrides it to arbitrary()).
  it('uses the inherited ANY_VALUE(field) default for ANY_VALUE leaf aggregation (no override)', () => {
    const chain = makeChain({
      relationship: makeRelationship(),
      targetTableReference: '"mydb"."orders"',
      parentAlias: 'main',
      blendedFields: [
        {
          targetFieldName: 'order_name',
          outputAlias: 'sample_name',
          isHidden: false,
          aggregateFunction: 'ANY_VALUE',
        },
      ],
    });

    const { sql } = builder.buildBlendedQuery(buildContext([chain], ['sample_name']));

    expect(sql).toContain('ANY_VALUE(order_name) AS sample_name');
    expect(sql).not.toContain('arbitrary');
  });

  describe('metric filters at a separate grouping, on DuckDB', () => {
    let instance: DuckDBInstance;
    let connection: DuckDBConnection;

    beforeEach(async () => {
      instance = await createProductionDuckDbInstance();
      connection = await instance.connect();
      await connection.run(
        `CREATE TABLE main.customers AS SELECT * FROM (VALUES ` +
          `(1, 'A', 'EU', 60.0), (2, 'A', 'US', 70.0), (3, 'B', 'EU', 50.0), (4, 'B', 'US', 20.0)` +
          `) AS v(id, segment, region, revenue)`
      );
      await connection.run(
        `CREATE TABLE main.orders AS SELECT * FROM (VALUES ` +
          `(1, 'o1', 10.0, 'web'), (1, 'o2', 5.0, 'web'), (2, 'o3', 7.0, 'shop'), ` +
          `(3, 'o4', 100.0, 'shop'), (4, 'o5', 1.0, 'web')` +
          `) AS v(customerId, orderId, amount, channel)`
      );
    });

    afterEach(() => {
      connection.closeSync();
      instance.closeSync();
    });

    const sumRevenueAbove100: RoutedFilterRule = {
      column: 'revenue',
      function: 'SUM',
      operator: 'gt',
      value: 100,
      clause: 'having',
    };
    const ordersChain = makeChain({
      relationship: makeRelationship({
        joinConditions: [{ sourceFieldName: 'id', targetFieldName: 'customerId' }],
      }),
      targetTableReference: '"main"."orders"',
      parentAlias: 'main',
      blendedFields: [
        {
          targetFieldName: 'amount',
          outputAlias: 'orders__amount',
          isHidden: false,
          aggregateFunction: 'SUM',
        },
        {
          targetFieldName: 'orderId',
          outputAlias: 'orders__orderId',
          isHidden: false,
          aggregateFunction: 'ANY_VALUE',
        },
        {
          targetFieldName: 'channel',
          outputAlias: 'orders__channel',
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
          type: 'DOUBLE',
        },
        {
          name: 'orders__orderId',
          aliasPath: 'orders',
          originalFieldName: 'orderId',
          type: 'VARCHAR',
        },
        {
          name: 'orders__channel',
          aliasPath: 'orders',
          originalFieldName: 'channel',
          type: 'VARCHAR',
        },
      ],
      availableSources: [{ aliasPath: 'orders', isIncluded: true }],
    } as never);

    // Segment A (60 + 70) passes and segment B (50 + 20) fails, so only customers 1 and 2 are read.
    const readByRegion = (columns: string[], controls: Partial<BlendedQueryContext>) => {
      const { sql } = builder.buildBlendedQuery({
        ...createBuildContext('"main"."customers"')([ordersChain], columns),
        fieldIndex,
        sort: [{ column: 'region', direction: 'asc' }],
        groupRestriction: { dimensions: ['segment'], having: [sumRevenueAbove100] },
        ...controls,
      });
      return readSerializedRows(connection, sql);
    };

    it('computes a native and a joined SUM over the kept rows only', async () => {
      const rows = await readByRegion(['region', 'revenue', 'orders__amount'], {
        aggregations: [
          { column: 'revenue', function: 'SUM' },
          { column: 'orders__amount', function: 'SUM' },
        ],
      });
      expect(rows).toEqual([
        { region: 'EU', 'revenue | SUM': 60, 'orders__amount | SUM': 15 },
        { region: 'US', 'revenue | SUM': 70, 'orders__amount | SUM': 7 },
      ]);
    });

    it('counts distinct joined values over the kept rows only', async () => {
      const rows = await readByRegion(['region', 'orders__orderId'], {
        aggregations: [{ column: 'orders__orderId', function: 'COUNT_DISTINCT' }],
      });
      expect(rows).toEqual([
        { region: 'EU', 'orders__orderId | COUNTUNIQUE': 2 },
        { region: 'US', 'orders__orderId | COUNTUNIQUE': 1 },
      ]);
    });

    it('counts the joined Unique Count over the kept rows only', async () => {
      const rows = await readByRegion(['region'], {
        uniqueCountSources: [
          {
            aliasPath: 'orders',
            cteName: 'orders',
            pkColumns: ['orderId'],
            outputLabel: 'orders__unique_count',
          },
        ],
      });
      expect(rows).toEqual([
        { region: 'EU', orders__unique_count: 2 },
        { region: 'US', orders__unique_count: 1 },
      ]);
    });

    // Per customer the channel is web for 1 and 4 (80, fails) and shop for 2 and 3 (120, passes).
    it('checks the metric filter at a joined grouping key', async () => {
      const rows = await readByRegion(['region', 'revenue'], {
        aggregations: [{ column: 'revenue', function: 'SUM' }],
        groupRestriction: { dimensions: ['orders__channel'], having: [sumRevenueAbove100] },
      });
      expect(rows).toEqual([
        { region: 'EU', 'revenue | SUM': 50 },
        { region: 'US', 'revenue | SUM': 70 },
      ]);
    });

    it('returns one row without grouping keys, with NULL metrics and a zero COUNT when no group passes', async () => {
      const scorecard = (value: number) =>
        readByRegion(['revenue', 'id', 'orders__amount'], {
          aggregations: [
            { column: 'revenue', function: 'SUM' },
            { column: 'id', function: 'COUNT' },
            { column: 'orders__amount', function: 'SUM' },
          ],
          sort: [],
          groupRestriction: {
            dimensions: ['segment'],
            having: [{ ...sumRevenueAbove100, value }],
          },
        });
      expect(await scorecard(100)).toEqual([
        { 'revenue | SUM': 130, 'id | COUNT': 2, 'orders__amount | SUM': 22 },
      ]);
      expect(await scorecard(1000)).toEqual([
        { 'revenue | SUM': null, 'id | COUNT': 0, 'orders__amount | SUM': null },
      ]);
    });

    it('refuses a restriction on a query that does not aggregate', () => {
      expect(() =>
        builder.buildBlendedQuery({
          ...createBuildContext('"main"."customers"')([ordersChain], ['region']),
          fieldIndex,
          groupRestriction: { dimensions: ['segment'], having: [sumRevenueAbove100] },
        })
      ).toThrow(/buildBlendedQuery ungrouped query: \[revenue\] are routed to HAVING/);
    });
  });

  describe('joined calculated fields over contacts, users and orgs, on DuckDB', () => {
    let instance: DuckDBInstance;
    let connection: DuckDBConnection;

    beforeEach(async () => {
      instance = await createProductionDuckDbInstance();
      connection = await instance.connect();
      await seedContactsUsersOrgs(connection);
    });

    afterEach(() => {
      connection.closeSync();
      instance.closeSync();
    });

    const isActivatedField = (aggregateFunction: 'BOOL_OR' | 'BOOL_AND') => ({
      targetFieldName: 'is_activated',
      targetFieldType: 'BOOLEAN',
      outputAlias: 'user__is_activated',
      aggregateFunction,
      isHidden: false,
    });
    const userIdField = {
      targetFieldName: 'user_id',
      outputAlias: 'user__user_id',
      aggregateFunction: 'STRING_AGG' as const,
      isHidden: false,
    };
    const readPerContact = (
      chain: ResolvedRelationshipChain,
      controls: Partial<BlendedQueryContext> = {}
    ) => {
      const { sql } = builder.buildBlendedQuery({
        ...createBuildContext(CONTACTS_TABLE)(
          [chain],
          ['contact_id', ...chain.blendedFields.map(f => f.outputAlias)]
        ),
        fieldIndex: usersFieldIndex,
        sort: [{ column: 'contact_id', direction: 'asc' }],
        ...controls,
      });
      return readSerializedRows(connection, sql);
    };

    it('collapses the computed field per contact with BOOL_OR and BOOL_AND', async () => {
      expect(await readPerContact(usersChain([isActivatedField('BOOL_OR')]))).toEqual([
        { contact_id: 'c1', user__is_activated: true },
        { contact_id: 'c2', user__is_activated: null },
        { contact_id: 'c3', user__is_activated: true },
      ]);
      expect(await readPerContact(usersChain([isActivatedField('BOOL_AND')]))).toEqual([
        { contact_id: 'c1', user__is_activated: false },
        { contact_id: 'c2', user__is_activated: null },
        { contact_id: 'c3', user__is_activated: true },
      ]);
    });

    it('drops the users a slice on the computed field rejects, before the join', async () => {
      const rows = await readPerContact(usersChain([isActivatedField('BOOL_AND'), userIdField]), {
        filters: [
          { column: 'user__is_activated', operator: 'eq', value: true, placement: 'pre-join' },
        ],
      });

      expect(rows).toEqual([
        { contact_id: 'c1', user__is_activated: true, user__user_id: 'u1' },
        { contact_id: 'c2', user__is_activated: null, user__user_id: null },
        { contact_id: 'c3', user__is_activated: true, user__user_id: 'u3' },
      ]);
    });

    describe('a joined metric', () => {
      /**
       * A report on contacts that selects the joined metrics `fields` and filters on `filtered`, with
       * the chains their formulas read.
       */
      const readJoinedMetrics = async (
        fields: string[],
        columns: string[],
        controls: Partial<BlendedQueryContext> = {},
        filtered: string[] = []
      ) => {
        const dialect = await createFormulaFunctionDialectRegistry().resolve(
          DataStorageType.DUCKDB
        );
        const isAggregate = (name: string) => dialect.isAggregateFunction(name);
        const tree = contactsTree(isAggregate);
        const rawColumns = new Map<string, Set<string>>([
          ['user', new Set(['activated_at'])],
          ['user.org', new Set()],
        ]);
        const planOf = (field: string): CalculatedFieldPlan => {
          const result = expandJoinedCalculatedField('user', field, tree);
          if (result.kind !== 'metric') throw new Error(`user.${field}: ${JSON.stringify(result)}`);
          const { formula, origins } = result.expanded;
          for (const [path, names] of result.expanded.rawColumnsByPath) {
            names.forEach(name => rawColumns.get(path)!.add(name));
          }
          return {
            outputName: `user__${field}`,
            type: 'FLOAT',
            formula,
            level: 'metric',
            formulaOwnership: buildFormulaOwnerPlan(formula, isAggregate),
            formulaOrigins: origins,
          };
        };
        const plans = fields.map(planOf);
        const filterPlans = filtered.map(planOf);
        const chains = [
          usersChain([], { rawColumns: [...rawColumns.get('user')!] }),
          orgsChain([...rawColumns.get('user.org')!]),
        ];
        const { sql } = builder.buildBlendedQuery({
          ...createBuildContext(CONTACTS_TABLE)(chains, columns),
          fieldIndex: usersFieldIndex,
          calculatedFields: plans,
          calculatedFilterMetrics: filterPlans,
          sort: columns.map(column => ({ column, direction: 'asc' as const })),
          ...controls,
        });
        return readSerializedRows(connection, sql);
      };

      it('computes B’s formula over the users of each contact, NULL with no user', async () => {
        expect(await readJoinedMetrics(['activation_rate'], ['contact_id'])).toEqual([
          { contact_id: 'c1', user__activation_rate: 0.5 },
          { contact_id: 'c2', user__activation_rate: null },
          { contact_id: 'c3', user__activation_rate: 1 },
        ]);
      });

      // c2 has no user. Its all-NULL row would make the EU value 1 / 3.
      it('does not count a contact with no user in AVG(CASE … ELSE 0 END)', async () => {
        expect(await readJoinedMetrics(['activated_share'], ['region'])).toEqual([
          { region: 'EU', user__activated_share: 0.5 },
          { region: 'US', user__activated_share: 1 },
        ]);
      });

      // u1 has two orgs and u2 has none: B's COUNT over C counts the users with an org.
      it('counts the users with an org for B’s COUNT over C', async () => {
        expect(await readJoinedMetrics(['with_org'], ['contact_id'])).toEqual([
          { contact_id: 'c1', user__with_org: 1 },
          { contact_id: 'c2', user__with_org: 0 },
          { contact_id: 'c3', user__with_org: 0 },
        ]);
      });

      // The sleeves guard on a real org row, so COALESCE does not count u2 or u3, who have none.
      it('does not count a user with no org in B’s COUNT(COALESCE(…)) over C', async () => {
        expect(await readJoinedMetrics(['with_org_filled', 'orgs_filled'], ['contact_id'])).toEqual(
          [
            { contact_id: 'c1', user__with_org_filled: 1, user__orgs_filled: 2 },
            { contact_id: 'c2', user__with_org_filled: 0, user__orgs_filled: 0 },
            { contact_id: 'c3', user__with_org_filled: 0, user__orgs_filled: 0 },
          ]
        );
      });

      it('counts the orgs for C’s COUNT that B reads', async () => {
        expect(await readJoinedMetrics(['orgs_seen'], ['contact_id'])).toEqual([
          { contact_id: 'c1', user__orgs_seen: 2 },
          { contact_id: 'c2', user__orgs_seen: 0 },
          { contact_id: 'c3', user__orgs_seen: 0 },
        ]);
      });

      it('computes Totals over all linked users, not from the per-contact values', async () => {
        const [totals] = await readJoinedMetrics(['activation_rate'], []);

        expect(totals.user__activation_rate).toBeCloseTo(2 / 3);
      });

      it('keeps the contacts whose activation rate passes a metric filter, sorted by it', async () => {
        const rows = await readJoinedMetrics(
          ['activation_rate'],
          ['contact_id'],
          {
            filters: routedRules([
              { column: 'user__activation_rate', operator: 'gte', value: 0.5, clause: 'having' },
            ]),
            sort: [{ column: 'user__activation_rate', direction: 'desc' }],
          },
          ['activation_rate']
        );

        expect(rows).toEqual([
          { contact_id: 'c3', user__activation_rate: 1 },
          { contact_id: 'c1', user__activation_rate: 0.5 },
        ]);
      });

      it('filters on the activation rate without selecting it', async () => {
        const rows = await readJoinedMetrics(
          [],
          ['contact_id'],
          {
            filters: routedRules([
              { column: 'user__activation_rate', operator: 'gt', value: 0.5, clause: 'having' },
            ]),
          },
          ['activation_rate']
        );

        expect(rows).toEqual([{ contact_id: 'c3' }]);
      });

      // By region the rate is EU 0.5 and US 1; `< 1` keeps EU, so c2 stays although it has no rate.
      const byRegionBelowOne: Partial<BlendedQueryContext> = {
        groupRestriction: {
          dimensions: ['region'],
          having: routedRules([
            { column: 'user__activation_rate', operator: 'lt', value: 1, clause: 'having' },
          ]),
        },
      };

      it('keeps the contacts of the regions whose activation rate passes a havingGroupBy filter', async () => {
        const rows = await readJoinedMetrics(
          ['activation_rate'],
          ['contact_id'],
          byRegionBelowOne,
          ['activation_rate']
        );

        expect(rows).toEqual([
          { contact_id: 'c1', user__activation_rate: 0.5 },
          { contact_id: 'c2', user__activation_rate: null },
        ]);
      });

      it('applies the havingGroupBy filter on the activation rate without selecting it', async () => {
        const rows = await readJoinedMetrics([], ['contact_id'], byRegionBelowOne, [
          'activation_rate',
        ]);

        expect(rows).toEqual([{ contact_id: 'c1' }, { contact_id: 'c2' }]);
      });

      // The slice drops u2 before the join, so c1's rate is over u1 alone.
      it('narrows a joined metric with a slice on the joined Data Mart', async () => {
        const rows = await readJoinedMetrics(['activation_rate'], ['contact_id'], {
          filters: [
            { column: 'user__is_activated', operator: 'eq', value: true, placement: 'pre-join' },
          ],
        });

        expect(rows).toEqual([
          { contact_id: 'c1', user__activation_rate: 1 },
          { contact_id: 'c2', user__activation_rate: null },
          { contact_id: 'c3', user__activation_rate: 1 },
        ]);
      });

      /**
       * Contacts get a second c1 row and a row with a NULL key. Users get u4 of c9, a contact that
       * does not exist, and u5 with a NULL key. Both are activated, so counting them moves a number.
       */
      describe('with unlinked users, NULL join keys and a repeated contact', () => {
        beforeEach(async () => {
          await connection.run(
            `INSERT INTO main.contacts VALUES ('c1', 'EU'), (NULL, 'US');` +
              `INSERT INTO main.users VALUES ('u4', 'c9', TIMESTAMP '2026-03-01 08:00:00', false), ` +
              `('u5', NULL, TIMESTAMP '2026-03-02 08:00:00', false);`
          );
        });

        // Linked are u1, u2, u3: 2 of 3 activated, once each. With u4 and u5 the rate is 4 / 5.
        it('counts only the linked users, once each, in Totals', async () => {
          const [totals] = await readJoinedMetrics(['activation_rate', 'activated_count'], []);

          expect(totals.user__activation_rate).toBeCloseTo(2 / 3);
          expect(totals.user__activated_count).toBe(2);
        });

        // The NULL-key contact matches no user: the guard gives NULL where AVG would read a 0.
        it('gives NULL to a contact with a NULL key and keeps Totals', async () => {
          expect(await readJoinedMetrics(['activated_share'], ['contact_id'])).toEqual([
            { contact_id: 'c1', user__activated_share: 0.5 },
            { contact_id: 'c2', user__activated_share: null },
            { contact_id: 'c3', user__activated_share: 1 },
            { contact_id: null, user__activated_share: null },
          ]);
          const [totals] = await readJoinedMetrics(['activated_share'], []);
          expect(totals.user__activated_share).toBeCloseTo(2 / 3);
        });

        // EU reads c1 twice, but u1 is one user: the sum is 1, not 2.
        it('does not multiply a joined metric by repeated contacts', async () => {
          expect(await readJoinedMetrics(['activated_count'], ['region'])).toEqual([
            { region: 'EU', user__activated_count: 1 },
            { region: 'US', user__activated_count: 1 },
          ]);
        });
      });

      it('does not count a contact with no user in A’s own CASE … ELSE 0 formula', async () => {
        const dialect = await createFormulaFunctionDialectRegistry().resolve(
          DataStorageType.DUCKDB
        );
        const formula =
          'AVG(CASE WHEN {{ref path="user" field="activated_at"}} IS NOT NULL THEN 1 ELSE 0 END)';
        const rows = await readPerContact(usersChain([]), {
          columns: ['region'],
          sort: [{ column: 'region', direction: 'asc' }],
          calculatedFields: [
            {
              outputName: 'share',
              type: 'FLOAT',
              formula,
              level: 'metric',
              formulaOwnership: buildFormulaOwnerPlan(formula, n => dialect.isAggregateFunction(n)),
            },
          ],
        });

        expect(rows).toEqual([
          { region: 'EU', share: 0.5 },
          { region: 'US', share: 1 },
        ]);
      });

      /** A's own COUNT over a joined field, plain and with COALESCE, per contact. */
      const readOwnCounts = async (
        path: string,
        field: string,
        chains: ResolvedRelationshipChain[],
        fieldIndex: BlendedQueryContext['fieldIndex']
      ) => {
        const dialect = await createFormulaFunctionDialectRegistry().resolve(
          DataStorageType.DUCKDB
        );
        const plan = (outputName: string, formula: string): CalculatedFieldPlan => ({
          outputName,
          type: 'FLOAT',
          formula,
          level: 'metric',
          formulaOwnership: buildFormulaOwnerPlan(formula, n => dialect.isAggregateFunction(n)),
        });
        const ref = `{{ref path="${path}" field="${field}"}}`;
        const { sql } = builder.buildBlendedQuery({
          ...createBuildContext(CONTACTS_TABLE)(chains, ['contact_id']),
          fieldIndex,
          sort: [{ column: 'contact_id', direction: 'asc' }],
          calculatedFields: [
            plan('plain', `COUNT(${ref})`),
            plan('filled', `COUNT(COALESCE(${ref}, 'none'))`),
          ],
        });
        return readSerializedRows(connection, sql);
      };

      // c2 has no user, so COALESCE must not turn its missing row into a counted value. c4 has a
      // user whose user_id is NULL: that row is real, so COALESCE counts it.
      it('does not count a contact with no user in A’s own COUNT(COALESCE(…))', async () => {
        await connection.run(
          `INSERT INTO main.contacts VALUES ('c4', 'US');` +
            `INSERT INTO main.users VALUES (NULL, 'c4', NULL, false);`
        );

        expect(
          await readOwnCounts('user', 'user_id', [usersChain([userIdField])], usersFieldIndex)
        ).toEqual([
          { contact_id: 'c1', plain: 1, filled: 1 },
          { contact_id: 'c2', plain: 0, filled: 0 },
          { contact_id: 'c3', plain: 1, filled: 1 },
          { contact_id: 'c4', plain: 0, filled: 1 },
        ]);
      });

      // Through user to org: c2 has no user and c4's user has no org, so neither is counted. c3's
      // user has an org whose org_id is NULL: that row is real, so COALESCE counts it.
      it('does not count a contact with no org in A’s own COUNT(COALESCE(…)) over user.org', async () => {
        await connection.run(
          `INSERT INTO main.contacts VALUES ('c4', 'US');` +
            `INSERT INTO main.users VALUES ('u6', 'c4', NULL, false);` +
            `INSERT INTO main.orgs VALUES (NULL, 'u3');`
        );
        const orgs: ResolvedRelationshipChain = {
          ...orgsChain([]),
          blendedFields: [
            {
              targetFieldName: 'org_id',
              outputAlias: 'user_org__org_id',
              aggregateFunction: 'MAX',
              isHidden: false,
            },
          ],
        };
        const fieldIndex = buildBlendedFieldIndex({
          blendedFields: [
            {
              name: 'user_org__org_id',
              aliasPath: 'user.org',
              originalFieldName: 'org_id',
              type: 'VARCHAR',
            },
          ],
          availableSources: [
            { aliasPath: 'user', isIncluded: true },
            { aliasPath: 'user.org', isIncluded: true },
          ],
        } as never);

        expect(
          await readOwnCounts('user.org', 'org_id', [usersChain([]), orgs], fieldIndex)
        ).toEqual([
          { contact_id: 'c1', plain: 1, filled: 1 },
          { contact_id: 'c2', plain: 0, filled: 0 },
          { contact_id: 'c3', plain: 0, filled: 1 },
          { contact_id: 'c4', plain: 0, filled: 0 },
        ]);
      });
    });

    // A physical column that B's schema does not list can share the computed name. A nested
    // field forces `SELECT *`, and DuckDB reads the first of two same-named columns.
    it('reads the formula, not a same-named physical column, under SELECT *', async () => {
      await connection.run(
        `CREATE TABLE main.users_shadowed AS SELECT *, activated_at IS NULL AS is_activated, ` +
          `{'country': 'UA'} AS profile FROM main.users`
      );
      const chain = usersChain(
        [
          isActivatedField('BOOL_AND'),
          {
            targetFieldName: 'profile.country',
            outputAlias: 'user__profile_country',
            aggregateFunction: 'MAX',
            isHidden: false,
          },
        ],
        { targetTableReference: '"main"."users_shadowed"' }
      );

      expect(await readPerContact(chain)).toEqual([
        { contact_id: 'c1', user__is_activated: false, user__profile_country: 'UA' },
        { contact_id: 'c2', user__is_activated: null, user__profile_country: null },
        { contact_id: 'c3', user__is_activated: true, user__profile_country: 'UA' },
      ]);
    });
  });
});
