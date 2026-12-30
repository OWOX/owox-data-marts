import { Injectable } from '@nestjs/common';
import { RenderedClause, SqlClauseRenderer } from '../../utils/sql-clause-renderer';
import { FilterRule } from '../../../dto/schemas/filter-config.schema';
import { DateTruncUnit } from '../../../dto/schemas/date-trunc-config.schema';
import { escapeDatabricksIdentifier } from '../utils/databricks-identifier.utils';
import { scanSql } from '../../../calculated-fields/sql-token-scanner';
import { DatabricksFieldType } from '../enums/databricks-field-type.enum';

/**
 * Formats a value as a Databricks (Spark SQL) literal. The renderer inlines every value
 * (params: []), so this escaping is the ONLY injection barrier. Spark reads a backslash as
 * an escape character and `\'` as an apostrophe, but drops `''` (measured), so a backslash
 * is doubled BEFORE a single quote gets its backslash. The doubling also lets a user's regex
 * metacharacter (`\d`) survive the string-literal layer into RLIKE.
 */
function formatDatabricksLiteral(value: string | number | boolean | null): string {
  if (value === null) return 'NULL';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`Non-finite numeric filter value: ${String(value)}`);
    }
    return String(value);
  }
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/**
 * Databricks renderer (option B). Inlines every value as a literal — fragments always
 * return params: []. Substring/affix matchers use Spark `contains`/`startswith`/`endswith`
 * (never LIKE) so user %/_ stay literal; regex uses infix `RLIKE` (Spark partial match).
 * Date/time value comparisons get a defensive CAST to the column type.
 */
@Injectable()
export class DatabricksClauseRenderer extends SqlClauseRenderer {
  // Databricks date/time types that take a defensive CAST around the inlined literal.
  private static readonly DATE_CAST_TYPES = new Set(['DATE', 'TIMESTAMP', 'TIMESTAMP_NTZ']);

  protected quoteIdentifier(name: string): string {
    return escapeDatabricksIdentifier(name);
  }

  // A formula writes an apostrophe as '', which Databricks drops. A raw literal, r'…', and one that
  // already has a backslash stay as they are.
  public override formulaText(formula: string): string {
    let text = formula;
    for (const { kind, value, start, end } of scanSql(formula)) {
      if (kind !== 'string' || !/^'(?:[^'\\]|'')*'$/.test(value)) continue;
      if (/\br$/i.test(formula.slice(0, start))) continue;
      text = `${text.slice(0, start)}'${value.slice(1, -1).replace(/''/g, "\\'")}'${text.slice(end)}`;
    }
    return text;
  }

  public override textCastType(): string {
    return 'STRING';
  }

  // Spark SQL answers to its own vocabulary, so the integer entries are identities. Two are not:
  // a bare DECIMAL is (10,0) here and would truncate every fraction, and Spark's FLOAT is 32-bit —
  // `12.75` was measured through DOUBLE, and a formula returning a double today would silently
  // round to ~7 significant digits under a FLOAT target. A cast may widen a declared float; it must
  // never narrow one.
  private static readonly CAST_TYPE_BY_DECLARED_TYPE: ReadonlyMap<string, string> = new Map([
    [DatabricksFieldType.TINYINT, 'TINYINT'],
    [DatabricksFieldType.SMALLINT, 'SMALLINT'],
    [DatabricksFieldType.INT, 'INT'],
    [DatabricksFieldType.BIGINT, 'BIGINT'],
    [DatabricksFieldType.FLOAT, 'DOUBLE'],
    [DatabricksFieldType.DOUBLE, 'DOUBLE'],
    [DatabricksFieldType.DECIMAL, 'DECIMAL(38,18)'],
  ]);

  public override castTypeForDeclaredType(declaredType: string): string | undefined {
    return DatabricksClauseRenderer.CAST_TYPE_BY_DECLARED_TYPE.get(
      declaredType.trim().toUpperCase()
    );
  }

  protected validateFragment(clause: RenderedClause): void {
    if (clause.params.length !== 0) {
      throw new Error(
        `DatabricksClauseRenderer must inline all values, but a fragment emitted ` +
          `${clause.params.length} param(s): "${clause.sql}".`
      );
    }
  }

  // `valueCastType` is the declared type a Calculated Field's comparison imposes —
  // disjoint from the date set above, since it is only ever a numeric target.
  private litCast(
    value: string | number | boolean | null,
    columnType?: string,
    valueCastType?: string
  ): string {
    const l = formatDatabricksLiteral(value);
    const castType =
      valueCastType ??
      (columnType && DatabricksClauseRenderer.DATE_CAST_TYPES.has(columnType)
        ? columnType
        : undefined);
    return castType ? `CAST(${l} AS ${castType})` : l;
  }

  protected override renderPercentile(p: 25 | 50 | 75 | 95, columnRef: string): string {
    return `PERCENTILE_CONT(${p / 100}) WITHIN GROUP (ORDER BY ${columnRef})`;
  }

  // CAST to STRING so collect_list/array_join is valid on a non-string column (e.g. a DATE).
  protected override renderStringAgg(columnRef: string): string {
    return `array_join(collect_list(CAST(${columnRef} AS STRING)), ', ')`;
  }

  // With a time zone, FROM_UTC_TIMESTAMP(col, 'tz') shifts the value before truncation.
  protected override renderDateTrunc(
    columnRef: string,
    unit: DateTruncUnit,
    timeZone?: string
  ): string {
    this.assertSafeDateTrunc(unit, timeZone);
    const expr = timeZone ? `FROM_UTC_TIMESTAMP(${columnRef}, '${timeZone}')` : columnRef;
    return `DATE_TRUNC('${unit}', ${expr})`;
  }

  // Spark trim() strips only the space character by default; the BOTH … FROM form
  // with an explicit set makes tab/CR/LF-only cells blank too, matching the other
  // dialects (#6779). Spark string literals interpret the \t/\n/\r escapes.
  protected override blankTrimmedExpression(columnRef: string): string {
    return `TRIM(BOTH ' \\t\\n\\r' FROM ${columnRef})`;
  }

  protected renderFilterFragment(
    rule: FilterRule,
    _paramName: string,
    col: string,
    columnType?: string,
    valueCastType?: string
  ): RenderedClause {
    const lit = (v: string | number | boolean | null): string =>
      this.litCast(v, columnType, valueCastType);
    // Text operators are validator-restricted to string columns: always a string literal.
    const text = (v: string | number | boolean | null): string =>
      formatDatabricksLiteral(String(v));
    switch (rule.operator) {
      case 'eq':
        return { sql: `${col} = ${lit(rule.value)}`, params: [] };
      // Null-inclusive: SQL `<>` drops NULLs (UNKNOWN). BI expectation is that
      // "is not X" keeps rows where the column is missing — keep them explicitly.
      // Portable form: Redshift has no IS DISTINCT FROM, so all engines share this.
      case 'neq':
        return { sql: `(${col} IS NULL OR ${col} <> ${lit(rule.value)})`, params: [] };
      case 'gt':
        return { sql: `${col} > ${lit(rule.value)}`, params: [] };
      case 'lt':
        return { sql: `${col} < ${lit(rule.value)}`, params: [] };
      case 'gte':
        return { sql: `${col} >= ${lit(rule.value)}`, params: [] };
      case 'lte':
        return { sql: `${col} <= ${lit(rule.value)}`, params: [] };
      case 'contains':
        return { sql: `contains(${col}, ${text(rule.value)})`, params: [] };
      case 'not_contains':
        // contains(NULL, …) is NULL, so bare NOT drops NULL rows; keep them.
        return {
          sql: `(${col} IS NULL OR NOT contains(${col}, ${text(rule.value)}))`,
          params: [],
        };
      case 'starts_with':
        return { sql: `startswith(${col}, ${text(rule.value)})`, params: [] };
      case 'ends_with':
        return { sql: `endswith(${col}, ${text(rule.value)})`, params: [] };
      case 'regex':
        // Spark RLIKE is partial-match (Java find() semantics), unlike Snowflake's
        // full-anchored RLIKE — so `^prefix` works like the other storages. Live-verified.
        return { sql: `${col} RLIKE ${text(rule.value)}`, params: [] };
      case 'not_regex':
        return {
          sql: `(${col} IS NULL OR NOT (${col} RLIKE ${text(rule.value)}))`,
          params: [],
        };
      case 'is_blank':
      case 'is_not_blank':
        return this.renderBlankFragment(rule.operator, col, columnType);
      // Legacy pair (#6779): accepted for saved configs, no longer offered by pickers.
      case 'is_empty':
        return { sql: `(${col} IS NULL OR ${col} = '')`, params: [] };
      case 'is_not_empty':
        return { sql: `(${col} IS NOT NULL AND ${col} <> '')`, params: [] };
      case 'is_null':
        return { sql: `${col} IS NULL`, params: [] };
      case 'is_not_null':
        return { sql: `${col} IS NOT NULL`, params: [] };
      case 'is_true':
        return { sql: `${col} = TRUE`, params: [] };
      case 'is_false':
        return { sql: `${col} = FALSE`, params: [] };
      case 'between':
        return {
          sql: `${col} BETWEEN ${lit(rule.value.from)} AND ${lit(rule.value.to)}`,
          params: [],
        };
      case 'in':
      case 'not_in':
        return this.renderInListWithLiterals(rule, col, lit);
      case 'relative_date':
        return { sql: this.renderRelativeDate(col, rule.value), params: [] };
    }
  }

  private renderRelativeDate(
    col: string,
    preset: Extract<FilterRule, { operator: 'relative_date' }>['value']
  ): string {
    // `n` is inlined into SQL; re-assert the integer locally (the injection barrier must
    // not live solely in the zod schema on the request path).
    if ('n' in preset && (!Number.isInteger(preset.n) || preset.n < 0)) {
      throw new Error(`Invalid relative_date n: ${String(preset.n)}`);
    }
    switch (preset.kind) {
      case 'today':
        return `${col} >= CURRENT_DATE AND ${col} < date_add(CURRENT_DATE, 1)`;
      case 'yesterday':
        return `${col} >= date_add(CURRENT_DATE, -1) AND ${col} < CURRENT_DATE`;
      case 'last_n_days':
        return (
          `${col} >= date_add(CURRENT_DATE, -${preset.n})` +
          ` AND ${col} < date_add(CURRENT_DATE, 1)`
        );
      case 'last_n_months':
        return (
          `${col} >= add_months(CURRENT_DATE, -${preset.n})` +
          ` AND ${col} < date_add(CURRENT_DATE, 1)`
        );
      // Includes today, mirroring last_n_days (both cover today plus n days out/back).
      case 'next_n_days':
        return `${col} >= CURRENT_DATE` + ` AND ${col} < date_add(CURRENT_DATE, ${preset.n + 1})`;
      // Spark trunc(date, 'WEEK') is fixed to Monday — ISO.
      case 'this_week':
        return (
          `${col} >= trunc(CURRENT_DATE, 'WEEK')` +
          ` AND ${col} < date_add(trunc(CURRENT_DATE, 'WEEK'), 7)`
        );
      case 'last_week':
        return (
          `${col} >= date_add(trunc(CURRENT_DATE, 'WEEK'), -7)` +
          ` AND ${col} < trunc(CURRENT_DATE, 'WEEK')`
        );
      case 'this_month':
        return (
          `${col} >= trunc(CURRENT_DATE, 'MONTH')` +
          ` AND ${col} < add_months(trunc(CURRENT_DATE, 'MONTH'), 1)`
        );
      case 'last_month':
        return (
          `${col} >= add_months(trunc(CURRENT_DATE, 'MONTH'), -1)` +
          ` AND ${col} < trunc(CURRENT_DATE, 'MONTH')`
        );
      case 'this_quarter':
        return (
          `${col} >= trunc(CURRENT_DATE, 'QUARTER')` +
          ` AND ${col} < add_months(trunc(CURRENT_DATE, 'QUARTER'), 3)`
        );
      case 'last_quarter':
        return (
          `${col} >= add_months(trunc(CURRENT_DATE, 'QUARTER'), -3)` +
          ` AND ${col} < trunc(CURRENT_DATE, 'QUARTER')`
        );
      case 'this_year':
        return (
          `${col} >= trunc(CURRENT_DATE, 'YEAR')` +
          ` AND ${col} < add_months(trunc(CURRENT_DATE, 'YEAR'), 12)`
        );
    }
  }
}
