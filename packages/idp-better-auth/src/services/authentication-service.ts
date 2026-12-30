import { createBetterAuthConfig } from '../auth/auth-config.js';
import { setClientIp, warnAboutClientIp } from '../auth/client-ip.js';
import { CryptoService } from './crypto-service.js';
import { AuthSession, SessionValidationResult } from '../types/auth-session.js';
import { type Request, type Response, type NextFunction } from 'express';
import type { UserManagementService } from './user-management-service.js';
import { logger } from '../logger.js';

/** A same-origin path to continue at after sign-in, such as `/oauth/authorize?...`; `/` otherwise. */
export function safeRedirectPath(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/')) {
    return '/';
  }
  const base = 'http://localhost';
  try {
    const url = new URL(value, base);
    const path = `${url.pathname}${url.search}${url.hash}`;
    return url.origin === base && !path.startsWith('//') ? path : '/';
  } catch {
    return '/';
  }
}

/** The browser sets this header itself, so a wrong base URL behind a proxy cannot block people. */
function isFromAnotherWebsite(req: Request): boolean {
  const site = req.headers['sec-fetch-site'];
  if (site !== 'cross-site' && site !== 'same-site') return false;
  logger.warn('Refused a form request from another website', {
    path: req.path,
    site,
    origin: req.headers.origin,
  });
  return true;
}

export class AuthenticationService {
  private userManagementService?: UserManagementService;

  constructor(
    private readonly auth: Awaited<ReturnType<typeof createBetterAuthConfig>>,
    private readonly cryptoService: CryptoService
  ) {}

  setUserManagementService(userManagementService: UserManagementService): void {
    this.userManagementService = userManagementService;
  }

  async getSession(req: Request): Promise<AuthSession | null> {
    try {
      const session = await this.auth.api.getSession({
        headers: req.headers as unknown as Headers,
      });

      if (!session || !session.user || !session.session) {
        return null;
      }

      return {
        user: {
          id: session.user.id,
          email: session.user.email,
          name: session.user.name,
        },
        session: {
          id: session.session.id,
          userId: session.session.userId,
          token: session.session.token,
          expiresAt: session.session.expiresAt,
        },
      };
    } catch (error) {
      logger.error('Failed to get session', {}, error as Error);
      throw new Error('Failed to get session');
    }
  }

  async signIn(email: string, password: string, req: Request): Promise<globalThis.Response> {
    try {
      const headers = new Headers();
      headers.set('Content-Type', 'application/json');
      setClientIp(headers, req);

      const request = new Request('http://localhost/auth/better-auth/sign-in/email', {
        method: 'POST',
        headers,
        body: JSON.stringify({ email, password }),
      });

      const response = await this.auth.handler(request);
      return response;
    } catch (error) {
      logger.error('Sign-in failed', { email }, error as Error);
      throw new Error('Sign-in failed');
    }
  }

  async signOut(req: Request): Promise<void> {
    try {
      await this.auth.api.signOut({
        headers: req.headers as unknown as Headers,
      });
    } catch (error) {
      logger.error('Sign-out failed', {}, error as Error);
      throw new Error('Sign-out failed');
    }
  }

  async generateAccessToken(req: Request): Promise<string> {
    try {
      const session = await this.getSession(req);
      if (!session) {
        logger.error('No session found for access token generation');
        throw new Error('No session found');
      }

      const userRole = this.userManagementService
        ? await this.userManagementService.getUserRole(session.user.id)
        : null;

      const payload = {
        userId: session.user.id,
        projectId: '0',
        email: session.user.email,
        fullName: session.user.name || session.user.email,
        ...(userRole ? { roles: [userRole] } : {}),
      };

      return await this.cryptoService.encrypt(JSON.stringify(payload));
    } catch (error) {
      logger.error('Failed to generate access token', {}, error as Error);
      throw new Error('Failed to generate access token');
    }
  }

  async validateSession(req: Request): Promise<SessionValidationResult> {
    try {
      const session = await this.getSession(req);

      if (!session) {
        return {
          isValid: false,
          error: 'No valid session found',
        };
      }

      return {
        isValid: true,
        session,
      };
    } catch (error) {
      return {
        isValid: false,
        error: error instanceof Error ? error.message : 'Session validation failed',
      };
    }
  }

  async signInMiddleware(
    req: Request,
    res: Response,
    _next: NextFunction
  ): Promise<void | Response> {
    const failedMessage = 'Sign in failed. Please try again.';
    try {
      if (isFromAnotherWebsite(req)) {
        return res.redirect(signInErrorPath(failedMessage, req.body?.redirect));
      }

      const { email, password, redirect } = req.body;

      if (!email || !password) {
        return res.status(400).json({ error: 'Email and password are required' });
      }

      const response = await this.signIn(email, password, req);

      if (response.ok) {
        response.headers.forEach((value: string, key: string) => {
          res.set(key, value);
        });
        return res.redirect(safeRedirectPath(redirect));
      } else {
        if (response.status === 429) warnAboutClientIp('The sign-in limit refused a request', req);
        // Redirect back to sign-in page with error message
        const errorMessage =
          response.status === 401
            ? 'Invalid email or password. Please try again.'
            : response.status === 403
              ? 'This account is not active. Open your magic link, or ask an admin for a new one.'
              : response.status === 429
                ? 'Too many attempts. Wait a few seconds and try again.'
                : failedMessage;
        return res.redirect(signInErrorPath(errorMessage, redirect));
      }
    } catch (error) {
      logger.error('Sign-in middleware error', {}, error as Error);
      const errorMessage = 'An error occurred during sign in. Please try again.';
      return res.redirect(signInErrorPath(errorMessage, req.body?.redirect));
    }
  }

  async signOutMiddleware(
    req: Request,
    res: Response,
    _next: NextFunction
  ): Promise<void | Response> {
    try {
      await this.signOut(req);

      res.clearCookie('refreshToken');
      res.clearCookie('better-auth.csrf_token');

      const target = safeRedirectPath(req.query.redirect);

      return res.redirect(target === '/' ? '/auth/sign-in' : target);
    } catch (error) {
      logger.error('Sign-out middleware error', {}, error as Error);
      return res.status(500).json({ error: 'Sign-out failed' });
    }
  }

  async accessTokenMiddleware(
    req: Request,
    res: Response,
    _next: NextFunction
  ): Promise<void | Response> {
    try {
      const validation = await this.validateSession(req);

      if (!validation.isValid) {
        return res.status(401).json({ error: 'Unauthorized' });
      }

      const accessToken = await this.generateAccessToken(req);

      return res.json({ accessToken });
    } catch (error) {
      logger.error('Access token middleware error', {}, error as Error);
      return res.status(401).json({ error: 'Unauthorized' });
    }
  }

  async setPassword(password: string, req: Request): Promise<unknown> {
    try {
      return await this.auth.api.setPassword({
        body: {
          newPassword: password,
        },
        headers: req.headers as unknown as Headers,
      });
    } catch (error: unknown) {
      // Don't log error if user already has a password - this is expected behavior
      if (error && typeof error === 'object' && 'body' in error) {
        const apiError = error as { body?: { code?: string } };
        if (apiError.body?.code === 'USER_ALREADY_HAS_A_PASSWORD') {
          throw new Error('User already has a password');
        }
      }
      logger.error('Failed to set password', {}, error as Error);
      throw new Error('Failed to set password');
    }
  }

  ownPagesOnlyMiddleware(req: Request, res: Response, next: NextFunction): void {
    if (isFromAnotherWebsite(req)) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    next();
  }

  async requireAuthMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> {
    try {
      const session = await this.getSession(req);

      if (!session || !session.user) {
        const currentPath = encodeURIComponent(req.originalUrl || req.url);
        return res.redirect(`/auth/sign-in?redirect=${currentPath}`);
      }
      const role = await this.userManagementService?.getUserRole(session.user.id);
      if (role !== 'admin') {
        return res.status(403).json({ error: 'Forbidden' });
      }

      next();
    } catch (error) {
      logger.error('Authentication middleware error', {}, error as Error);
      return res.redirect('/auth/sign-in');
    }
  }
}

function signInErrorPath(error: string, redirect: unknown): string {
  const target = safeRedirectPath(redirect);
  const keepRedirect = target === '/' ? '' : `&redirect=${encodeURIComponent(target)}`;
  return `/auth/sign-in?error=${encodeURIComponent(error)}${keepRedirect}`;
}
