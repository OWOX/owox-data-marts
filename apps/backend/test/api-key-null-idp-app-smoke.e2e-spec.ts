import {
  cleanupApp,
  expectDomainManagementAllowed,
  createProjectMemberApiKey,
  decodeApiKey,
  exchangeApiKey,
  expectApiKeyAuthContext,
  expectApiKeyAuthContextStatus,
  expectCtlStatus,
  expectDataMartsAccessible,
  expectIntercomJwtRejected,
  expectProjectMemberAdministrationRejected,
  expectUserProvisioningRejected,
  readBrowserAccessToken,
  signInNullIdp,
  startOwoxApp,
  type StartedApp,
} from './utils/api-key-app-smoke';
import { useCliManifests } from './utils/cli-manifest-setup';
import * as supertest from 'supertest';

// Kept separate from the Better Auth smoke so Jest --shard can split the app boots across runners.
jest.setTimeout(180_000);

/**
 * `owox serve` without an identity provider refuses a host name that is not in its settings, and
 * a request without a token to an API route that needs one.
 */
async function expectAddressAndTokenRules(origin: string): Promise<void> {
  const get = (path: string) => supertest.agent(origin).get(path);

  await get('/auth/sign-in').set('host', 'marts.example').expect(403);
  await get('/api/flags').set('host', 'marts.example').expect(403);
  await get('/api/flags').set('host', 'localhost').expect(200);
  await get('/health/live').set('host', 'marts.example').expect(200);
  await get('/api/data-marts').set('host', 'localhost').expect(401);
}

describe('Null IDP app smoke (e2e)', () => {
  useCliManifests();

  it('creates an API key, exchanges it, binds the token, and works with owox-ctl status', async () => {
    let app: StartedApp | undefined;

    try {
      app = await startOwoxApp('none');

      await expectAddressAndTokenRules(app.origin);

      const session = await signInNullIdp(app.origin);
      const memberAccessToken = await readBrowserAccessToken(app.origin, session);
      const createdKey = await createProjectMemberApiKey(app.origin, memberAccessToken);
      const parsedKey = decodeApiKey(createdKey.apiKey);
      const apiKeyAccessToken = await exchangeApiKey(app.origin, parsedKey);

      await expectApiKeyAuthContext(app.origin, apiKeyAccessToken, parsedKey.apiKeyId);
      await expectApiKeyAuthContextStatus(app.origin, apiKeyAccessToken, undefined, 403);
      await expectApiKeyAuthContextStatus(
        app.origin,
        apiKeyAccessToken,
        `${parsedKey.apiKeyId}-other`,
        403
      );
      await expectProjectMemberAdministrationRejected(
        app.origin,
        apiKeyAccessToken,
        parsedKey.apiKeyId
      );
      await expectUserProvisioningRejected(app.origin, apiKeyAccessToken, parsedKey.apiKeyId);
      await expectIntercomJwtRejected(app.origin, apiKeyAccessToken, parsedKey.apiKeyId);
      await expectDomainManagementAllowed(app.origin, apiKeyAccessToken, parsedKey.apiKeyId);
      await expectDataMartsAccessible(app.origin, apiKeyAccessToken, parsedKey.apiKeyId);
      await expectCtlStatus(createdKey.apiKey, parsedKey);
    } finally {
      if (app) {
        await cleanupApp(app);
      }
    }
  });
});
