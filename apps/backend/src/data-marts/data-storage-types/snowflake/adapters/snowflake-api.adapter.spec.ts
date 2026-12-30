import { Readable } from 'node:stream';
import * as snowflake from 'snowflake-sdk';
import { SnowflakeApiAdapter } from './snowflake-api.adapter';
import { SnowflakeAuthMethod } from '../enums/snowflake-auth-method.enum';

const mockConnection = {
  isUp: jest.fn().mockReturnValue(true),
  connect: jest.fn((cb: (e: Error | null) => void) => cb(null)),
  execute: jest.fn(),
  destroy: jest.fn((cb: (e: Error | null) => void) => cb(null)),
};

jest.mock('snowflake-sdk', () => ({
  configure: jest.fn(),
  createConnection: jest.fn(() => mockConnection),
}));

describe('SnowflakeApiAdapter STATEMENT_TIMEOUT_IN_SECONDS (Phase 3)', () => {
  const stmt = {
    getColumns: () => [],
    getQueryId: () => 'q1',
  };

  const createAdapter = () => {
    mockConnection.execute.mockImplementation((opts: { complete: (...a: unknown[]) => void }) =>
      opts.complete(null, stmt, [])
    );
    return new SnowflakeApiAdapter(
      { authMethod: SnowflakeAuthMethod.PASSWORD, username: 'u', password: 'p' } as never,
      { account: 'a', warehouse: 'w' } as never
    );
  };

  beforeEach(() => jest.clearAllMocks());

  it('adds parameters.STATEMENT_TIMEOUT_IN_SECONDS (ms→s) when a timeout is passed', async () => {
    const adapter = createAdapter();

    await adapter.executeQuery('SELECT 1', { queryTimeoutMs: 30000 });

    expect(mockConnection.execute.mock.calls[0][0]).toMatchObject({
      parameters: { STATEMENT_TIMEOUT_IN_SECONDS: 30 },
    });
  });

  it('rounds a sub-second remainder up (1500ms → 2s)', async () => {
    const adapter = createAdapter();

    await adapter.executeQuery('SELECT 1', { queryTimeoutMs: 1500 });

    expect(mockConnection.execute.mock.calls[0][0].parameters).toEqual({
      STATEMENT_TIMEOUT_IN_SECONDS: 2,
    });
  });

  it('omits parameters entirely when no timeout is passed (regression)', async () => {
    const adapter = createAdapter();

    await adapter.executeQuery('SELECT 1');

    expect(mockConnection.execute.mock.calls[0][0]).not.toHaveProperty('parameters');
  });

  it('cancels the running statement when the abort signal fires', async () => {
    // execute stays pending until cancel fires the complete callback (like a real cancelled query).
    let complete!: (e: Error | null, s: unknown, r: unknown[]) => void;
    const statement = {
      cancel: jest.fn((cb: () => void) => {
        complete(new Error('SQL execution canceled'), stmt, []);
        cb();
      }),
    };
    mockConnection.execute.mockImplementation((opts: { complete: (...a: unknown[]) => void }) => {
      complete = opts.complete as never;
      return statement;
    });
    const adapter = new SnowflakeApiAdapter(
      { authMethod: SnowflakeAuthMethod.PASSWORD, username: 'u', password: 'p' } as never,
      { account: 'a', warehouse: 'w' } as never
    );
    const controller = new AbortController();
    controller.abort();

    await expect(adapter.executeQuery('SELECT 1', { signal: controller.signal })).rejects.toThrow();
    expect(statement.cancel).toHaveBeenCalledTimes(1);
  });

  it('does not attach a lingering abort listener when the query completes synchronously', async () => {
    const cancel = jest.fn((cb: () => void) => cb());
    const syncStmt = { getColumns: () => [], getQueryId: () => 'q1', cancel };
    // execute completes synchronously, before the adapter can register the abort handler.
    mockConnection.execute.mockImplementation((opts: { complete: (...a: unknown[]) => void }) => {
      opts.complete(null, syncStmt, []);
      return syncStmt;
    });
    const adapter = new SnowflakeApiAdapter(
      { authMethod: SnowflakeAuthMethod.PASSWORD, username: 'u', password: 'p' } as never,
      { account: 'a', warehouse: 'w' } as never
    );
    const controller = new AbortController();

    await adapter.executeQuery('SELECT 1', { signal: controller.signal });
    // The query already finished; a later abort on the (reused) signal must not reach the statement.
    controller.abort();

    expect(cancel).not.toHaveBeenCalled();
  });
});

describe('SnowflakeApiAdapter result rows', () => {
  const rows = [{ ID: 1 }, { ID: 2 }];
  const stmt = {
    getColumns: () => [],
    getQueryId: () => 'q1',
    streamRows: () => Readable.from(rows),
  };
  const adapter = () =>
    new SnowflakeApiAdapter(
      { authMethod: SnowflakeAuthMethod.PASSWORD, username: 'u', password: 'p' } as never,
      { account: 'a', warehouse: 'w' } as never
    );

  beforeEach(() => {
    jest.clearAllMocks();
    // The driver collects the rows itself unless the result is streamed.
    mockConnection.execute.mockImplementation(
      (opts: { streamResult?: boolean; complete: (...a: unknown[]) => void }) =>
        opts.streamResult ? opts.complete(null, stmt) : opts.complete(null, stmt, rows)
    );
  });

  it('returns the rows by default', async () => {
    const result = await adapter().executeQuery('SELECT 1');

    expect(mockConnection.execute.mock.calls[0][0].streamResult).toBe(false);
    expect(result.rows).toEqual(rows);
  });

  it('returns a stream and does not collect the rows when the result is streamed', async () => {
    const result = await adapter().executeQuery('SELECT 1', { streamResult: true });

    expect(mockConnection.execute.mock.calls[0][0].streamResult).toBe(true);
    expect(result).toMatchObject({ queryId: 'q1', rows: undefined });
    expect(await result.streamRows().toArray()).toEqual(rows);
  });

  it('streams the first result of several statements', async () => {
    // The driver first completes the statement that holds them all. It has no columns and no rows.
    const parent = { getColumns: () => undefined, getQueryId: () => 'parent' };
    mockConnection.execute.mockImplementation((opts: { complete: (...a: unknown[]) => void }) => {
      opts.complete(null, parent);
      opts.complete(null, stmt);
    });

    const result = await adapter().executeQuery('SELECT 1; SELECT 2', { streamResult: true });

    expect(result.queryId).toBe('q1');
    expect(await result.streamRows().toArray()).toEqual(rows);
  });

  it('reads one row of a query plan', async () => {
    const plan = { GlobalStats: { bytesAssigned: 1 } };
    let read = 0;
    const stream = new Readable({
      objectMode: true,
      highWaterMark: 1,
      read() {
        read += 1;
        this.push(read > 1000 ? null : { content: JSON.stringify(plan) });
      },
    });
    mockConnection.execute.mockImplementation((opts: { complete: (...a: unknown[]) => void }) =>
      opts.complete(null, { ...stmt, streamRows: () => stream })
    );

    expect(await adapter().executeDryRunQuery('SELECT 1')).toEqual(plan);
    expect(mockConnection.execute.mock.calls[0][0].streamResult).toBe(true);
    expect(read).toBeLessThan(10);
    expect(stream.destroyed).toBe(true);
  });

  it('does not collect the rows of a created view', async () => {
    await adapter().createView('db.s.v', 'SELECT 1');

    expect(mockConnection.execute.mock.calls[0][0].streamResult).toBe(true);
  });
});

describe('SnowflakeApiAdapter connection options', () => {
  beforeEach(() => jest.clearAllMocks());

  it('passes the key-pair passphrase as privateKeyPass and enables advisory CRL checks', () => {
    new SnowflakeApiAdapter(
      {
        authMethod: SnowflakeAuthMethod.KEY_PAIR,
        username: 'u',
        privateKey: 'key',
        privateKeyPassphrase: 'secret',
      } as never,
      { account: 'a', warehouse: 'w' } as never
    );

    expect(snowflake.createConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        authenticator: 'SNOWFLAKE_JWT',
        privateKey: 'key',
        privateKeyPass: 'secret',
        certRevocationCheckMode: 'ADVISORY',
      })
    );
  });
});
