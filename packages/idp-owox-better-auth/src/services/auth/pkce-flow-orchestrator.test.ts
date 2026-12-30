/**
 * Tests for PkceFlowOrchestrator behavior and redirects.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { Request, Response } from 'express';
import type { BetterAuthSessionService } from '../auth/better-auth-session-service.js';
import { PkceFlowOrchestrator } from '../auth/pkce-flow-orchestrator.js';
import type { PlatformAuthFlowClient } from '../auth/platform-auth-flow-client.js';
import type { IdpOwoxConfig } from '../../config/idp-owox-config.js';
import { AUTH_BASE_PATH, SOURCE } from '../../core/constants.js';
import { AuthenticationException, UnverifiedEmailException } from '../../core/exceptions.js';
import type { OwoxTokenFacade } from '../../facades/owox-token-facade.js';
import type { DatabaseAccount, DatabaseUser } from '../../types/database-models.js';
import { UserContextService } from '../core/user-context-service.js';
import { UserAccountResolver } from '../core/user-account-resolver.js';
import type { DatabaseStore } from '../../store/database-store.js';
import { ProtocolRoute } from '../../../../idp-protocol/src/index.js';

const baseConfig: IdpOwoxConfig = {
  baseUrl: 'https://auth.test',
  idpConfig: {
    clientId: 'client',
    platformSignInUrl: 'https://platform.test/auth/sign-in',
    platformSignUpUrl: 'https://platform.test/auth/sign-up',
    signOutRedirectUrl: 'https://platform.test/sign-out',
    allowedRedirectOrigins: ['https://platform.test'],
  },
  identityOwoxClientConfig: {
    clientBaseUrl: 'https://idp.test',
    defaultHeaders: undefined,
    clientTimeout: '3s',
    clientBackchannelPrefix: '/backchannel',
    c2cServiceAccountEmail: 'svc@test',
    c2cTargetAudience: 'aud',
  },
  jwtConfig: {
    clockTolerance: '5s',
    issuer: 'https://idp.test',
    jwtKeyCacheTtl: '1h',
    algorithm: 'RS256',
  },
  dbConfig: {
    type: 'sqlite',
    filename: '/tmp/test.db',
  },
};

function createReq(opts?: Partial<Request>): Request {
  return {
    protocol: 'https',
    hostname: 'platform.test',
    query: { state: 'state-1' },
    headers: {},
    cookies: {},
    ...opts,
  } as unknown as Request;
}

function createRes(): Response {
  return {
    cookie: jest.fn(),
    clearCookie: jest.fn(),
    redirect: jest.fn(),
  } as unknown as Response;
}

describe('PkceFlowOrchestrator', () => {
  let tokenFacade: jest.Mocked<OwoxTokenFacade>;
  let platformAuthFlowClient: jest.Mocked<PlatformAuthFlowClient>;
  let betterAuthSessionService: jest.Mocked<BetterAuthSessionService>;
  let userContextService: jest.Mocked<UserContextService>;
  let service: PkceFlowOrchestrator;

  beforeEach(() => {
    tokenFacade = {
      refreshToken: jest.fn(),
      setTokenToCookie: jest.fn(),
      revokeToken: jest.fn(),
    } as unknown as jest.Mocked<OwoxTokenFacade>;

    platformAuthFlowClient = {
      completeAuthFlow: jest.fn(),
    } as unknown as jest.Mocked<PlatformAuthFlowClient>;

    betterAuthSessionService = {
      completeAuthFlowWithSessionToken: jest.fn(),
    } as unknown as jest.Mocked<BetterAuthSessionService>;

    userContextService = {
      resolveFromToken: jest.fn(),
    } as unknown as jest.Mocked<UserContextService>;

    service = new PkceFlowOrchestrator(
      baseConfig,
      tokenFacade,
      userContextService,
      platformAuthFlowClient,
      betterAuthSessionService
    );
  });

  it('completes with identity refresh token and builds redirect', async () => {
    const req = createReq();
    const res = createRes();

    tokenFacade.refreshToken.mockResolvedValue({
      accessToken: 'acc',
      refreshToken: 'new-refresh',
      accessTokenExpiresIn: 100,
      refreshTokenExpiresIn: 120,
    });
    const user: DatabaseUser = { id: 'u1', email: 'user@test' };
    const account: DatabaseAccount = {
      id: 'acc-db-id',
      userId: 'u1',
      providerId: 'google',
      accountId: 'acc-1',
    };
    userContextService.resolveFromToken.mockResolvedValue({
      payload: {
        userId: 'u1',
        projectId: 'p1',
        email: 'user@test',
        fullName: 'User Test',
        roles: ['viewer'],
        projectTitle: 'Project',
      },
      user,
      account,
    });
    platformAuthFlowClient.completeAuthFlow.mockResolvedValue({ code: 'code-123' });

    const url = await service.completeWithIdentityRefreshToken(
      'rt',
      { source: SOURCE.PLATFORM },
      req,
      res
    );

    expect(url?.toString()).toContain('code=code-123');
    expect(url?.toString()).toContain('state=state-1');
    expect(tokenFacade.setTokenToCookie).toHaveBeenCalled();
  });

  const oid = '00000000-0000-0000-0000-000000000057';
  const tid = '10000000-0000-0000-0000-000000000001';
  const pair = oid + ':' + tid;
  it.each([
    [[pair], true],
    [[oid, pair], true],
    [[oid], false],
    [[pair, pair], false],
    [[pair, tid], false],
    [[pair, oid + ':' + oid], false],
  ] as [string[], boolean][])(
    'preserves refresh and selects only a proven Microsoft pair from %j',
    async (ids, complete) => {
      const user = { id: 'u1', email: 'fixture@example.com', emailVerified: true };
      const accounts = ids.map(accountId => ({
        userId: user.id,
        providerId: 'microsoft',
        accountId,
      }));
      const store = {
        getUserByEmail: async () => user,
        getAccountsByUserId: async () => accounts,
        getMicrosoftBindingsByOid: async () => accounts,
      } as unknown as DatabaseStore;
      tokenFacade.refreshToken.mockResolvedValue({
        accessToken: 'access',
        refreshToken: 'rotated',
        accessTokenExpiresIn: 100,
        refreshTokenExpiresIn: 120,
      });
      tokenFacade.parseToken = jest.fn<typeof tokenFacade.parseToken>().mockResolvedValue({
        email: user.email,
        signinProvider: 'microsoft',
      } as Awaited<ReturnType<typeof tokenFacade.parseToken>>);
      const context = new UserContextService(new UserAccountResolver(store), tokenFacade);
      const flow = new PkceFlowOrchestrator(
        baseConfig,
        tokenFacade,
        context,
        platformAuthFlowClient,
        betterAuthSessionService
      );
      platformAuthFlowClient.completeAuthFlow.mockResolvedValue({ code: 'ok' });
      const req = createReq();
      const res = createRes();
      const url = await flow.completeWithIdentityRefreshToken(
        'old',
        { source: SOURCE.PLATFORM },
        req,
        res
      );
      expect(tokenFacade.setTokenToCookie).toHaveBeenCalledWith(res, req, 'rotated', 120);
      expect(tokenFacade.revokeToken).not.toHaveBeenCalled();
      if (complete) {
        expect(url?.searchParams.get('code')).toBe('ok');
        expect(platformAuthFlowClient.completeAuthFlow.mock.calls[0]?.[0].userInfo.uid).toBe(pair);
      } else {
        expect(url).toBeNull();
        expect(platformAuthFlowClient.completeAuthFlow).not.toHaveBeenCalled();
        expect(res.clearCookie).not.toHaveBeenCalled();
      }
    }
  );

  it('redirects to sign-in and revokes token when user not found for access token', async () => {
    const req = createReq();
    const res = createRes();

    tokenFacade.refreshToken.mockResolvedValue({
      accessToken: 'acc',
      refreshToken: 'new-refresh',
      accessTokenExpiresIn: 100,
      refreshTokenExpiresIn: 120,
    });
    userContextService.resolveFromToken.mockRejectedValue(
      new AuthenticationException('User not found in Better Auth DB')
    );

    const url = await service.completeWithIdentityRefreshToken(
      'rt',
      { source: SOURCE.PLATFORM },
      req,
      res
    );

    expect(url?.pathname).toBe(`${AUTH_BASE_PATH}${ProtocolRoute.SIGN_IN}`);
    expect(tokenFacade.revokeToken).toHaveBeenCalledWith('rt');
    expect(res.clearCookie).toHaveBeenCalled();
  });

  it('falls back to sign-in without clearing the cookie when refresh is rejected', async () => {
    const req = createReq();
    const res = createRes();
    tokenFacade.refreshToken.mockRejectedValue(new AuthenticationException('Refresh rejected'));

    const result = await service.completeWithIdentityRefreshToken(
      'current-session',
      { source: SOURCE.PLATFORM },
      req,
      res
    );

    expect(result).toBeNull();
    expect(res.clearCookie).not.toHaveBeenCalled();
    expect(tokenFacade.revokeToken).not.toHaveBeenCalled();
    expect(userContextService.resolveFromToken).not.toHaveBeenCalled();
  });

  it('returns a Platform sign-in with the original state and its own source', async () => {
    const req = createReq({
      cookies: { 'idp-owox-state': 'state-2' },
    });
    const res = createRes();

    betterAuthSessionService.completeAuthFlowWithSessionToken.mockResolvedValue({
      code: 'code-social',
      payload: {
        state: 'state-2',
        userInfo: { uid: '1', signinProvider: 'google', email: 'u@test' },
      },
    });

    const url = await service.completeWithSocialSessionToken(
      'session-token',
      { source: SOURCE.PLATFORM },
      req,
      res
    );

    expect(url?.origin).toBe('https://platform.test');
    expect(url?.pathname).toBe('/auth/sign-in');
    expect(url?.searchParams.get('code')).toBe('code-social');
    expect(url?.searchParams.get('state')).toBe('state-2');
    expect(url?.searchParams.get('source')).toBe(SOURCE.PLATFORM);
    expect(res.cookie).not.toHaveBeenCalled();
  });

  it('redirects to sign-in when state expired', async () => {
    const req = createReq({
      headers: { host: 'app.test' },
      cookies: { 'idp-owox-state': 'state-2' },
    });
    const res = createRes();

    betterAuthSessionService.completeAuthFlowWithSessionToken.mockRejectedValue(
      new Error('Authentication Flow Error, state expired')
    );

    const url = await service.completeWithSocialSessionToken(
      'session-token',
      { source: SOURCE.PLATFORM },
      req,
      res
    );

    expect(url?.pathname).toBe(`${AUTH_BASE_PATH}${ProtocolRoute.SIGN_IN}`);
    expect(res.clearCookie).toHaveBeenCalled();
  });

  it('asks to verify the email when social sign-in gives an unverified one', async () => {
    const req = createReq({ cookies: { 'idp-owox-state': 'state-2' } });
    const res = createRes();
    betterAuthSessionService.completeAuthFlowWithSessionToken.mockRejectedValue(
      new UnverifiedEmailException()
    );

    const url = await service.completeWithSocialSessionToken(
      'session-token',
      { source: SOURCE.PLATFORM },
      req,
      res
    );

    expect(url?.pathname).toBe(`${AUTH_BASE_PATH}${ProtocolRoute.SIGN_IN}`);
    expect(url?.searchParams.get('error')).toBe(
      'Your email address is not verified. Select Create your account, enter the same email and set a new password.'
    );
    const cleared = (res.clearCookie as jest.Mock).mock.calls.map(call => call[0]);
    expect(cleared).toEqual(
      expect.arrayContaining(['idp-owox-state', 'better-auth.session_token'])
    );
  });

  it('keeps an OAuth continuation when the state cookie is missing after social sign-in', async () => {
    const redirectTo = '/oauth/authorize?client_id=mcp-client';
    const paramsCookie = encodeURIComponent(JSON.stringify({ redirectTo }));
    const req = createReq({
      cookies: { 'idp-owox-params': paramsCookie },
    });
    const res = createRes();

    const url = await service.completeWithSocialSessionToken(
      'session-token',
      { redirectTo },
      req,
      res
    );

    expect(url?.pathname).toBe(`${AUTH_BASE_PATH}${ProtocolRoute.SIGN_IN}`);
    const cleared = (res.clearCookie as jest.Mock).mock.calls.map(call => call[0]);
    expect(cleared).toContain('idp-owox-state');
    expect(cleared).not.toContain('idp-owox-params');
    expect(betterAuthSessionService.completeAuthFlowWithSessionToken).not.toHaveBeenCalled();
  });
});
