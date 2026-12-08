import { scanSql } from '../../../calculated-fields/sql-token-scanner';
import { sqlLexingOptionsFor } from '../../../sql-references/data-mart-sql-reference';
import { DataStorageType } from '../../enums/data-storage-type.enum';
import { SqlParameter } from '../../utils/sql-clause-renderer';

/**
 * Formats a value as a BigQuery SQL literal. Strings are single-quoted with
 * backslash escaping (the backslash is escaped FIRST so a `'` cannot break out
 * of the literal — this escaping is the only thing standing between user input
 * and SQL injection in the inlined SQL). Date/time values arrive as strings and
 * are wrapped in `CAST(... AS <type>)` by the renderer, so a bare string literal
 * inside the cast is correct.
 */
function formatBigQueryLiteral(value: string | number | boolean | null): string {
  if (value === null) return 'NULL';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r');
  return `'${escaped}'`;
}

/**
 * Substitutes BigQuery named placeholders (`@name`) with their literal values,
 * producing a static, self-contained SQL string for paths that cannot carry
 * runtime query parameters — a copied data-mart SQL definition or a "generated
 * SQL" preview. Date/time placeholders are already wrapped as `CAST(@p AS <type>)`
 * by the renderer, so inlining a string value yields a valid `CAST('...' AS DATE)`.
 *
 * `@name` inside a string literal, quoted identifier or comment is left intact — only real
 * parameter markers (matched against the supplied param names) are substituted.
 */
export function inlineBigQueryNamedParams(sql: string, params: SqlParameter[] | undefined): string {
  if (!params || params.length === 0) return sql;
  const byName = new Map(params.map(p => [p.name, p.value] as const));
  const substituted = new Set<string>();
  const tokens = scanSql(sql, sqlLexingOptionsFor(DataStorageType.GOOGLE_BIGQUERY));
  let result = '';
  let copied = 0;
  for (let k = 0; k + 1 < tokens.length; k++) {
    const at = tokens[k];
    const name = tokens[k + 1];
    if (at.kind !== 'punct' || at.value !== '@') continue;
    if (name.kind !== 'word' || name.start !== at.end || !byName.has(name.value)) continue;
    result += sql.slice(copied, at.start) + formatBigQueryLiteral(byName.get(name.value)!);
    copied = name.end;
    substituted.add(name.value);
    k++;
  }
  result += sql.slice(copied);
  if (substituted.size !== byName.size) {
    throw new Error(
      `inlineBigQueryNamedParams: ${byName.size} param(s) supplied but ${substituted.size} ` +
        `placeholder(s) were substituted — every param must appear exactly once in the SQL`
    );
  }
  return result;
}
