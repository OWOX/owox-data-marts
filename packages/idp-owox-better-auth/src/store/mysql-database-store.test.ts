import { describe, expect, it, jest } from '@jest/globals';

const createPool = jest.fn((_config: unknown) => ({ query: async () => [[], undefined] }));
jest.unstable_mockModule('mysql2/promise', () => ({ default: { createPool } }));

const { MysqlDatabaseStore } = await import('./mysql-database-store.js');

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
