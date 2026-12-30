import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { test } from 'vitest';
import { AbstractStorage } from '../src/Core/AbstractStorage.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// One vm realm for each storage, because both declare a module helper with the same name.
function loadStorage(relativePath, className) {
  const context = vm.createContext({ AbstractStorage });
  const source = fs.readFileSync(path.join(__dirname, '..', relativePath), 'utf8');
  vm.runInContext(source, context, { filename: relativePath });
  return context[className];
}

const AwsRedshiftStorage = loadStorage(
  'src/Storages/AwsRedshift/AwsRedshiftStorage.js',
  'AwsRedshiftStorage'
);
const DatabricksStorage = loadStorage(
  'src/Storages/Databricks/DatabricksStorage.js',
  'DatabricksStorage'
);

function redshiftStorage(schema = 'analytics') {
  const parameters = { Schema: { value: schema }, DestinationTableName: { value: 'events' } };
  const storage = Object.create(AwsRedshiftStorage.prototype);
  storage.context = { getParameter: name => parameters[name] };
  return storage;
}

function databricksStorage() {
  const storage = Object.create(DatabricksStorage.prototype);
  storage.existingColumns = { v: { type: 'STRING' } };
  storage.getSelectedFields = () => ['v'];
  return storage;
}

const cases = [
  {
    name: 'an apostrophe',
    value: "O'Brien",
    redshift: "'O''Brien'",
    databricks: String.raw`'O\'Brien'`,
  },
  {
    name: 'a backslash',
    value: String.raw`C:\new`,
    redshift: String.raw`'C:\\new'`,
    databricks: String.raw`'C:\\new'`,
  },
  {
    name: 'a backslash at the end',
    value: 'ends with \\',
    redshift: String.raw`'ends with \\'`,
    databricks: String.raw`'ends with \\'`,
  },
  {
    name: 'a backslash before an apostrophe',
    value: String.raw`a\' b`,
    redshift: String.raw`'a\\'' b'`,
    databricks: String.raw`'a\\\' b'`,
  },
  {
    name: 'replacement patterns',
    value: String.raw`$& $'`,
    redshift: String.raw`'$& $'''`,
    databricks: String.raw`'$& $\''`,
  },
  {
    name: 'a line break',
    value: 'line 1\nline 2',
    redshift: "'line 1\nline 2'",
    databricks: "'line 1\nline 2'",
  },
];

for (const { name, value, redshift, databricks } of cases) {
  test(`AWS Redshift keeps ${name} in a value`, () => {
    const query = redshiftStorage().buildInsertBatchQuery('t', ['v'], [{ v: value }]);

    assert.ok(query.includes(`(${redshift})`), query);
  });

  test(`Databricks keeps ${name} in a value`, () => {
    const [statement] = databricksStorage().buildSelectStatementsForRecords([{ v: value }]);

    assert.equal(statement, `SELECT CAST(${databricks} AS STRING) AS \`v\``);
  });
}

test('Databricks keeps an inner quote of a JSON value', () => {
  const [statement] = databricksStorage().buildSelectStatementsForRecords([
    { v: { t: 'say "hi"' } },
  ]);

  assert.equal(statement, `SELECT CAST(${String.raw`'{"t":"say \\"hi\\""}'`} AS STRING) AS \`v\``);
});

test('column descriptions keep backslashes and apostrophes', () => {
  const description = String.raw`Customer's path C:\x`;

  assert.equal(
    databricksStorage().obfuscateSpecialCharacters(description),
    String.raw`Customer\'s path C:\\x`
  );
  assert.equal(
    redshiftStorage().escapeDescription(description),
    String.raw`Customer''s path C:\\x`
  );
  assert.equal(redshiftStorage().escapeDescription(''), '');
});

test('AWS Redshift keeps an apostrophe in the schema name of a column lookup', async () => {
  const storage = redshiftStorage("it's");
  const statements = [];
  storage.executeQueryWithResults = async sql => {
    statements.push(sql);
    return [];
  };

  await storage.getAListOfExistingColumns();

  assert.equal(statements.length, 2);
  for (const sql of statements) {
    assert.ok(sql.includes("'it''s'"), sql);
  }
});
