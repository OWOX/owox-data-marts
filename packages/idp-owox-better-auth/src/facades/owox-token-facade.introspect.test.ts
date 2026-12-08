import { describe, expect, it, jest } from '@jest/globals';
import { IdpUnavailableError } from '@owox/idp-protocol';
import type { IdentityOwoxClient } from '../client/index.js';
import type { IdpOwoxConfig } from '../config/index.js';
import { AuthenticationException, IdpFailedException } from '../core/exceptions.js';
import type { DatabaseStore } from '../store/database-store.js';
import { OwoxTokenFacade } from './owox-token-facade.js';

function setup() {
  const introspectToken = jest.fn<IdentityOwoxClient['introspectToken']>();
  const facade = new OwoxTokenFacade(
    { introspectToken } as unknown as IdentityOwoxClient,
    {} as DatabaseStore,
    {
      idpConfig: { clientId: 'app-owox' },
      jwtConfig: {
        algorithm: 'RS256',
        clockTolerance: '5s',
        issuer: 'https://ib.example.test',
        jwtKeyCacheTtl: '1h',
      },
    } as IdpOwoxConfig
  );
  return { facade, introspectToken };
}

describe('OwoxTokenFacade introspectToken', () => {
  it('reports an unavailable identity service when introspection fails upstream', async () => {
    const { facade, introspectToken } = setup();
    introspectToken.mockRejectedValue(
      // A real timeout has no status (IdentityOwoxClient.handleAxiosError).
      new IdpFailedException('Failed to introspect token', {
        cause: new Error('timeout of 3000ms exceeded'),
        status: undefined,
      })
    );

    const error = await facade.introspectToken('t').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(IdpUnavailableError);
    expect((error as IdpUnavailableError).statusCode).toBe(503);
    expect((error as Error).cause).toBeUndefined();
  });

  it('reports an unavailable identity service for a 429', async () => {
    const { facade, introspectToken } = setup();
    introspectToken.mockRejectedValue(new IdpFailedException('Rate limited', { status: 429 }));

    await expect(facade.introspectToken('t')).rejects.toBeInstanceOf(IdpUnavailableError);
  });

  it('rethrows an upstream 422 unchanged', async () => {
    const { facade, introspectToken } = setup();
    const rejection = new IdpFailedException('Unprocessable', { status: 422 });
    introspectToken.mockRejectedValue(rejection);

    await expect(facade.introspectToken('t')).rejects.toBe(rejection);
  });

  it('keeps a rejected token as an authentication failure', async () => {
    const { facade, introspectToken } = setup();
    const rejection = new AuthenticationException('Invalid or expired credentials');
    introspectToken.mockRejectedValue(rejection);

    await expect(facade.introspectToken('t')).rejects.toBe(rejection);
  });

  it('returns null for an inactive token', async () => {
    const { facade, introspectToken } = setup();
    introspectToken.mockResolvedValue({ isActive: false } as never);

    await expect(facade.introspectToken('t')).resolves.toBeNull();
  });
});
