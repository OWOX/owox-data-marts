import { DataStorageType, isBigQuery } from '../data-storage-types/enums/data-storage-type.enum';
import { insideRanges, lexSql, type SqlLexingOptions } from './sql-lexing';

/**
 * A reference to another Data Mart inside a SQL Data Mart's query, written as
 * `[Title](dm:<id>)` in place of a table name:
 *
 *   SELECT * FROM [Orders](dm:96c33880-70e3-4151-9a07-ae379c994898) WHERE order_type = 'Retail'
 *
 * The id is what the reference points at; the title is a label for the reader, refreshed from the
 * referenced Data Mart whenever the query is saved. Nothing is resolved here — see
 * `DataMartSqlReferenceResolver` for how a reference becomes SQL the warehouse can run.
 */
export interface DataMartSqlReference {
  /** The referenced Data Mart's id, lower-cased. */
  id: string;
  /** The label as written, with escapes removed. */
  title: string;
  /** Offset of the opening `[`. */
  start: number;
  /** Offset just past the closing `)`. */
  end: number;
}

const ID_PATTERN = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

/** Cheap pre-check: every reference contains this marker, so text without it has none. */
export const REFERENCE_MARKER = '](dm:';

/** Stands for the table name of the Data Mart in SQL. */
export const DATA_MART_TABLE_MACRO = '${DATA_MART_TABLE}';

// A title may hold any character except a line break; `\`, `[` and `]` are backslash-escaped. The
// id is optional so that text without one is read once, not again from every `\[` inside it.
const referencePattern = () =>
  new RegExp(String.raw`\[((?:\\.|[^\\\[\]\r\n])*)(?:\]\(dm:(${ID_PATTERN})\))?`, 'g');

export type ParseDataMartReferencesOptions = SqlLexingOptions;

/** Lexing rules for SQL written for `storageType`. */
export function sqlLexingOptionsFor(storageType: DataStorageType): SqlLexingOptions {
  const bigQuery = isBigQuery(storageType);
  const snowflake = storageType === DataStorageType.SNOWFLAKE;
  const duckDb = storageType === DataStorageType.DUCKDB;
  return {
    hashLineComments: bigQuery,
    tripleQuotedStrings: bigQuery,
    slashLineComments: snowflake,
    // ponytail: DuckDB also has `$tag$…$tag$`; the scanner reads only `$$…$$`.
    dollarQuotedStrings: snowflake || duckDb,
    backslashIsLiteral: storageType === DataStorageType.AWS_ATHENA || duckDb,
  };
}

/**
 * Finds the Data Mart references in `sql`, in order. References inside string literals,
 * comments and quoted identifiers are not references and are skipped.
 */
export function parseDataMartReferences(
  sql: string,
  options: ParseDataMartReferencesOptions = {}
): DataMartSqlReference[] {
  if (!sql.includes(REFERENCE_MARKER)) return [];

  const candidates: DataMartSqlReference[] = [];
  for (const match of sql.matchAll(referencePattern())) {
    if (!match[2]) continue;
    const start = match.index ?? 0;
    candidates.push({
      id: match[2].toLowerCase(),
      title: unescapeTitle(match[1]),
      start,
      end: start + match[0].length,
    });
  }
  if (candidates.length === 0) return [];

  // The title is free text: an apostrophe in `[O'Brien orders](dm:…)` must not open a string
  // literal for the scanner. Blank every candidate out before lexing, keeping offsets intact.
  const { nonCode } = lexSql(maskDataMartReferences(sql, candidates), options);
  const isExcluded = insideRanges(nonCode);

  return candidates.filter(candidate => !isExcluded(candidate.start));
}

export function hasDataMartReferences(
  sql: string,
  options: ParseDataMartReferencesOptions = {}
): boolean {
  return parseDataMartReferences(sql, options).length > 0;
}

type ReferenceRange = Pick<DataMartSqlReference, 'start' | 'end'>;

/** `sql` with every given reference blanked out, offsets unchanged. References must come in order. */
export function maskDataMartReferences(sql: string, references: readonly ReferenceRange[]): string {
  return withTexts(
    sql,
    references,
    references.map(ref => ' '.repeat(ref.end - ref.start))
  );
}

/** `sql` with each reference, given in order, replaced by the text at the same index. */
function withTexts(
  sql: string,
  references: readonly ReferenceRange[],
  texts: readonly string[]
): string {
  const parts: string[] = [];
  let end = 0;
  references.forEach((ref, index) => {
    parts.push(sql.slice(end, ref.start), texts[index]);
    end = ref.end;
  });
  return parts.join('') + sql.slice(end);
}

/** Writes a reference in its canonical form. */
export function serializeDataMartReference(reference: { id: string; title: string }): string {
  return `[${escapeTitle(reference.title)}](dm:${reference.id.toLowerCase()})`;
}

/**
 * Replaces each reference with the text `render` returns for it. References must come from
 * {@link parseDataMartReferences} on the same `sql`. They are rendered one at a time, in order:
 * a renderer that fails stops the rest.
 */
export async function replaceDataMartReferences(
  sql: string,
  references: readonly DataMartSqlReference[],
  render: (reference: DataMartSqlReference, index: number) => Promise<string> | string
): Promise<string> {
  const rendered: string[] = [];
  for (const [index, ref] of references.entries()) {
    rendered.push(await render(ref, index));
  }
  return withTexts(sql, references, rendered);
}

/**
 * Last line of defence for code that hands a SQL Data Mart's query to a warehouse: a reference
 * that reached this point was never resolved, and the warehouse would reject it with a confusing
 * syntax error. Failing here names the actual problem.
 */
export function assertNoDataMartReferences(
  sql: string,
  where: string,
  options: ParseDataMartReferencesOptions = {}
): void {
  if (hasDataMartReferences(sql, options)) {
    throw new Error(
      `${where}: the SQL still contains a Data Mart reference ([Title](dm:<id>)). ` +
        'References must be resolved before the query reaches the storage.'
    );
  }
}

function unescapeTitle(raw: string): string {
  return raw.replace(/\\(.)/g, '$1');
}

function escapeTitle(title: string): string {
  return title
    .replace(/[\r\n]+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

/**
 * How deep references may nest: B → A → … A query this deep is rarely intentional, and every
 * level adds the referenced query's full text to the one the warehouse receives.
 */
export const MAX_DATA_MART_REFERENCE_DEPTH = 10;

/**
 * The longest SQL resolving may produce, in characters. Each reference adds the referenced query's
 * full text, so a few references per level grow it exponentially with depth. The strictest
 * warehouse limits are 256 KB (AWS Athena) and 1 MB (Google BigQuery, Snowflake): a longer query
 * fails there anyway, and building one could exhaust the server's memory first.
 */
export const MAX_RESOLVED_SQL_LENGTH = 1_000_000;

/**
 * A SQL definition's query for storage code to run, checked for unresolved references. Storage
 * code receives definitions that were resolved upstream; this catches a path that skipped that.
 */
export function resolvedSqlQueryOf(
  definition: { sqlQuery: string },
  storageType: DataStorageType
): string {
  assertNoDataMartReferences(
    definition.sqlQuery,
    `${storageType} query builder`,
    sqlLexingOptionsFor(storageType)
  );
  return definition.sqlQuery;
}
