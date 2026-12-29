import { describe, expect, it, jest } from '@jest/globals';
import {
  ProtocolRoute,
  type McpOAuthProjectMemberContext,
  type OAuthAuthorizationRequest,
  type OAuthTokenExchangeRequest,
} from '@owox/idp-protocol';
import type { Request, Response } from 'express';
import { OwoxBetterAuthIdp } from './owox-better-auth-idp.js';
import {
  AUTH_BASE_PATH,
  BETTER_AUTH_BASE_PATH,
  BETTER_AUTH_SESSION_COOKIE,
} from './core/constants.js';
import { PasswordFlowController } from './controllers/password-flow-controller.js';
import { ServerEventsService } from './services/analytics/server-events-service.js';
import { AppSignInService } from './services/auth/app-sign-in-service.js';
import type { PkceFlowOrchestrator } from './services/auth/pkce-flow-orchestrator.js';
import { BetterAuthProxyHandler } from './services/middleware/better-auth-proxy-handler.js';
import { StoreResult } from './store/store-result.js';
import type { AuthFlowParams } from './utils/request-utils.js';
import { issueSocialIntentNonce } from './utils/social-intent.js';

describe('OwoxBetterAuthIdp MCP OAuth methods', () => {
  const authorizationRequest: OAuthAuthorizationRequest = {
    clientId: 'mcp-client',
    redirectUri: 'http://127.0.0.1:1455/callback',
    resource: 'https://mcp.owox.com/mcp',
    scopes: ['mcp:read'],
    state: 'state',
    codeChallenge: 'challenge',
    codeChallengeMethod: 'S256',
  };
  const projectMember: McpOAuthProjectMemberContext = {
    userId: 'user-1',
    projectId: 'project-1',
    roles: ['admin'],
  };

  const createProvider = (identityClient: Record<string, jest.Mock>) =>
    Object.assign(Object.create(OwoxBetterAuthIdp.prototype), {
      serverEvents: new ServerEventsService(undefined),
      identityClient,
    }) as OwoxBetterAuthIdp;

  it('adds project-specific MCP server URL to user API payload', async () => {
    const projectId = '8c90f0b0f314bf5f5d6f69d24fd7ee3b';
    const provider = Object.assign(Object.create(OwoxBetterAuthIdp.prototype), {
      serverEvents: new ServerEventsService(undefined),
      tokenFacade: {
        parseAccessToken: jest.fn().mockResolvedValue({
          userId: 'user-1',
          projectId,
          email: 'user@example.com',
          roles: ['admin'],
        }),
      },
      onboardingService: {
        getAnswersForPayload: jest.fn().mockResolvedValue([]),
      },
      config: {
        mcp: {
          publicBaseUrl: 'https://mcp.owox.com',
        },
      },
    }) as OwoxBetterAuthIdp;
    const request = {
      headers: { 'x-owox-authorization': 'Bearer access-token' },
    } as unknown as Request;
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    } as unknown as Response;

    await provider.userApiMiddleware(request, response, jest.fn());

    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId,
        mcpServerUrl: `https://${projectId}.mcp.owox.com/mcp`,
      })
    );
  });

  it('delegates authorization code creation to Identity OWOX client', async () => {
    const identityClient = {
      createMcpOAuthAuthorizationCode: jest.fn().mockResolvedValue({
        code: 'mcp-code',
        clientId: 'mcp-client',
        redirectUri: 'http://127.0.0.1:1455/callback',
        resource: 'https://mcp.owox.com/mcp',
        scopes: ['mcp:read'],
        expiresAt: '2026-06-10T10:00:00.000Z',
      }),
    };

    await expect(
      createProvider(identityClient).createMcpOAuthAuthorizationCode(
        authorizationRequest,
        projectMember
      )
    ).resolves.toMatchObject({ code: 'mcp-code' });
    expect(identityClient.createMcpOAuthAuthorizationCode).toHaveBeenCalledWith({
      request: authorizationRequest,
      projectMember,
    });
  });

  it('delegates token exchange and verification to Identity OWOX client', async () => {
    const tokenRequest: OAuthTokenExchangeRequest = {
      grantType: 'authorization_code',
      clientId: 'mcp-client',
      code: 'mcp-code',
      redirectUri: 'http://127.0.0.1:1455/callback',
      resource: 'https://mcp.owox.com/mcp',
      codeVerifier: 'verifier',
    };
    const identityClient = {
      exchangeMcpOAuthToken: jest.fn().mockResolvedValue({
        access_token: 'mcp-access-token',
        refresh_token: 'mcp-refresh-token',
        token_type: 'Bearer',
        expires_in: 900,
        scope: 'mcp:read',
      }),
      verifyMcpAccessToken: jest.fn().mockResolvedValue({
        ...projectMember,
        clientId: 'mcp-client',
        resource: 'https://mcp.owox.com/mcp',
        scopes: ['mcp:read'],
        authFlow: 'mcp',
      }),
      getJwks: jest.fn().mockResolvedValue({ keys: [] }),
    };
    const provider = createProvider(identityClient);

    await expect(provider.exchangeMcpOAuthToken(tokenRequest)).resolves.toMatchObject({
      access_token: 'mcp-access-token',
    });
    await expect(
      provider.verifyMcpAccessToken('mcp-access-token', 'https://mcp.owox.com/mcp', ['mcp:read'])
    ).resolves.toMatchObject({ clientId: 'mcp-client', projectId: 'project-1' });
    await expect(provider.getMcpOAuthJwks()).resolves.toEqual({ keys: [] });
  });

  it('continues MCP OAuth authorize flow after silent sign-in refresh', async () => {
    const tokenFacade = {
      refreshToken: jest.fn().mockResolvedValue({
        accessToken: 'access-token',
        refreshToken: 'new-refresh-token',
        refreshTokenExpiresIn: 3600,
      }),
      setTokenToCookie: jest.fn(),
    };
    const provider = Object.assign(Object.create(OwoxBetterAuthIdp.prototype), {
      serverEvents: new ServerEventsService(undefined),
      tokenFacade,
      config: {
        idpOwox: {
          idpConfig: {
            allowedRedirectOrigins: [],
          },
        },
      },
      logger: {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      },
    }) as OwoxBetterAuthIdp;
    const request = {
      headers: { cookie: 'refreshToken=refresh-token-1' },
      query: {
        redirect: '/oauth/authorize?response_type=code&client_id=mcp-client&state=client-state',
      },
    } as unknown as Request;
    const response = {
      redirect: jest.fn(),
    } as unknown as Response;

    await provider.signInMiddleware(request, response, jest.fn());

    expect(tokenFacade.refreshToken).toHaveBeenCalledWith('refresh-token-1');
    expect(response.redirect).toHaveBeenCalledWith(
      '/oauth/authorize?response_type=code&client_id=mcp-client&state=client-state'
    );
  });

  it('saves the MCP OAuth continuation in the local App sign-in attempt', async () => {
    const start = jest.fn().mockResolvedValue('app-' + 'a'.repeat(43));
    const signInPage = jest.fn().mockResolvedValue(undefined);
    const provider = Object.assign(Object.create(OwoxBetterAuthIdp.prototype), {
      serverEvents: new ServerEventsService(undefined),
      appSignInService: { start },
      pageController: { signInPage },
      config: {
        idpOwox: {
          idpConfig: {
            platformSignInUrl: 'https://platform.test/auth/sign-in',
            allowedRedirectOrigins: ['https://platform.test'],
          },
        },
      },
      logger: {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      },
    }) as OwoxBetterAuthIdp;
    const request = {
      headers: { cookie: '' },
      query: {
        integration: 'claude',
        redirect: '/oauth/authorize?response_type=code&client_id=mcp-client&state=client-state',
        'app-redirect-to':
          '/oauth/authorize?response_type=code&client_id=mcp-client&state=client-state',
      },
    } as unknown as Request;
    const response = {
      cookie: jest.fn(),
      clearCookie: jest.fn(),
      redirect: jest.fn(),
    } as unknown as Response;

    await provider.signInMiddleware(request, response, jest.fn());

    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        redirectTo: '/oauth/authorize?response_type=code&client_id=mcp-client&state=client-state',
        integration: 'claude',
      })
    );
    expect(signInPage).toHaveBeenCalledWith(request, response, true);
    expect(response.redirect).not.toHaveBeenCalled();
  });

  it('continues MCP OAuth authorize flow after IDP callback', async () => {
    const redirectTo =
      '/oauth/authorize?response_type=code&client_id=mcp-client&state=client-state';
    const routes = new Map<string, (req: Request, res: Response) => Promise<void>>();
    const app = {
      use: jest.fn(),
      post: jest.fn(),
      get: jest.fn((path: string, handler: (req: Request, res: Response) => Promise<void>) => {
        routes.set(path, handler);
      }),
    };
    const tokenFacade = {
      changeAuthCode: jest.fn().mockResolvedValue({
        accessToken: 'access-token',
        refreshToken: 'refresh-token',
        refreshTokenExpiresIn: 3600,
      }),
      setTokenToCookie: jest.fn(),
      parseToken: jest.fn().mockResolvedValue({
        userId: 'user-1',
        projectId: 'project-1',
        email: 'user@example.com',
      }),
    };
    const provider = Object.assign(Object.create(OwoxBetterAuthIdp.prototype), {
      serverEvents: new ServerEventsService(undefined),
      betterAuthProxyHandler: { setupBetterAuthHandler: jest.fn() },
      authErrorController: { registerRoutes: jest.fn() },
      onboardingController: { registerRoutes: jest.fn() },
      pageController: { registerRoutes: jest.fn() },
      passwordFlowController: { registerRoutes: jest.fn() },
      googleSheetsAuthController: { registerRoutes: jest.fn() },
      tokenFacade,
      userAuthInfoPersistenceService: {
        persistAuthInfo: jest.fn().mockResolvedValue(undefined),
      },
      onboardingService: {
        evaluateAndSetOnboardingStatus: jest.fn().mockResolvedValue(undefined),
        shouldShowQuestionnaire: jest.fn().mockResolvedValue(false),
      },
      config: {
        idpOwox: {
          baseUrl: 'https://float-device-amiss.ngrok-free.dev',
          idpConfig: {
            allowedRedirectOrigins: [],
          },
        },
      },
      logger: {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      },
    }) as OwoxBetterAuthIdp;

    provider.registerRoutes(app as never);
    const callback = routes.get(`${AUTH_BASE_PATH}/callback`);
    expect(callback).toBeDefined();

    const request = {
      path: `${AUTH_BASE_PATH}/callback`,
      protocol: 'https',
      hostname: 'float-device-amiss.ngrok-free.dev',
      headers: {
        cookie: `idp-owox-params=${encodeURIComponent(JSON.stringify({ redirectTo }))};`,
      },
      query: {
        code: 'code-1',
        state: 'state-1',
      },
    } as unknown as Request;
    const response = {
      redirect: jest.fn(),
      clearCookie: jest.fn(),
    } as unknown as Response;

    await callback!(request, response);

    expect(response.redirect).toHaveBeenCalledWith(redirectTo);
  });

  it('continues MCP OAuth authorize flow after IDP callback using persisted auth state params', async () => {
    const redirectTo =
      '/oauth/authorize?response_type=code&client_id=mcp-client&state=client-state';
    const routes = new Map<string, (req: Request, res: Response) => Promise<void>>();
    const app = {
      use: jest.fn(),
      post: jest.fn(),
      get: jest.fn((path: string, handler: (req: Request, res: Response) => Promise<void>) => {
        routes.set(path, handler);
      }),
    };
    const tokenFacade = {
      changeAuthCode: jest.fn().mockResolvedValue({
        accessToken: 'access-token',
        refreshToken: 'refresh-token',
        refreshTokenExpiresIn: 3600,
        authFlowParams: {
          appRedirectTo: redirectTo,
        },
      }),
      setTokenToCookie: jest.fn(),
      parseToken: jest.fn().mockResolvedValue({
        userId: 'user-1',
        projectId: 'project-1',
        email: 'user@example.com',
      }),
    };
    const provider = Object.assign(Object.create(OwoxBetterAuthIdp.prototype), {
      serverEvents: new ServerEventsService(undefined),
      betterAuthProxyHandler: { setupBetterAuthHandler: jest.fn() },
      authErrorController: { registerRoutes: jest.fn() },
      onboardingController: { registerRoutes: jest.fn() },
      pageController: { registerRoutes: jest.fn() },
      passwordFlowController: { registerRoutes: jest.fn() },
      googleSheetsAuthController: { registerRoutes: jest.fn() },
      tokenFacade,
      userAuthInfoPersistenceService: {
        persistAuthInfo: jest.fn().mockResolvedValue(undefined),
      },
      onboardingService: {
        evaluateAndSetOnboardingStatus: jest.fn().mockResolvedValue(undefined),
        shouldShowQuestionnaire: jest.fn().mockResolvedValue(false),
      },
      config: {
        idpOwox: {
          baseUrl: 'https://float-device-amiss.ngrok-free.dev',
          idpConfig: {
            allowedRedirectOrigins: [],
          },
        },
      },
      logger: {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      },
    }) as OwoxBetterAuthIdp;

    provider.registerRoutes(app as never);
    const callback = routes.get(`${AUTH_BASE_PATH}/callback`);
    expect(callback).toBeDefined();

    const request = {
      path: `${AUTH_BASE_PATH}/callback`,
      protocol: 'https',
      hostname: 'localhost',
      headers: {
        cookie: '',
      },
      query: {
        code: 'code-1',
        state: 'state-1',
      },
    } as unknown as Request;
    const response = {
      redirect: jest.fn(),
      clearCookie: jest.fn(),
    } as unknown as Response;

    await callback!(request, response);

    expect(response.redirect).toHaveBeenCalledWith(redirectTo);
  });

  it.each([
    { stateCondition: 'active', expireInitialState: false },
    { stateCondition: 'expired', expireInitialState: true },
  ])(
    'returns the linked Microsoft callback with an $stateCondition state to the original MCP authorize destination',
    async ({ expireInitialState }) => {
      const redirectTo =
        '/oauth/authorize?response_type=code&client_id=claude-ai&redirect_uri=https%3A%2F%2Fclaude.ai%2Fapi%2Fmcp%2Fauth_callback&resource=https%3A%2F%2Fmcp.owox.com%2Fmcp&state=client-state&code_challenge=challenge&code_challenge_method=S256';
      const authStates = new Map<string, StoreResult>();
      const store = {
        saveAuthState: jest.fn(
          async (
            state: string,
            verifier: string,
            _expiresAt?: Date | null,
            params?: AuthFlowParams
          ) => {
            authStates.set(state, StoreResult.withCode(verifier, params));
          }
        ),
        getAuthState: jest.fn(async (state: string) => {
          const result = authStates.get(state);
          authStates.delete(state);
          return result ?? StoreResult.notFound();
        }),
        purgeExpiredAuthStates: jest.fn().mockResolvedValue(0),
      };
      const sessions = {
        resolveVerifiedIdentity: jest.fn(
          async (_sessionToken: string, state: string, signinProvider: string) => ({
            state,
            userInfo: {
              uid: 'microsoft-user',
              signinProvider,
              email: 'user@example.com',
            },
          })
        ),
      };
      const identityClient = {
        authorizeAppSignIn: jest.fn().mockResolvedValue({ code: 'app-code' }),
      };
      const tokenFacade = {
        exchangeAuthCode: jest.fn().mockResolvedValue({
          accessToken: 'app-access-token',
          refreshToken: 'app-refresh-token',
          tokenType: 'Bearer',
          accessTokenExpiresIn: 900,
          refreshTokenExpiresIn: 3600,
        }),
        parseToken: jest.fn().mockResolvedValue({
          userId: 'user-1',
          projectId: 'project-1',
          email: 'user@example.com',
          roles: [],
        }),
        setTokenToCookie: jest.fn(),
        refreshToken: jest.fn(),
        switchProject: jest.fn(),
      };
      const appSignInService = new AppSignInService(
        store as never,
        sessions as never,
        identityClient as never,
        tokenFacade as never
      );
      const completeAppSignInSpy = jest.spyOn(appSignInService, 'complete');
      const signInPage = jest.fn().mockResolvedValue(undefined);
      const isSocialProviderEnabled = jest.fn().mockReturnValue(true);
      const provider = Object.assign(Object.create(OwoxBetterAuthIdp.prototype), {
        serverEvents: new ServerEventsService(undefined),
        appSignInService,
        pageController: { signInPage, isSocialProviderEnabled },
        tokenFacade,
        userAuthInfoPersistenceService: {
          persistAuthInfo: jest.fn().mockResolvedValue(undefined),
        },
        onboardingService: {
          evaluateAndSetOnboardingStatus: jest.fn().mockResolvedValue(undefined),
          shouldShowQuestionnaire: jest.fn().mockResolvedValue(false),
        },
        config: {
          idpOwox: {
            baseUrl: 'https://app.test',
            idpConfig: { allowedRedirectOrigins: [] },
          },
        },
        logger: {
          info: jest.fn(),
          warn: jest.fn(),
          error: jest.fn(),
        },
      }) as OwoxBetterAuthIdp;
      const startRequest = {
        path: `${AUTH_BASE_PATH}/sign-in`,
        protocol: 'https',
        hostname: 'app.test',
        headers: { cookie: '' },
        query: {
          integration: 'claude',
          redirect: redirectTo,
          'redirect-to': redirectTo,
          'app-redirect-to': redirectTo,
        },
      } as unknown as Request;
      const startResponse = {
        cookie: jest.fn(),
        clearCookie: jest.fn(),
        redirect: jest.fn(),
      } as unknown as Response;

      await provider.signInMiddleware(startRequest, startResponse, jest.fn());

      const stateCookie = (startResponse.cookie as unknown as jest.Mock).mock.calls.find(
        ([name]) => name === 'idp-owox-state'
      );
      const appState = stateCookie?.[1] as string | undefined;
      expect(appState).toMatch(/^app-/);
      if (!appState) throw new Error('Expected App sign-in state cookie');
      expect(signInPage).toHaveBeenCalledWith(startRequest, startResponse, true);
      const browserCookies = new Map<string, string>();
      const applyResponseCookies = (res: Response) => {
        for (const [name, value] of (res.cookie as unknown as jest.Mock).mock.calls) {
          browserCookies.set(name as string, value as string);
        }
      };
      const cookieHeader = () =>
        [...browserCookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
      applyResponseCookies(startResponse);
      expect(browserCookies.has('idp-owox-params')).toBe(true);
      browserCookies.set('refreshToken', 'different-user-refresh-token');
      if (expireInitialState) {
        browserCookies.delete('idp-owox-state');
        authStates.delete(appState);
      }

      const resumeAppSignIn = jest.fn((req: Request, res: Response) =>
        provider['resumeAppSignInFromCookie'](req, res)
      );
      const linkController = new PasswordFlowController(
        {
          api: {
            getSession: jest.fn().mockResolvedValue({
              user: { id: 'temporary-user', email: 'user@example.com', emailVerified: true },
            }),
          },
        } as never,
        {} as never,
        {} as never,
        undefined,
        undefined,
        resumeAppSignIn
      );
      const linkRequest = {
        protocol: 'https',
        hostname: 'app.test',
        headers: { cookie: cookieHeader() },
        query: expireInitialState
          ? {
              state: `app-${'b'.repeat(43)}`,
              redirect: '/oauth/authorize?client_id=attacker',
              'app-redirect-to': '//attacker.example',
              projectId: 'attacker-project',
            }
          : {},
      } as unknown as Request;
      const linkResponse = {
        setHeader: jest.fn(),
        send: jest.fn(),
        redirect: jest.fn(),
        cookie: jest.fn(),
        clearCookie: jest.fn(),
      } as unknown as Response;

      await linkController.microsoftLinkPage(linkRequest, linkResponse);
      applyResponseCookies(linkResponse);

      const linkHtml = (linkResponse.send as unknown as jest.Mock).mock.calls[0]?.[0] as string;
      const callbackAttribute = linkHtml.match(/data-callback="([^"]+)"/)?.[1];
      const linkCallbackURL = callbackAttribute?.replaceAll('&amp;', '&');
      const linkContinuationState = linkCallbackURL
        ? new URL(linkCallbackURL, 'https://app.test').searchParams.get('state')
        : null;
      expect(resumeAppSignIn).toHaveBeenCalledTimes(expireInitialState ? 1 : 0);
      expect(linkContinuationState).toMatch(/^app-/);
      expect(linkContinuationState === appState).toBe(!expireInitialState);
      if (!linkContinuationState) throw new Error('Expected Microsoft link continuation state');
      expect(linkCallbackURL).toBe(
        `/auth/sign-in?state=${linkContinuationState}&info=Microsoft+linked.+Sign+in+with+Microsoft+to+continue.`
      );
      if (!linkCallbackURL) throw new Error('Expected Microsoft link callback URL');
      expect(linkHtml).toContain(`href="/auth/sign-in?state=${linkContinuationState}"`);

      const completeAppSignIn = (
        req: Request,
        res: Response,
        sessionToken: string,
        callbackProvider: string,
        state: string
      ) => provider['completeAppSignIn'](req, res, sessionToken, callbackProvider, state);
      const proxy = new BetterAuthProxyHandler(
        { handler: jest.fn() } as never,
        { completeWithSocialSessionToken: jest.fn() } as unknown as PkceFlowOrchestrator,
        completeAppSignIn
      );
      const linkCallbackRequest = {
        path: `${BETTER_AUTH_BASE_PATH}/callback/microsoft`,
        protocol: 'https',
        hostname: 'app.test',
        headers: { cookie: cookieHeader() },
        query: { state: 'microsoft-provider-state' },
      } as unknown as Request;
      const response = {
        cookie: jest.fn(),
        clearCookie: jest.fn(),
        redirect: jest.fn(),
        json: jest.fn(),
      } as unknown as Response;
      const linkCallback = new globalThis.Response(null, {
        status: 302,
        headers: {
          location: `https://app.test${linkCallbackURL}`,
        },
      });

      await expect(
        proxy['tryCompleteAuthFlow'](linkCallbackRequest, linkCallback, response)
      ).resolves.toBe(false);
      expect(completeAppSignInSpy).not.toHaveBeenCalled();

      const resumeURL = new URL(linkCallbackURL, 'https://app.test');
      const resumeRequest = {
        path: resumeURL.pathname,
        protocol: 'https',
        hostname: 'app.test',
        headers: { cookie: cookieHeader() },
        query: Object.fromEntries(resumeURL.searchParams.entries()),
      } as unknown as Request;
      const resumeResponse = {
        cookie: jest.fn(),
        clearCookie: jest.fn(),
        redirect: jest.fn(),
      } as unknown as Response;

      await provider.signInMiddleware(resumeRequest, resumeResponse, jest.fn());

      expect(signInPage).toHaveBeenLastCalledWith(resumeRequest, resumeResponse);
      const nonceResponse = { cookie: jest.fn() } as unknown as Response;
      const nonce = issueSocialIntentNonce(
        { protocol: 'https', hostname: 'app.test', headers: { cookie: cookieHeader() } } as Request,
        nonceResponse
      );
      applyResponseCookies(nonceResponse);
      const retryRequest = {
        path: `${AUTH_BASE_PATH}/sign-in/social-intent`,
        protocol: 'https',
        hostname: 'app.test',
        headers: { cookie: cookieHeader() },
        query: { info: resumeURL.searchParams.get('info') },
        body: { provider: 'microsoft', nonce },
      } as unknown as Request;
      const retryResponse = {
        cookie: jest.fn(),
        clearCookie: jest.fn(),
        redirect: jest.fn(),
        status: jest.fn().mockReturnThis(),
        send: jest.fn(),
      } as unknown as Response;

      await provider['handleSocialIntent'](retryRequest, retryResponse, ProtocolRoute.SIGN_IN);

      applyResponseCookies(retryResponse);
      const retryDestination = (retryResponse.redirect as unknown as jest.Mock).mock
        .calls[0]?.[0] as string | undefined;
      const retryState = retryDestination
        ? new URL(retryDestination, 'https://app.test').searchParams.get('state')
        : null;
      expect(retryState).toMatch(/^app-/);
      expect(retryState).not.toBe(appState);
      if (!retryState) throw new Error('Expected fresh Microsoft reauthentication state');

      const request = {
        path: `${BETTER_AUTH_BASE_PATH}/callback/microsoft`,
        protocol: 'https',
        hostname: 'app.test',
        headers: { cookie: cookieHeader() },
        query: { state: 'microsoft-provider-state-2' },
      } as unknown as Request;

      const microsoftCallback = new globalThis.Response(null, {
        status: 302,
        headers: {
          location: `https://app.test/auth/sign-in?state=${retryState}`,
          'set-cookie': `${BETTER_AUTH_SESSION_COOKIE}=temporary-session; Path=/; HttpOnly`,
        },
      });

      await expect(
        proxy['tryCompleteAuthFlow'](request, microsoftCallback, response)
      ).resolves.toBe(true);

      expect(completeAppSignInSpy).toHaveBeenCalledWith(
        retryState,
        'temporary-session',
        'microsoft'
      );
      expect(identityClient.authorizeAppSignIn).toHaveBeenCalledWith(
        expect.objectContaining({
          userInfo: expect.objectContaining({ signinProvider: 'microsoft' }),
        })
      );
      expect(tokenFacade.refreshToken).not.toHaveBeenCalled();
      expect(tokenFacade.switchProject).not.toHaveBeenCalled();
      expect(response.redirect).toHaveBeenCalledWith(`https://app.test${redirectTo}`);
    }
  );
});
