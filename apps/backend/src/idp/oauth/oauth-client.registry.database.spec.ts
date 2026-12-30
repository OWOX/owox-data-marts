import { DataSource } from 'typeorm';
import { OAuthDynamicClient } from './entities/oauth-dynamic-client.entity';
import { OAuthClientRegistry } from './oauth-client.registry';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('OAuthClientRegistry with a database', () => {
  it('deletes only old clients that no member has used', async () => {
    const dataSource = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [OAuthDynamicClient],
      synchronize: true,
    }).initialize();
    try {
      const registry = new OAuthClientRegistry(dataSource.getRepository(OAuthDynamicClient));
      const register = (clientId: string, ageDays: number, rest = {}) =>
        registry.register({
          clientId,
          redirectUris: ['http://127.0.0.1:1234/callback'],
          scopes: ['mcp:read'],
          createdAt: new Date(Date.now() - ageDays * DAY_MS),
          ...rest,
        });
      await register('old', 31);
      await register('recent', 29);
      await register('old-connected', 31, { status: 'success', userId: 'user-1' });
      // A member signed in, but the record of the token exchange failed.
      await register('old-signed-in', 31, { userId: 'user-1' });

      await registry.deleteUnusedClients();

      const left = await dataSource.getRepository(OAuthDynamicClient).find();
      expect(left.map(client => client.clientId).sort()).toEqual([
        'old-connected',
        'old-signed-in',
        'recent',
      ]);
    } finally {
      await dataSource.destroy();
    }
  });
});
