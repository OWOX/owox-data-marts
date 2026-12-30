/**
 * A ROW-LEVEL calculated field of a JOINED Data Mart, through the REAL builder of every storage.
 *
 * The joined Data Mart computes the field in its own `<path>_raw` CTE, before the join. From there
 * on it is a column like any other, so the dedup CTE collapses it and the outer SELECT reads it by
 * name. The formula's column references and the alias are both spelled by the builder, and
 * Snowflake quotes every identifier where the other five leave a safe one bare.
 *
 * This is NOT a live-warehouse proof: nothing here executes SQL. It fixes the SHAPE per dialect.
 */
import { AthenaBlendedQueryBuilder } from '../athena/services/athena-blended-query-builder';
import { AthenaClauseRenderer } from '../athena/services/athena-clause-renderer';
import { BigQueryBlendedQueryBuilder } from '../bigquery/services/bigquery-blended-query-builder';
import { BigQueryClauseRenderer } from '../bigquery/services/bigquery-clause-renderer';
import { DatabricksBlendedQueryBuilder } from '../databricks/services/databricks-blended-query-builder';
import { DatabricksClauseRenderer } from '../databricks/services/databricks-clause-renderer';
import { DuckDbBlendedQueryBuilder } from '../duckdb/services/duckdb-blended-query.builder';
import { DuckDbClauseRenderer } from '../duckdb/services/duckdb-clause-renderer';
import { RedshiftBlendedQueryBuilder } from '../redshift/services/redshift-blended-query-builder';
import { RedshiftClauseRenderer } from '../redshift/services/redshift-clause-renderer';
import { SnowflakeBlendedQueryBuilder } from '../snowflake/services/snowflake-blended-query-builder';
import { SnowflakeClauseRenderer } from '../snowflake/services/snowflake-clause-renderer';
import { AbstractBlendedQueryBuilder } from './abstract-blended-query-builder';
import { ResolvedRelationshipChain } from './blended-query-builder.interface';
import { buildBlendedFieldIndex } from '../../services/blended-field-index';
import { buildFormulaOwnerPlan } from '../../calculated-fields/formula-owner-plan';
import type { CalculatedFieldPlan } from '../utils/sql-clause-renderer';
import {
  createBuildContext,
  makeChain,
  makeRelationship,
  routedRules,
} from './__fixtures__/blended-query-builder-fixtures';

const DIALECTS: {
  name: string;
  builder: () => AbstractBlendedQueryBuilder;
  /** How the BUILDER quotes an identifier — bare when safe, except on Snowflake. */
  id: (name: string) => string;
  /** This dialect's own spelling of the BOOL_OR dedup. */
  boolOr: (ref: string) => string;
  /** A float type this dialect declares, so a comparison and a sort cast to it. */
  declaredFloat: string;
}[] = [
  {
    name: 'BigQuery',
    builder: () => new BigQueryBlendedQueryBuilder(new BigQueryClauseRenderer()),
    id: n => n,
    boolOr: r => `LOGICAL_OR(${r})`,
    declaredFloat: 'FLOAT',
  },
  {
    name: 'Athena',
    builder: () => new AthenaBlendedQueryBuilder(new AthenaClauseRenderer()),
    id: n => n,
    boolOr: r => `bool_or(${r})`,
    declaredFloat: 'DOUBLE',
  },
  {
    name: 'Snowflake',
    builder: () => new SnowflakeBlendedQueryBuilder(new SnowflakeClauseRenderer()),
    id: n => `"${n}"`,
    boolOr: r => `BOOLOR_AGG(${r})`,
    declaredFloat: 'FLOAT',
  },
  {
    name: 'Redshift',
    builder: () => new RedshiftBlendedQueryBuilder(new RedshiftClauseRenderer()),
    id: n => n,
    boolOr: r => `bool_or(${r})`,
    declaredFloat: 'DOUBLE PRECISION',
  },
  {
    name: 'Databricks',
    builder: () => new DatabricksBlendedQueryBuilder(new DatabricksClauseRenderer()),
    id: n => n,
    boolOr: r => `bool_or(${r})`,
    declaredFloat: 'DOUBLE',
  },
  {
    name: 'DuckDB',
    builder: () => new DuckDbBlendedQueryBuilder(new DuckDbClauseRenderer()),
    id: n => n,
    boolOr: r => `bool_or(${r})`,
    declaredFloat: 'DOUBLE',
  },
];

// Contact (A) joins User (B, alias `user`) on contact_id. B's `is_activated` is BOOLEAN, deduped
// with BOOL_OR. Report: createdAt | user__is_activated.
const buildContext = createBuildContext('contact_table');

const userChain = (rawColumns = ['activated_at']): ResolvedRelationshipChain =>
  makeChain({
    relationship: makeRelationship({
      id: 'rel-user',
      targetAlias: 'user',
      joinConditions: [{ sourceFieldName: 'contact_id', targetFieldName: 'contact_id' }],
    }),
    targetTableReference: 'user_table',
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
    calculatedColumns: [
      {
        outputName: 'is_activated',
        type: 'BOOLEAN',
        formula: '{{ref field="activated_at"}} IS NOT NULL',
        level: 'column',
      },
    ],
    rawColumns,
  });

const userFieldIndex = buildBlendedFieldIndex({
  blendedFields: [
    {
      name: 'user__is_activated',
      aliasPath: 'user',
      originalFieldName: 'is_activated',
      type: 'BOOLEAN',
      sourceFieldType: 'BOOLEAN',
    },
  ],
  availableSources: [{ aliasPath: 'user', isIncluded: true }],
} as never);

describe('a row-level calculated field of a joined Data Mart — every dialect', () => {
  describe.each(DIALECTS)('$name', d => {
    const expression = `${d.id('activated_at')} IS NOT NULL`;
    /** One CTE's body — Snowflake quotes every CTE name, the rest leave a safe one bare. */
    const cteBody = (sql: string, name: string): string => {
      const start = sql.indexOf(`${d.id(name)} AS (`);
      expect(start).toBeGreaterThanOrEqual(0);
      return sql.slice(start, sql.indexOf('\n  )', start));
    };

    it('computes the field in user_raw and collapses it like a joined column', () => {
      const { sql } = d
        .builder()
        .buildBlendedQuery(buildContext([userChain()], ['createdAt', 'user__is_activated']));

      expect(cteBody(sql, 'user_raw')).toContain(
        `    SELECT\n` +
          `      ${d.id('activated_at')},\n` +
          `      ${d.id('contact_id')},\n` +
          `      ${expression} AS ${d.id('is_activated')}\n` +
          `    FROM user_table`
      );
      expect(cteBody(sql, 'user')).toContain(
        `${d.boolOr(d.id('is_activated'))} AS ${d.id('user__is_activated')}`
      );
      expect(sql).toContain(`${d.id('user')}.${d.id('user__is_activated')}`);
      // A's own CTE never reads B's computed column.
      expect(cteBody(sql, 'main')).not.toContain('is_activated');
    });

    it('compares the formula in a slice on the computed field', () => {
      const { sql } = d.builder().buildBlendedQuery({
        ...buildContext([userChain()], ['createdAt', 'user__is_activated']),
        fieldIndex: userFieldIndex,
        filters: [
          { column: 'user__is_activated', operator: 'eq', value: true, placement: 'pre-join' },
        ],
      });
      const raw = cteBody(sql, 'user_raw');
      const where = raw.slice(raw.indexOf('WHERE'));

      expect(where).toContain(`(${expression})`);
      expect(where).not.toContain(d.id('is_activated'));
    });

    it('puts the formula before * when a nested column forces SELECT *', () => {
      const { sql } = d
        .builder()
        .buildBlendedQuery(
          buildContext(
            [userChain(['activated_at', 'profile.country'])],
            ['createdAt', 'user__is_activated']
          )
        );

      expect(cteBody(sql, 'user_raw')).toContain(
        `SELECT ${expression} AS ${d.id('is_activated')}, * FROM user_table`
      );
    });
  });
});

// User joins Org (C, alias `org`) on user_id.
const orgChain = (): ResolvedRelationshipChain =>
  makeChain({
    relationship: makeRelationship({
      id: 'rel-org',
      targetAlias: 'org',
      joinConditions: [{ sourceFieldName: 'user_id', targetFieldName: 'user_id' }],
    }),
    targetTableReference: 'org_table',
    parentAlias: 'user',
    blendedFields: [],
    rawColumns: ['org_id'],
  });

/** A joined metric of User, as the expansion gives it: User wrote all of its text. */
const userMetric = (outputName: string, formula: string): CalculatedFieldPlan => ({
  outputName,
  type: 'FLOAT',
  formula,
  level: 'metric',
  formulaOwnership: buildFormulaOwnerPlan(formula, n => ['COUNT', 'SUM'].includes(n.toUpperCase())),
  formulaOrigins: [{ start: 0, end: formula.length, path: 'user' }],
});

describe('an aggregate-level calculated field of a joined Data Mart — every dialect', () => {
  describe.each(DIALECTS)('$name', d => {
    const ref = (table: string, column: string): string => `${d.id(table)}.${d.id(column)}`;
    const cteBody = (sql: string, name: string): string => {
      const start = sql.indexOf(`${d.id(name)} AS (`);
      expect(start).toBeGreaterThanOrEqual(0);
      return sql.slice(start, sql.indexOf('\n  )', start));
    };
    const normalize = (sql: string): string => sql.replace(/\s+/g, ' ');

    it('counts the users of each group in a sleeve over user_raw (spec 3.3)', () => {
      const formula =
        'COUNT({{ref path="user" field="activated_at"}}) * 1.0 / ' +
        'NULLIF(COUNT({{ref path="user" field="user_id"}}), 0)';
      const { sql } = d.builder().buildBlendedQuery({
        ...buildContext([userChain(['activated_at', 'user_id'])], ['createdAt']),
        calculatedFields: [userMetric('user__activation_rate', formula)],
      });
      const sleeve = normalize(cteBody(sql, 'sleeve_fx_user__activation_rate_0'));

      expect(sleeve).toContain(`${ref('user_raw', '__owox_rid')} AS ${d.id('_oid')}`);
      expect(sleeve).toContain(`${ref('user_raw', 'contact_id')} AS ${d.id('_oid_key_0')}`);
      expect(sleeve).toContain(
        `CASE WHEN ${ref('user_raw', 'contact_id')} IS NOT NULL AND ` +
          `(${ref('user_raw', 'activated_at')}) IS NOT NULL THEN 1 END AS ${d.id('_val')}`
      );
      expect(sleeve).toContain(`COUNT(${d.id('_val')}) AS ${d.id('_fx_user__activation_rate_0')}`);
      expect(normalize(cteBody(sql, 'sleeve_fx_user__activation_rate_1'))).toContain(
        `(${ref('user_raw', 'user_id')}) IS NOT NULL THEN 1 END`
      );
      expect(cteBody(sql, 'user_raw')).toContain('__owox_rid');
      expect(sql).toContain(' * 1.0 / NULLIF(COALESCE(');
    });

    it('writes an apostrophe of the formula text in the spelling of the warehouse', () => {
      const formula = `COUNT(NULLIF({{ref path="user" field="activated_at"}}, 'it''s'))`;
      const { sql } = d.builder().buildBlendedQuery({
        ...buildContext([userChain(['activated_at'])], ['createdAt']),
        calculatedFields: [userMetric('user__activated', formula)],
      });

      expect(sql).toContain(d.name === 'Databricks' ? String.raw`'it\'s'` : `'it''s'`);
    });

    // A filtered and sorted FLOAT ratio: HAVING and ORDER BY compare one spliced expression.
    it('filters and sorts a joined metric by its sleeve pulls', () => {
      const formula =
        'COUNT({{ref path="user" field="activated_at"}}) * 1.0 / ' +
        'NULLIF(COUNT({{ref path="user" field="user_id"}}), 0)';
      const metric = { ...userMetric('user__activation_rate', formula), type: d.declaredFloat };
      const { sql } = d.builder().buildBlendedQuery({
        ...buildContext([userChain(['activated_at', 'user_id'])], ['createdAt']),
        calculatedFields: [metric],
        calculatedFilterMetrics: [metric],
        filters: routedRules([
          { column: 'user__activation_rate', operator: 'gt', value: 0.5, clause: 'having' },
        ]),
        sort: [{ column: 'user__activation_rate', direction: 'desc' }],
      });
      const orderBy = sql.slice(sql.indexOf('\nORDER BY\n  ') + '\nORDER BY\n  '.length);
      const sorted = orderBy.slice(0, orderBy.lastIndexOf(' DESC'));

      expect(sorted).toContain(
        `${ref('sleeve_fx_user__activation_rate_1', '_fx_user__activation_rate_1')}), 0), 0)`
      );
      expect(sorted).not.toContain('COUNT(');
      expect(sql).toContain(`\nHAVING ${sorted} > `);
    });

    it('counts the users with an org for User’s COUNT over Org', () => {
      const { sql } = d.builder().buildBlendedQuery({
        ...buildContext([userChain(), orgChain()], ['createdAt']),
        calculatedFields: [
          userMetric('user__with_org', 'COUNT({{ref path="user.org" field="org_id"}})'),
        ],
      });
      const sleeve = normalize(cteBody(sql, 'sleeve_fx_user__with_org_0'));

      expect(sleeve).toContain(`${ref('user_raw', '__owox_rid')} AS ${d.id('_oid')}`);
      expect(sleeve).toContain(
        `CASE WHEN ${ref('user_org_raw', 'user_id')} IS NOT NULL AND ` +
          `(${ref('user_org_raw', 'org_id')}) IS NOT NULL THEN 1 END AS ${d.id('_val')}`
      );
      expect(sleeve).toContain(
        `LEFT JOIN ${d.id('user_org_raw')} ON ${ref('user_raw', 'user_id')} = ${ref('user_org_raw', 'user_id')}`
      );
      expect(cteBody(sql, 'user_raw')).toContain('__owox_rid');
      expect(cteBody(sql, 'user_org_raw')).not.toContain('__owox_rid');
    });

    /** A's own COUNT over `<path>.<field>`, with `wrap` around the reference. */
    const ownCount = (
      outputName: string,
      path: string,
      field: string,
      wrap: (ref: string) => string
    ): CalculatedFieldPlan => {
      const formula = `COUNT(${wrap(`{{ref path="${path}" field="${field}"}}`)})`;
      return {
        outputName,
        type: 'FLOAT',
        formula,
        level: 'metric',
        formulaOwnership: buildFormulaOwnerPlan(formula, n => n.toUpperCase() === 'COUNT'),
      };
    };
    const ownCountsSql = (calculatedFields: CalculatedFieldPlan[]): string => {
      const org: ResolvedRelationshipChain = {
        ...orgChain(),
        blendedFields: [
          {
            targetFieldName: 'org_id',
            outputAlias: 'user_org__org_id',
            aggregateFunction: 'MAX',
            isHidden: false,
          },
        ],
      };
      return d.builder().buildBlendedQuery({
        ...buildContext([userChain(), org], ['createdAt']),
        fieldIndex: buildBlendedFieldIndex({
          blendedFields: [
            {
              name: 'user__is_activated',
              aliasPath: 'user',
              originalFieldName: 'is_activated',
              type: 'BOOLEAN',
            },
            {
              name: 'user_org__org_id',
              aliasPath: 'user.org',
              originalFieldName: 'org_id',
              type: 'STRING',
            },
          ],
          availableSources: [
            { aliasPath: 'user', isIncluded: true },
            { aliasPath: 'user.org', isIncluded: true },
          ],
        } as never),
        calculatedFields,
      }).sql;
    };

    // User's join key marks a contact with a user; Org's presence is carried up through User.
    it('counts in place only the contacts with a user, and with an org', () => {
      const coalesce = (r: string) => `COALESCE(${r}, 0)`;
      const sql = ownCountsSql([
        ownCount('with_user', 'user', 'is_activated', coalesce),
        ownCount('with_org', 'user.org', 'org_id', coalesce),
      ]);
      const has = d.id('__owox_has_user_org');

      expect(sql).toContain(
        `COUNT(CASE WHEN ${ref('user', 'contact_id')} IS NOT NULL THEN ` +
          `COALESCE(${ref('user', 'user__is_activated')}, 0) END)`
      );
      expect(sql).toContain(
        `COUNT(CASE WHEN ${ref('user', '__owox_has_user_org')} IS NOT NULL THEN ` +
          `COALESCE(${ref('user', 'user_org__org_id')}, 0) END)`
      );
      expect(cteBody(sql, 'user_org')).toContain(`1 AS ${has}`);
      expect(cteBody(sql, 'user_joined')).toContain(ref('user_org', '__owox_has_user_org'));
      expect(cteBody(sql, 'user')).toContain(`MAX(${has}) AS ${has}`);
    });

    // A roll-up of no values can be '' on some warehouses, so a plain COUNT keeps the report's render.
    it('keeps a plain COUNT over a field two joins deep as the report renders it', () => {
      const sql = ownCountsSql([
        ownCount('orgs', 'user.org', 'org_id', r => r),
        ownCount('orgs_wrapped', 'user.org', 'org_id', r => ` ((${r})) `),
      ]);

      expect(sql).toContain(`COUNT(${ref('user', 'user_org__org_id')}) AS `);
      expect(sql).toContain(`COUNT( ((${ref('user', 'user_org__org_id')})) ) AS `);
      expect(sql).not.toContain('CASE WHEN');
      expect(sql).not.toContain('__owox_has_');
    });
  });
});
