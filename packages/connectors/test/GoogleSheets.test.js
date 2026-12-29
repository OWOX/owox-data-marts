import assert from 'node:assert/strict';
import { test } from 'vitest';
import { GoogleSheetsSource } from '../src/Sources/GoogleSheets/Source.js';
import { AbstractConnector } from '../src/Core/AbstractConnector.js';

const DATA_TYPES = {
  STRING: 'STRING',
  BOOLEAN: 'BOOLEAN',
  INTEGER: 'INTEGER',
  NUMBER: 'NUMBER',
  DATE: 'DATE',
  DATETIME: 'DATETIME',
  TIMESTAMP: 'TIMESTAMP',
};

class HttpRequestException extends Error {
  constructor({ message, statusCode, payload }) {
    super(message);
    this.statusCode = statusCode;
    this.payload = payload;
  }
}

class ConnectorConfigurationException extends Error {}

class OauthFlowException extends Error {
  constructor({ message, payload }) {
    super(message);
    this.name = 'OauthFlowException';
    this.payload = payload;
  }
}

// src/Core/Utils/AsyncUtils.js is bundle-only (`var AsyncUtils = class …`, no
// export), so it cannot be imported here. This mirrors its one method exactly.
const AsyncUtils = {
  async delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  },
};

const OauthCredentialsDto = {
  builder() {
    const value = {};
    const builder = {
      withUser(user) {
        value.user = user;
        return builder;
      },
      withSecret(secret) {
        value.secret = secret;
        return builder;
      },
      withExpiresIn(expiresIn) {
        value.expiresIn = expiresIn;
        return builder;
      },
      build() {
        return { toObject: () => value };
      },
    };
    return builder;
  },
};

// The source reads these as bare globals, the way the built bundle supplies them;
// only its base class is a real import.
//
// Every name here must be one the built bundle actually defines. `HttpUtils` used
// to be stubbed in this list: the Core util behind it was deleted when HTTP moved
// into AbstractSource, but the source kept calling it, and the stub kept 26 tests
// green against a fake the runtime no longer had. The source now goes through the
// runtime's own `fetch`, which the tests below stub per-test instead.
Object.assign(globalThis, {
  DATA_TYPES,
  LOG_LEVEL: { INFO: 'info', WARN: 'warn', ERROR: 'error' },
  HTTP_STATUS: {
    UNAUTHORIZED: 401,
    FORBIDDEN: 403,
    TOO_MANY_REQUESTS: 429,
    SUCCESS_MIN: 200,
    SUCCESS_MAX: 299,
    SERVER_ERROR_MIN: 500,
  },
  AsyncUtils,
  HttpRequestException,
  ConnectorConfigurationException,
  OauthCredentialsDto,
  OauthFlowException,
  PARAMETER_OWNER: { SOURCE: 'source', STORAGE: 'storage' },
  CONFIG_ATTRIBUTES: {
    SECRET: 'SECRET',
    ADVANCED: 'ADVANCED',
    HIDE_IN_CONFIG_FORM: 'HIDE_IN_CONFIG_FORM',
    OAUTH_FLOW: 'OAUTH_FLOW',
    DYNAMIC_OPTIONS: 'DYNAMIC_OPTIONS',
  },
  OAUTH_CONSTANTS: {
    UI: 'UI',
    SECRET: 'SECRET',
    REQUIRED: 'REQUIRED',
  },
});

function createSource({
  headerRow = 1,
  range = '',
  importAllColumns = true,
  fields = 'sheet _owox_row_number',
  inferTypes = true,
  authType = null,
  outputSchemaFieldTypes,
  sheetName = 'Data',
} = {}) {
  const logs = [];
  const source = Object.create(GoogleSheetsSource.prototype);
  const parameters = {
    HeaderRow: { value: headerRow },
    Range: { value: range },
    SheetName: { value: sheetName },
    SpreadsheetId: { value: 'spreadsheet-id' },
    ImportAllColumns: { value: importAllColumns },
    Fields: { value: fields },
    InferTypes: { value: inferTypes },
    MaxFetchRetries: { value: 3 },
    InitialRetryDelay: { value: 1 },
  };
  if (authType) {
    parameters.AuthType = { value: authType, items: {} };
  }
  if (outputSchemaFieldTypes !== undefined) {
    parameters.OutputSchemaFieldTypes = { value: outputSchemaFieldTypes };
  }
  source.context = {
    getParameter: name => parameters[name] ?? null,
    log(_level, message) {
      logs.push(message);
    },
    emitAnalytics() {},
  };
  source.logs = logs;
  source.accessToken = null;
  source.tokenExpiryTime = null;
  return source;
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

const originalFetch = globalThis.fetch;

/**
 * Runs `run` with `globalThis.fetch` replaced by `responder`.
 *
 * The source calls the runtime's own `fetch` directly — there is no HTTP
 * indirection object left to substitute — so this stubs the real thing and hands
 * back real `Response` objects. A test that passed against a hand-rolled response
 * shape would prove nothing about what ships.
 *
 * @param {(url: string, options: object, callNumber: number) => Response} responder
 * @param {(calls: Array<{url: string, options: object}>) => Promise<void>} run
 */
async function withFetch(responder, run) {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return responder(url, options, calls.length);
  };
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function jsonResponse(body, init = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
}

test('preserves explicit false defaults inside the Google Sheets configuration only', () => {
  const parameters = {
    InferTypes: { value: false },
    ImportAllColumns: { value: false },
  };
  let registered;
  const context = {
    getParameter: name => parameters[name] ?? null,
    registerParameters(declared) {
      registered = declared;
    },
    log() {},
  };

  const source = new GoogleSheetsSource(context);

  assert.deepEqual(
    Array.from(registered.AuthType.oneOf, option => option.value),
    ['oauth2', 'service_account']
  );
  // A declared default of `true` would be applied over the user's explicit
  // `false` during validation, so the constructor has to read the value first.
  assert.equal(registered.InferTypes.default, false);
  assert.equal(registered.ImportAllColumns.default, false);
  assert.equal(source.parameters, registered);
});

test('rejects OAuth authorization when required Google Sheets permissions were not granted', async () => {
  const source = Object.create(GoogleSheetsSource.prototype);

  await withFetch(
    () =>
      jsonResponse({
        access_token: 'access-token',
        refresh_token: 'refresh-token',
        expires_in: 3600,
        scope: 'https://www.googleapis.com/auth/userinfo.email',
      }),
    () =>
      assert.rejects(
        source.exchangeOauthCredentials(
          { code: 'authorization-code' },
          {
            ClientId: 'client-id',
            ClientSecret: 'client-secret',
            RedirectUri: 'https://app.example.com/oauth/google-sheets/callback',
          }
        ),
        error =>
          error instanceof OauthFlowException &&
          error.name === 'OauthFlowException' &&
          /authorization is missing required permissions/.test(error.message)
      )
  );
});

// The token exchange runs with no `this.context`: the backend builds the source
// only to call this method, and the OAuth callback is a single-use authorization
// code. It therefore uses bare `fetch`, not `urlFetchWithRetry` — which would
// need a context and would retry a code that cannot be redeemed twice.
test('exchanges OAuth credentials with a form-encoded POST and no run context', async () => {
  const source = Object.create(GoogleSheetsSource.prototype);
  assert.equal(source.context, undefined);

  await withFetch(
    (_url, _options, callNumber) =>
      callNumber === 1
        ? jsonResponse({
            access_token: 'access-token',
            refresh_token: 'refresh-token',
            scope:
              'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email',
          })
        : jsonResponse({ id: 'google-user-1', email: 'analyst@example.com' }),
    async calls => {
      await source.exchangeOauthCredentials(
        { code: 'authorization-code' },
        {
          ClientId: 'client-id',
          ClientSecret: 'client-secret',
          RedirectUri: 'https://app.example.com/oauth/google-sheets/callback',
        }
      );

      assert.equal(calls[0].url, 'https://oauth2.googleapis.com/token');
      assert.equal(calls[0].options.method, 'post');
      assert.equal(calls[0].options.headers['Content-Type'], 'application/x-www-form-urlencoded');
      assert.match(calls[0].options.body, /(^|&)code=authorization-code(&|$)/);
      assert.match(calls[0].options.body, /(^|&)grant_type=authorization_code(&|$)/);
      assert.equal(calls[1].url, 'https://www.googleapis.com/oauth2/v2/userinfo');
      assert.equal(calls[1].options.headers.Authorization, 'Bearer access-token');
    }
  );
});

// Google reports `invalid_grant` as HTTP 400 with the reason in the body. The
// exchange must read that body rather than throwing on the status, or the user
// sees "HTTP 400" instead of what actually went wrong.
test('surfaces the provider error description from a non-2xx token response', async () => {
  const source = Object.create(GoogleSheetsSource.prototype);

  await withFetch(
    () =>
      jsonResponse(
        { error: 'invalid_grant', error_description: 'Code was already redeemed.' },
        { status: 400 }
      ),
    () =>
      assert.rejects(
        source.exchangeOauthCredentials(
          { code: 'authorization-code' },
          { ClientId: 'client-id', ClientSecret: 'client-secret', RedirectUri: 'https://x/cb' }
        ),
        error =>
          error instanceof OauthFlowException &&
          error.message === 'Token exchange failed: Code was already redeemed.'
      )
  );
});

test('stores the verified Google account used by Google Picker', async () => {
  const responses = [
    {
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      expires_in: 3600,
      scope:
        'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email',
    },
    { id: 'google-user-1', email: 'analyst@example.com' },
  ];
  const source = Object.create(GoogleSheetsSource.prototype);

  await withFetch(
    () => jsonResponse(responses.shift()),
    async () => {
      const credentials = await source.exchangeOauthCredentials(
        { code: 'authorization-code' },
        {
          ClientId: 'client-id',
          ClientSecret: 'client-secret',
          RedirectUri: 'https://app.example.com/oauth/google-sheets/callback',
        }
      );

      assert.deepEqual(plain(credentials.user), {
        id: 'google-user-1',
        name: 'analyst@example.com',
        email: 'analyst@example.com',
      });
      assert.equal(credentials.expiresIn, null);
    }
  );
});

test('answers a denied spreadsheet list with one actionable sentence', async () => {
  const source = createSource({ authType: 'oauth2' });
  source.getAccessToken = async () => 'token';
  source._fetchSheetResponse = async () => {
    throw new HttpRequestException({
      message: 'Request had insufficient authentication scopes.',
      statusCode: 403,
      payload: { error: { details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] } },
    });
  };
  await assert.rejects(source.fetchFieldOptions('SpreadsheetId'), error => {
    assert.equal(
      error.message,
      'Google denied access to the spreadsheet list. Reconnect the Credential and try again.'
    );
    assert.equal(error.statusCode, 403);
    return true;
  });
});

test('keeps the Google message of a spreadsheet list 403 that a reconnect does not fix', async () => {
  const source = createSource({ authType: 'oauth2' });
  source.getAccessToken = async () => 'token';
  source._fetchSheetResponse = async () => {
    throw new HttpRequestException({
      message: 'Drive API has not been used',
      statusCode: 403,
      payload: { error: { errors: [{ reason: 'accessNotConfigured' }] } },
    });
  };
  await assert.rejects(source.fetchFieldOptions('SpreadsheetId'), error => {
    assert.match(error.message, /Drive API has not been used/);
    assert.doesNotMatch(error.message, /spreadsheet list/);
    assert.doesNotMatch(error.message, /Reconnect/);
    assert.equal(error.statusCode, 403);
    return true;
  });
});

test('gives OAuth users guidance to add the spreadsheet for access errors', () => {
  const source = createSource({ authType: 'oauth2' });
  const denied = {
    statusCode: 403,
    message: 'Forbidden',
    payload: { error: { errors: [{ reason: 'forbidden' }] } },
  };

  assert.match(source._buildSheetRequestErrorMessage(denied), /Add spreadsheet/);
  assert.doesNotMatch(source._buildSheetRequestErrorMessage(denied), /type its ID or URL/);
  assert.doesNotMatch(source._buildSheetRequestErrorMessage(denied), /service account/);
});

test('gives the reconnect hint for a bare PERMISSION_DENIED with no reason', () => {
  const source = createSource({ authType: 'oauth2' });
  const bare = {
    statusCode: 403,
    message: 'The caller does not have permission',
    payload: {
      error: {
        code: 403,
        message: 'The caller does not have permission',
        status: 'PERMISSION_DENIED',
      },
    },
  };
  const disabledApi = {
    statusCode: 403,
    message: 'Google Sheets API has not been used',
    payload: {
      error: { code: 403, status: 'PERMISSION_DENIED', details: [{ reason: 'SERVICE_DISABLED' }] },
    },
  };

  assert.match(source._buildSheetRequestErrorMessage(bare), /Reconnect Google Sheets/);
  assert.doesNotMatch(source._buildSheetRequestErrorMessage(disabledApi), /Reconnect/);
});

test('keeps a single period after a Google message that already ends with one', () => {
  const source = createSource({ authType: 'oauth2' });
  const withDot = Object.assign(new Error('Missing scopes.'), { statusCode: 403 });
  const withoutDot = Object.assign(new Error('Missing scopes'), { statusCode: 403 });

  assert.match(source._buildSheetRequestErrorMessage(withDot), /: Missing scopes\.$/);
  assert.match(source._buildSheetRequestErrorMessage(withoutDot), /: Missing scopes\.$/);

  const generic = Object.assign(new Error('Backend error.'), { statusCode: 500 });
  assert.match(source._buildSheetRequestErrorMessage(generic), /: Backend error\.$/);
});

test('gives no reconnect hint for a 403 without a JSON body', () => {
  const source = createSource({ authType: 'oauth2' });
  const message = source._buildSheetRequestErrorMessage(
    Object.assign(new Error('Forbidden'), { statusCode: 403 })
  );

  assert.match(message, /access denied: Forbidden\./);
  assert.doesNotMatch(message, /Reconnect/);
});

test('rejects OAuth authorization when Google does not return an email address', async () => {
  const responses = [
    {
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      expires_in: 3600,
      scope:
        'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email',
    },
    { id: 'google-user-1' },
  ];
  const source = Object.create(GoogleSheetsSource.prototype);

  await withFetch(
    () => jsonResponse(responses.shift()),
    () =>
      assert.rejects(
        source.exchangeOauthCredentials(
          { code: 'authorization-code' },
          {
            ClientId: 'client-id',
            ClientSecret: 'client-secret',
            RedirectUri: 'https://app.example.com/oauth/google-sheets/callback',
          }
        ),
        /email address required by Google Picker/
      )
  );
});

// A userinfo body that is not JSON must still land on the account-verification
// message: the inner try/catch is what turns a parse failure into it.
test('reports an unverifiable Google account when userinfo is not JSON', async () => {
  const source = Object.create(GoogleSheetsSource.prototype);

  await withFetch(
    (_url, _options, callNumber) =>
      callNumber === 1
        ? jsonResponse({
            access_token: 'access-token',
            refresh_token: 'refresh-token',
            scope:
              'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email',
          })
        : new Response('<html>gateway error</html>', { status: 502 }),
    () =>
      assert.rejects(
        source.exchangeOauthCredentials(
          { code: 'authorization-code' },
          { ClientId: 'client-id', ClientSecret: 'client-secret', RedirectUri: 'https://x/cb' }
        ),
        error =>
          error instanceof OauthFlowException &&
          /Could not verify the Google account/.test(error.message)
      )
  );
});

test('maps an absolute header row into an offset range and preserves absolute row numbers', () => {
  const source = createSource({ headerRow: 6, range: 'B5:C' });
  const snapshot = source._buildSheetSnapshot(
    [['ignored'], ['Name', 'Text ID'], ['Ada', '00123'], [], ['Lin', '00456']],
    true
  );

  assert.deepEqual(
    Array.from(snapshot.columns, column => column.name),
    ['name', 'text_id']
  );
  assert.deepEqual(
    plain(snapshot.rows).map(row => [row._owox_row_number, row.name, row.text_id]),
    [
      [7, 'Ada', '00123'],
      [9, 'Lin', '00456'],
    ]
  );
  assert.equal(source._buildA1Range(), "'Data'!B5:C");
  assert.equal(source._buildA1Range({ preview: true }), "'Data'!B6:C106");
});

test('previews every supported import column and at most 100 sample rows', () => {
  const source = createSource({ headerRow: 4 });

  assert.equal(source._buildA1Range({ preview: true }), "'Data'!A4:BIL104");
  assert.equal(source._buildA1Range(), "'Data'!A1:ZZZ");
  assert.deepEqual(plain(source._parseA1GridRange('$B$5:$D$20')), {
    startColumn: 2,
    endColumn: 4,
    startRow: 5,
    endRow: 20,
  });
});

test('does not allow Range to override the selected sheet tab', () => {
  const sameSheetSource = createSource({ range: "'Data'!A:D" });
  assert.equal(sameSheetSource._buildA1Range(), "'Data'!A1:D");

  const otherSheetSource = createSource({ range: "'Other'!A:D" });
  assert.throws(() => otherSheetSource._buildA1Range(), /Range must use the selected sheet 'Data'/);
});

test('rejects configured ranges that are not supported A1 notation', () => {
  const source = createSource({ range: 'R5C2:R10C4' });

  assert.throws(
    () => source._buildA1Range(),
    error =>
      error instanceof ConnectorConfigurationException &&
      error.message === 'Range must use A1 notation, for example A:D or B5:D20'
  );
});

test('extracts and validates spreadsheet IDs before building provider requests', () => {
  const source = createSource();

  assert.equal(source._extractSpreadsheetId(' spreadsheet-id_123 '), 'spreadsheet-id_123');
  assert.equal(
    source._extractSpreadsheetId(
      'https://docs.google.com/spreadsheets/d/spreadsheet-id_123/edit#gid=0'
    ),
    'spreadsheet-id_123'
  );
  assert.throws(
    () => source._extractSpreadsheetId('spreadsheet-id/values?unexpected=true'),
    error =>
      error instanceof ConnectorConfigurationException &&
      error.message === 'Spreadsheet ID or URL is invalid'
  );
});

test('preserves configuration errors wrapped by the Google Sheets request', async () => {
  const source = createSource();
  source.getAccessToken = async () => 'token';
  source._fetchSheetResponse = async () =>
    new Response('', { headers: { 'content-length': String(50 * 1024 * 1024 + 1) } });

  await assert.rejects(
    source._fetchSheetValues(),
    error =>
      error instanceof HttpRequestException &&
      error.cause instanceof ConnectorConfigurationException
  );
});

test('falls back to STRING for numeric values outside JavaScript safe precision', () => {
  const source = createSource();

  assert.equal(source._inferType([Number.MAX_SAFE_INTEGER]), DATA_TYPES.INTEGER);
  assert.equal(source._inferType([Number.MAX_SAFE_INTEGER + 1]), DATA_TYPES.STRING);
  assert.equal(source._inferType([-(Number.MAX_SAFE_INTEGER + 1)]), DATA_TYPES.STRING);
});

test('rejects more selected columns than the portable warehouse limit', () => {
  const source = createSource();
  const columns = Array.from({ length: 1599 }, (_, index) => ({ name: `column_${index + 1}` }));

  assert.throws(() => source._assertImportSize({ length: 100001 }), /100,000 data rows/);
  assert.throws(
    () => source._assertImportColumnCount(columns),
    /support up to 1,598 sheet columns/
  );
});

test('selects duplicate and colliding headers by their canonical unique identifier', () => {
  const source = createSource({
    importAllColumns: false,
    fields: 'sheet _owox_row_number, sheet name_2, sheet order_id_2',
  });
  const snapshot = source._buildSheetSnapshot(
    [
      ['Name', 'Name', 'Order ID', 'Order-ID'],
      ['first', 'second', 'A', 'B'],
    ],
    true
  );

  assert.deepEqual(
    Array.from(snapshot.columns, column => column.name),
    ['name_2', 'order_id_2']
  );
  assert.equal(snapshot.rows[0].name_2, 'second');
  assert.equal(snapshot.rows[0].order_id_2, 'B');
  assert.equal(snapshot.rows[0].name, undefined);
  assert.equal(snapshot.rows[0].order_id, undefined);
});

test('keeps duplicate suffixes inside the portable 127-byte identifier limit', () => {
  const source = createSource();
  const longHeader = 'a'.repeat(180);
  const columns = source._buildColumnDefinitions([
    longHeader,
    longHeader,
    `${longHeader}_2`,
    '_owox_row_number',
  ]);

  assert.equal(new Set(columns.map(column => column.name)).size, 4);
  assert.ok(columns.every(column => Buffer.byteLength(column.name, 'utf8') <= 127));
  assert.match(columns[1].name, /_2$/);
  assert.equal(columns[3].name, 'sheet_owox_row_number');
});

test('never infers a type from text that only looks typed', () => {
  const source = createSource();
  const columns = source._buildColumnDefinitions([
    'Text ID',
    'Text Boolean',
    'Text Date',
    'Native Integer',
    'Native Number',
    'Native Boolean',
  ]);
  const rows = source._buildRows([['00123', 'true', '2026-01-01', 123, 1.5, true]], columns, 2);
  const schema = source._inferSchema(columns, rows);

  assert.equal(schema.text_id.type, DATA_TYPES.STRING);
  assert.equal(schema.text_boolean.type, DATA_TYPES.STRING);
  assert.equal(schema.text_date.type, DATA_TYPES.STRING);
  assert.equal(schema.native_integer.type, DATA_TYPES.INTEGER);
  assert.equal(schema.native_number.type, DATA_TYPES.NUMBER);
  assert.equal(schema.native_boolean.type, DATA_TYPES.BOOLEAN);
});

test('builds a schema and zero rows for a header-only snapshot', () => {
  const source = createSource();
  const snapshot = source._buildSheetSnapshot([['Name', 'ID']], true);
  const schema = source._inferSchema(snapshot.columns, snapshot.rows);

  assert.equal(snapshot.rows.length, 0);
  assert.equal(schema.name.type, DATA_TYPES.STRING);
  assert.equal(schema.id.type, DATA_TYPES.STRING);
  assert.deepEqual(Object.keys(schema), ['_owox_row_number', 'name', 'id']);
});

test('all-columns mode picks up additions while subset mode drops missing selections', () => {
  const allColumnsSource = createSource({
    importAllColumns: true,
    fields: 'sheet _owox_row_number, sheet existing',
  });
  const allSnapshot = allColumnsSource._buildSheetSnapshot(
    [
      ['Existing', 'Added'],
      ['old', 'new'],
    ],
    true
  );
  assert.deepEqual(
    Array.from(allSnapshot.columns, column => column.name),
    ['existing', 'added']
  );

  const subsetSource = createSource({
    importAllColumns: false,
    fields: 'sheet _owox_row_number, sheet existing, sheet removed',
  });
  const subsetSnapshot = subsetSource._buildSheetSnapshot(
    [
      ['Existing', 'Added'],
      ['old', 'new'],
    ],
    true
  );
  assert.deepEqual(
    Array.from(subsetSnapshot.columns, column => column.name),
    ['existing']
  );
  assert.match(subsetSource.logs[0], /removed/);
});

test('uses the selected fields subset and never writes unselected sheet columns', () => {
  const source = createSource({
    importAllColumns: 'false',
    fields: 'sheet _owox_row_number, sheet campaign, sheet spend',
  });

  const snapshot = source._buildSheetSnapshot(
    [
      ['Campaign', 'Spend', 'Internal note'],
      ['Brand', 100, 'do not import'],
    ],
    true
  );
  const schema = source._inferSchema(snapshot.columns, snapshot.rows);

  assert.deepEqual(
    Array.from(snapshot.columns, column => column.name),
    ['campaign', 'spend']
  );
  assert.deepEqual(Object.keys(snapshot.rows[0]), ['_owox_row_number', 'campaign', 'spend']);
  assert.deepEqual(Object.keys(schema), ['_owox_row_number', 'campaign', 'spend']);
});

test('keeps rows that have values only in unselected columns', () => {
  const source = createSource({
    importAllColumns: false,
    fields: 'sheet _owox_row_number, sheet notes',
  });

  const snapshot = source._buildSheetSnapshot(
    [
      ['Name', 'Email', 'Notes'],
      ['Ada', 'ada@example.test', 'Keep'],
      ['Bob', 'bob@example.test', ''],
      ['Cara', 'cara@example.test'],
    ],
    true
  );

  assert.deepEqual(
    Array.from(snapshot.rows, row => row._owox_row_number),
    [2, 3, 4]
  );
  assert.deepEqual(
    Array.from(snapshot.rows, row => row.notes),
    ['Keep', null, null]
  );
});

test('does not map a missing generated column name to a newly named column at the same position', () => {
  const source = createSource({
    importAllColumns: false,
    fields: 'sheet _owox_row_number, sheet product_keys, sheet test1, sheet column_5',
  });

  const snapshot = source._buildSheetSnapshot(
    [
      ['Product Keys', 'Unused 1', 'Test1', 'Unused 2', 'Product Keys With Session'],
      [6556956, 'ignore', 11, 'ignore', 6556956],
    ],
    true
  );
  const schema = source._inferSchema(snapshot.columns, snapshot.rows);

  assert.deepEqual(
    Array.from(snapshot.columns, column => column.name),
    ['product_keys', 'test1']
  );
  assert.deepEqual(Object.keys(snapshot.rows[0]), ['_owox_row_number', 'product_keys', 'test1']);
  assert.deepEqual(Object.keys(schema), ['_owox_row_number', 'product_keys', 'test1']);
  assert.equal(snapshot.rows[0].product_keys_with_session, undefined);
  assert.match(source.logs[0], /column_5/);
});

test('preview exposes both technical fields but imported-at remains optional at runtime', () => {
  const sourceWithoutImportedAt = createSource();
  const columns = sourceWithoutImportedAt._buildColumnDefinitions(['Name']);
  const rows = sourceWithoutImportedAt._buildRows([['Ada']], columns, 2);
  const runtimeSchema = sourceWithoutImportedAt._inferSchema(columns, rows);
  const previewSchema = sourceWithoutImportedAt._buildFieldsSchema(
    sourceWithoutImportedAt._inferSchema(columns, rows, { includeImportedAt: true })
  );

  assert.equal(rows[0]._owox_imported_at, undefined);
  assert.equal(runtimeSchema._owox_imported_at, undefined);
  assert.ok(previewSchema.sheet.fields._owox_row_number);
  assert.ok(previewSchema.sheet.fields._owox_imported_at);
  assert.ok(previewSchema.sheet.defaultFields.includes('_owox_imported_at'));
  assert.deepEqual(Array.from(previewSchema.sheet.uniqueKeys), ['_owox_row_number']);

  const sourceWithImportedAt = createSource({
    fields: 'sheet _owox_row_number, sheet _owox_imported_at',
  });
  const selectedRows = sourceWithImportedAt._buildRows([['Ada']], columns, 2);
  const selectedSchema = sourceWithImportedAt._inferSchema(columns, selectedRows);
  assert.equal(typeof selectedRows[0]._owox_imported_at, 'string');
  assert.match(selectedRows[0]._owox_imported_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/);
  assert.equal(selectedSchema._owox_imported_at.type, DATA_TYPES.TIMESTAMP);
});

test('does not retry or wrap an aborted Google Sheets request', async () => {
  const source = createSource();
  const abortController = new AbortController();
  const reason = new Error('preview cancelled');
  abortController.abort(reason);
  source.getAccessToken = async () => 'token';

  await assert.rejects(
    source._fetchSheetValues({ signal: abortController.signal }),
    error => error === reason
  );
  assert.equal(source.logs.length, 0);
});

test('refreshes a rejected token once and honors numeric Retry-After values', async () => {
  const source = createSource();
  const tokenCalls = [];
  let requestCount = 0;
  source.getAccessToken = async options => {
    tokenCalls.push(options.forceRefresh);
    return options.forceRefresh ? 'fresh-token' : 'stale-token';
  };
  source._fetchSheetResponse = async () => {
    requestCount += 1;
    if (requestCount === 1) {
      throw new HttpRequestException({ message: 'Unauthorized', statusCode: 401 });
    }
    return new Response(JSON.stringify({ values: [['Name']] }));
  };

  assert.deepEqual(plain(await source._fetchSheetValues()), [['Name']]);
  assert.deepEqual(tokenCalls, [false, true]);
  assert.equal(
    source._getRetryAfterMs(new Response(null, { headers: { 'Retry-After': '7' } })),
    7000
  );
});

test('rejects oversized responses before reading their body', async () => {
  const source = createSource();
  source.getAccessToken = async () => 'token';
  source._fetchSheetResponse = async () => {
    const response = new Response('', {
      headers: { 'content-length': String(50 * 1024 * 1024 + 1) },
    });
    response.text = async () => assert.fail('body should not be read');
    return response;
  };
  await assert.rejects(source._fetchSheetValues(), /response exceeds the 50 MB import limit/);
});

// Content-Length can be absent or give the compressed size, so only the read finds the size.
test('stops reading a response without a Content-Length at the size limit', async () => {
  const source = createSource();
  source.getAccessToken = async () => 'token';
  const chunk = new Uint8Array(8 * 1024 * 1024).fill(32);
  let sent = 0;
  let cancelled = false;
  source._fetchSheetResponse = async () =>
    new Response(
      new ReadableStream({
        pull(controller) {
          sent += 1;
          if (sent > 20) controller.close();
          else controller.enqueue(chunk);
        },
        cancel() {
          cancelled = true;
        },
      })
    );

  await assert.rejects(source._fetchSheetValues(), /response exceeds the 50 MB import limit/);
  assert.equal(cancelled, true);
  assert.ok(sent <= 9, `read ${sent} chunks`);
});

test('reads a character that is split between two chunks', async () => {
  const source = createSource();
  source.getAccessToken = async () => 'token';
  const bytes = new TextEncoder().encode(JSON.stringify({ values: [['Ціна €']] }));
  source._fetchSheetResponse = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
          controller.close();
        },
      })
    );

  assert.deepEqual(plain(await source._fetchSheetValues()), [['Ціна €']]);
});

// These exercise the real _fetchSheetResponse rather than replacing it. It was
// the one call path with no coverage at all, which is how a call to a deleted
// HTTP helper survived in it.
test('reads a sheet through the runtime fetch and returns its values', async () => {
  const source = createSource();
  source.getAccessToken = async () => 'sheet-token';

  await withFetch(
    () => jsonResponse({ values: [['Name'], ['Ada']] }),
    async calls => {
      assert.deepEqual(plain(await source._fetchSheetValues()), [['Name'], ['Ada']]);
      assert.match(calls[0].url, /^https:\/\/sheets\.googleapis\.com\/v4\/spreadsheets\//);
      assert.equal(calls[0].options.headers.Authorization, 'Bearer sheet-token');
    }
  );
});

test('turns a non-2xx sheet response into an error carrying its status and payload', async () => {
  const source = createSource();
  source.getAccessToken = async () => 'sheet-token';

  await withFetch(
    () =>
      jsonResponse(
        { error: { code: 404, message: 'Requested entity was not found.' } },
        { status: 404 }
      ),
    () =>
      assert.rejects(source._fetchSheetValues(), error => {
        assert.equal(error.statusCode, 404);
        assert.equal(error.payload.error.code, 404);
        assert.match(error.message, /spreadsheet was not found: Requested entity was not found\./);
        return true;
      })
  );
});

test('propagates a 401 from the real request path so the token is refreshed once', async () => {
  const source = createSource();
  const tokenCalls = [];
  source.getAccessToken = async options => {
    tokenCalls.push(options.forceRefresh);
    return options.forceRefresh ? 'fresh-token' : 'stale-token';
  };

  await withFetch(
    (_url, _options, callNumber) =>
      callNumber === 1
        ? jsonResponse({ error: { message: 'Invalid Credentials' } }, { status: 401 })
        : jsonResponse({ values: [['Name']] }),
    async calls => {
      assert.deepEqual(plain(await source._fetchSheetValues()), [['Name']]);
      assert.deepEqual(tokenCalls, [false, true]);
      assert.equal(calls[0].options.headers.Authorization, 'Bearer stale-token');
      assert.equal(calls[1].options.headers.Authorization, 'Bearer fresh-token');
    }
  );
});

test('retries a 429 from the real request path after the Retry-After delay', async () => {
  const source = createSource();
  source.getAccessToken = async () => 'sheet-token';

  await withFetch(
    (_url, _options, callNumber) =>
      callNumber === 1
        ? jsonResponse(
            { error: { message: 'Rate limited' } },
            {
              status: 429,
              headers: { 'Retry-After': '0' },
            }
          )
        : jsonResponse({ values: [['Name']] }),
    async calls => {
      assert.deepEqual(plain(await source._fetchSheetValues()), [['Name']]);
      assert.equal(calls.length, 2);
      assert.ok(source.logs.some(message => /Retrying Google Sheets request/.test(message)));
    }
  );
});

// main waited Initial Retry Delay before the first retry; the port ignored the setting and
// started at twice the built-in default.
test('waits the configured Initial Retry Delay before its first retry', async () => {
  const source = createSource();
  source.getAccessToken = async () => 'sheet-token';
  const getParameter = source.context.getParameter;
  source.context.getParameter = name =>
    name === 'InitialRetryDelay' ? { value: 1000 } : getParameter(name);
  const delays = [];
  source._delayWithAbort = async ms => {
    delays.push(ms);
  };

  await withFetch(
    (_url, _options, callNumber) =>
      callNumber === 1
        ? jsonResponse({ error: { message: 'Backend Error' } }, { status: 503 })
        : jsonResponse({ values: [['Name']] }),
    async calls => {
      assert.deepEqual(plain(await source._fetchSheetValues()), [['Name']]);
      assert.equal(calls.length, 2);
    }
  );
  assert.equal(delays.length, 1);
  assert.ok(delays[0] >= 500 && delays[0] <= 1500, `first retry after ${delays[0]} ms`);
});

test('does not retry a non-retryable status from the real request path', async () => {
  const source = createSource();
  source.getAccessToken = async () => 'sheet-token';

  await withFetch(
    () => jsonResponse({ error: { message: 'Unable to parse range' } }, { status: 400 }),
    async calls => {
      await assert.rejects(source._fetchSheetValues(), /could not read the selected range/);
      assert.equal(calls.length, 1);
    }
  );
});

// The behaviour this covers moved out of a per-connector Connector class into
// AbstractConnector's full-refresh node mode, which any source can opt into with
// `isFullRefresh` — Google Sheets is simply its first user.
test('connector always publishes empty snapshots and reports only the runtime schema fields', async () => {
  const connector = Object.create(AbstractConnector.prototype);
  const updates = [];
  const replacements = [];
  const parameters = {
    Fields: { value: 'sheet _owox_row_number' },
    ImportAllColumns: { value: false },
  };
  connector.context = {
    getParameter: name => parameters[name] ?? null,
    storageConfig: {},
    log() {},
    updateFields(fields) {
      updates.push({ fields });
    },
  };
  connector.source = {
    fieldsSchema: {
      sheet: {
        fields: {
          _owox_row_number: { type: DATA_TYPES.INTEGER },
          _owox_imported_at: { type: DATA_TYPES.TIMESTAMP },
          name: { type: DATA_TYPES.STRING },
        },
      },
    },
    fetchData: async () => [],
  };
  connector.getStorageForNode = () => ({
    replaceData: async data => replacements.push(data),
  });

  await connector.processFullRefreshNode('sheet', ['_owox_row_number'], {}, null);

  assert.deepEqual(plain(updates), [
    {
      fields: ['_owox_row_number', '_owox_imported_at', 'name'],
    },
  ]);
  // Rewritten from the schema the fetch discovered, not left at the stale
  // selection the run started with.
  assert.equal(
    parameters.Fields.value,
    'sheet _owox_row_number, sheet _owox_imported_at, sheet name'
  );
  // An empty sheet still publishes: that is how rows deleted upstream disappear.
  assert.deepEqual(replacements, [[]]);
});

// The Sheet Name picker and its setup form, ported from main (#1605).

test('declares Sheet Name as a dynamic-options field and keeps Header Row and Range advanced', () => {
  let registered;
  new GoogleSheetsSource({
    getParameter: () => null,
    registerParameters(declared) {
      registered = declared;
    },
    log() {},
  });

  assert.deepEqual(plain(registered.SheetName.attributes), ['DYNAMIC_OPTIONS']);
  assert.deepEqual(plain(registered.SheetName.optionsDependsOn), ['AuthType', 'SpreadsheetId']);
  assert.deepEqual(plain(registered.HeaderRow.attributes), ['ADVANCED']);
  assert.deepEqual(plain(registered.Range.attributes), ['ADVANCED']);
  assert.equal(registered.HeaderRow.isRequired, true);
  assert.equal(registered.HeaderRow.default, 1);
});

test('lists the spreadsheet tabs in sheet order as Sheet Name options', async () => {
  const source = createSource();
  const requestedUrls = [];
  source.getAccessToken = async () => 'token';
  source._fetchSheetResponse = async url => {
    requestedUrls.push(url);
    return jsonResponse({
      sheets: [
        { properties: { sheetId: 7, title: 'Targets', index: 2 } },
        { properties: { sheetId: 0, title: 'Summary', index: 0 } },
        { properties: { sheetId: 3, title: 'Data', index: 1 } },
        { properties: { sheetId: 9, index: 3 } },
      ],
    });
  };

  const options = await source.fetchFieldOptions('SheetName');

  const tabUrl = gid => `https://docs.google.com/spreadsheets/d/spreadsheet-id/edit#gid=${gid}`;
  assert.deepEqual(plain(options), [
    { value: 'Summary', label: 'Summary', url: tabUrl(0) },
    { value: 'Data', label: 'Data', url: tabUrl(3) },
    { value: 'Targets', label: 'Targets', url: tabUrl(7) },
  ]);
  assert.equal(requestedUrls.length, 1);
  assert.match(
    requestedUrls[0],
    /^https:\/\/sheets\.googleapis\.com\/v4\/spreadsheets\/spreadsheet-id\?fields=sheets\.properties/
  );
});

test('refreshes a rejected token once while listing spreadsheet tabs', async () => {
  const source = createSource();
  const tokenCalls = [];
  let requestCount = 0;
  source.getAccessToken = async options => {
    tokenCalls.push(options.forceRefresh);
    return 'token';
  };
  source._fetchSheetResponse = async () => {
    requestCount += 1;
    if (requestCount === 1) {
      throw new HttpRequestException({ message: 'Unauthorized', statusCode: 401 });
    }
    return jsonResponse({ sheets: [{ properties: { title: 'Data', index: 0 } }] });
  };

  assert.deepEqual(plain(await source.fetchFieldOptions('SheetName')), [
    { value: 'Data', label: 'Data' },
  ]);
  assert.deepEqual(tokenCalls, [false, true]);
});

test('requires the spreadsheet before listing its tabs', async () => {
  const source = createSource();
  const getParameter = source.context.getParameter;
  source.context.getParameter = name =>
    name === 'SpreadsheetId' ? { value: '' } : getParameter(name);
  source.getAccessToken = async () => assert.fail('token should not be requested');

  await assert.rejects(source.fetchFieldOptions('SheetName'), error => {
    assert.ok(error instanceof ConnectorConfigurationException);
    assert.match(error.message, /Spreadsheet ID or URL is required/);
    return true;
  });
});

test('declares Spreadsheet ID as a dynamic-options field depending on the auth type', () => {
  let registered;
  new GoogleSheetsSource({
    getParameter: () => null,
    registerParameters(declared) {
      registered = declared;
    },
    log() {},
  });

  assert.deepEqual(plain(registered.SpreadsheetId.attributes), ['DYNAMIC_OPTIONS']);
  assert.deepEqual(plain(registered.SpreadsheetId.optionsDependsOn), ['AuthType']);
});

test('lists the spreadsheets the account can open through Drive', async () => {
  const source = createSource({ authType: 'oauth2' });
  const requestedUrls = [];
  source.getAccessToken = async () => 'token';
  source._fetchSheetResponse = async url => {
    requestedUrls.push(url);
    return jsonResponse({
      files: [
        { id: 'first-id', name: 'Budget' },
        { id: 'spreadsheet-id', name: 'Current' },
      ],
    });
  };
  const getParameter = source.context.getParameter;
  const stored = 'https://docs.google.com/spreadsheets/d/spreadsheet-id/edit#gid=0';
  source.context.getParameter = name =>
    name === 'SpreadsheetId' ? { value: stored } : getParameter(name);

  assert.deepEqual(plain(await source.fetchFieldOptions('SpreadsheetId')), [
    { value: 'first-id', label: 'Budget' },
    { value: stored, label: 'Current' },
  ]);
  assert.equal(requestedUrls.length, 1);
  assert.match(requestedUrls[0], /^https:\/\/www\.googleapis\.com\/drive\/v3\/files\?/);
  assert.match(decodeURIComponent(requestedUrls[0]), /trashed=false/);
  assert.match(decodeURIComponent(requestedUrls[0]), /fields=nextPageToken,files\(id,name\)/);
  assert.match(
    decodeURIComponent(requestedUrls[0]),
    /mimeType='application\/vnd\.google-apps\.spreadsheet'/
  );
});

test('marks the spreadsheet list truncated when Drive returns a next page token', async () => {
  const source = createSource({ authType: 'oauth2' });
  source.getAccessToken = async () => 'token';
  source._fetchSheetResponse = async () =>
    jsonResponse({ files: [{ id: 'a', name: 'A' }], nextPageToken: 'more' });

  assert.deepEqual(plain(await source.fetchFieldOptions('SpreadsheetId')), {
    options: [{ value: 'a', label: 'A' }],
    truncated: true,
  });
});

test('lists spreadsheets while the stored spreadsheet is still empty', async () => {
  const source = createSource({ authType: 'oauth2' });
  const getParameter = source.context.getParameter;
  source.context.getParameter = name =>
    name === 'SpreadsheetId' ? { value: '' } : getParameter(name);
  source.getAccessToken = async () => 'token';
  source._fetchSheetResponse = async () => jsonResponse({ files: [{ id: 'a', name: 'A' }] });

  assert.deepEqual(plain(await source.fetchFieldOptions('SpreadsheetId')), [
    { value: 'a', label: 'A' },
  ]);
});

test('refuses to list spreadsheets for a service account', async () => {
  const source = createSource({ authType: 'service_account' });
  source.getAccessToken = async () => assert.fail('token should not be requested');

  await assert.rejects(source.fetchFieldOptions('SpreadsheetId'), error => {
    assert.ok(error instanceof ConnectorConfigurationException);
    assert.match(error.message, /Enter the spreadsheet ID or URL/);
    return true;
  });
});

test('rejects dynamic options for fields that do not provide them', async () => {
  const source = createSource();

  await assert.rejects(source.fetchFieldOptions('Range'), error => {
    assert.ok(error instanceof ConnectorConfigurationException);
    assert.match(error.message, /'Range' does not provide dynamic options/);
    return true;
  });
});

test('falls back to the default retry budget when MaxFetchRetries was never validated', async () => {
  const source = createSource();
  const getParameter = source.context.getParameter;
  source.context.getParameter = name => (name === 'MaxFetchRetries' ? null : getParameter(name));
  source._validateResponse = async response => response;

  await withFetch(
    () => jsonResponse({ ok: true }),
    async calls => {
      const response = await source._fetchSheetResponse('https://example.test', 'token');
      assert.equal(response.status, 200);
      assert.equal(calls.length, 1);
    }
  );
});

test('reports a missing credential item as a configuration error instead of a provider outage', async () => {
  const source = createSource();
  let authType = { value: 'oauth2', items: { ClientId: { value: 'client-id' } } };
  const getParameter = source.context.getParameter;
  source.context.getParameter = name => (name === 'AuthType' ? authType : getParameter(name));

  await assert.rejects(source.getAccessToken(), error => {
    assert.ok(error instanceof ConnectorConfigurationException);
    assert.match(error.message, /'AuthType\.ClientSecret' is required/);
    return true;
  });

  authType = { value: 'service_account', items: {} };
  await assert.rejects(source.getAccessToken(), /'AuthType\.ServiceAccountKey' is required/);
});

// --- Date columns ----------------------------------------------------------------------------
//
// A fake sheet that answers every read the source makes, for the ranges it asks for: the values
// read, the number formats of the preview sample, and the batched read of date columns. A
// date-like cell shows as text in the values read and as a serial with its number format in the
// grid reads, the way the Sheets API reports it. Grid blocks carry zero-based startRow and
// startColumn, as the API returns them.

function dateCell(text, serial, formatType = 'DATE') {
  return { text, serial, formatType };
}

const OCT_1 = dateCell('10/1/2026', 46296);
const OCT_2 = dateCell('10/2/2026', 46297);
const OCT_1_AT = dateCell('10/1/2026 14:30:00', 46296.604166666664, 'DATE_TIME');
const OCT_2_AT = dateCell('10/2/2026 08:00:00', 46297.333333333336, 'DATE_TIME');
const NOON = dateCell('12:00:00', 0.5, 'TIME');
const DAY_AND_HALF = dateCell('36:00:00', 1.5, 'TIME');

const isDateLike = cell => cell !== null && typeof cell === 'object';

function parseA1(range) {
  const gridRange = range.slice(range.lastIndexOf('!') + 1);
  const match = gridRange.match(/^([A-Z]+)(\d+):([A-Z]+)(\d*)$/);
  const letters = value =>
    value.split('').reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0);
  return {
    startColumn: letters(match[1]),
    startRow: Number(match[2]),
    endColumn: letters(match[3]),
    endRow: match[4] ? Number(match[4]) : Infinity,
  };
}

function sheetSlice(sheet, { startColumn, startRow, endColumn, endRow }) {
  return sheet
    .slice(startRow - 1, Math.min(endRow, sheet.length))
    .map(row => (row ?? []).slice(startColumn - 1, endColumn));
}

function gridCell(cell, { readsColumns, formattedText }) {
  if (!readsColumns) {
    return isDateLike(cell) ? { effectiveFormat: { numberFormat: { type: cell.formatType } } } : {};
  }
  if (cell === null || cell === undefined) return {};
  if (isDateLike(cell)) {
    return {
      formattedValue: formattedText(cell),
      effectiveValue: { numberValue: cell.serial },
      effectiveFormat: { numberFormat: { type: cell.formatType } },
    };
  }
  const effectiveValue =
    typeof cell === 'number'
      ? { numberValue: cell }
      : typeof cell === 'boolean'
        ? { boolValue: cell }
        : { stringValue: cell };
  return { formattedValue: String(cell), effectiveValue };
}

/**
 * @param {Array<Array<*>>} sheet - Rows from row 1; a cell is a plain value or a dateCell
 * @param {Object} [options]
 * @param {function(Array, number): Array} [options.sheetForColumnRead] - The sheet as the Nth
 *   date-column read sees it, to change the sheet between the reads
 * @param {function(Object): string} [options.formattedText] - How the date-column read renders a
 *   date cell's text
 * @param {number} [options.skipLeadingRows] - Rows the date-column read leaves out at the top of
 *   every block, reporting a later startRow for it
 */
function fakeSheet(
  sheet,
  {
    sheetForColumnRead = current => current,
    formattedText = cell => cell.text,
    skipLeadingRows = 0,
  } = {}
) {
  let columnReads = 0;
  return url => {
    const parsedUrl = new URL(url);
    if (parsedUrl.pathname.includes('/values/')) {
      const range = parseA1(decodeURIComponent(parsedUrl.pathname.split('/values/')[1]));
      return jsonResponse({
        values: sheetSlice(sheet, range).map(row =>
          row.map(cell => (isDateLike(cell) ? cell.text : (cell ?? '')))
        ),
      });
    }

    const readsColumns = parsedUrl.searchParams.get('fields').includes('formattedValue');
    const source = readsColumns ? sheetForColumnRead(sheet, columnReads++) : sheet;
    const data = parsedUrl.searchParams.getAll('ranges').map(range => {
      const bounds = parseA1(range);
      const skipped = readsColumns ? skipLeadingRows : 0;
      return {
        startRow: bounds.startRow - 1 + skipped,
        startColumn: bounds.startColumn - 1,
        rowData: sheetSlice(source, { ...bounds, startRow: bounds.startRow + skipped }).map(
          row => ({
            values: row.map(cell => gridCell(cell, { readsColumns, formattedText })),
          })
        ),
      };
    });
    return jsonResponse({ sheets: [{ data }] });
  };
}

const DATE_SHEET = [
  ['Date', 'Visitors', 'Note', 'When', 'Duration', 'Mixed'],
  [OCT_1, 912.5, 'x', OCT_1_AT, DAY_AND_HALF, OCT_1],
  [OCT_2, 1825, 'y', OCT_2_AT, NOON, 'TBD'],
];
const DATE_SHEET_FIELDS = ['date', 'visitors', 'note', 'when', 'duration', 'mixed'];

function outputSchemaTypes(fields, unlistedColumns = 'INFER') {
  return JSON.stringify({ fields, unlistedColumns });
}

function allOther(overrides = {}) {
  return outputSchemaTypes({
    ...Object.fromEntries(DATE_SHEET_FIELDS.map(name => [name, 'OTHER'])),
    ...overrides,
  });
}

async function runSheet(sheet, sourceOptions = {}, fakeOptions = {}) {
  const source = createSource(sourceOptions);
  source.getAccessToken = async () => 'token';
  return withFetch(fakeSheet(sheet, fakeOptions), async calls => {
    const rows = await source.fetchData();
    return {
      source,
      calls,
      rows: plain(rows),
      fields: plain(source.fieldsSchema.sheet.fields),
    };
  });
}

function columnOf(rows, name) {
  return rows.map(row => row[name]);
}

function requestedRanges(call) {
  return new URL(call.url).searchParams.getAll('ranges');
}

test('declares that it reads the Output Schema types of its Data Mart', () => {
  assert.equal(GoogleSheetsSource.readsOutputSchemaFieldTypes, true);
});

test('imports a column of Date cells as DATE in a Data Mart without an Output Schema', async () => {
  const { rows, fields, calls } = await runSheet(DATE_SHEET);

  assert.deepEqual(columnOf(rows, 'date'), ['2026-10-01', '2026-10-02']);
  assert.equal(fields.date.type, DATA_TYPES.DATE);

  // Everything else is imported exactly as before, date-time and time cells included.
  assert.equal(fields.visitors.type, DATA_TYPES.NUMBER);
  assert.deepEqual(columnOf(rows, 'note'), ['x', 'y']);
  assert.deepEqual(columnOf(rows, 'when'), ['10/1/2026 14:30:00', '10/2/2026 08:00:00']);
  assert.equal(fields.when.type, DATA_TYPES.STRING);
  assert.deepEqual(columnOf(rows, 'duration'), ['36:00:00', '12:00:00']);
  assert.equal(fields.duration.type, DATA_TYPES.STRING);
  assert.deepEqual(columnOf(rows, 'mixed'), ['10/1/2026', 'TBD']);
  assert.equal(fields.mixed.type, DATA_TYPES.STRING);

  // The values read, the sample formats, then one read of the only Date column.
  assert.equal(calls.length, 3);
  assert.equal(
    new URL(calls[1].url).searchParams.get('fields'),
    'sheets(data(startRow,startColumn,rowData(values(effectiveFormat(numberFormat(type))))))'
  );
  assert.deepEqual(requestedRanges(calls[2]), ["'Data'!A2:A3"]);
});

test('imports every column exactly as before, with no extra request, when the Output Schema keeps it as text', async () => {
  const { rows, fields, calls, source } = await runSheet(DATE_SHEET, {
    outputSchemaFieldTypes: allOther(),
  });

  assert.deepEqual(columnOf(rows, 'date'), ['10/1/2026', '10/2/2026']);
  assert.equal(fields.date.type, DATA_TYPES.STRING);
  assert.equal(calls.length, 1);
  assert.deepEqual(source.logs, []);
});

test('reads every declared DATE column in one request and keeps the day of date-time cells', async () => {
  const { rows, fields, calls, source } = await runSheet(DATE_SHEET, {
    outputSchemaFieldTypes: allOther({ date: 'DATE', when: 'DATE' }),
  });

  assert.deepEqual(columnOf(rows, 'date'), ['2026-10-01', '2026-10-02']);
  assert.deepEqual(columnOf(rows, 'when'), ['2026-10-01', '2026-10-02']);
  assert.equal(fields.date.type, DATA_TYPES.DATE);
  assert.equal(fields.when.type, DATA_TYPES.DATE);
  // No sample read, since nothing is inferred, and both columns in one request.
  assert.equal(calls.length, 2);
  assert.deepEqual(requestedRanges(calls[1]), ["'Data'!A2:A3", "'Data'!D2:D3"]);
  assert.deepEqual(source.logs, []);
});

test('keeps a declared DATE column as DATE and imports the cells that are not dates as empty', async () => {
  const sheet = [['Mixed'], [OCT_1], ['TBD'], [42], [NOON], [OCT_2]];

  const { rows, fields, source } = await runSheet(sheet, {
    outputSchemaFieldTypes: outputSchemaTypes({ mixed: 'DATE' }),
  });

  assert.equal(fields.mixed.type, DATA_TYPES.DATE);
  assert.deepEqual(columnOf(rows, 'mixed'), ['2026-10-01', null, null, null, '2026-10-02']);
  assert.equal(source.logs.length, 1);
  assert.match(
    source.logs[0],
    /^Column 'Mixed' is DATE in the Output Schema, but rows 3, 4, 5 are not dates in the sheet, so they were imported as empty values\./
  );
  // Row numbers only: the run log is visible to every viewer of the Data Mart.
  assert.doesNotMatch(source.logs[0], /TBD|42|12:00/);
});

test('imports a declared DATE column with no date at all as before, instead of emptying it', async () => {
  const sheet = [['Date'], ['Q4 2026'], ['TBD']];

  const { rows, fields, source } = await runSheet(sheet, {
    outputSchemaFieldTypes: outputSchemaTypes({ date: 'DATE' }),
  });

  assert.equal(fields.date.type, DATA_TYPES.STRING);
  assert.deepEqual(columnOf(rows, 'date'), ['Q4 2026', 'TBD']);
  assert.match(
    source.logs[0],
    /but none of its cells is a date in the sheet, so it was not imported as a date\. Format the cells as dates, then check that the field is still DATE in the Output Schema/
  );
});

test('detects dates in a column the Output Schema does not list yet', async () => {
  const { fields, rows } = await runSheet(DATE_SHEET, {
    outputSchemaFieldTypes: outputSchemaTypes({ visitors: 'OTHER', note: 'OTHER', when: 'OTHER' }),
  });

  assert.equal(fields.date.type, DATA_TYPES.DATE);
  assert.deepEqual(columnOf(rows, 'date'), ['2026-10-01', '2026-10-02']);
  assert.equal(fields.mixed.type, DATA_TYPES.STRING);
});

test('infers nothing when the Data Mart has imported before without an Output Schema', async () => {
  const { fields, calls } = await runSheet(DATE_SHEET, {
    outputSchemaFieldTypes: outputSchemaTypes({}, 'KEEP'),
  });

  assert.equal(fields.date.type, DATA_TYPES.STRING);
  assert.equal(calls.length, 1);
});

test('checks every row below the preview sample before inferring DATE', async () => {
  const dates = Array.from({ length: 105 }, (_, index) =>
    dateCell(`day ${index + 1}`, 46296 + index)
  );
  for (const [label, odd] of [
    ['time', NOON],
    ['date-time', OCT_2_AT],
    ['text', 'N/A'],
  ]) {
    const sheet = [['Date'], ...dates.map(cell => [cell])];
    sheet[104] = [odd];

    const inferred = await runSheet(sheet);
    assert.equal(inferred.fields.date.type, DATA_TYPES.STRING, label);
    assert.equal(inferred.rows[103].date, typeof odd === 'string' ? odd : odd.text, label);
    assert.equal(inferred.rows[0].date, 'day 1', label);
  }

  const sheet = [['Date'], ...dates.map(cell => [cell])];
  sheet[104] = [NOON];
  const declared = await runSheet(sheet, {
    outputSchemaFieldTypes: outputSchemaTypes({ date: 'DATE' }),
  });
  assert.equal(declared.fields.date.type, DATA_TYPES.DATE);
  assert.equal(declared.rows[103].date, null);
  assert.equal(declared.rows[0].date, '2026-10-01');
  assert.match(
    declared.source.logs[0],
    /but row 105 is not a date in the sheet, so it was imported as an empty value\./
  );
});

test('reads the sheet again when it changes between the reads', async () => {
  // A row inserted above the data during the first read shifts every cell down by one.
  const insertRow = sheet => [sheet[0], [OCT_2], ...sheet.slice(1)];
  const sheet = [['Date'], [OCT_1], [OCT_2]];

  for (const outputSchemaFieldTypes of [undefined, outputSchemaTypes({ date: 'DATE' })]) {
    const { fields, rows, calls, source } = await runSheet(
      sheet,
      { outputSchemaFieldTypes },
      { sheetForColumnRead: (current, read) => (read === 0 ? insertRow(current) : current) }
    );

    assert.equal(fields.date.type, DATA_TYPES.DATE);
    assert.deepEqual(columnOf(rows, 'date'), ['2026-10-01', '2026-10-02']);
    assert.equal(calls.filter(call => call.url.includes('/values/')).length, 2);
    assert.deepEqual(source.logs, ['The sheet changed while it was being read; reading it again']);
  }
});

test('takes the dates from the latest read, with a warning, when the reads keep disagreeing', async () => {
  // Every read renders the dates differently from the values read: a sheet edited throughout,
  // or two APIs formatting the same date in two ways. Either way the type must not flip.
  const sheet = [['Date'], [OCT_1], [OCT_2]];

  const { fields, rows, calls, source } = await runSheet(
    sheet,
    { outputSchemaFieldTypes: outputSchemaTypes({ date: 'DATE' }) },
    { formattedText: cell => `${cell.text} ` }
  );

  assert.equal(fields.date.type, DATA_TYPES.DATE);
  assert.deepEqual(columnOf(rows, 'date'), ['2026-10-01', '2026-10-02']);
  assert.equal(calls.filter(call => call.url.includes('/values/')).length, 2);
  assert.match(source.logs.at(-1), /^The sheet changed while it was being read, so date columns/);
});

test('on the last attempt, a row inserted between the reads shifts the dates, and the run log says so', async () => {
  // The values read never sees the new row; every date-column read does. The dates then come
  // from the date-column read, one row off, rather than being emptied (see the README).
  const SEP_30 = dateCell('9/30/2026', 46295);
  const sheet = [
    ['Date', 'Note'],
    [OCT_1, 'a'],
    [OCT_2, 'b'],
  ];

  const { fields, rows, calls, source } = await runSheet(
    sheet,
    { outputSchemaFieldTypes: outputSchemaTypes({ date: 'DATE', note: 'OTHER' }) },
    { sheetForColumnRead: current => [current[0], [SEP_30, 'new'], ...current.slice(1)] }
  );

  assert.equal(fields.date.type, DATA_TYPES.DATE);
  assert.deepEqual(columnOf(rows, 'date'), ['2026-09-30', '2026-10-01']);
  assert.deepEqual(columnOf(rows, 'note'), ['a', 'b']);
  assert.equal(calls.filter(call => call.url.includes('/values/')).length, 2);
  assert.deepEqual(source.logs, [
    'The sheet changed while it was being read; reading it again',
    'The sheet changed while it was being read, so date columns were taken from the latest read. If rows were moved or inserted during the import, run it again.',
  ]);
});

test('logs date warnings only for the attempt that is kept', async () => {
  // Column A warns about row 3 on both attempts; column B changes during the first one only.
  const sheet = [
    ['A', 'B'],
    [OCT_1, OCT_1],
    ['TBD', OCT_2],
  ];

  const { fields, rows, source } = await runSheet(
    sheet,
    { outputSchemaFieldTypes: outputSchemaTypes({ a: 'DATE', b: 'DATE' }) },
    {
      sheetForColumnRead: (current, read) =>
        read === 0 ? [current[0], [OCT_1, OCT_2], current[2]] : current,
    }
  );

  assert.equal(fields.a.type, DATA_TYPES.DATE);
  assert.deepEqual(columnOf(rows, 'b'), ['2026-10-01', '2026-10-02']);
  assert.equal(source.logs.length, 2);
  assert.equal(source.logs[0], 'The sheet changed while it was being read; reading it again');
  assert.match(source.logs[1], /^Column 'A' is DATE in the Output Schema, but row 3 is not a date/);
});

test('splits date-column reads so a long encoded tab name keeps each request URL short', async () => {
  const columnCount = 60;
  const header = Array.from({ length: columnCount }, (_, index) => `d${index + 1}`);
  const sheet = [header, header.map(() => OCT_1), header.map(() => OCT_2)];

  const { fields, rows, calls } = await runSheet(sheet, {
    sheetName: 'Планування зростання',
    outputSchemaFieldTypes: outputSchemaTypes(
      Object.fromEntries(header.map(name => [name, 'DATE']))
    ),
  });

  const columnReads = calls.filter(call => !call.url.includes('/values/'));
  assert.ok(columnReads.length > 1);
  for (const call of columnReads) {
    assert.ok(new URL(call.url).search.length < 4500, `${new URL(call.url).search.length}`);
  }
  assert.equal(columnReads.flatMap(requestedRanges).length, columnCount);
  assert.equal(fields.d60.type, DATA_TYPES.DATE);
  assert.deepEqual(columnOf(rows, 'd60'), ['2026-10-01', '2026-10-02']);
});

test('places cells by the start row the response reports', async () => {
  const sheet = [['Date'], [null], [null], [OCT_1], [OCT_2]];

  const { fields, rows, source } = await runSheet(
    sheet,
    { outputSchemaFieldTypes: outputSchemaTypes({ date: 'DATE' }) },
    { skipLeadingRows: 2 }
  );

  assert.equal(fields.date.type, DATA_TYPES.DATE);
  assert.deepEqual(columnOf(rows, 'date'), ['2026-10-01', '2026-10-02']);
  assert.deepEqual(source.logs, []);
});

test('with Infer Types off imports as DATE only the columns the Output Schema declares', async () => {
  const undeclared = await runSheet(DATE_SHEET, { inferTypes: false });
  assert.equal(undeclared.fields.date.type, DATA_TYPES.STRING);
  assert.equal(undeclared.calls.length, 1);

  const declared = await runSheet(DATE_SHEET, {
    inferTypes: false,
    outputSchemaFieldTypes: outputSchemaTypes({ date: 'DATE' }),
  });
  assert.equal(declared.fields.date.type, DATA_TYPES.DATE);
  assert.equal(declared.fields.mixed.type, DATA_TYPES.STRING);
});

test('imports no column as a date when the Output Schema field types cannot be read', async () => {
  for (const value of ['{not json', JSON.stringify({ date: 'DATE' })]) {
    const { fields, calls, source } = await runSheet(DATE_SHEET, {
      outputSchemaFieldTypes: value,
    });

    assert.equal(fields.date.type, DATA_TYPES.STRING);
    assert.equal(calls.length, 1);
    assert.match(source.logs[0], /Could not read the Output Schema field types/);
  }
});

test('creates an empty column the Output Schema declares as DATE with that type', async () => {
  const sheet = [['Date', 'Closed'], [OCT_1], [OCT_2]];

  const { fields, rows, calls } = await runSheet(sheet, {
    outputSchemaFieldTypes: outputSchemaTypes({ date: 'OTHER', closed: 'DATE' }),
  });

  assert.equal(fields.closed.type, DATA_TYPES.DATE);
  assert.deepEqual(columnOf(rows, 'closed'), [null, null]);
  assert.equal(fields.date.type, DATA_TYPES.STRING);
  assert.equal(calls.length, 1);
});

test('reads the right cells with a custom header row and range', async () => {
  const sheet = [
    ['notes above the table'],
    [],
    [null, 'Name', 'Date'],
    [null, 'Ada', OCT_1],
    [null, 'Grace', OCT_2],
  ];

  const { fields, rows, calls } = await runSheet(sheet, { headerRow: 3, range: 'B3:D' });

  assert.deepEqual(columnOf(rows, 'date'), ['2026-10-01', '2026-10-02']);
  assert.equal(fields.date.type, DATA_TYPES.DATE);
  assert.deepEqual(columnOf(rows, '_owox_row_number'), [4, 5]);
  assert.deepEqual(requestedRanges(calls[2]), ["'Data'!C4:C5"]);
});

test('reports Date columns as DATE in the field preview', async () => {
  const source = createSource();
  source.getAccessToken = async () => 'token';

  await withFetch(fakeSheet(DATE_SHEET), async calls => {
    const schema = plain(await source.fetchFieldsSchema());

    assert.equal(schema.sheet.fields.date.type, DATA_TYPES.DATE);
    assert.equal(schema.sheet.fields.when.type, DATA_TYPES.STRING);
    assert.equal(schema.sheet.fields.mixed.type, DATA_TYPES.STRING);
    assert.deepEqual(requestedRanges(calls[2]), ["'Data'!A2:A3"]);
  });
});

test('keeps the field preview working when the date check fails', async () => {
  const source = createSource();
  source.getAccessToken = async () => 'token';
  const sheetReader = fakeSheet(DATE_SHEET);

  await withFetch(
    url =>
      url.includes('/values/')
        ? sheetReader(url)
        : jsonResponse({ error: { message: 'Backend Error' } }, { status: 400 }),
    async () => {
      const schema = plain(await source.fetchFieldsSchema());

      assert.equal(schema.sheet.fields.date.type, DATA_TYPES.STRING);
      assert.equal(schema.sheet.fields.visitors.type, DATA_TYPES.NUMBER);
      assert.match(source.logs.at(-1), /^Could not check the sheet for date columns/);
    }
  );
});

test('converts a date serial to its calendar day', () => {
  const source = createSource();

  assert.equal(source._serialToDate(46296), '2026-10-01');
  // A Date time cell keeps the day it shows.
  assert.equal(source._serialToDate(46296.99), '2026-10-01');
  // Midnight a hair short, as time arithmetic can leave it, is the next day the cell shows.
  assert.equal(source._serialToDate(46296.99999999999), '2026-10-02');
  assert.equal(source._serialToDate(-1), '1899-12-29');
  assert.equal(source._serialToDate('46296'), null);
  assert.equal(source._serialToDate(Number.NaN), null);
  assert.equal(source._serialToDate(Number.POSITIVE_INFINITY), null);
  // Past year 9999, and far enough out that the timestamp is no longer a valid Date.
  assert.equal(source._serialToDate(3e6), null);
  assert.equal(source._serialToDate(123456789012), null);
});
