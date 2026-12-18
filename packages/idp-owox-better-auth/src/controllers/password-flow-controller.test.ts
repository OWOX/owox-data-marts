import { describe, expect, it, jest } from '@jest/globals';
import type { Request, Response } from 'express';
import type { createBetterAuthConfig } from '../config/idp-better-auth-config.js';
import { AUTH_BASE_PATH, MAGIC_LINK_INTENT } from '../core/constants.js';
import type { BetterAuthSessionService } from '../services/auth/better-auth-session-service.js';
import type { MagicLinkService } from '../services/auth/magic-link-service.js';
import { PasswordFlowController } from './password-flow-controller.js';

type BetterAuthInstance = Awaited<ReturnType<typeof createBetterAuthConfig>>;

function createResponseMock(): Response & { body?: unknown; statusCode?: number } {
  const res = {} as Response & { body?: unknown; statusCode?: number };
  res.statusCode = 200;
  const statusMock = jest.fn((code: number) => {
    res.statusCode = code;
    return res;
  });
  res.status = statusMock as unknown as Response['status'];
  const clearCookieMock = jest.fn(() => res);
  res.clearCookie = clearCookieMock as unknown as Response['clearCookie'];
  const sendMock = jest.fn((body: unknown) => {
    res.body = body;
    return res;
  });
  res.send = sendMock as unknown as Response['send'];
  const jsonMock = jest.fn((body: unknown) => {
    res.body = body;
    return res;
  });
  res.json = jsonMock as unknown as Response['json'];
  const redirectMock = jest.fn((url: string) => {
    res.body = { redirect: url };
    return res;
  });
  res.redirect = redirectMock as unknown as Response['redirect'];
  const setHeaderMock = jest.fn(() => res);
  res.setHeader = setHeaderMock as unknown as Response['setHeader'];
  return res;
}

describe('PasswordFlowController.sendMagicLink', () => {
  it('returns 429 when magic link is rate limited', async () => {
    const magicLinkService = {
      requestMagicLink: jest.fn(async () => ({
        sent: false as const,
        reason: 'rate_limited' as const,
      })),
    } as unknown as MagicLinkService;
    const auth = {} as BetterAuthInstance;
    const service = new PasswordFlowController(
      auth,
      {} as BetterAuthSessionService,
      magicLinkService
    );

    const req = {
      body: { email: 'user@example.com', intent: MAGIC_LINK_INTENT.SIGNUP },
    } as unknown as Request;
    const res = createResponseMock();

    await service.sendMagicLink(req, res);

    expect(res.status).toHaveBeenCalledWith(429);
    expect(res.json).toHaveBeenCalledWith({
      error: 'Please wait before requesting another email',
      waitSeconds: undefined,
    });
  });

  it('returns 400 with friendly error for blocked email policy', async () => {
    const magicLinkService = {
      requestMagicLink: jest.fn(async () => ({
        sent: false as const,
        reason: 'blocked_email_policy' as const,
        blockReason: 'forbidden_domain' as const,
      })),
    } as unknown as MagicLinkService;
    const auth = {} as BetterAuthInstance;
    const service = new PasswordFlowController(
      auth,
      {} as BetterAuthSessionService,
      magicLinkService
    );

    const req = {
      body: { email: 'user@company.test', intent: MAGIC_LINK_INTENT.SIGNUP },
    } as unknown as Request;
    const res = createResponseMock();

    await service.sendMagicLink(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      error:
        "Please use a corporate or personal permanent email address so you don't lose access to your projects.",
    });
  });
});

describe('PasswordFlowController.passwordSetupPage', () => {
  it('renders reset form without requiring session when token is present', async () => {
    const getSession = jest.fn(async () => null);
    const auth = {
      api: {
        getSession,
      },
    } as unknown as BetterAuthInstance;
    const service = new PasswordFlowController(
      auth,
      {} as BetterAuthSessionService,
      {} as MagicLinkService
    );
    const req = {
      query: { token: 'reset-token', intent: MAGIC_LINK_INTENT.RESET },
    } as unknown as Request;
    const res = createResponseMock();

    await service.passwordSetupPage(req, res);

    expect(getSession).not.toHaveBeenCalled();
    expect(res.send).toHaveBeenCalled();
    expect(res.redirect).not.toHaveBeenCalled();
  });
});

describe('PasswordFlowController Microsoft linking', () => {
  const appState = `app-${'a'.repeat(43)}`;

  function createController(emailVerified = true) {
    const auth = {
      api: {
        getSession: jest.fn(async () => ({
          user: { id: 'user-id', email: 'user@example.com', emailVerified },
        })),
      },
    } as unknown as BetterAuthInstance;
    return new PasswordFlowController(auth, {} as BetterAuthSessionService, {} as MagicLinkService);
  }

  it('returns to the existing App state after explicit Microsoft linking', async () => {
    const req = {
      headers: { cookie: `idp-owox-state=${appState}` },
      query: {},
      protocol: 'https',
      hostname: 'app.test',
    } as unknown as Request;
    const res = createResponseMock();

    await createController().microsoftLinkPage(req, res);

    const html = String(res.body);
    expect(html).toContain(
      `data-callback="/auth/sign-in?state=${appState}&amp;info=Microsoft+linked.+Sign+in+with+Microsoft+to+continue."`
    );
    expect(html).toContain(`href="/auth/sign-in?state=${appState}"`);
    expect(html).not.toContain('data-callback="/auth/sign-in?prompt=login');
  });

  it('keeps the existing standalone fallback when there is no App state', async () => {
    const req = {
      headers: { cookie: 'idp-owox-state=legacy-platform-state' },
      query: {},
      protocol: 'https',
      hostname: 'app.test',
    } as unknown as Request;
    const res = createResponseMock();

    await createController().microsoftLinkPage(req, res);

    const html = String(res.body);
    expect(html).toContain(
      'data-callback="/auth/sign-in?prompt=login&amp;info=Microsoft+linked.+Sign+in+with+Microsoft+to+continue."'
    );
    expect(html).toContain('href="/auth/sign-in?prompt=login"');
  });
});

describe('PasswordFlowController.setPassword', () => {
  const baseHeaders = { cookie: 'session=token' };
  type ResetPasswordParams = { headers?: Headers; body?: unknown };

  it('uses resetPassword when intent is reset and token is provided', async () => {
    const resetPassword = jest.fn<(_params: ResetPasswordParams) => Promise<unknown>>(
      async () => ({})
    );
    const signOut = jest.fn(async () => ({}));
    const auth = {
      api: {
        getSession: jest.fn(async () => ({
          user: { id: 'user-id', email: 'user@example.com' },
        })),
        resetPassword,
        setPassword: jest.fn(),
        signOut,
      },
    } as unknown as BetterAuthInstance;
    const service = new PasswordFlowController(
      auth,
      {} as BetterAuthSessionService,
      {} as MagicLinkService
    );
    const req = {
      body: {
        password: 'NewPassw0rd',
        intent: MAGIC_LINK_INTENT.RESET,
        token: 'reset-token',
      },
      headers: baseHeaders,
    } as unknown as Request;
    const res = createResponseMock();

    await service.setPassword(req, res);

    expect(resetPassword).toHaveBeenCalledWith({
      body: { newPassword: 'NewPassw0rd', token: 'reset-token' },
      headers: expect.any(Headers),
    });
    const resetHeaders = resetPassword.mock.calls[0]?.[0]?.headers;
    expect(resetHeaders?.get('cookie')).toBe('session=token');
    expect(signOut).not.toHaveBeenCalled();
    expect(res.redirect).toHaveBeenCalledWith(`${AUTH_BASE_PATH}/password/success`);
  });

  it('revokes the OWOX platform refresh token after a successful reset', async () => {
    const resetPassword = jest.fn<(_params: ResetPasswordParams) => Promise<unknown>>(
      async () => ({})
    );
    const auth = {
      api: {
        getSession: jest.fn(async () => ({
          user: { id: 'user-id', email: 'user@example.com' },
        })),
        resetPassword,
        setPassword: jest.fn(),
        signOut: jest.fn(),
      },
    } as unknown as BetterAuthInstance;
    const revokePlatformSession = jest.fn<(req: Request, res: Response) => Promise<void>>(
      async () => {}
    );
    const service = new PasswordFlowController(
      auth,
      {} as BetterAuthSessionService,
      {} as MagicLinkService,
      undefined,
      revokePlatformSession
    );
    const req = {
      body: {
        password: 'NewPassw0rd',
        intent: MAGIC_LINK_INTENT.RESET,
        token: 'reset-token',
      },
      headers: baseHeaders,
    } as unknown as Request;
    const res = createResponseMock();

    await service.setPassword(req, res);

    expect(resetPassword).toHaveBeenCalled();
    expect(revokePlatformSession).toHaveBeenCalledWith(req, res);
    expect(res.redirect).toHaveBeenCalledWith(`${AUTH_BASE_PATH}/password/success`);
  });

  it('does not revoke the platform refresh token when the reset fails', async () => {
    const resetPassword = jest.fn<(_params: ResetPasswordParams) => Promise<unknown>>(async () => {
      throw new Error('invalid token');
    });
    const auth = {
      api: {
        getSession: jest.fn(async () => ({
          user: { id: 'user-id', email: 'user@example.com' },
        })),
        resetPassword,
        setPassword: jest.fn(),
        signOut: jest.fn(),
      },
    } as unknown as BetterAuthInstance;
    const revokePlatformSession = jest.fn<(req: Request, res: Response) => Promise<void>>(
      async () => {}
    );
    const service = new PasswordFlowController(
      auth,
      {} as BetterAuthSessionService,
      {} as MagicLinkService,
      undefined,
      revokePlatformSession
    );
    const req = {
      body: {
        password: 'NewPassw0rd',
        intent: MAGIC_LINK_INTENT.RESET,
        token: 'reset-token',
      },
      headers: baseHeaders,
    } as unknown as Request;
    const res = createResponseMock();

    await service.setPassword(req, res);

    expect(revokePlatformSession).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('uses resetPassword when token is provided even without intent', async () => {
    const resetPassword = jest.fn<(_params: ResetPasswordParams) => Promise<unknown>>(
      async () => ({})
    );
    const auth = {
      api: {
        getSession: jest.fn(async () => ({
          user: { id: 'user-id', email: 'user@example.com' },
        })),
        resetPassword,
        setPassword: jest.fn(),
        signOut: jest.fn(async () => ({})),
      },
    } as unknown as BetterAuthInstance;
    const service = new PasswordFlowController(
      auth,
      {} as BetterAuthSessionService,
      {} as MagicLinkService
    );
    const req = {
      body: { password: 'NewPassw0rd', token: 'reset-token' },
      headers: baseHeaders,
    } as unknown as Request;
    const res = createResponseMock();

    await service.setPassword(req, res);

    expect(resetPassword).toHaveBeenCalledWith({
      body: { newPassword: 'NewPassw0rd', token: 'reset-token' },
      headers: expect.any(Headers),
    });
    const resetHeaders = resetPassword.mock.calls[0]?.[0]?.headers;
    expect(resetHeaders?.get('cookie')).toBe('session=token');
    expect(auth.api.signOut).not.toHaveBeenCalled();
  });

  it('returns 400 when reset intent is missing token', async () => {
    const auth = {
      api: {
        getSession: jest.fn(async () => ({
          user: { id: 'user-id', email: 'user@example.com' },
        })),
        resetPassword: jest.fn(),
        setPassword: jest.fn(),
        signOut: jest.fn(),
      },
    } as unknown as BetterAuthInstance;
    const service = new PasswordFlowController(
      auth,
      {} as BetterAuthSessionService,
      {} as MagicLinkService
    );
    const req = {
      body: { password: 'NewPassw0rd', intent: MAGIC_LINK_INTENT.RESET },
      headers: baseHeaders,
    } as unknown as Request;
    const res = createResponseMock();

    await service.setPassword(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      error: 'Reset link is invalid or has expired.',
    });
    expect(auth.api.resetPassword).not.toHaveBeenCalled();
  });
});
