import { describe, expect, it, jest } from '@jest/globals';
import type { Request as ExpressRequest, Response as ExpressResponse } from 'express';
import { BETTER_AUTH_BASE_PATH, BETTER_AUTH_SESSION_COOKIE } from '../../core/constants.js';
import type { createBetterAuthConfig } from '../../config/idp-better-auth-config.js';
import { PkceFlowOrchestrator } from '../auth/pkce-flow-orchestrator.js';
import { BetterAuthProxyHandler } from './better-auth-proxy-handler.js';

type BetterAuthInstance = Awaited<ReturnType<typeof createBetterAuthConfig>>;
type TryCompleteAuthFlow = (
  req: ExpressRequest,
  response: Response,
  res: ExpressResponse
) => Promise<boolean>;
type TryRedirectToCustomErrorPage = (req: ExpressRequest, res: ExpressResponse) => boolean;

describe('BetterAuthProxyHandler', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const mockPkceFlowOrchestrator = {
    completeWithSocialSessionToken: jest.fn(),
  } as unknown as jest.Mocked<PkceFlowOrchestrator>;

  const auth = {
    handler: jest.fn(),
  } as unknown as BetterAuthInstance;

  const buildReq = (
    contentType?: string,
    path = `${BETTER_AUTH_BASE_PATH}/sign-in/email`,
    query: Record<string, unknown> = {}
  ) =>
    ({
      path,
      headers: contentType ? { 'content-type': contentType } : {},
      query,
      cookies: {},
    }) as unknown as ExpressRequest;

  const buildRes = () =>
    ({
      json: jest.fn(),
      redirect: jest.fn(),
      set: jest.fn(),
      status: jest.fn().mockReturnThis(),
      send: jest.fn(),
    }) as unknown as ExpressResponse;

  const buildResponseWithSession = () =>
    new Response('ok', {
      status: 200,
      headers: {
        'set-cookie': `${BETTER_AUTH_SESSION_COOKIE}=session-token; Path=/; HttpOnly`,
      },
    });

  it('returns JSON with url for JSON requests', async () => {
    const handler = new BetterAuthProxyHandler(auth, mockPkceFlowOrchestrator);
    const req = buildReq('application/json');
    const res = buildRes();
    const response = buildResponseWithSession();
    const redirectUrl = new URL('https://platform.test/auth?code=123');

    mockPkceFlowOrchestrator.completeWithSocialSessionToken.mockResolvedValueOnce(redirectUrl);

    const tryCompleteAuthFlow = (
      handler as unknown as { tryCompleteAuthFlow: TryCompleteAuthFlow }
    ).tryCompleteAuthFlow.bind(handler) as TryCompleteAuthFlow;

    const result = await tryCompleteAuthFlow(req, response, res);

    expect(result).toBe(true);
    expect(res.json).toHaveBeenCalledWith({ url: redirectUrl.toString() });
    expect(res.redirect).not.toHaveBeenCalled();
  });

  it('redirects for non-JSON requests', async () => {
    const handler = new BetterAuthProxyHandler(auth, mockPkceFlowOrchestrator);
    const req = buildReq(undefined, `${BETTER_AUTH_BASE_PATH}/callback/google`);
    const res = buildRes();
    const response = buildResponseWithSession();
    const redirectUrl = new URL('https://platform.test/auth?code=456');

    mockPkceFlowOrchestrator.completeWithSocialSessionToken.mockResolvedValueOnce(redirectUrl);

    const tryCompleteAuthFlow = (
      handler as unknown as { tryCompleteAuthFlow: TryCompleteAuthFlow }
    ).tryCompleteAuthFlow.bind(handler) as TryCompleteAuthFlow;

    const result = await tryCompleteAuthFlow(req, response, res);

    expect(result).toBe(true);
    expect(res.redirect).toHaveBeenCalledWith(redirectUrl.toString());
    expect(res.json).not.toHaveBeenCalled();
  });

  it.each(['google', 'microsoft'])(
    'uses the App state returned after %s sign-in',
    async provider => {
      const state = 'app-' + 'a'.repeat(43);
      const completeAppSignIn = jest
        .fn<() => Promise<URL>>()
        .mockResolvedValue(new URL('https://app.test/ui/project/data-marts'));
      const handler = new BetterAuthProxyHandler(auth, mockPkceFlowOrchestrator, completeAppSignIn);
      const req = buildReq(undefined, `${BETTER_AUTH_BASE_PATH}/callback/${provider}`, {
        state: 'provider-oauth-state',
      });
      req.headers.cookie = `idp-owox-state=${state}`;
      const res = buildRes();
      const response = buildResponseWithSession();
      response.headers.set('location', `https://app.test/auth/sign-in?state=${state}`);

      expect(await handler['tryCompleteAuthFlow'](req, response, res)).toBe(true);
      expect(completeAppSignIn).toHaveBeenCalledWith(req, res, 'session-token', provider, state);
      expect(mockPkceFlowOrchestrator.completeWithSocialSessionToken).not.toHaveBeenCalled();
      expect(res.redirect).toHaveBeenCalledWith('https://app.test/ui/project/data-marts');
    }
  );

  it('completes an email sign-in against the App state from the browser', async () => {
    const state = 'app-' + 'a'.repeat(43);
    const destination = 'https://app.test/ui/project/data-marts';
    const completeAppSignIn = jest.fn<() => Promise<URL>>().mockResolvedValue(new URL(destination));
    const handler = new BetterAuthProxyHandler(auth, mockPkceFlowOrchestrator, completeAppSignIn);
    const req = buildReq('application/json');
    req.headers.cookie = `idp-owox-state=${state}`;
    const res = buildRes();

    expect(await handler['tryCompleteAuthFlow'](req, buildResponseWithSession(), res)).toBe(true);
    expect(completeAppSignIn).toHaveBeenCalledWith(req, res, 'session-token', 'credential', state);
    expect(mockPkceFlowOrchestrator.completeWithSocialSessionToken).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ url: destination });
  });

  it('returns false when no session token present', async () => {
    const handler = new BetterAuthProxyHandler(auth, mockPkceFlowOrchestrator);
    const req = buildReq('application/json');
    const res = buildRes();
    const response = new Response('ok', { status: 200 });

    const tryCompleteAuthFlow = (
      handler as unknown as { tryCompleteAuthFlow: TryCompleteAuthFlow }
    ).tryCompleteAuthFlow.bind(handler) as TryCompleteAuthFlow;

    const result = await tryCompleteAuthFlow(req, response, res);

    expect(result).toBe(false);
    expect(mockPkceFlowOrchestrator.completeWithSocialSessionToken).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
    expect(res.redirect).not.toHaveBeenCalled();
  });

  it('redirects Better Auth error route to custom auth error page', () => {
    const handler = new BetterAuthProxyHandler(auth, mockPkceFlowOrchestrator);
    const req = buildReq(undefined, `${BETTER_AUTH_BASE_PATH}/error`, {
      error: 'access_denied',
      error_description: 'The user denied access to the requested scope',
      ignored: 'value',
    });
    const res = buildRes();

    const tryRedirectToCustomErrorPage = (
      handler as unknown as { tryRedirectToCustomErrorPage: TryRedirectToCustomErrorPage }
    ).tryRedirectToCustomErrorPage.bind(handler) as TryRedirectToCustomErrorPage;

    const redirected = tryRedirectToCustomErrorPage(req, res);

    expect(redirected).toBe(true);
    const redirectedTo = (res.redirect as unknown as jest.Mock).mock.calls[0]?.[0] as string;
    expect(redirectedTo).toBeTruthy();
    const redirectUrl = new URL(redirectedTo, 'http://localhost');
    expect(redirectUrl.pathname).toBe('/auth/error');
    expect(redirectUrl.searchParams.get('error')).toBe('access_denied');
    expect(redirectUrl.searchParams.get('error_description')).toBeNull();
    expect(redirectUrl.searchParams.get('ignored')).toBeNull();
  });

  it('passes the wait answer on and writes one warning without the email', async () => {
    const handler = new BetterAuthProxyHandler(auth, mockPkceFlowOrchestrator);
    const warn = jest.spyOn(handler['logger'], 'warn');
    (auth.handler as unknown as jest.Mock).mockImplementation(
      async () => new Response('{}', { status: 429, headers: { 'X-Retry-After': '7' } })
    );
    let middleware: (req: ExpressRequest, res: ExpressResponse, next: () => void) => Promise<void>;
    handler.setupBetterAuthHandler({
      use: (value: typeof middleware) => {
        middleware = value;
      },
    } as never);
    const res = buildRes();

    const req = Object.assign(buildReq('application/json'), {
      method: 'POST',
      protocol: 'https',
      originalUrl: `${BETTER_AUTH_BASE_PATH}/sign-in/email`,
      get: () => 'app.example.com',
      body: { email: 'user@example.com' },
    });

    await middleware!(req, res, () => undefined);

    expect(res.status).toHaveBeenCalledWith(429);
    expect(res.set).toHaveBeenCalledWith('x-retry-after', '7');
    expect(warn.mock.calls).toEqual([
      ['The request limit refused a request', { path: `${BETTER_AUTH_BASE_PATH}/sign-in/email` }],
    ]);
  });

  it('preserves raw error value and strips error_description on redirect', () => {
    const handler = new BetterAuthProxyHandler(auth, mockPkceFlowOrchestrator);
    const req = buildReq(undefined, `${BETTER_AUTH_BASE_PATH}/error`, {
      error: ' STATE_MISMATCH ',
      error_description: '  User   denied access  ',
    });
    const res = buildRes();

    const tryRedirectToCustomErrorPage = (
      handler as unknown as { tryRedirectToCustomErrorPage: TryRedirectToCustomErrorPage }
    ).tryRedirectToCustomErrorPage.bind(handler) as TryRedirectToCustomErrorPage;

    const redirected = tryRedirectToCustomErrorPage(req, res);

    expect(redirected).toBe(true);
    const redirectedTo = (res.redirect as unknown as jest.Mock).mock.calls[0]?.[0] as string;
    expect(redirectedTo).toBeTruthy();
    const redirectUrl = new URL(redirectedTo, 'http://localhost');
    expect(redirectUrl.searchParams.get('error')).toBe(' STATE_MISMATCH ');
    expect(redirectUrl.searchParams.get('error_description')).toBeNull();
  });

  it('does not redirect custom error page for non-error route', () => {
    const handler = new BetterAuthProxyHandler(auth, mockPkceFlowOrchestrator);
    const req = buildReq(undefined, `${BETTER_AUTH_BASE_PATH}/callback/google`);
    const res = buildRes();

    const tryRedirectToCustomErrorPage = (
      handler as unknown as { tryRedirectToCustomErrorPage: TryRedirectToCustomErrorPage }
    ).tryRedirectToCustomErrorPage.bind(handler) as TryRedirectToCustomErrorPage;

    const redirected = tryRedirectToCustomErrorPage(req, res);

    expect(redirected).toBe(false);
    expect(res.redirect).not.toHaveBeenCalled();
  });
});
