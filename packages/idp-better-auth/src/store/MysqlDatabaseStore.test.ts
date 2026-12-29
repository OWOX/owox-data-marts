import { describe, expect, it } from '@jest/globals';
import { MysqlDatabaseStore } from './MysqlDatabaseStore.js';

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

/** Answers are used in order for each statement; a statement without an answer gives no rows. */
function createStore(answers: Record<string, Answer[]> = {}) {
  const poolCalls: string[] = [];
  const connectionCalls: string[] = [];
  const params: Record<string, unknown[] | undefined> = {};

  const answer = async (calls: string[], call: string) => {
    calls.push(call);
    const next = answers[call]?.shift() ?? [];
    if (next instanceof Error) throw next;
    return [next, undefined];
  };
  const execute = (calls: string[]) => (sql: string, values?: unknown[]) => {
    const [, verb, table] = /^(\w+) (?:.*?(?:FROM|INTO) )?(\w+)/.exec(sql) ?? [];
    const call = `${verb} ${table}${sql.endsWith('FOR UPDATE') ? ' FOR UPDATE' : ''}`;
    params[call] = values;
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
  return { store, poolCalls, connectionCalls, params };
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
