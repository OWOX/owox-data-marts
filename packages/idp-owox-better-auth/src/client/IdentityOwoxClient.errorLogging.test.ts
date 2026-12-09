import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { ImpersonatedIdTokenFetcher } from '@owox/internal-helpers';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { inspect } from 'node:util';
import { ZodError } from 'zod';
import type { TokenRequest } from './dto/index.js';
import { IdentityOwoxClient } from './IdentityOwoxClient.js';

const C2C_TOKEN = 'c2c-id-token';
const REFRESH_TOKEN = 'secret-refresh-token';

function clientFailingWith(
  fail: (config: InternalAxiosRequestConfig) => AxiosError | Promise<unknown>,
  config: { resolve?: boolean; client?: Record<string, unknown> } = {}
): IdentityOwoxClient {
  // The mocked axios.create drops the client timeout, and the axios default is 0.
  const http = axios.create({
    adapter: cfg => {
      const result = fail(cfg);
      return config.resolve ? (result as Promise<never>) : Promise.reject(result);
    },
    timeout: 3000,
  });
  jest.spyOn(axios, 'create').mockReturnValueOnce(http);
  jest.spyOn(ImpersonatedIdTokenFetcher.prototype, 'getIdToken').mockResolvedValue(C2C_TOKEN);

  return new IdentityOwoxClient({
    clientBaseUrl: 'https://idp.example.com',
    clientTimeout: '3s',
    clientBackchannelPrefix: '/internal/',
    c2cServiceAccountEmail: 'service@example.iam.gserviceaccount.com',
    c2cTargetAudience: 'https://idp.example.com/internal',
    ...config.client,
  });
}

const withStatus =
  (status: number, data: unknown = {}) =>
  (config: InternalAxiosRequestConfig) =>
    new AxiosError(`status ${status}`, AxiosError.ERR_BAD_RESPONSE, config, undefined, {
      data,
      status,
      statusText: '',
      headers: {},
      config,
    });

// The backend logger spreads the exception into `metadata`, and pino writes it as JSON.
const loggedForm = (error: unknown) => JSON.stringify({ metadata: { ...(error as object) } });

const expectNoSecrets = (error: unknown, ...secrets: string[]) => {
  for (const secret of ['Bearer', C2C_TOKEN, ...secrets]) {
    expect(loggedForm(error)).not.toContain(secret);
  }
};

const timeout = (config: InternalAxiosRequestConfig) =>
  new AxiosError('timeout of 3000ms exceeded', 'ECONNABORTED', config);

const refreshGrant = {
  grantType: 'refresh_token' as const,
  clientId: 'mcp-client',
  refreshToken: REFRESH_TOKEN,
  resource: 'https://mcp.example.com/mcp',
};

describe('IdentityOwoxClient error logging', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps only a request summary when the token exchange times out', async () => {
    const client = clientFailingWith(timeout);

    const error = await client.exchangeMcpOAuthToken(refreshGrant).catch((e: unknown) => e);

    expect(loggedForm(error)).toContain('ECONNABORTED');
    expectNoSecrets(error, REFRESH_TOKEN);
    expect(JSON.parse(JSON.stringify((error as Error).cause))).toEqual({
      name: 'AxiosError',
      message: 'timeout of 3000ms exceeded',
      code: 'ECONNABORTED',
      method: 'POST',
      path: '/internal/idp/oauth/token',
      timeoutMs: 3000,
    });
    expect((error as Error).cause).toBeInstanceOf(Error);
    expect(Object.getOwnPropertyNames((error as Error).cause).sort()).toEqual([
      'message',
      'name',
      'stack',
      'toJSON',
    ]);
    const inspected = inspect(error, { depth: null, showHidden: true });
    expect(inspected).not.toContain(C2C_TOKEN);
    expect(inspected).not.toContain(REFRESH_TOKEN);
  });

  it('keeps the status in the summary', async () => {
    const client = clientFailingWith(withStatus(503));

    const error = await client.exchangeMcpOAuthToken(refreshGrant).catch((e: unknown) => e);

    expect(error).toMatchObject({ status: 503 });
    expect(JSON.parse(JSON.stringify((error as Error).cause))).toMatchObject({ status: 503 });
    expect(loggedForm(error)).toContain('503');
    expectNoSecrets(error, REFRESH_TOKEN);
  });

  it('keeps only a summary for a token exchange 401 that is not an authentication error', async () => {
    const client = clientFailingWith(withStatus(401, { message: 'upstream' }));

    const error = await client.exchangeMcpOAuthToken(refreshGrant).catch((e: unknown) => e);

    expect((error as Error).name).toBe('IdpFailedException');
    expectNoSecrets(error, REFRESH_TOKEN);
  });

  it('keeps the response body of a 400 for the controllers', async () => {
    const client = clientFailingWith(withStatus(400, { error: 'invalid_grant' }));

    const error = await client
      .getToken({ grantType: 'refresh_token', refreshToken: REFRESH_TOKEN } as TokenRequest)
      .catch((e: unknown) => e);

    expect((error as { context: { body: unknown } }).context.body).toEqual({
      error: 'invalid_grant',
    });
    expectNoSecrets(error, REFRESH_TOKEN);
  });

  it('keeps only a summary when the project list fails', async () => {
    const client = clientFailingWith(withStatus(500));

    const error = await client.getProjects('Bearer user-access-token').catch((e: unknown) => e);

    expect((error as Error).name).toBe('IdpFailedException');
    expectNoSecrets(error, 'user-access-token');
  });

  it('drops the query string from the path', async () => {
    const client = clientFailingWith(cfg =>
      withStatus(500)({ ...cfg, url: `${cfg.url}?token=query-secret` })
    );

    const error = await client.exchangeMcpOAuthToken(refreshGrant).catch((e: unknown) => e);

    const cause = JSON.parse(JSON.stringify((error as Error).cause)) as { path: string };
    expect(cause.path).not.toContain('?');
    expectNoSecrets(error, 'query-secret');
  });

  it('omits an empty message from the summary', async () => {
    const client = clientFailingWith(cfg => new AxiosError('', 'ECONNABORTED', cfg));

    const error = await client.exchangeMcpOAuthToken(refreshGrant).catch((e: unknown) => e);

    expect(JSON.parse(JSON.stringify((error as Error).cause))).not.toHaveProperty('message');
    expect((error as Error).cause).toBeInstanceOf(Error);
  });

  it('passes a non-axios error through unchanged', async () => {
    const client = clientFailingWith(
      config =>
        Promise.resolve({
          data: { unexpected: true },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        }),
      { resolve: true }
    );

    const error = await client.getJwks().then(
      () => undefined,
      (e: unknown) => e
    );

    expect(error).toBeInstanceOf(ZodError);
    expect((error as Error).name).not.toBe('IdpFailedException');
  });

  it('keeps the Google identity token out of the error', async () => {
    const client = clientFailingWith(withStatus(500));

    const error = await client
      .exchangeGoogleIdentityToken({
        googleIdentityToken: 'google-id-token',
        biProjectId: 'project-1',
      })
      .catch((e: unknown) => e);

    expect((error as { context: unknown }).context).toEqual({
      projectId: 'project-1',
      responseData: {},
    });
    expectNoSecrets(error, 'google-id-token');
  });

  it('keeps the Google identity token out of the error when C2C is not configured', async () => {
    const client = clientFailingWith(withStatus(500), {
      client: { c2cServiceAccountEmail: undefined, c2cTargetAudience: undefined },
    });

    const error = await client
      .exchangeGoogleIdentityToken({
        googleIdentityToken: 'google-id-token',
        biProjectId: 'project-1',
      })
      .catch((e: unknown) => e);

    expect((error as Error).name).toBe('IdpFailedException');
    expect((error as Error).message).toMatch(/C2C authentication is not configured/);
    expectNoSecrets(error, 'google-id-token');
  });

  it('keeps the MCP access token out of the error', async () => {
    const client = clientFailingWith(withStatus(500));

    const error = await client
      .verifyMcpAccessToken({
        token: 'mcp-access-token',
        resource: 'https://mcp.example.com/mcp',
        requiredScopes: ['mcp:read'],
      })
      .catch((e: unknown) => e);

    expect((error as { context: unknown }).context).toMatchObject({
      resource: 'https://mcp.example.com/mcp',
      requiredScopes: ['mcp:read'],
    });
    expectNoSecrets(error, 'mcp-access-token');
  });

  it('keeps the OAuth state out of the error', async () => {
    const client = clientFailingWith(withStatus(500));

    const error = await client
      .createMcpOAuthAuthorizationCode({
        request: {
          clientId: 'mcp-client',
          redirectUri: 'http://127.0.0.1:1455/callback',
          resource: 'https://mcp.owox.com/mcp',
          scopes: ['mcp:read'],
          state: 'oauth-state',
          codeChallenge: 'challenge',
          codeChallengeMethod: 'S256',
        },
        projectMember: { userId: 'user-1', projectId: 'project-1', roles: ['admin'] },
      })
      .catch((e: unknown) => e);

    expect((error as { context: unknown }).context).toMatchObject({
      clientId: 'mcp-client',
      projectId: 'project-1',
      userId: 'user-1',
    });
    expectNoSecrets(error, 'oauth-state');
  });

  it('keeps the auth-flow state and the email out of the error', async () => {
    const client = clientFailingWith(withStatus(500));

    const error = await client
      .completeAuthFlow({
        state: 'flow-state',
        userInfo: { uid: 'user-1', signinProvider: 'google', email: 'person@example.com' },
      })
      .catch((e: unknown) => e);

    expect((error as { context: unknown }).context).toMatchObject({ userId: 'user-1' });
    expectNoSecrets(error, 'flow-state', 'person@example.com');
  });

  it('keeps the invitee email out of the error', async () => {
    const client = clientFailingWith(withStatus(500));

    const error = await client
      .inviteProjectMember('project-1', 'invitee@example.com', 'viewer', 'actor-1')
      .catch((e: unknown) => e);

    expect((error as { context: unknown }).context).toMatchObject({
      projectId: 'project-1',
      role: 'viewer',
    });
    expectNoSecrets(error, 'invitee@example.com');
  });
});
