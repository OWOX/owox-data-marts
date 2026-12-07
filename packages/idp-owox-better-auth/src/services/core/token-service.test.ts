/**
 * Tests for TokenService JWT validation.
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { generateKeyPair, SignJWT, exportJWK } from 'jose';
import { TokenService, type TokenServiceConfig } from './token-service.js';
import type { IdentityOwoxClient } from '../../client/index.js';
import { IdpFailedException } from '../../core/exceptions.js';
import { ZodError } from 'zod';

describe('TokenService', () => {
  it('parses signed token with cached JWKS', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const publicJwk = await exportJWK(publicKey);
    (publicJwk as Record<string, unknown>).kid = 'test-key';

    const mockClient = {
      getJwks: jest.fn<IdentityOwoxClient['getJwks']>().mockResolvedValue({ keys: [publicJwk] }),
      getToken: jest.fn(),
      revokeToken: jest.fn(),
      introspectToken: jest.fn(),
      getProjects: jest.fn(),
    } as unknown as IdentityOwoxClient;

    const config: TokenServiceConfig = {
      algorithm: 'RS256',
      clockTolerance: '0s',
      issuer: 'https://issuer.test',
      jwtKeyCacheTtl: '5m',
    };

    const payload = {
      userId: 'user-1',
      projectId: 'project-1',
      userEmail: 'user@example.com',
      userFullName: 'User Example',
      userAvatar: 'https://img.test/a.png',
      roles: ['admin'],
      projectTitle: 'Demo',
      iss: config.issuer,
    };

    const token = await new SignJWT(payload)
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer(config.issuer)
      .setAudience('owox-test')
      .setExpirationTime('1h')
      .sign(privateKey);

    const service = new TokenService(mockClient, config);
    const result = await service.parse(`Bearer ${token}`);

    expect(result?.email).toBe(payload.userEmail);
    expect(mockClient.getJwks).toHaveBeenCalled();
  });

  it('parses signed token with empty roles', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const publicJwk = await exportJWK(publicKey);
    (publicJwk as Record<string, unknown>).kid = 'test-key';

    const mockClient = {
      getJwks: jest.fn<IdentityOwoxClient['getJwks']>().mockResolvedValue({ keys: [publicJwk] }),
      getToken: jest.fn(),
      revokeToken: jest.fn(),
      introspectToken: jest.fn(),
      getProjects: jest.fn(),
    } as unknown as IdentityOwoxClient;

    const config: TokenServiceConfig = {
      algorithm: 'RS256',
      clockTolerance: '0s',
      issuer: 'https://issuer.test',
      jwtKeyCacheTtl: '5m',
    };

    const payload = {
      userId: 'user-1',
      projectId: 'project-1',
      userEmail: 'user@example.com',
      userFullName: 'User Example',
      userAvatar: 'https://img.test/a.png',
      roles: '',
      projectTitle: 'Demo',
      iss: config.issuer,
    };

    const token = await new SignJWT(payload)
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer(config.issuer)
      .setAudience('owox-test')
      .setExpirationTime('1h')
      .sign(privateKey);

    const service = new TokenService(mockClient, config);
    const result = await service.parse(`Bearer ${token}`);

    expect(result?.roles).toEqual([]);
  });

  describe('when a JWKS refresh fails', () => {
    const config: TokenServiceConfig = {
      algorithm: 'RS256',
      clockTolerance: '0s',
      issuer: 'https://issuer.test',
      jwtKeyCacheTtl: '1h',
    };
    const HOUR = 3_600_000;
    const T0 = 1_000_000_000_000;

    afterEach(() => jest.restoreAllMocks());

    async function makeKey(kid: string) {
      const { publicKey, privateKey } = await generateKeyPair('RS256');
      const jwk = await exportJWK(publicKey);
      (jwk as Record<string, unknown>).kid = kid;
      const sign = (userId = 'user-1') =>
        new SignJWT({
          userId,
          projectId: 'p',
          userEmail: 'u@example.com',
          userFullName: 'U',
          userAvatar: 'https://img.test/a.png',
          projectTitle: 'T',
          roles: ['admin'],
        })
          .setProtectedHeader({ alg: 'RS256', kid })
          .setIssuer(config.issuer)
          .setExpirationTime('1h')
          .sign(privateKey);
      return { jwk, sign };
    }

    function setup(getJwks: jest.Mock<IdentityOwoxClient['getJwks']>) {
      const now = jest.spyOn(Date, 'now').mockReturnValue(T0);
      const service = new TokenService({ getJwks } as unknown as IdentityOwoxClient, config);
      return { service, at: (ms: number) => now.mockReturnValue(T0 + ms) };
    }

    it('keeps verifying with cached keys when a JWKS refresh fails', async () => {
      const a = await makeKey('a');
      const getJwks = jest
        .fn<IdentityOwoxClient['getJwks']>()
        .mockResolvedValueOnce({ keys: [a.jwk] });
      const { service, at } = setup(getJwks);
      const token = await a.sign();

      expect((await service.parse(token))?.email).toBe('u@example.com');
      // A real timeout has no status (IdentityOwoxClient.handleAxiosError).
      getJwks.mockRejectedValue(
        new IdpFailedException('Failed to fetch JWKS', { status: undefined })
      );
      at(HOUR + 1);

      expect((await service.parse(token))?.email).toBe('u@example.com');
      expect(getJwks).toHaveBeenCalledTimes(2);
    });

    it('waits 30 s before it fetches the JWKS again after a failure', async () => {
      const a = await makeKey('a');
      const getJwks = jest
        .fn<IdentityOwoxClient['getJwks']>()
        .mockResolvedValueOnce({ keys: [a.jwk] });
      const { service, at } = setup(getJwks);
      const token = await a.sign();

      await service.parse(token);
      getJwks.mockRejectedValue(new IdpFailedException('Failed to fetch JWKS'));
      at(HOUR + 1);
      await service.parse(token);
      expect(getJwks).toHaveBeenCalledTimes(2);

      at(HOUR + 10_000);
      await service.parse(token);
      expect(getJwks).toHaveBeenCalledTimes(2);

      at(HOUR + 31_000);
      await service.parse(token);
      expect(getJwks).toHaveBeenCalledTimes(3);
    });

    it('returns null when the first JWKS fetch fails', async () => {
      const a = await makeKey('a');
      const getJwks = jest
        .fn<IdentityOwoxClient['getJwks']>()
        .mockRejectedValue(new IdpFailedException('Failed to fetch JWKS'));
      const { service } = setup(getJwks);

      expect(await service.parse(await a.sign())).toBeNull();
    });

    it('returns null for an unknown key while the JWKS fetch fails', async () => {
      const a = await makeKey('a');
      const b = await makeKey('b');
      const getJwks = jest
        .fn<IdentityOwoxClient['getJwks']>()
        .mockResolvedValueOnce({ keys: [a.jwk] });
      const { service } = setup(getJwks);

      await service.parse(await a.sign());
      getJwks.mockRejectedValue(new IdpFailedException('Failed to fetch JWKS'));

      expect(await service.parse(await b.sign())).toBeNull();
    });

    it('keeps the cache expiry when a forced refresh fails', async () => {
      const a = await makeKey('a');
      const b = await makeKey('b');
      const getJwks = jest
        .fn<IdentityOwoxClient['getJwks']>()
        .mockResolvedValueOnce({ keys: [a.jwk] });
      const { service, at } = setup(getJwks);
      const tokenA = await a.sign();

      await service.parse(tokenA);
      getJwks.mockRejectedValue(new IdpFailedException('Failed to fetch JWKS'));
      expect(await service.parse(await b.sign())).toBeNull();
      expect(getJwks).toHaveBeenCalledTimes(2);

      at(5 * 60_000);
      expect((await service.parse(tokenA))?.email).toBe('u@example.com');
      expect(getJwks).toHaveBeenCalledTimes(2);
    });

    it('makes one JWKS request for concurrent callers while the refresh fails', async () => {
      const a = await makeKey('a');
      const getJwks = jest
        .fn<IdentityOwoxClient['getJwks']>()
        .mockResolvedValueOnce({ keys: [a.jwk] });
      const { service, at } = setup(getJwks);
      const token = await a.sign();

      await service.parse(token);
      getJwks.mockRejectedValue(new IdpFailedException('Failed to fetch JWKS'));
      at(HOUR + 1);

      const results = await Promise.all([service.parse(token), service.parse(token)]);

      expect(results.map(r => r?.email)).toEqual(['u@example.com', 'u@example.com']);
      expect(getJwks).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['an unparsable key set', new ZodError([])],
      ['a 422 answer', new IdpFailedException('Failed to fetch JWKS', { status: 422 })],
    ])('does not keep cached keys after %s', async (_name, failure) => {
      const a = await makeKey('a');
      const getJwks = jest
        .fn<IdentityOwoxClient['getJwks']>()
        .mockResolvedValueOnce({ keys: [a.jwk] });
      const { service, at } = setup(getJwks);
      const token = await a.sign();

      await service.parse(token);
      getJwks.mockRejectedValue(failure);
      at(HOUR + 1);

      expect(await service.parse(token)).toBeNull();
    });

    it('does not keep stale keys past the 24 h cap', async () => {
      const a = await makeKey('a');
      const getJwks = jest
        .fn<IdentityOwoxClient['getJwks']>()
        .mockResolvedValueOnce({ keys: [a.jwk] });
      const { service, at } = setup(getJwks);
      const token = await a.sign();

      await service.parse(token);
      getJwks.mockRejectedValue(new IdpFailedException('Failed to fetch JWKS'));
      at(24 * HOUR - 10_000);
      expect((await service.parse(token))?.email).toBe('u@example.com');
      expect(getJwks).toHaveBeenCalledTimes(2);

      at(24 * HOUR + 1_000);
      expect(await service.parse(token)).toBeNull();
      expect(getJwks).toHaveBeenCalledTimes(3);
    });

    it('stops using cached keys older than 24 h', async () => {
      const a = await makeKey('a');
      const getJwks = jest
        .fn<IdentityOwoxClient['getJwks']>()
        .mockResolvedValueOnce({ keys: [a.jwk] });
      const { service, at } = setup(getJwks);
      const token = await a.sign();

      await service.parse(token);
      getJwks.mockRejectedValue(new IdpFailedException('Failed to fetch JWKS'));
      at(24 * HOUR + 60_000);

      expect(await service.parse(token)).toBeNull();
    });
  });
});
