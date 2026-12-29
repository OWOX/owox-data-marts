import { BusinessViolationException } from '../../../common/exceptions/business-violation.exception';
import type { FilterRule } from '../../dto/schemas/filter-config.schema';
import { DuckDbClauseRenderer } from '../duckdb/services/duckdb-clause-renderer';
import type { ResolvedRelationshipChain } from '../interfaces/blended-query-builder.interface';
import {
  makeChain,
  makeRelationship,
} from '../interfaces/__fixtures__/blended-query-builder-fixtures';
import type { CalculatedFieldPlan } from '../utils/sql-clause-renderer';
import { BlendCteBuilder } from './blend-cte.builder';
import { BlendedSqlDialect, renderLeftJoinOn } from './blended-sql-dialect';

// Both guards under test are ABOUT unquoted identifiers, so the dialect here spells every
// identifier bare — the same shape Athena/Redshift/Databricks emit for a safe name.
const dialect: BlendedSqlDialect = {
  quoteIdentifier: name => name,
  quoteFieldRef: ref => ref,
  buildAggregation: (fn, fieldName) => `${fn}(${fieldName})`,
  buildArrayJsonRollup: (fieldName, isJsonFragment) =>
    `JSON_ARRAY_AGG(${isJsonFragment ? 'FRAGMENT' : 'NATIVE'}(${fieldName}))`,
  buildRowSurrogate: partitionByRefs =>
    `ROW_NUMBER() OVER (PARTITION BY ${partitionByRefs.join(', ')})`,
  clauseRenderer: () => null,
};

const ordersChain = makeChain({
  relationship: makeRelationship({
    id: 'rel-orders',
    targetAlias: 'orders',
    joinConditions: [{ sourceFieldName: 'id', targetFieldName: 'order_id' }],
  }),
  targetTableReference: 'orders_table',
  parentAlias: 'main',
  blendedFields: [],
});

// cteName = `orders_items`, parentAlias = `orders`.
const itemsChain = makeChain({
  relationship: makeRelationship({
    id: 'rel-items',
    targetAlias: 'items',
    joinConditions: [{ sourceFieldName: 'order_id', targetFieldName: 'order_id' }],
  }),
  targetTableReference: 'items_table',
  parentAlias: 'orders',
  blendedFields: [],
});

describe('BlendCteBuilder', () => {
  describe('buildTree', () => {
    // A chain whose parent is absent used to vanish from the tree: its CTE was never emitted,
    // while its columns stayed in the SELECT and fell back to `main.<col>` — an unrecognized
    // name at the warehouse, or a wrong resolution. Reachable from a SAVED report whose
    // relationship was deleted (the resolver skips it but keeps its descendants).
    it('throws instead of dropping a chain whose parentAlias is absent', () => {
      const builder = new BlendCteBuilder(dialect);
      const build = () => builder.buildTree([itemsChain]);

      expect(build).toThrow(BusinessViolationException);
      // Both the orphan and the parent it can no longer reach are named, plus how to repair it.
      expect(build).toThrow(/'orders_items' is joined through parent 'orders'/);
      expect(build).toThrow(/Re-save the report's joined fields/);
    });

    // A nested join key was accepted at save time (the validator looked it up among TOP-LEVEL
    // schema fields, found nothing, and recorded a warning both callers discarded) and then
    // produced SQL that cannot resolve: the dedup CTE projects `address.city` with no alias, so
    // every engine names the output column `city`, while the join back addresses
    // `<cte>.address.city`. The API rejects it now; this catches what is already stored.
    it('throws on a nested (dotted) join key rather than emitting SQL that cannot resolve', () => {
      const nestedChain = makeChain({
        relationship: makeRelationship({
          id: 'rel-nested',
          targetAlias: 'users',
          joinConditions: [{ sourceFieldName: 'user_id', targetFieldName: 'address.city' }],
        }),
        targetTableReference: 'users_table',
        parentAlias: 'main',
        blendedFields: [],
      });
      const build = () => new BlendCteBuilder(dialect).buildTree([nestedChain]);

      expect(build).toThrow(BusinessViolationException);
      expect(build).toThrow(/address\.city/);
      expect(build).toThrow(/must be a top-level column/);
    });

    // A relationship with no conditions is a supported DRAFT at save time, so it can reach the
    // builder. Every renderer would emit `LEFT JOIN <cte> ON ` with a dangling ON and a GROUP BY
    // with no keys — a raw warehouse syntax error (5xx). The value sleeve already refused it; the
    // paths that build no sleeve (a plain blended report, a COUNT DISTINCT sleeve) did not.
    it('throws on a draft relationship with no join conditions, on every path', () => {
      const draftChain = makeChain({
        relationship: makeRelationship({
          id: 'rel-draft',
          targetAlias: 'orders',
          joinConditions: [],
        }),
        targetTableReference: 'orders_table',
        parentAlias: 'main',
        blendedFields: [],
      });
      const build = () => new BlendCteBuilder(dialect).buildTree([draftChain]);

      expect(build).toThrow(BusinessViolationException);
      expect(build).toThrow(/has no join conditions/);
      expect(build).toThrow(/Edit the relationship to add one/);
    });

    it('nests a child under its parent when both chains are present', () => {
      const builder = new BlendCteBuilder(dialect);

      const roots = builder.buildTree([ordersChain, itemsChain]);

      expect(roots).toHaveLength(1);
      expect(roots[0].chain.cteName).toBe('orders');
      expect(roots[0].children.map(c => c.chain.cteName)).toEqual(['orders_items']);
    });
  });

  describe('buildRawCte — reserved __owox_rid alias', () => {
    const rawCte = (columns: string[], includeRowSurrogate: boolean) => {
      const builder = new BlendCteBuilder(dialect);
      return builder.buildRawCte(
        'orders_raw',
        'orders_table',
        'Orders',
        '/ui/proj/data-marts/sub-1/data-setup',
        columns,
        undefined,
        undefined,
        undefined,
        includeRowSurrogate,
        ['order_id']
      );
    };

    // The alias is a safe identifier, so `quoteIdentifier` leaves it unquoted — Athena and
    // Redshift then fold `__OWOX_RID` to lower case and Spark matches it case-insensitively, so
    // the exact-case guard let a real column of that name collide with the surrogate inside the
    // raw CTE (two `__owox_rid` columns) instead of failing.
    it('rejects a source column differing from __owox_rid only by case', () => {
      const build = () => rawCte(['__OWOX_RID', 'amount'], true);

      expect(build).toThrow(BusinessViolationException);
      // Reported in the user's OWN spelling — that is the column they have to find and rename.
      expect(build).toThrow(/__OWOX_RID/);
    });

    it('rejects the exactly-spelled __owox_rid column too', () => {
      const build = () => rawCte(['__owox_rid', 'amount'], true);

      expect(build).toThrow(BusinessViolationException);
    });

    // The MCP path must never forward a raw exception message (it can carry SQL and identifiers),
    // so it names the column from `errorDetails` alone. Drop the key and that guidance silently
    // degrades to an opaque "query failed" — pin the producing half of that contract here.
    it('carries the colliding column in errorDetails for callers that cannot forward the message', () => {
      try {
        rawCte(['__OWOX_RID', 'amount'], true);
        throw new Error('expected a BusinessViolationException');
      } catch (err) {
        expect(err).toBeInstanceOf(BusinessViolationException);
        expect((err as BusinessViolationException).errorDetails).toEqual({
          reservedNameColumns: ['__OWOX_RID'],
        });
      }
    });

    it('does NOT reject the name on a raw CTE that projects no surrogate', () => {
      const { sql } = rawCte(['__OWOX_RID', 'amount'], false);

      expect(sql).toContain('__OWOX_RID');
      expect(sql).not.toContain('ROW_NUMBER()');
    });
  });

  describe('computed columns of a joined Data Mart in <path>_raw', () => {
    // The computed column is spelled by the clause renderer, so this dialect needs a real one.
    const rendering: BlendedSqlDialect = {
      ...dialect,
      clauseRenderer: () => new DuckDbClauseRenderer(),
    };
    const isActivated: CalculatedFieldPlan = {
      outputName: 'is_activated',
      type: 'BOOLEAN',
      formula: '{{ref field="activated_at"}} IS NOT NULL',
      level: 'column',
    };
    const userChain = (overrides: Partial<ResolvedRelationshipChain> = {}) =>
      makeChain({
        relationship: makeRelationship({
          id: 'rel-user',
          targetAlias: 'user',
          joinConditions: [{ sourceFieldName: 'contact_id', targetFieldName: 'contact_id' }],
        }),
        targetTableReference: 'users_table',
        parentAlias: 'main',
        blendedFields: [
          {
            targetFieldName: 'is_activated',
            targetFieldType: 'BOOLEAN',
            outputAlias: 'user__is_activated',
            aggregateFunction: 'BOOL_OR',
            isHidden: false,
          },
        ],
        calculatedColumns: [isActivated],
        rawColumns: ['activated_at'],
        ...overrides,
      });
    const userCtes = (chain: ResolvedRelationshipChain, preJoin: FilterRule[] = []) => {
      const builder = new BlendCteBuilder(rendering);
      const [root] = builder.buildTree([chain]);
      return builder.buildSubtreeCtes(root, { preJoinByCte: new Map([['user', preJoin]]) });
    };

    it('projects the formula under its name and the columns it reads, never the name itself', () => {
      const chain = userChain();
      const builder = new BlendCteBuilder(rendering);

      expect(builder.collectSubsidiaryReferences(chain, [], new Set(['is_activated']))).toEqual([
        'activated_at',
        'contact_id',
      ]);
      const { ctes } = userCtes(chain);
      expect(ctes[0]).toBe(
        '  -- Test Subsidiary\n' +
          '  -- /ui/proj/data-marts/sub-1/data-setup\n' +
          '  user_raw AS (\n' +
          '    SELECT\n' +
          '      activated_at,\n' +
          '      contact_id,\n' +
          '      activated_at IS NOT NULL AS is_activated\n' +
          '    FROM users_table\n' +
          '  )'
      );
      // Every later CTE reads the computed column by name, as a physical one.
      expect(ctes[1]).toContain('BOOL_OR(is_activated) AS user__is_activated');
      expect(ctes[1]).toContain('FROM user_raw');
    });

    it('compares the formula, not the column name, in a pre-join filter on the computed name', () => {
      const { ctes } = userCtes(userChain(), [
        { column: 'is_activated', operator: 'eq', value: true, placement: 'pre-join' },
      ]);

      expect(ctes[0]).toContain(
        '      activated_at IS NOT NULL AS is_activated\n' +
          '    FROM users_table\n' +
          '    WHERE (activated_at IS NOT NULL) = TRUE\n  )'
      );
      // The filtered name is not a physical column, so it is not projected as one.
      expect(ctes[0]).not.toContain('      is_activated,');
    });

    // A physical column that B's schema does not list can share the computed name. Under
    // `SELECT *` DuckDB reads the FIRST of two same-named columns, so the formula goes first.
    it('puts the formula before * when a nested column forces SELECT *', () => {
      const { ctes } = userCtes(userChain({ rawColumns: ['activated_at', 'profile.country'] }));

      expect(ctes[0]).toContain(
        '    SELECT activated_at IS NOT NULL AS is_activated, * FROM users_table\n  )'
      );
    });

    it('keeps the SELECT * shape of a chain with no computed columns', () => {
      const { sql } = new BlendCteBuilder(dialect).buildRawCte(
        'orders_raw',
        'orders_table',
        'Orders',
        '/ui/proj/data-marts/sub-1/data-setup',
        ['amount', 'meta.tag'],
        undefined,
        undefined,
        undefined,
        true,
        ['order_id']
      );

      expect(sql).toContain(
        '    SELECT *, ROW_NUMBER() OVER (PARTITION BY order_id) AS __owox_rid FROM orders_table\n  )'
      );
    });

    it('rejects a computed column named like the row surrogate', () => {
      const build = () =>
        new BlendCteBuilder(rendering).buildRawCte(
          'user_raw',
          'users_table',
          'Users',
          '/ui/proj/data-marts/sub-1/data-setup',
          ['contact_id'],
          undefined,
          undefined,
          undefined,
          true,
          ['contact_id'],
          [{ ...isActivated, outputName: '__owox_rid' }]
        );

      expect(build).toThrow(BusinessViolationException);
      expect(build).toThrow(/'__owox_rid' collides with the reserved row-surrogate alias/);
    });
  });

  it('JSON-rolls an array field even when its stored aggregate function is COUNT', () => {
    const chain = makeChain({
      relationship: makeRelationship({
        id: 'rel-orders',
        targetAlias: 'orders',
        joinConditions: [{ sourceFieldName: 'id', targetFieldName: 'order_id' }],
      }),
      targetTableReference: 'orders_table',
      parentAlias: 'main',
      blendedFields: [
        {
          targetFieldName: 'tags',
          targetFieldType: 'ARRAY<STRING>',
          outputAlias: 'orders__tags',
          aggregateFunction: 'COUNT',
          isHidden: false,
        },
      ],
    });

    const sql = new BlendCteBuilder(dialect).buildAggregationCte(chain, false, []);

    expect(sql).toContain('JSON_ARRAY_AGG(NATIVE(tags)) AS orders__tags');
    expect(sql).not.toContain('COUNT(tags)');

    const parentSql = new BlendCteBuilder(dialect).buildAggregationCte(ordersChain, true, [
      {
        outputAlias: 'orders__tags',
        targetFieldType: 'ARRAY<STRING>',
        aggregateFunction: 'COUNT',
        isHidden: false,
      },
    ]);
    expect(parentSql).toContain('JSON_ARRAY_AGG(FRAGMENT(orders__tags))');
  });
});

// The blend emits `LEFT JOIN <right> ON <left>.<src> = <right>.<tgt>` in four places — a
// parent's `_joined` CTE, the outer query, a sleeve's raw-ancestor join and a sleeve's dedup
// join. They must render the SAME condition for the same relationship, or a sleeve aggregates
// over a different row set than the query it feeds. It was four independent copies of the same
// map/join, held together only by a prose comment across a class boundary.
describe('renderLeftJoinOn', () => {
  const conditions = [
    { sourceFieldName: 'order_id', targetFieldName: 'id' },
    { sourceFieldName: 'tenant', targetFieldName: 'tenant' },
  ];

  it('ANDs every condition, source on the left and target on the right', () => {
    const sql = renderLeftJoinOn(dialect, {
      leftAlias: 'main',
      rightAlias: 'orders',
      joinConditions: conditions,
    });

    expect(sql).toBe(
      'LEFT JOIN orders ON main.order_id = orders.id AND main.tenant = orders.tenant'
    );
  });

  it('indents when the caller nests it inside a subquery', () => {
    const sql = renderLeftJoinOn(dialect, {
      leftAlias: 'main',
      rightAlias: 'orders_raw',
      joinConditions: [conditions[0]],
      indent: '    ',
    });

    expect(sql).toBe('    LEFT JOIN orders_raw ON main.order_id = orders_raw.id');
  });
});
