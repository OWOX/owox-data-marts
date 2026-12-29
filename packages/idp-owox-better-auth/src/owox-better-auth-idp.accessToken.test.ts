import { describe, expect, it, jest } from '@jest/globals';
import type { Request, Response } from 'express';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { IdentityOwoxClient } from './client/index.js';
import { OwoxTokenFacade } from './facades/owox-token-facade.js';
import { OwoxBetterAuthIdp } from './owox-better-auth-idp.js';

const ISSUER = 'https://issuer.test';

describe('OwoxBetterAuthIdp access tokens', () => {
  /** Calls /auth/api/user with a signed token, through the real token facade. */
  async function requestUser(claims: Record<string, unknown>) {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwk = { ...(await exportJWK(publicKey)), kid: 'key' };
    const token = await new SignJWT({
      userId: 'user-1',
      projectId: 'project-1',
      userEmail: 'user@example.com',
      userFullName: 'User Example',
      userAvatar: null,
      projectTitle: 'Demo',
      roles: 'admin',
      ...claims,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'key' })
      .setIssuer(ISSUER)
      .setExpirationTime('15m')
      .sign(privateKey);
    const identityClient = {
      getJwks: jest.fn<IdentityOwoxClient['getJwks']>().mockResolvedValue({ keys: [jwk] }),
    };
    const jwtConfig = {
      algorithm: 'RS256',
      clockTolerance: '5s',
      issuer: ISSUER,
      jwtKeyCacheTtl: '5m',
    };
    const provider = Object.assign(Object.create(OwoxBetterAuthIdp.prototype), {
      tokenFacade: new OwoxTokenFacade(
        identityClient as never,
        {} as never,
        { jwtConfig } as never
      ),
      onboardingService: { getAnswersForPayload: async () => [] },
      config: {},
    }) as OwoxBetterAuthIdp;
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };

    await provider.userApiMiddleware(
      { headers: { 'x-owox-authorization': `Bearer ${token}` } } as unknown as Request,
      response as unknown as Response,
      jest.fn()
    );
    return response;
  }

  it('answers with the user of a web session token', async () => {
    const response = await requestUser({ tokenType: 'access_token', authFlow: 'app_owox' });

    expect(response.status).not.toHaveBeenCalled();
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-1' }));
  });

  it.each([
    ['a refresh token', { tokenType: 'refresh_token', authFlow: 'app_owox' }],
    ['an MCP access token', { tokenType: 'access_token', authFlow: 'mcp', scopes: 'mcp:read' }],
  ])('answers 401 to %s', async (_name, claims) => {
    const response = await requestUser(claims);

    expect(response.status).toHaveBeenCalledWith(401);
    expect(response.json).not.toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-1' }));
  });
});
