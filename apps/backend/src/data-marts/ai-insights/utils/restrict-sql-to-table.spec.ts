import { DataStorageType } from '../../data-storage-types/enums/data-storage-type.enum';
import { restrictSqlToTable } from './restrict-sql-to-table';

const { GOOGLE_BIGQUERY, LEGACY_GOOGLE_BIGQUERY, SNOWFLAKE, AWS_REDSHIFT } = DataStorageType;
const { DATABRICKS, AWS_ATHENA, DUCKDB } = DataStorageType;

const TABLES: Record<DataStorageType, string> = {
  [GOOGLE_BIGQUERY]: 'my-project-1.ds.t',
  [LEGACY_GOOGLE_BIGQUERY]: 'my-project-1.ds.t',
  [SNOWFLAKE]: 'DB.SCH.TBL',
  [AWS_REDSHIFT]: 'db.sch.tbl',
  [DATABRICKS]: 'cat.sch.tbl',
  [AWS_ATHENA]: 'db.tbl',
  [DUCKDB]: 'sch.tbl',
};
const ALL = Object.values(DataStorageType);

type Case = [storageType: DataStorageType, sql: string, tableName?: string];

/** `T` as a separate word stands for the table name of the Storage. */
const withTable = (type: DataStorageType, sql: string) => sql.replace(/\bT\b/g, () => TABLES[type]);

const check = ([type, sql, tableName]: Case) =>
  restrictSqlToTable(tableName ? sql : withTable(type, sql), tableName ?? TABLES[type], type);

const ARRAY_COLUMN: Record<DataStorageType, string> = {
  [GOOGLE_BIGQUERY]: 'FROM table_name t, UNNEST(t.items) AS item',
  [LEGACY_GOOGLE_BIGQUERY]: 'FROM table_name t, UNNEST(t.items) AS item',
  [SNOWFLAKE]: 'FROM table_name t, LATERAL FLATTEN(input => t.items) AS f',
  [AWS_REDSHIFT]: 'FROM table_name t, UNNEST(t.items) AS u (item)',
  [DATABRICKS]: 'FROM table_name t LATERAL VIEW EXPLODE(t.items) e AS item',
  [AWS_ATHENA]: 'FROM table_name t CROSS JOIN UNNEST(t.items) AS u (item)',
  [DUCKDB]: 'FROM table_name t, UNNEST(t.items) AS u (item)',
};

const OTHER_TABLE = 'The query can read only <table>, its CTEs and subqueries.';

/** The reason, with `<table>` in place of the table name and without the array example. */
const reasonOf = (args: Case) => {
  const result = check(args);
  return result.ok
    ? 'accepted'
    : result.reason
        .replace(/only .*, its CTEs/, 'only <table>, its CTEs')
        .replace(/ Read an array column as in: FROM .*\.$/, '');
};

describe('restrictSqlToTable', () => {
  describe('accepts on every Storage', () => {
    const queries = [
      'SELECT a FROM T',
      'SELECT T1.a FROM T AS T1',
      '(SELECT a FROM T) UNION ALL (SELECT b FROM T)',
      '((SELECT a FROM T) UNION ALL (SELECT b FROM T)) ORDER BY 1 LIMIT 5',
      'WITH x AS (SELECT a FROM T), y AS (SELECT a FROM x) SELECT * FROM x JOIN y ON x.a = y.a',
      'WITH x AS (SELECT a FROM T) (SELECT a FROM x) UNION ALL (SELECT a FROM X)',
      'SELECT * FROM (SELECT a FROM T) s',
      'SELECT * FROM ((SELECT a FROM T) UNION ALL (SELECT b FROM T)) s',
      'SELECT * FROM (T AS t1 JOIN T AS t2 ON t1.a = t2.a)',
      'SELECT a, (SELECT MAX(b) FROM T) FROM T AS t1 LEFT JOIN T AS t2 USING (a, b)',
      'SELECT a FROM T t1, T t2 WHERE t1.a = t2.a',
      'SELECT EXTRACT(YEAR FROM d) FROM T WHERE a IN (1, 2) GROUP BY 1, 2 HAVING COUNT(*) > 1 ORDER BY 1, 2',
      'SELECT SUM(a) OVER (PARTITION BY b, c ORDER BY d) FROM T',
      'SELECT SUM(a) OVER w FROM T WINDOW w AS (PARTITION BY b), v AS (ORDER BY c)',
      'SELECT a FROM T WHERE a IN (SELECT a FROM T WHERE b > 1)',
      'SELECT a, b FROM T WHERE a > 1 UNION ALL SELECT a, b FROM T LIMIT 5 OFFSET 2',
      "SELECT CASE WHEN a = 'x' THEN 1.5 ELSE 1e3 END AS v, a.from FROM T",
      "SELECT 'DROP TABLE x; SELECT * FROM other -- /* `' AS s FROM T",
      'SELECT a FROM T WHERE EXISTS (SELECT 1 FROM T t2 WHERE t2.a = 1) AND ((a + 1) * 2) > 3',
      'SELECT CAST(a AS DECIMAL(10, 2)) AS a, b AS table FROM T',
      'WITH x (a, b) AS (SELECT a, b FROM T) SELECT a FROM x',
      '(SELECT a FROM T) LIMIT 5',
      '(SELECT a FROM T) OFFSET 5',
      '(SELECT a FROM T) FETCH FIRST 5 ROWS ONLY',
      'SELECT a FROM T INTERSECT SELECT a FROM T',
      'SELECT a FROM T, EXPLODE(x) e, POSEXPLODE(x) p',
    ];
    it.each(ALL.flatMap(type => queries.map((sql): Case => [type, sql])))('%s: %s', (...args) => {
      expect(check(args)).toEqual({ ok: true, sql: withTable(args[0], args[1]) });
    });

    it.each(ALL)('%s: removes comments and the last semicolons', type => {
      expect(check([type, '-- note\nSELECT a /* x */ FROM T LIMIT 30; ; -- end'])).toEqual({
        ok: true,
        sql: withTable(type, 'SELECT a   FROM T LIMIT 30'),
      });
    });
  });

  it.each<Case>([
    [GOOGLE_BIGQUERY, 'SELECT a FROM `my-project-1.ds.t`'],
    [GOOGLE_BIGQUERY, 'SELECT a FROM `my-project-1`.`ds`.`t` AS x'],
    [GOOGLE_BIGQUERY, 'SELECT a FROM `my-project-1.ds`.t'],
    [LEGACY_GOOGLE_BIGQUERY, '# note\nSELECT a FROM `my-project-1.ds.t`'],
    [GOOGLE_BIGQUERY, 'SELECT a FROM `my-project`.ds.t', '`my-project`.ds.t'],
    [GOOGLE_BIGQUERY, 'SELECT a FROM `my-project.ds.t`', '`my-project`.ds.t'],
    [GOOGLE_BIGQUERY, 'SELECT a FROM p.ds.2024_events', 'p.ds.2024_events'],
    [GOOGLE_BIGQUERY, 'SELECT _TABLE_SUFFIX FROM `p.d.events_*`', '`p.d.events_*`'],
    [GOOGLE_BIGQUERY, 'SELECT x FROM T, UNNEST(items) AS x'],
    [GOOGLE_BIGQUERY, 'SELECT x, o FROM T, UNNEST(items) x WITH OFFSET o, UNNEST(x.b) y'],
    [GOOGLE_BIGQUERY, 'SELECT x FROM T CROSS JOIN UNNEST(items) x WITH OFFSET AS offset'],
    [GOOGLE_BIGQUERY, "SELECT SAFE.PARSE_DATE('%Y', s), r'\\d+' , \"a\\\"b\" FROM T"],
    [GOOGLE_BIGQUERY, "SELECT 'it\\'s; -- FROM other', '''it's''', NET.HOST(a) FROM T"],
    [GOOGLE_BIGQUERY, 'SELECT ARRAY<STRUCT<a INT64>>[] FROM T'],
    [GOOGLE_BIGQUERY, 'SELECT items[OFFSET(0)].b, ARRAY_AGG(a ORDER BY b LIMIT 1) FROM T'],
    [GOOGLE_BIGQUERY, 'SELECT * EXCEPT (rn) FROM T'],
    [GOOGLE_BIGQUERY, 'SELECT t.* EXCEPT (a, b) REPLACE (c AS d) FROM T t'],
    [GOOGLE_BIGQUERY, 'SELECT ARRAY(SELECT AS STRUCT a, b FROM UNNEST(items)) FROM T'],
    [GOOGLE_BIGQUERY, 'SELECT a FROM T QUALIFY ROW_NUMBER() OVER (PARTITION BY a, b) = 1'],
    [GOOGLE_BIGQUERY, "SELECT * FROM T PIVOT(SUM(a) FOR b IN ('x', 'y')) p"],
    [GOOGLE_BIGQUERY, 'SELECT a FROM T FOR SYSTEM_TIME AS OF CURRENT_TIMESTAMP(), T t2'],
    [GOOGLE_BIGQUERY, 'SELECT a FROM T EXCEPT DISTINCT SELECT a FROM T'],
    [GOOGLE_BIGQUERY, 'SELECT TRIM(s), SUM(values), a FROM T WHERE a IS NOT DISTINCT FROM b'],
    [
      GOOGLE_BIGQUERY,
      'SELECT item FROM T, UNNEST(items) AS item WITH OFFSET AS offset WHERE offset = 0 ORDER BY offset LIMIT 5',
    ],
    [GOOGLE_BIGQUERY, 'SELECT item, offset FROM T, UNNEST(items) AS item WITH OFFSET'],
    [GOOGLE_BIGQUERY, 'WITH s AS (SELECT a FROM T) SELECT * FROM `s`'],
    [GOOGLE_BIGQUERY, 'WITH `s` AS (SELECT a FROM T) SELECT * FROM S'],
    [DATABRICKS, 'WITH Monthly AS (SELECT a FROM T) SELECT * FROM `monthly`'],
    [AWS_ATHENA, 'WITH monthly AS (SELECT a FROM T) SELECT * FROM "Monthly"'],
    [DUCKDB, 'WITH monthly AS (SELECT a FROM T) SELECT * FROM "Monthly"'],
    [AWS_REDSHIFT, 'WITH Monthly AS (SELECT a FROM T) SELECT * FROM "monthly"'],
    [SNOWFLAKE, 'WITH monthly AS (SELECT a FROM T) SELECT * FROM "MONTHLY"'],
    [AWS_ATHENA, 'SELECT a FROM AwsDataCatalog.db.tbl', '"AwsDataCatalog"."db"."tbl"'],
    [DATABRICKS, 'SELECT a, SUM(b) FROM T GROUP BY a WITH ROLLUP'],
    [DATABRICKS, 'SELECT a, SUM(b) FROM T GROUP BY a WITH CUBE'],
    [SNOWFLAKE, 'SELECT CAST(a AS TIMESTAMP WITH LOCAL TIME ZONE) FROM T'],
    [GOOGLE_BIGQUERY, 'SELECT HLL_COUNT.EXTRACT(a), hll_count.merge(b) FROM T'],
    [SNOWFLAKE, 'SELECT a FROM db.sch.tbl'],
    [SNOWFLAKE, 'SELECT a FROM "DB"."SCH"."TBL"'],
    [SNOWFLAKE, 'SELECT a FROM DB."SCH"."TBL"'],
    [SNOWFLAKE, 'SELECT a FROM owox_internal."PUBLIC"."view_1"', 'OWOX_INTERNAL."PUBLIC"."view_1"'],
    [SNOWFLAKE, 'SELECT f.value:name::string FROM T, LATERAL FLATTEN(input => items) f'],
    [SNOWFLAKE, 'SELECT REGEXP_LIKE(a, $$\\d+ FROM other$$) FROM T'],
    [SNOWFLAKE, 'SELECT PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY a), b FROM T'],
    [SNOWFLAKE, 'SELECT CAST(a AS TIMESTAMP WITH TIME ZONE), b FROM T'],
    [AWS_REDSHIFT, 'SELECT PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY a), b FROM T'],
    [AWS_REDSHIFT, 'SELECT a FROM "db"."sch"."tbl"'],
    [AWS_REDSHIFT, 'SELECT a FROM DB.SCH.TBL', 'db.sch.tbl'],
    [AWS_REDSHIFT, 'SELECT a FROM "view_1"', '"view_1"'],
    [AWS_REDSHIFT, 'SELECT a FROM VIEW_1', '"view_1"'],
    [DATABRICKS, 'SELECT a FROM `cat`.`sch`.`tbl` WHERE a <=> b'],
    [DATABRICKS, 'SELECT a FROM `view_1`', '`view_1`'],
    [DATABRICKS, 'SELECT a FROM `cat`.`sch`.`Tbl`', 'cat.sch.Tbl'],
    [DATABRICKS, 'SELECT "FROM other" AS s FROM T'],
    [DATABRICKS, 'SELECT pos, v FROM T LATERAL VIEW POSEXPLODE(x) e AS pos, v WHERE v > 1'],
    [
      DATABRICKS,
      'SELECT v FROM T LATERAL VIEW OUTER EXPLODE(x) AS v LATERAL VIEW EXPLODE(y) f AS w',
    ],
    [AWS_ATHENA, 'SELECT a FROM "my-db"."t"', 'my-db.t'],
    [AWS_ATHENA, 'SELECT a FROM view_1', 'view_1'],
    [AWS_ATHENA, "SELECT 'C:\\' FROM T CROSS JOIN UNNEST(items) WITH ORDINALITY AS u (x, n)"],
    [DUCKDB, 'SELECT a FROM T, generate_series(1, 5) s'],
    [DUCKDB, 'SELECT * FROM T JOIN (VALUES (1, 2), (3, 4)) v(a, b) USING (a)'],
    ...ALL.filter(type => type !== GOOGLE_BIGQUERY && type !== LEGACY_GOOGLE_BIGQUERY).flatMap(
      (type): Case[] => [
        [type, "SELECT 'it''s; -- FROM other' AS s FROM T"],
        [type, "SELECT TRIM(BOTH ' ' FROM s), SUBSTRING(s FROM 1 FOR 2) FROM T"],
        [type, "SELECT SUBSTR(s FROM 1 FOR 2), OVERLAY(s PLACING 'x' FROM 1 FOR 2) FROM T"],
      ]
    ),
    ...ALL.filter(type => type !== DATABRICKS).map(
      (type): Case => [
        type,
        'SELECT a FROM T WHERE a IS NOT DISTINCT FROM b OR a IS DISTINCT FROM c',
      ]
    ),
  ])('accepts on %s: %s', (...args) => {
    expect(check(args)).toEqual({
      ok: true,
      sql: (args[2] ? args[1] : withTable(args[0], args[1])).replace('# note\n', ''),
    });
  });

  describe('refuses on every Storage', () => {
    const queriesByReason: [reason: string, queries: string[]][] = [
      [
        'Write each CTE as: name AS (SELECT ...).',
        ['WITH x AS SELECT 1 SELECT 1', 'WITH x SELECT 1'],
      ],
      ['The query is empty.', ['', '-- only a comment', ';']],
      [
        OTHER_TABLE,
        [
          'SELECT a FROM other',
          'SELECT a FROM ds.INFORMATION_SCHEMA.TABLES',
          'SELECT a FROM T JOIN other ON true',
          'SELECT a FROM T, other',
          'SELECT a FROM T t1 JOIN T t2 ON t1.a = t2.b, other',
          'SELECT a FROM T UNION ALL SELECT a FROM other',
          'SELECT a FROM T UNION ALL (SELECT a FROM other)',
          'SELECT (SELECT MAX(a) FROM other) FROM T',
          'SELECT a FROM T WHERE a IN (SELECT a FROM other)',
          'SELECT a FROM T WHERE a IN ((SELECT a FROM T) UNION ALL SELECT a FROM other)',
          'SELECT TRIM((SELECT a FROM T) UNION ALL SELECT a FROM other) FROM T',
          'SELECT [(SELECT a FROM other)] FROM T',
          'SELECT a FROM T ORDER BY (SELECT a FROM other)',
          'WITH x AS (SELECT * FROM other) SELECT * FROM x',
          'SELECT * FROM (T JOIN other ON true)',
          'SELECT * FROM (other)',
          'SELECT * FROM ((T), other)',
          'SELECT 1. FROM other',
          'SELECT a.*FROM other',
          'SELECT a::is distinct FROM other',
          'SELECT a:is distinct FROM other',
          'SELECT 1 AS FROM other',
          'SELECT 1 FROM T AS JOIN other ON true',
          'SELECT a FROM T AS where, other',
          'SELECT a FROM T AS order, other',
          'SELECT a FROM T AS offset, other',
          'SELECT a FROM (values.secret)',
          'SELECT a FROM (select.secret)',
          'SELECT a FROM (values)',
          'SELECT a FROM (values) other',
          'SELECT a FROM (select) other',
          'SELECT a FROM (select, other)',
          'SELECT a FROM T.other',
          "SELECT a FROM 'file.csv'",
          'SELECT a /* /* */ FROM other */ FROM T',
        ],
      ],
      [
        'A CTE can be read only after its definition ends, and it cannot read itself.',
        [
          'WITH secret AS (SELECT * FROM secret) SELECT * FROM secret',
          'WITH a AS (SELECT * FROM b), b AS (SELECT 1) SELECT * FROM a',
        ],
      ],
      [
        'WITH is allowed only at the start of the query. Move all CTEs there.',
        [
          'SELECT * FROM (WITH b AS (SELECT 1) SELECT 1) x, b',
          'SELECT a FROM T UNION ALL WITH b AS (SELECT 1) SELECT 1',
          'SELECT a WITH b FROM T',
          'SELECT (WITH x AS (SELECT 1) SELECT 1) FROM T',
        ],
      ],
      ['WITH RECURSIVE is not allowed.', ['WITH RECURSIVE a AS (SELECT 1) SELECT * FROM a']],
      [
        'Only one SELECT statement is allowed.',
        [
          'WITH a AS (SELECT 1) INSERT INTO x SELECT * FROM a',
          'DROP TABLE x',
          'VALUES (1)',
          'SELECT a FROM T union, other',
          'SELECT a FROM T minus, other',
          'SELECT a FROM T UNION ALL (SELECT 1), other',
          'SELECT a FROM T UNION ALL values.secret',
          'SELECT a FROM T UNION ALL (select.secret)',
          'SELECT a FROM T UNION ALL select',
          'select.secret',
          'SELECT a FROM T WHERE true; DROP VIEW v',
        ],
      ],
      [
        'Give each CTE a name that is not an SQL keyword.',
        [
          'WITH stream AS (SELECT 1) SELECT * FROM stream other',
          'WITH table AS (SELECT 1) SELECT * FROM table other',
          'WITH only AS (SELECT 1) SELECT 1',
          'WITH lateral AS (SELECT 1) SELECT 1',
          'WITH values AS (SELECT 1) SELECT 1',
          'WITH select AS (SELECT 1) SELECT 1',
          'WITH from AS (SELECT 1) SELECT 1',
          'WITH with AS (SELECT 1) SELECT 1',
        ],
      ],
      [
        'Only an alias, a clause, a comma or a bracket can follow a table name.',
        ['SELECT a FROM T; DROP TABLE x', 'SELECT a FROM T . other', 'SELECT a FROM T(1)'],
      ],
      [
        'INTO, INSERT, UPDATE, DELETE, MERGE and TABLE are not allowed. Quote a column that has such a name.',
        [
          'SELECT * INTO x FROM T',
          'SELECT (TABLE other) FROM T',
          'SELECT a FROM T WHERE true DELETE',
          'SELECT a FROM T WHERE true INSERT',
          'SELECT a FROM T WHERE true UPDATE',
          'SELECT a FROM T WHERE true MERGE',
        ],
      ],
      [
        'Put a space or an operator after a number.',
        [
          'SELECT a, 1.INTO x FROM T',
          'SELECT 1.FROM other',
          'SELECT 1.e5FROM other',
          'SELECT 1_000.FROM other',
          'SELECT 1FROM other',
        ],
      ],
      [
        'A comma is not allowed in this clause.',
        [
          'SELECT a FROM T where, other',
          'SELECT a FROM T having, other',
          'SELECT a FROM T LIMIT 1, other',
          'SELECT a FROM T WHERE a = 1, other',
        ],
      ],
      ['LIMIT is not complete. Quote it as a name.', ['SELECT a FROM T limit, other']],
      [
        'OFFSET is not complete. Quote it as a name.',
        ['SELECT a FROM T offset, other', 'SELECT a FROM (SELECT 1 a) offset, other'],
      ],
      ['FETCH is not complete. Quote it as a name.', ['SELECT a FROM T fetch, other']],
      [
        'WINDOW is not complete. Quote it as a name.',
        [
          'SELECT a FROM T window, other',
          'SELECT * FROM T JOIN (SELECT true AS as) window ON as, other',
          'SELECT * FROM T window ON as (1), other',
          'SELECT * FROM T WINDOW w AS other',
        ],
      ],
      ['ORDER is not complete. Quote it as a name.', ['SELECT a FROM T order, other']],
      ['GROUP is not complete. Quote it as a name.', ['SELECT a FROM T group, other']],
      [
        'LATERAL is allowed only directly before UNNEST, FLATTEN or a subquery.',
        ['SELECT a FROM T lateral, other'],
      ],
      [
        'Call functions by their plain name, without a schema and without quotes.',
        [
          'SELECT (a).(ds.fn)() FROM T',
          'SELECT ds.fn(a) FROM T',
          'SELECT "db"."fn"(a) FROM T',
          'SELECT "db".fn(a) FROM T',
        ],
      ],
      [
        'Quote a column that has a keyword as its name.',
        [
          'SELECT a FROM (select TABLESAMPLE (10 PERCENT))',
          'SELECT a FROM (select s TABLESAMPLE (10 PERCENT))',
          'SELECT a FROM (select PIVOT (SUM(a) FOR b IN (1)))',
          'SELECT a FROM (select UNPIVOT (a FOR b IN (c)))',
          'SELECT a FROM (select VERSION AS OF 1)',
        ],
      ],
      [
        'Write the table name, not a Data Mart reference or a macro.',
        [
          "SELECT '](dm:' FROM T",
          "SELECT '${DATA_MART_TABLE}' FROM T",
          "SELECT [a'](dm:96c33880-70e3-4151-9a07-ae379c994898) AS x FROM other.t -- '] AS y FROM T",
        ],
      ],
      [
        'FROM is allowed only once in a SELECT, after its column list.',
        [
          'SELECT (FROM other) FROM T',
          'SELECT TRIM(FROM other) FROM T',
          'SELECT a FROM T FROM T',
          'SELECT a WHERE true FROM T',
          'SELECT ARRAY(FROM other) FROM T',
          'SELECT (a FROM other) FROM T',
          'SELECT EXTRACT(YEAR FROM a FROM other) FROM T',
          'SELECT (a FROM T',
        ],
      ],
      [
        'Only SELECT is allowed in a subquery.',
        [
          'SELECT (DESCRIBE other) FROM T',
          'SELECT (DESC other) FROM T',
          'SELECT (PIVOT_LONGER other) FROM T',
          'SELECT (EXPLAIN other) FROM T',
          'SELECT (CALL other) FROM T',
          'SELECT (GRAPH other) FROM T',
          'SELECT (SHOW tables) FROM T',
          'SELECT (PIVOT other ON a) FROM T',
          'SELECT (UNPIVOT other ON a) FROM T',
        ],
      ],
      ['An array column is not a table.', ['SELECT a FROM T t, t.items']],
      [
        'A table function is not allowed. Only UNNEST, EXPLODE, POSEXPLODE, FLATTEN and GENERATE_SERIES are.',
        ["SELECT a FROM EXTERNAL_QUERY('c', 'SELECT 1')"],
      ],
      ['This function is not allowed.', ["SELECT secret ('a', 'b') FROM T"]],
      [
        'The brackets of the query do not match.',
        ['SELECT a) FROM T', 'SELECT (a] FROM T', 'SELECT (a, b'],
      ],
      [
        'A literal, a comment or a quoted name has no end.',
        ["SELECT 'a FROM T", 'SELECT a FROM T /* x'],
      ],
      [
        'The operators |> and ->> are not allowed.',
        [
          'SELECT a FROM T |> UNION ALL (SELECT 1)',
          'SELECT 1 FROM T ->> SHOW GRANTS',
          'SELECT a FROM T WHERE true |> WHERE true',
          'SELECT 1 FROM T WHERE true ->> SHOW GRANTS',
        ],
      ],
      [
        'Outside strings and quoted names, use only ASCII letters, digits and usual operators.',
        [
          'SELECT @a FROM T',
          'SELECT ? FROM T',
          'SELECT $1 FROM T',
          'SELECT a\\b FROM T',
          'SELECT ціна FROM T',
          'SELECT a\fFROM T',
        ],
      ],
      ['Put each subquery in its own brackets.', ['SELECT a, SELECT b FROM T']],
      ['USING needs a column list.', ["SELECT a USING 'cat' FROM T"]],
      [
        'The query has too many nested brackets.',
        [`SELECT ${'('.repeat(20_000)}1${')'.repeat(20_000)} FROM T`],
      ],
    ];
    it.each(
      ALL.flatMap(type =>
        queriesByReason.flatMap(([reason, queries]) =>
          queries.map((sql): [DataStorageType, string, string] => [type, sql, reason])
        )
      )
    )('%s: %.90s', (type, sql, reason) => {
      expect(reasonOf([type, sql])).toBe(reason);
    });

    const functions = [
      ...['SYSTEM$TYPEOF', 'pg_x', 'Read_Text', 'ai_query', 'http_request', 'GET_DDL'],
      ...['IDENTIFIER', 'SECRET', 'TRY_SECRET', 'JAVA_METHOD', 'REFLECT', 'TRY_REFLECT'],
      ...['EXTRACT_SEMANTIC_CATEGORIES', 'GETENV', 'CURRENT_SETTING', 'QUERY', 'QUERY_TABLE'],
    ];
    it.each(ALL.flatMap(type => functions.map((name): [DataStorageType, string] => [type, name])))(
      '%s: the function %s',
      (type, name) => {
        expect(reasonOf([type, `SELECT ${name}('a') FROM T`])).toBe(
          'This function is not allowed.'
        );
      }
    );

    it.each(ALL)('%s: an empty table name', type => {
      expect(restrictSqlToTable('SELECT 1', ' ', type).ok).toBe(false);
    });
  });

  describe.each<[reason: string, cases: Case[]]>([
    [
      OTHER_TABLE,
      [
        [GOOGLE_BIGQUERY, 'SELECT a FROM my-project-1.ds.T', 'my-project-1.ds.t'],
        [GOOGLE_BIGQUERY, 'SELECT a FROM `region-us`.INFORMATION_SCHEMA.COLUMNS'],
        [GOOGLE_BIGQUERY, 'SELECT a FROM T`x`'],
        [GOOGLE_BIGQUERY, 'SELECT a FROM `my-project-1.ds.t`_x', 'my-project-1.ds.t_x'],
        [GOOGLE_BIGQUERY, 'SELECT a FROM p.d.events_*', '`p.d.events_*`'],
        [GOOGLE_BIGQUERY, 'SELECT a FROM "my-project-1.ds.t"'],
        [SNOWFLAKE, 'WITH secret AS (SELECT 1) SELECT * FROM "secret"'],
        [AWS_REDSHIFT, 'WITH secret AS (SELECT 1) SELECT * FROM "Secret"'],
        [DUCKDB, 'WITH "boo\u212Aings" AS (SELECT 1) SELECT * FROM bookings'],
        [DUCKDB, 'SELECT a FROM "\u00C9"', '"\u00E9"'],
        [SNOWFLAKE, 'SELECT a FROM db.sch.tbl', 'db.sch.tbl'],
        [SNOWFLAKE, 'SELECT a FROM "db"."sch"."tbl"', 'DB.SCH.TBL'],
        [AWS_REDSHIFT, 'SELECT a FROM "db"."sch"."TBL"', 'db.sch.tbl'],
        [AWS_REDSHIFT, 'SELECT a FROM Tbl', '"Tbl"'],
        [DATABRICKS, 'SELECT s.is distinct FROM other'],
        [DATABRICKS, 'SELECT * FROM (select AS x (a))'],
      ],
    ],
    [
      'Use a backslash, not a doubled quote, to escape a quote.',
      [
        [GOOGLE_BIGQUERY, 'SELECT a FROM `my-project-1.ds.t``_x`', 'my-project-1.ds.t_x'],
        [GOOGLE_BIGQUERY, "SELECT 'a''''b' ''' , (SELECT a FROM other) , ''' FROM T"],
      ],
    ],
    [
      'Outside strings and quoted names, use only ASCII letters, digits and usual operators.',
      [
        [GOOGLE_BIGQUERY, 'SELECT EXISTS { GRAPH g MATCH (n) RETURN n } FROM T'],
        [DUCKDB, 'SELECT $tag$ FROM other $tag$ FROM T'],
      ],
    ],
    [
      'Call functions by their plain name, without a schema and without quotes.',
      [
        [GOOGLE_BIGQUERY, 'SELECT SAFE.ds.fn(a) FROM T'],
        [GOOGLE_BIGQUERY, 'SELECT `fn`(a) FROM T'],
        [SNOWFLAKE, 'SELECT NET.HOST(a) FROM T'],
        [SNOWFLAKE, 'SELECT model!PREDICT(a) FROM T'],
      ],
    ],
    [
      'Give each CTE a name that is not an SQL keyword.',
      [
        [DATABRICKS, 'WITH `stream` AS (SELECT 1) SELECT * FROM stream other'],
        [AWS_REDSHIFT, 'WITH "only" AS (SELECT 1) SELECT * FROM only other'],
        [DUCKDB, 'WITH "Lateral" AS (SELECT 1) SELECT * FROM lateral other'],
        [AWS_REDSHIFT, 'WITH "unpivot" AS (SELECT 1) SELECT * FROM T, unpivot other AS v'],
      ],
    ],
    [
      'A backslash in a quoted name is not allowed.',
      [
        [SNOWFLAKE, 'SELECT "a\\" FROM other --" FROM T'],
        [DATABRICKS, 'SELECT r"\\" FROM other --" FROM T'],
      ],
    ],
    [
      'TABLE(...) is not allowed. For an array column, write FLATTEN(...) without TABLE(...).',
      [[SNOWFLAKE, 'SELECT a FROM TABLE(FLATTEN(x))']],
    ],
    ['Use double quotes, not backticks, for quoted names.', [[SNOWFLAKE, 'SELECT `a` FROM T']]],
    [
      'A backslash in a string with a prefix is not allowed. Use a string without a prefix.',
      [
        [AWS_REDSHIFT, "SELECT E'\\' FROM other --' FROM T"],
        [DATABRICKS, "SELECT r'\\' FROM other --' FROM T"],
      ],
    ],
    [
      'LATERAL is allowed only directly before UNNEST, FLATTEN or a subquery.',
      [[AWS_REDSHIFT, 'SELECT a FROM T LATERAL VIEW EXPLODE(x) e AS v, other']],
    ],
    [
      'IS DISTINCT FROM is not allowed. Use NOT (a <=> b), or a <=> b for IS NOT DISTINCT FROM.',
      [[DATABRICKS, 'SELECT is distinct FROM other']],
    ],
    [
      'JOIN is allowed only after FROM.',
      [[DATABRICKS, 'SELECT a FROM T LATERAL VIEW EXPLODE(x) e AS v JOIN other']],
    ],
    [
      'This function is not allowed.',
      [[DATABRICKS, 'SELECT a FROM T LATERAL VIEW read_files(x) e AS v']],
    ],
    [
      'LATERAL VIEW needs column names after AS.',
      [[DATABRICKS, 'SELECT a FROM T LATERAL VIEW EXPLODE(x) as JOIN other']],
    ],
    [
      'Only SELECT is allowed in a subquery.',
      [
        [DUCKDB, "SELECT (SUMMARIZE 'file.csv') FROM T"],
        [DUCKDB, 'WITH "describe" AS (SELECT 1) SELECT * FROM (describe)'],
        [DUCKDB, 'SELECT a FROM T WHERE a IN (desc)'],
        [DUCKDB, 'SELECT a FROM T WHERE EXISTS (SHOW)'],
        [DUCKDB, 'SELECT (PIVOT_WIDER other ON a) FROM T'],
      ],
    ],
    [
      'IS DISTINCT FROM is not allowed. Use NOT (a <=> b), or a <=> b for IS NOT DISTINCT FROM.',
      [
        [DATABRICKS, 'SELECT a IS DISTINCT FROM b FROM T'],
        [DATABRICKS, 'SELECT a FROM T WHERE a IS NOT DISTINCT FROM b'],
      ],
    ],
    [
      'Write LATERAL VIEW as: function(...) name AS column.',
      [[DATABRICKS, 'SELECT a FROM T LATERAL VIEW EXPLODE(x) e']],
    ],
    [
      'LATERAL VIEW needs column names after AS.',
      [[DATABRICKS, 'SELECT a FROM T LATERAL VIEW EXPLODE(x) e AS']],
    ],
    [
      'Call functions by their plain name, without a schema and without quotes.',
      [[DATABRICKS, 'SELECT a FROM T LATERAL VIEW ds.fn(x) e AS v']],
    ],
  ])('refuses on one Storage: %s', (reason, cases) => {
    it.each(cases)('%s: %s', (...args) => {
      expect(reasonOf(args)).toBe(reason);
    });
  });

  describe('reasons', () => {
    it.each(ALL)('%s: gives an array example that the check accepts', type => {
      const example = ARRAY_COLUMN[type];
      expect(check([type, 'SELECT a FROM T t, t.items'])).toEqual({
        ok: false,
        reason: `An array column is not a table. Read an array column as in: ${example}.`,
      });
      const sql = `SELECT a ${example.replace('table_name', TABLES[type])}`;
      expect(check([type, sql, TABLES[type]])).toEqual({ ok: true, sql });
    });

    it.each<Case>([
      [GOOGLE_BIGQUERY, 'my-project-1.ds.t'],
      [GOOGLE_BIGQUERY, '`example.com:proj.ds.t`', '`example.com:proj.ds.t`'],
      [SNOWFLAKE, 'DB."SCH"."TBL"'],
      [SNOWFLAKE, 'DB."sch"."tbl"', 'DB."sch"."tbl"'],
    ])(
      'names the table of the Data Mart as reports read it, on %s: %s',
      (...[type, shown, tableName]) => {
        const name = tableName ?? TABLES[type];
        expect(restrictSqlToTable('SELECT a FROM private_name', name, type)).toEqual({
          ok: false,
          reason: `The query can read only ${shown}, its CTEs and subqueries. Read an array column as in: ${ARRAY_COLUMN[type]}.`,
        });
      }
    );
  });

  it('reads long SQL in linear time', () => {
    const sql = `SELECT ${'a.b, (c), '.repeat(100_000)}1 FROM ${'T t, '.repeat(20_000)}T`;
    const startedAt = Date.now();
    expect(check([DATABRICKS, sql]).ok).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(30_000);
  }, 60_000);
});
