import { scanSql, type SqlToken } from '../../calculated-fields/sql-token-scanner';
import { DataStorageType, isBigQuery } from '../../data-storage-types/enums/data-storage-type.enum';
import { escapeSnowflakeIdentifier } from '../../data-storage-types/snowflake/utils/snowflake-identifier.utils';
import {
  DATA_MART_TABLE_MACRO,
  REFERENCE_MARKER,
  sqlLexingOptionsFor,
} from '../../sql-references/data-mart-sql-reference';
import { isPunct, isWord } from '../../sql-references/sql-lexing';

export type RestrictedSql = { ok: true; sql: string } | { ok: false; reason: string };

/** `list`: GROUP BY, ORDER BY, WINDOW. `filter`: WHERE, HAVING, QUALIFY. `done`: after a query in brackets. */
type Clause = 'select' | 'from' | 'lateral view' | 'filter' | 'list' | 'limit' | 'values' | 'done';

type NameToken = SqlToken & { kind: 'word' | 'quotedIdentifier' };

interface NamePart {
  text: string;
  quoted: boolean;
}

class RefusedSqlError extends Error {}

const ALLOWED_PUNCTUATION = new Set('()[]{},.;:+-*/%=<>!|&^~');
const PLAIN_IDENTIFIER = /^[A-Za-z_][\w$]*$/;
const CLOSING: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
const MAX_DEPTH = 100;

const COMMA_CLAUSES: ReadonlySet<Clause> = new Set<Clause>(['select', 'list', 'values']);
const TAIL_KEYWORDS = new Set(['order', 'limit', 'offset', 'fetch']);
const SET_OPERATIONS = new Set(['union', 'except', 'intersect', 'minus']);
const FORBIDDEN_WORDS = new Set(['into', 'insert', 'update', 'delete', 'merge', 'table']);
/** After `(select` they show that `select` is a table name, as in `FROM (select TABLESAMPLE …)`. */
const TABLE_SUFFIXES = new Set(['tablesample', 'pivot', 'unpivot']);
const WORDS_AFTER_WITH = new Set(['offset', 'ordinality', 'time', 'local', 'rollup', 'cube']);
/** Words that change the meaning of the name after them, so a CTE cannot have such a name. */
const SOURCE_PREFIXES = new Set([
  'stream',
  'only',
  'unpivot',
  'lateral',
  'values',
  'table',
  'select',
  'from',
  'with',
]);
const STATEMENTS_IN_PARENTHESES =
  /^(pivot|unpivot|pivot_wider|pivot_longer|desc|describe|summarize|show|explain|call|graph)$/;

const ARRAY_COLUMN_SOURCE: Record<DataStorageType, string> = {
  [DataStorageType.GOOGLE_BIGQUERY]: ', UNNEST(t.items) AS item',
  [DataStorageType.LEGACY_GOOGLE_BIGQUERY]: ', UNNEST(t.items) AS item',
  [DataStorageType.SNOWFLAKE]: ', LATERAL FLATTEN(input => t.items) AS f',
  [DataStorageType.DATABRICKS]: ' LATERAL VIEW EXPLODE(t.items) e AS item',
  [DataStorageType.AWS_ATHENA]: ' CROSS JOIN UNNEST(t.items) AS u (item)',
  [DataStorageType.AWS_REDSHIFT]: ', UNNEST(t.items) AS u (item)',
  [DataStorageType.DUCKDB]: ', UNNEST(t.items) AS u (item)',
};
const ARRAY_SOURCES = new Set(['unnest', 'explode', 'posexplode', 'flatten', 'generate_series']);
const FUNCTIONS_WITH_FROM = new Set(['extract', 'trim', 'substring', 'substr', 'overlay']);
const BIGQUERY_FUNCTION_PREFIXES = new Set(['safe', 'net', 'hll_count']);
const FORBIDDEN_FUNCTIONS =
  /^(system\$.*|pg_.*|read_.*|ai_.*|http_.*|get_ddl|identifier|secret|try_secret|java_method|reflect|try_reflect|extract_semantic_categories|getenv|current_setting|query|query_table)$/;

const ONE_STATEMENT = 'Only one SELECT statement is allowed.';
const BRACKETS = 'The brackets of the query do not match.';
const NESTED_WITH = 'WITH is allowed only at the start of the query. Move all CTEs there.';
const FROM_POSITION = 'FROM is allowed only once in a SELECT, after its column list.';
const FUNCTION_PATH = 'Call functions by their plain name, without a schema and without quotes.';

/** Accepts SQL that reads only `tableName`, and returns it without comments. Refuses what it does not know. */
export function restrictSqlToTable(
  sql: string,
  tableName: string,
  storageType: DataStorageType
): RestrictedSql {
  try {
    if (!tableName.trim()) refuse('The table of the Data Mart is unknown.');
    const { text, tokens } = lexWithoutComments(sql, storageType);
    while (isPunct(tokens.at(-1), ';')) tokens.pop();
    if (tokens.length === 0) refuse('The query is empty.');
    new SingleTableQueryReader(tokens, tableName, storageType).readStatement();
    return { ok: true, sql: text.slice(tokens[0].start, tokens[tokens.length - 1].end) };
  } catch (error) {
    if (error instanceof RefusedSqlError) return { ok: false, reason: error.message };
    throw error;
  }
}

export function otherTableReason(tableName: string, storageType: DataStorageType): string {
  return `The query can read only ${nameInReports(tableName, storageType)}, its CTEs and subqueries. ${readArrayColumn(storageType)}`;
}

function readArrayColumn(storageType: DataStorageType): string {
  return `Read an array column as in: FROM table_name t${ARRAY_COLUMN_SOURCE[storageType]}.`;
}

function refuse(reason: string): never {
  throw new RefusedSqlError(reason);
}

function nameInReports(tableName: string, storageType: DataStorageType): string {
  return storageType === DataStorageType.SNOWFLAKE
    ? escapeSnowflakeIdentifier(tableName)
    : tableName;
}

function lexWithoutComments(sql: string, storageType: DataStorageType) {
  const options = sqlLexingOptionsFor(storageType);
  const pieces: string[] = [];
  let end = 0;
  for (const token of scanSql(sql, options)) {
    assertTerminated(token);
    if (token.kind !== 'comment') continue;
    pieces.push(sql.slice(end, token.start), ' ');
    end = token.end;
  }
  const text = pieces.join('') + sql.slice(end);
  // The dry run replaces both with other SQL after this check, also inside a string.
  if (text.includes(REFERENCE_MARKER) || text.includes(DATA_MART_TABLE_MACRO)) {
    refuse('Write the table name, not a Data Mart reference or a macro.');
  }
  const tokens = scanSql(text, options);
  tokens.forEach((token, index) => {
    assertTerminated(token);
    assertReadAlikeByWarehouse(tokens, index, storageType);
  });
  return { text, tokens: tokens.map(token => withDialectKind(token, storageType)) };
}

function assertTerminated(token: SqlToken): void {
  if (token.unterminated) refuse('A literal, a comment or a quoted name has no end.');
}

/** Refuses text that a warehouse can split into other tokens than the scanner does. */
function assertReadAlikeByWarehouse(
  tokens: readonly SqlToken[],
  index: number,
  type: DataStorageType
): void {
  const { kind, value, start } = tokens[index];
  const [quote] = value;
  if (kind === 'comment') refuse('Remove the comments from the query.');
  if (kind === 'punct') assertPunctuation(tokens, index, type);
  if (kind !== 'string' && kind !== 'quotedIdentifier') return;

  if (kind === 'quotedIdentifier' && value.includes('\\') && !(isBigQuery(type) && quote === '"')) {
    refuse('A backslash in a quoted name is not allowed.');
  }
  const previous = tokens[index - 1];
  const hasPrefix = previous?.kind === 'word' && previous.end === start;
  if (hasPrefix && value.includes('\\') && !isBigQuery(type)) {
    refuse('A backslash in a string with a prefix is not allowed. Use a string without a prefix.');
  }
  if (isBigQuery(type) && !value.startsWith(quote.repeat(3)) && hasDoubledQuote(value)) {
    refuse('Use a backslash, not a doubled quote, to escape a quote.');
  }
}

function hasDoubledQuote(value: string): boolean {
  return value.slice(1, -1).replace(/\\[^]/g, '').includes(value[0]);
}

function assertPunctuation(
  tokens: readonly SqlToken[],
  index: number,
  type: DataStorageType
): void {
  const { value } = tokens[index];
  // BigQuery uses braces for graph queries, not for values.
  if (!ALLOWED_PUNCTUATION.has(value) || (value === '{' && isBigQuery(type))) {
    refuse('Outside strings and quoted names, use only ASCII letters, digits and usual operators.');
  }
  const isPipe = value === '|' && isPunct(tokens[index + 1], '>');
  const isChain =
    value === '-' && isPunct(tokens[index + 1], '>') && isPunct(tokens[index + 2], '>');
  if (isPipe || isChain) refuse('The operators |> and ->> are not allowed.');
}

function withDialectKind(token: SqlToken, type: DataStorageType): SqlToken {
  if (token.kind !== 'quotedIdentifier') return token;
  const quotesWithBacktick = isBigQuery(type) || type === DataStorageType.DATABRICKS;
  if (token.value[0] === (quotesWithBacktick ? '`' : '"')) return token;
  if (quotesWithBacktick) return { ...token, kind: 'string' };
  return refuse('Use double quotes, not backticks, for quoted names.');
}

/** Recursive reader: one method per construct, each leaves `index` after what it read. */
class SingleTableQueryReader {
  private index = 0;
  private depth = 0;
  private readonly visibleCtes = new Set<string>();
  private readonly aliases = new Set<string>();
  private readonly table: NamePart[];

  constructor(
    private readonly tokens: readonly SqlToken[],
    private readonly tableName: string,
    private readonly storageType: DataStorageType
  ) {
    this.table = tableNameParts(nameInReports(tableName, storageType));
  }

  readStatement(): void {
    if (this.keyword() === 'with') this.readCtes();
    else if (this.keyword() !== 'select' && !isPunct(this.token(), '(')) refuse(ONE_STATEMENT);
    this.readQuery();
    if (this.token()) refuse(isPunct(this.token(), ')') ? BRACKETS : ONE_STATEMENT);
  }

  private readCtes(): void {
    do {
      this.index++;
      if (this.keyword() === 'recursive') refuse('WITH RECURSIVE is not allowed.');
      const name = this.token();
      if (!isName(name) || SOURCE_PREFIXES.has(namePart(name).text.toLowerCase())) {
        refuse('Give each CTE a name that is not an SQL keyword.');
      }
      this.index++;
      if (isPunct(this.token(), '(')) this.readBrackets();
      if (this.keyword() !== 'as' || !isPunct(this.token(1), '(')) {
        refuse('Write each CTE as: name AS (SELECT ...).');
      }
      this.index++;
      this.readQueryInParentheses();
      this.visibleCtes.add(this.nameKey(name));
    } while (isPunct(this.token(), ','));
  }

  private readQueryInParentheses(): void {
    this.open();
    this.readQuery();
    this.close(')');
  }

  /** Reads SELECT statements joined by set operations, up to the end or an unmatched `)`. */
  private readQuery(): void {
    do {
      if (isPunct(this.token(), '(')) {
        this.readQueryInParentheses();
        this.readClauses('done');
      } else {
        const keyword = this.keyword();
        if (keyword === 'with') refuse(NESTED_WITH);
        if (!this.startsQuery(keyword)) refuse(ONE_STATEMENT);
        this.index++;
        this.readClauses(keyword);
      }
    } while (this.takeSetOperation());
  }

  private takeSetOperation(): boolean {
    if (!this.isSetOperation()) return false;
    this.index++;
    if (this.keyword() === 'all' || this.keyword() === 'distinct') this.index++;
    return true;
  }

  private isSetOperation(): boolean {
    // `* EXCEPT (…)` removes columns.
    return SET_OPERATIONS.has(this.keyword()) && !isPunct(this.token(-1), '*');
  }

  private readClauses(first: Clause): void {
    let clause = first;
    while (this.token() && !isPunct(this.token(), ')') && !this.isSetOperation()) {
      if (clause === 'done' && !TAIL_KEYWORDS.has(this.keyword())) refuse(ONE_STATEMENT);
      clause = this.readClausePart(clause);
    }
  }

  private readClausePart(clause: Clause): Clause {
    const keyword = this.keyword();
    if (keyword === 'from' && !this.isDistinctFrom()) {
      if (clause !== 'select') refuse(FROM_POSITION);
      return this.readNextSource();
    }
    if (keyword === 'join' && clause === 'from') return this.readNextSource();
    if (keyword === 'lateral' && (clause === 'from' || clause === 'lateral view')) {
      return this.readLateralView();
    }
    const isTableSuffix =
      TABLE_SUFFIXES.has(keyword) || (keyword === 'as' && isWord(this.token(1), 'of'));
    if (clause === 'select' && isTableSuffix)
      refuse('Quote a column that has a keyword as its name.');
    if (isPunct(this.token(), ',')) {
      if (clause === 'from') return this.readNextSource();
      if (!COMMA_CLAUSES.has(clause)) refuse('A comma is not allowed in this clause.');
    }
    return this.readClauseStart(keyword, clause) ?? this.readExpressionPart(clause);
  }

  /** Checks what follows the keyword, because an alias can have the same text. */
  private readClauseStart(keyword: string, current: Clause): Clause | undefined {
    const start = (clause: Clause, isComplete: boolean): Clause => {
      if (!isComplete) refuse(`${keyword.toUpperCase()} is not complete. Quote it as a name.`);
      this.index++;
      return clause;
    };
    switch (keyword) {
      case 'where':
      case 'having':
      case 'qualify':
        return start('filter', true);
      case 'group':
        if (isWord(this.token(-1), 'within') && isPunct(this.token(1), '(')) return undefined;
        return start('list', isWord(this.token(1), 'by'));
      case 'order':
        return start('list', isWord(this.token(1), 'by'));
      case 'offset':
        // `WITH OFFSET` on BigQuery gives a column with this name.
        if (current !== 'from' && this.token(1)?.kind !== 'number') return undefined;
        return start('limit', this.token(1)?.kind === 'number');
      case 'limit':
        return start('limit', this.token(1)?.kind === 'number');
      case 'fetch':
        return start('limit', isWord(this.token(1), 'first') || isWord(this.token(1), 'next'));
      case 'window':
        return start('list', this.definesWindow());
      default:
        return undefined;
    }
  }

  private definesWindow(): boolean {
    // In `JOIN (…) window ON as (1), t` WINDOW is an alias.
    if (!isName(this.token(1)) || this.keyword(1) === 'on') return false;
    return isWord(this.token(2), 'as') && isPunct(this.token(3), '(');
  }

  private readExpressionPart(clause: Clause): Clause {
    this.readToken();
    return clause;
  }

  private readNextSource(): Clause {
    this.index++;
    this.readSource();
    return 'from';
  }

  private readSource(): void {
    if (this.keyword() === 'lateral') this.index++;
    if (isPunct(this.token(), '(')) this.readSourceInParentheses();
    else if (ARRAY_SOURCES.has(this.keyword()) && isPunct(this.token(1), '(')) {
      this.index++;
      this.readArguments();
    } else this.readTableName();

    const next = this.token();
    if (next && !isName(next) && !isPunct(next, ',') && !isPunct(next, ')')) {
      refuse('Only an alias, a clause, a comma or a bracket can follow a table name.');
    }
    const alias = this.keyword() === 'as' ? this.token(1) : next;
    if (isName(alias)) this.aliases.add(this.nameKey(alias));
  }

  private readSourceInParentheses(): void {
    this.open();
    if (this.startsQuery()) this.readQuery();
    else {
      this.readSource();
      this.readClauses('from');
      if (this.takeSetOperation()) this.readQuery();
    }
    this.close(')');
  }

  private readTableName(): void {
    const start = this.index;
    if (isName(this.token())) this.index++;
    while (this.index > start && this.continuesName()) this.index++;
    const name = this.tokens.slice(start, this.index);
    if (name.length === 1 && this.visibleCtes.has(this.nameKey(name[0]))) return;
    if (!this.isDataMartTable(name)) refuse(this.unknownSourceReason(name));
    this.aliases.add(this.nameKey(name[name.length - 1]));
  }

  private continuesName(): boolean {
    const token = this.token();
    if (!token || token.start !== this.tokens[this.index - 1].end) return false;
    return isName(token) || token.kind === 'number' || isPunct(token, '.') || isPunct(token, '-');
  }

  private isDataMartTable(name: readonly SqlToken[]): boolean {
    const parts = sqlNameParts(name);
    if (!parts) return false;
    if (isBigQuery(this.storageType)) {
      const text = name.map(token => token.value).join('');
      return text.replaceAll('`', '') === this.tableName.trim().replaceAll('`', '');
    }
    return (
      parts.length === this.table.length &&
      parts.every((part, index) => isSamePart(part, this.table[index], this.storageType))
    );
  }

  private unknownSourceReason(name: readonly SqlToken[]): string {
    const isSnowflake = this.storageType === DataStorageType.SNOWFLAKE;
    if (isSnowflake && isWord(name[0], 'table') && isPunct(this.token(), '(')) {
      return 'TABLE(...) is not allowed. For an array column, write FLATTEN(...) without TABLE(...).';
    }
    if (isPunct(this.token(), '(')) {
      return 'A table function is not allowed. Only UNNEST, EXPLODE, POSEXPLODE, FLATTEN and GENERATE_SERIES are.';
    }
    if (name.length === 1 && this.isCteName(name[0])) {
      return 'A CTE can be read only after its definition ends, and it cannot read itself.';
    }
    if (name.length > 1 && this.aliases.has(this.nameKey(name[0]))) {
      return `An array column is not a table. ${readArrayColumn(this.storageType)}`;
    }
    return otherTableReason(this.tableName, this.storageType);
  }

  private isCteName(name: SqlToken): boolean {
    return this.tokens.some(
      (token, index) =>
        isName(token) &&
        this.nameKey(token) === this.nameKey(name) &&
        isWord(this.tokens[index + 1], 'as') &&
        isPunct(this.tokens[index + 2], '(')
    );
  }

  /** `LATERAL VIEW [OUTER] f(…) [name] AS column, …`: these commas separate columns. */
  private readLateralView(): Clause {
    const isDatabricks = this.storageType === DataStorageType.DATABRICKS;
    if (!isDatabricks || !isWord(this.token(1), 'view')) {
      refuse('LATERAL is allowed only directly before UNNEST, FLATTEN or a subquery.');
    }
    this.index += 2;
    if (this.keyword() === 'outer') this.index++;
    if (this.token()?.kind !== 'word' || !isPunct(this.token(1), '(')) refuse(FUNCTION_PATH);
    this.readToken();
    if (this.keyword() !== 'as' && isName(this.token())) this.index++;
    if (this.keyword() !== 'as') refuse('Write LATERAL VIEW as: function(...) name AS column.');
    do {
      this.index++;
      if (!isName(this.token()) || this.isSourceKeyword()) {
        refuse('LATERAL VIEW needs column names after AS.');
      }
      this.index++;
    } while (isPunct(this.token(), ','));
    return 'lateral view';
  }

  /** Reads one token of an expression, with its brackets. */
  private readToken(): void {
    const token = this.token();
    if (!token) refuse(BRACKETS);
    if (token.kind === 'punct') return this.readPunctuation(token);
    if (token.kind === 'word') return this.readWord(token);
    if (token.kind === 'number') this.assertNumberEnds(token);
    if (isPunct(this.token(1), '(')) refuse(FUNCTION_PATH);
    this.index++;
  }

  private readPunctuation(token: SqlToken): void {
    if (token.value === '(') {
      if (isPunct(this.token(-1), '.')) refuse(FUNCTION_PATH);
      return this.readArguments();
    }
    if (token.value === '[' || token.value === '{') return this.readBrackets();
    if (token.value === ';') refuse(ONE_STATEMENT);
    if (token.value === ')' || token.value === ']' || token.value === '}') refuse(BRACKETS);
    this.index++;
  }

  /** Warehouses disagree where the number ends in `1.e5FROM` and `1_000.FROM`. */
  private assertNumberEnds(number: SqlToken): void {
    const next = this.token(1);
    const last = isPunct(next, '.') && next?.start === number.end ? this.token(2) : next;
    const end = last === next ? number.end : number.end + 1;
    if (last?.start === end && last.kind !== 'punct') {
      refuse('Put a space or an operator after a number.');
    }
  }

  private readWord(token: SqlToken): void {
    const keyword = this.keyword();
    if (keyword === 'as') return this.readAlias();
    if (keyword === 'with') return this.readWithSuffix();
    if (keyword === 'from' && !this.isDistinctFrom()) refuse(FROM_POSITION);
    if (keyword === 'join') refuse('JOIN is allowed only after FROM.');
    if (keyword === 'select') refuse('Put each subquery in its own brackets.');
    if (keyword === 'using' && !isPunct(this.token(1), '(')) refuse('USING needs a column list.');
    if (FORBIDDEN_WORDS.has(keyword)) {
      refuse(
        'INTO, INSERT, UPDATE, DELETE, MERGE and TABLE are not allowed. Quote a column that has such a name.'
      );
    }
    if (!isPunct(this.token(1), '(')) {
      this.index++;
      return;
    }
    if (this.isAfterPath() && !this.hasAllowedPrefix()) refuse(FUNCTION_PATH);
    const name = token.value.toLowerCase();
    if (FORBIDDEN_FUNCTIONS.test(name)) refuse('This function is not allowed.');
    this.index++;
    this.readArguments(keyword);
  }

  private readAlias(): void {
    this.index++;
    if (this.token()?.kind === 'word' && !this.isSourceKeyword()) this.index++;
  }

  /** Never an alias, because on Databricks AS can be the alias: `1 as FROM t`. */
  private isSourceKeyword(): boolean {
    return this.keyword() === 'from' || this.keyword() === 'join';
  }

  private readWithSuffix(): void {
    if (!WORDS_AFTER_WITH.has(this.keyword(1))) refuse(NESTED_WITH);
    this.index += 2;
  }

  private isAfterPath(): boolean {
    // Snowflake calls a method of a schema object as `object!method(…)`.
    const isMethod = this.storageType === DataStorageType.SNOWFLAKE && isPunct(this.token(-1), '!');
    return isMethod || isPunct(this.token(-1), '.');
  }

  private hasAllowedPrefix(): boolean {
    return isBigQuery(this.storageType) && BIGQUERY_FUNCTION_PREFIXES.has(this.keyword(-2));
  }

  private readArguments(functionName = ''): void {
    this.open();
    if (this.startsQuery()) this.readQuery();
    else {
      let canReadFrom = FUNCTIONS_WITH_FROM.has(functionName);
      while (this.token() && !isPunct(this.token(), ')')) {
        if (this.takeSetOperation()) this.readQuery();
        else if (canReadFrom && this.keyword() === 'from' && !this.isDistinctFrom()) {
          canReadFrom = false;
          this.index++;
        } else this.readToken();
      }
    }
    this.close(')');
  }

  private readBrackets(): void {
    const closing = CLOSING[this.token()?.value ?? ''];
    this.open();
    while (this.token() && !isPunct(this.token(), closing)) this.readToken();
    this.close(closing);
  }

  private open(): void {
    if (++this.depth > MAX_DEPTH) refuse('The query has too many nested brackets.');
    this.index++;
    const keyword = this.keyword();
    if (keyword === 'with') refuse(NESTED_WITH);
    if (keyword === 'from') refuse(FROM_POSITION);
    const next = this.token(1);
    // DuckDB reads `(describe)` as a list of all tables.
    const isWholeStatement =
      this.storageType === DataStorageType.DUCKDB &&
      /^(desc|describe|show)$/.test(keyword) &&
      isPunct(next, ')');
    if (
      isWholeStatement ||
      (STATEMENTS_IN_PARENTHESES.test(keyword) && (isName(next) || next?.kind === 'string'))
    ) {
      refuse('Only SELECT is allowed in a subquery.');
    }
  }

  private close(closing: string): void {
    if (!isPunct(this.token(), closing)) refuse(BRACKETS);
    this.depth--;
    this.index++;
  }

  /** On Databricks SELECT and VALUES can be names, as in `FROM (values)` and `FROM (select.t)`. */
  private startsQuery(keyword = this.keyword()): keyword is 'select' | 'values' {
    const next = this.token(1);
    if (keyword === 'values') return isPunct(next, '(');
    if (keyword !== 'select' || !next) return false;
    // Only BigQuery has `SELECT AS STRUCT`.
    if (isWord(next, 'as') && !isBigQuery(this.storageType)) return false;
    return !isPunct(next, '.') && !isPunct(next, ',') && !isPunct(next, ')');
  }

  private isDistinctFrom(): boolean {
    if (this.keyword(-1) !== 'distinct') return false;
    const is = this.keyword(-2) === 'not' ? -3 : -2;
    // In `a::is distinct FROM t` IS is a type and DISTINCT is an alias.
    const operand = this.token(is - 1);
    const followsOperand =
      operand?.kind !== 'punct' || isPunct(operand, ')') || isPunct(operand, ']');
    if (this.keyword(is) !== 'is' || !followsOperand || this.keyword(is - 1) === 'as') return false;
    // On Databricks IS and DISTINCT can be names, so `is distinct FROM t` can start a table list.
    if (this.storageType === DataStorageType.DATABRICKS) {
      refuse(
        'IS DISTINCT FROM is not allowed. Use NOT (a <=> b), or a <=> b for IS NOT DISTINCT FROM.'
      );
    }
    return true;
  }

  private nameKey(token: SqlToken): string {
    return foldName(namePart(token), this.storageType);
  }

  private token(offset = 0): SqlToken | undefined {
    return this.tokens[this.index + offset];
  }

  /** The word in lower case, or an empty text when it is not a word or is a part of a dotted name. */
  private keyword(offset = 0): string {
    const token = this.token(offset);
    if (token?.kind !== 'word' || this.isAfterNameDot(offset)) return '';
    return token.value.toLowerCase();
  }

  private isAfterNameDot(offset: number): boolean {
    if (!isPunct(this.token(offset - 1), '.')) return false;
    const owner = this.token(offset - 2);
    return isName(owner) || isPunct(owner, ')') || isPunct(owner, ']');
  }
}

function isName(token: SqlToken | undefined): token is NameToken {
  return token?.kind === 'word' || token?.kind === 'quotedIdentifier';
}

function namePart({ kind, value }: SqlToken): NamePart {
  return kind === 'quotedIdentifier'
    ? { text: unquote(value), quoted: true }
    : { text: value, quoted: false };
}

/** The parts between dots. Undefined when a quoted part has other text directly next to it. */
function sqlNameParts(name: readonly SqlToken[]): NamePart[] | undefined {
  const groups: SqlToken[][] = [[]];
  for (const token of name) {
    if (isPunct(token, '.')) groups.push([]);
    else groups[groups.length - 1].push(token);
  }
  const isValid = groups.every(
    group =>
      group.length === 1 ||
      (group.length > 1 && group.every(token => token.kind !== 'quotedIdentifier'))
  );
  if (!isValid) return undefined;
  return groups.map(group =>
    group.length === 1
      ? namePart(group[0])
      : { text: group.map(token => token.value).join(''), quoted: false }
  );
}

function tableNameParts(tableName: string): NamePart[] {
  const parts = tableName.trim().match(/(?:"(?:[^"]|"")*"|`(?:[^`]|``)*`|[^.])+/g) ?? [];
  return parts.map(part =>
    /^(["`])[^]*\1$/.test(part)
      ? { text: unquote(part), quoted: true }
      : { text: part, quoted: !PLAIN_IDENTIFIER.test(part) }
  );
}

function unquote(value: string): string {
  const [quote] = value;
  return value.slice(1, -1).replaceAll(quote + quote, quote);
}

function isSamePart(sql: NamePart, table: NamePart, storageType: DataStorageType): boolean {
  // On Redshift, reports quote every part of the name as it is.
  const isCopy = storageType === DataStorageType.AWS_REDSHIFT && sql.quoted;
  return (
    (isCopy && sql.text === table.text) ||
    foldName(sql, storageType) === foldName(table, storageType)
  );
}

/** Equal results mean the same name. Only Snowflake and Redshift can keep the case of a quoted name. */
function foldName({ text, quoted }: NamePart, storageType: DataStorageType): string {
  if (storageType === DataStorageType.SNOWFLAKE) return quoted ? text : text.toUpperCase();
  if (quoted && storageType === DataStorageType.AWS_REDSHIFT) return text;
  // ASCII only, because DuckDB does not fold other letters.
  return text.replace(/[A-Z]/g, letter => letter.toLowerCase());
}
