import { describe, expect, it, jest } from '@jest/globals';

const createPool = jest.fn((_config: unknown) => ({ query: async () => [[], undefined] }));
jest.unstable_mockModule('mysql2/promise', () => ({ default: { createPool } }));

const { MysqlDatabaseStore } = await import('./MysqlDatabaseStore.js');

type Answer = Array<Record<string, unknown>> | Error;

const ORG = { id: 'org', name: 'Org', slug: 'org' };
const TRANSACTION_WITH_INSERT = [
  'begin',
  'SELECT user FOR UPDATE',
  'SELECT member',
  'INSERT member',
  'commit',
  'release',
];

function mysqlError(code: string): Error {
  return Object.assign(new Error(code), { code });
}

function memberRow(role: string): unknown[] {
  return [expect.any(String), 'org', 'user', role, expect.any(Date)];
}

/** Answers are used in order for each statement; without an answer only the locked user read gives a row. */
function createStore(answers: Record<string, Answer[]> = {}) {
  const poolCalls: string[] = [];
  const connectionCalls: string[] = [];
  const params: Record<string, unknown[] | undefined> = {};
  const sqls: string[] = [];

  const answer = async (calls: string[], call: string) => {
    calls.push(call);
    const next =
      answers[call]?.shift() ?? (call === 'SELECT user FOR UPDATE' ? [{ id: 'user' }] : []);
    if (next instanceof Error) throw next;
    return [next, undefined];
  };
  const execute = (calls: string[]) => (sql: string, values?: unknown[]) => {
    const [, verb, table] = /^(\w+) (?:.*?(?:FROM|INTO) )?(\w+)/.exec(sql) ?? [];
    const call = `${verb} ${table}${sql.endsWith('FOR UPDATE') ? ' FOR UPDATE' : ''}`;
    params[call] = values;
    sqls.push(sql);
    return answer(calls, call);
  };

  const store = new MysqlDatabaseStore({ host: '', user: '', password: '', database: '' });
  (store as unknown as { pool: unknown }).pool = {
    execute: execute(poolCalls),
    getConnection: async () => ({
      execute: execute(connectionCalls),
      beginTransaction: () => answer(connectionCalls, 'begin'),
      commit: () => answer(connectionCalls, 'commit'),
      destroy: () => {
        connectionCalls.push('destroy');
      },
      release: () => {
        connectionCalls.push('release');
      },
    }),
  };
  return { store, poolCalls, connectionCalls, params, sqls };
}

describe('MysqlDatabaseStore.createUserStub', () => {
  it('returns the existing user when another call adds the same email first', async () => {
    const { store, poolCalls } = createStore({
      'SELECT user': [[], [{ id: 'winner' }]],
      'INSERT user': [mysqlError('ER_DUP_ENTRY')],
    });

    await expect(store.createUserStub('new@x.io')).resolves.toEqual({
      userId: 'winner',
      created: false,
    });
    expect(poolCalls).toEqual(['SELECT user', 'INSERT user', 'SELECT user']);
  });

  it.each([
    ['another error', 'ER_LOCK_DEADLOCK', [{ id: 'winner' }]],
    ['a duplicate without a user', 'ER_DUP_ENTRY', []],
  ])('passes on the insert error: %s', async (_, code, secondRead) => {
    const error = mysqlError(code);
    const { store } = createStore({ 'SELECT user': [[], secondRead], 'INSERT user': [error] });

    await expect(store.createUserStub('new@x.io')).rejects.toBe(error);
  });
});

describe('MysqlDatabaseStore.addUserToOrganization', () => {
  it('locks the user before it reads the membership', async () => {
    const { store, connectionCalls, params } = createStore();

    await store.addUserToOrganization('org', 'user', 'viewer');

    expect(connectionCalls).toEqual(TRANSACTION_WITH_INSERT);
    expect(params['SELECT user FOR UPDATE']).toEqual(['user']);
    expect(params['SELECT member']).toEqual(['user', 'org']);
    expect(params['INSERT member']).toEqual(memberRow('viewer'));
  });

  it('updates the role of an existing membership', async () => {
    const { store, connectionCalls, params } = createStore({
      'SELECT member': [[{ role: 'admin' }]],
    });

    await store.addUserToOrganization('org', 'user', 'viewer');

    expect(connectionCalls).toEqual([
      'begin',
      'SELECT user FOR UPDATE',
      'SELECT member',
      'UPDATE member',
      'commit',
      'release',
    ]);
    expect(params['UPDATE member']).toEqual(['viewer', 'user', 'org']);
  });

  it('writes no membership when the user no longer exists', async () => {
    const { store, connectionCalls } = createStore({ 'SELECT user FOR UPDATE': [[]] });

    await expect(store.addUserToOrganization('org', 'user', 'viewer')).rejects.toThrow(
      'no longer exists'
    );

    expect(connectionCalls).toEqual(['begin', 'SELECT user FOR UPDATE', 'destroy', 'release']);
  });

  it.each([
    ['write', 'INSERT member', ['begin', 'SELECT user FOR UPDATE', 'SELECT member']],
    ['start of the transaction', 'begin', []],
  ])('closes the connection when the %s fails', async (_, failedCall, callsBefore) => {
    const error = mysqlError('ER_OPTION_PREVENTS_STATEMENT');
    const { store, connectionCalls } = createStore({ [failedCall]: [error] });

    await expect(store.addUserToOrganization('org', 'user', 'viewer')).rejects.toBe(error);

    expect(connectionCalls).toEqual([...callsBefore, failedCall, 'destroy', 'release']);
  });
});

describe('MysqlDatabaseStore.createDefaultOrganizationForUser', () => {
  it.each([
    ['is new', []],
    ['already exists', [mysqlError('ER_DUP_ENTRY')]],
  ])(
    'adds the first membership through the same lock when the organization %s',
    async (_, insert) => {
      const { store, poolCalls, connectionCalls, params } = createStore({
        'INSERT organization': insert,
      });

      await store.createDefaultOrganizationForUser(ORG, 'user', 'admin');

      expect(poolCalls).toEqual(['INSERT organization']);
      expect(connectionCalls).toEqual(TRANSACTION_WITH_INSERT);
      expect(params['SELECT user FOR UPDATE']).toEqual(['user']);
      expect(params['INSERT member']).toEqual(memberRow('admin'));
    }
  );

  it('writes no membership when the organization insert fails with another error', async () => {
    const error = mysqlError('ER_LOCK_DEADLOCK');
    const { store, poolCalls, connectionCalls } = createStore({ 'INSERT organization': [error] });

    await expect(store.createDefaultOrganizationForUser(ORG, 'user', 'admin')).rejects.toBe(error);

    expect(poolCalls).toEqual(['INSERT organization']);
    expect(connectionCalls).toEqual([]);
  });
});

describe('MysqlDatabaseStore magic links', () => {
  const LINK_VALUE = '{"type":"magic-link","email":"user@x.io"}';

  it('deletes the links of a lower-case email', async () => {
    const { store, params, sqls } = createStore();

    await store.revokeMagicLinks('User@x.io');

    expect(sqls).toEqual(['DELETE FROM verification WHERE value = ?']);
    expect(params['DELETE verification']).toEqual([LINK_VALUE]);
  });

  it('deletes the links of a user before the user', async () => {
    const { store, poolCalls, params } = createStore({
      'SELECT user': [[{ id: 'user', email: 'user@x.io' }]],
      'DELETE user': [{ affectedRows: 1 } as never],
    });

    await store.deleteUserCascade('user');

    expect(params['DELETE verification']).toEqual([LINK_VALUE]);
    expect(poolCalls.slice(-3)).toEqual(['SELECT user', 'DELETE verification', 'DELETE user']);
  });
});

describe('MysqlDatabaseStore pool', () => {
  it.each([undefined, {}])('allows public key retrieval with ssl %j', async ssl => {
    createPool.mockClear();
    const store = new MysqlDatabaseStore({
      host: 'db',
      user: 'u',
      password: 'p',
      database: 'd',
      ssl,
    });

    await store.isHealthy();

    expect(createPool).toHaveBeenCalledWith(
      expect.objectContaining({ allowPublicKeyRetrieval: true })
    );
  });
});
