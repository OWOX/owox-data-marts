import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { ImpersonatedIdTokenFetcher } from '@owox/internal-helpers';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { IdentityOwoxClient } from './IdentityOwoxClient.js';

const TOKEN = 'secret-access-token';

function clientFailingWith(
  fail: (config: InternalAxiosRequestConfig) => AxiosError
): IdentityOwoxClient {
  const http = axios.create({ adapter: config => Promise.reject(fail(config)) });
  jest.spyOn(axios, 'create').mockReturnValueOnce(http);
  jest.spyOn(ImpersonatedIdTokenFetcher.prototype, 'getIdToken').mockResolvedValue('c2c-id-token');

  return new IdentityOwoxClient({
    clientBaseUrl: 'https://idp.example.com',
    clientTimeout: '3s',
    clientBackchannelPrefix: '/internal/',
    c2cServiceAccountEmail: 'service@example.iam.gserviceaccount.com',
    c2cTargetAudience: 'https://idp.example.com/internal',
  });
}

const withStatus = (status: number) => (config: InternalAxiosRequestConfig) =>
  new AxiosError(`status ${status}`, AxiosError.ERR_BAD_RESPONSE, config, undefined, {
    data: {},
    status,
    statusText: '',
    headers: {},
    config,
  });

describe('IdentityOwoxClient introspection', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('reports a timeout as an identity service failure', async () => {
    const client = clientFailingWith(
      config => new AxiosError('timeout of 3000ms exceeded', 'ECONNABORTED', config)
    );

    await expect(client.introspectToken({ token: TOKEN })).rejects.toMatchObject({
      name: 'IdpFailedException',
    });
  });

  it('reports a 503 as an identity service failure', async () => {
    const client = clientFailingWith(withStatus(503));

    await expect(client.introspectToken({ token: TOKEN })).rejects.toMatchObject({
      name: 'IdpFailedException',
      status: 503,
    });
  });

  it('reports a 401 as an authentication failure', async () => {
    const client = clientFailingWith(withStatus(401));

    await expect(client.introspectToken({ token: TOKEN })).rejects.toMatchObject({
      name: 'AuthenticationException',
    });
  });

  it('does not put the token in the error context', async () => {
    const client = clientFailingWith(withStatus(503));

    const error = await client.introspectToken({ token: TOKEN }).catch((e: unknown) => e);

    expect(JSON.stringify((error as { context?: unknown }).context)).not.toContain(TOKEN);
  });

  it('reports a JWKS timeout as an identity service failure', async () => {
    const client = clientFailingWith(
      config => new AxiosError('timeout of 3000ms exceeded', 'ECONNABORTED', config)
    );

    await expect(client.getJwks()).rejects.toMatchObject({ name: 'IdpFailedException' });
  });

  it('does not report a JWKS 404 as an identity service failure', async () => {
    const client = clientFailingWith(withStatus(404));

    const error = await client.getJwks().catch((e: unknown) => e);

    expect((error as Error).name).not.toBe('IdpFailedException');
  });
});
