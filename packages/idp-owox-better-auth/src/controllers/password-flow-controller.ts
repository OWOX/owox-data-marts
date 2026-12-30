import { ProtocolRoute } from '@owox/idp-protocol';
import { sendSecureHtml } from '@owox/internal-helpers';
import {
  type Express,
  type Request as ExpressRequest,
  type Response as ExpressResponse,
} from 'express';
import type { createBetterAuthConfig } from '../config/index.js';
import { AUTH_BASE_PATH, MAGIC_LINK_INTENT, parseMagicLinkIntent } from '../core/constants.js';
import { createServiceLogger } from '../core/logger.js';
import { isAppSignInState } from '../core/pkce.js';
import type { BetterAuthSessionService } from '../services/auth/better-auth-session-service.js';
import { MagicLinkService } from '../services/auth/magic-link-service.js';
import { TemplateService } from '../services/rendering/template-service.js';
import type { MagicLinkIntent } from '../types/index.js';
import { maskEmail } from '../utils/email-utils.js';
import { convertExpressHeaders } from '../utils/express-compat.js';
import { clearBetterAuthCookies, extractStateFromCookie } from '../utils/request-utils.js';
type BetterAuthInstance = Awaited<ReturnType<typeof createBetterAuthConfig>>;

/**
 * Handles password-related flows: magic link sending, password setup/reset,
 * and password success pages.
 */
export class PasswordFlowController {
  private readonly logger = createServiceLogger(PasswordFlowController.name);

  constructor(
    private readonly auth: BetterAuthInstance,
    private readonly sessionService: BetterAuthSessionService,
    private readonly magicLinkService: MagicLinkService,
    private readonly gtmContainerId?: string,
    /**
     * Best-effort revocation of the OWOX platform refresh token carried by the
     * request (the `refreshToken` cookie), invoked after a successful password
     * reset so the acting device's platform session is revoked at the OWOX
     * Identity level, not only the Better Auth UI session. No-op when the
     * request carries no platform refresh token (e.g. reset from a logged-out
     * browser).
     */
    private readonly revokePlatformSession?: (
      req: ExpressRequest,
      res: ExpressResponse
    ) => Promise<void>,
    /** Starts a fresh App state from server-persisted parameters after the previous state expired. */
    private readonly resumeAppSignIn?: (
      req: ExpressRequest,
      res: ExpressResponse
    ) => Promise<string | undefined>
  ) {}

  async sendMagicLink(req: ExpressRequest, res: ExpressResponse): Promise<void> {
    const rawEmail = req.body?.email;
    const intent: MagicLinkIntent =
      parseMagicLinkIntent(req.body?.intent) ?? MAGIC_LINK_INTENT.SIGNUP;

    try {
      const result = await this.magicLinkService.requestMagicLink(rawEmail, intent, req.ip);
      if (!result.sent && result.reason === 'user_not_found') {
        // Silently succeed for non-existing users on reset
        res.json({ status: 'ok' });
        return;
      }
      if (!result.sent && result.reason === 'invalid_email') {
        res.status(400).json({ error: 'A valid email is required.' });
        return;
      }
      if (!result.sent && result.reason === 'blocked_email_policy') {
        res.status(400).json({
          error:
            "Please use a corporate or personal permanent email address so you don't lose access to your projects.",
        });
        return;
      }
      if (!result.sent && result.reason === 'rate_limited') {
        res.status(429).json({
          error: 'Please wait before requesting another email',
          waitSeconds: result.waitSeconds,
        });
        return;
      }
      if (!result.sent) {
        throw new Error('Magic link service is not initialized');
      }
      res.json({ status: 'ok' });
    } catch (error) {
      this.logger.error(
        'Failed to send magic link',
        { intent, email: typeof rawEmail === 'string' ? maskEmail(rawEmail) : undefined },
        error instanceof Error ? error : undefined
      );
      res.status(500).json({ error: 'Failed to send magic link' });
    }
  }

  private async getSession(req: ExpressRequest): Promise<{ userId: string; email: string } | null> {
    try {
      const session = await this.sessionService.getSession(req);
      if (!session) return null;
      return { userId: session.user.id, email: session.user.email };
    } catch {
      return null;
    }
  }

  async passwordSetupPage(
    req: ExpressRequest,
    res: ExpressResponse
  ): Promise<void | ExpressResponse> {
    const queryIntent: MagicLinkIntent = parseMagicLinkIntent(req.query?.intent);
    const resetToken = typeof req.query?.token === 'string' ? req.query.token : '';
    const intent: MagicLinkIntent =
      resetToken || queryIntent === MAGIC_LINK_INTENT.RESET
        ? MAGIC_LINK_INTENT.RESET
        : MAGIC_LINK_INTENT.SIGNUP;

    const errorMessage = typeof req.query?.error === 'string' ? req.query.error : undefined;
    const infoMessage = typeof req.query?.info === 'string' ? req.query.info : undefined;

    if (resetToken) {
      sendSecureHtml(
        res,
        TemplateService.renderPasswordSetup({
          intent,
          resetToken,
          errorMessage,
          infoMessage,
          gtmContainerId: this.gtmContainerId,
        })
      );
      return;
    }

    const session = await this.getSession(req);
    if (!session) {
      return res.redirect(
        `${AUTH_BASE_PATH}${ProtocolRoute.SIGN_IN}?error=${encodeURIComponent('Session expired. Please sign in again.')}`
      );
    }

    sendSecureHtml(
      res,
      TemplateService.renderPasswordSetup({
        userEmail: session.email,
        intent,
        errorMessage,
        infoMessage,
        gtmContainerId: this.gtmContainerId,
      })
    );
  }

  async setPassword(req: ExpressRequest, res: ExpressResponse): Promise<void | ExpressResponse> {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const intent: MagicLinkIntent =
      parseMagicLinkIntent(req.body?.intent) ?? MAGIC_LINK_INTENT.SIGNUP;
    const resetToken = typeof req.body?.token === 'string' ? req.body.token : '';

    if (!password || password.length < 8) {
      return res
        .status(400)
        .json({ error: 'Password is required and must be at least 8 characters.' });
    }
    const hasUpper = /[A-Z]/.test(password);
    const hasLower = /[a-z]/.test(password);
    const hasDigit = /\d/.test(password);
    if (!(hasUpper && hasLower && hasDigit)) {
      return res.status(400).json({
        error: 'Password must include uppercase, lowercase letters and a number.',
      });
    }

    if (intent === MAGIC_LINK_INTENT.RESET || resetToken) {
      if (!resetToken) {
        return res.status(400).json({ error: 'Reset link is invalid or has expired.' });
      }
      try {
        await this.auth.api.resetPassword({
          body: { newPassword: password, token: resetToken },
          headers: convertExpressHeaders(req),
        });
        // Revoke the OWOX platform refresh token carried by this request (if
        // any) so the acting device's platform session is invalidated at the
        // OWOX Identity level, not only the Better Auth UI session.
        await this.revokePlatformSession?.(req, res);
        clearBetterAuthCookies(res, req);
        return res.redirect(`${AUTH_BASE_PATH}/password/success`);
      } catch (error) {
        this.logger.error(
          'Failed to reset password',
          { intent },
          error instanceof Error ? error : undefined
        );
        return res.status(400).json({ error: 'Reset link is invalid or has expired.' });
      }
    }

    const session = await this.getSession(req);
    if (!session) {
      return res.status(401).json({ error: 'Session expired. Please sign in again.' });
    }

    try {
      await this.auth.api.setPassword({
        body: { newPassword: password },
        headers: convertExpressHeaders(req),
      });

      try {
        await this.auth.api.signOut({ headers: convertExpressHeaders(req) });
      } catch (signOutError) {
        this.logger.warn(
          'Failed to sign out after password setup',
          undefined,
          signOutError instanceof Error ? signOutError : undefined
        );
      }

      clearBetterAuthCookies(res, req);
      return res.redirect(`${AUTH_BASE_PATH}/password/success`);
    } catch (error) {
      this.logger.error(
        'Failed to set password',
        { intent },
        error instanceof Error ? error : undefined
      );
      return res.status(400).json({ error: 'Failed to set password. Please try again.' });
    }
  }

  async passwordSuccessPage(_req: ExpressRequest, res: ExpressResponse): Promise<void> {
    sendSecureHtml(
      res,
      TemplateService.renderPasswordSuccess({ gtmContainerId: this.gtmContainerId })
    );
  }

  private microsoftLinkReturnPaths(state: string | undefined): {
    callbackURL: string;
    cancelURL: string;
  } {
    const continuation = `${AUTH_BASE_PATH}${ProtocolRoute.SIGN_IN}`;
    const params = new URLSearchParams(
      state && isAppSignInState(state) ? { state } : { prompt: 'login' }
    );
    const cancelURL = `${continuation}?${params.toString()}`;
    params.set('info', 'Microsoft linked. Sign in with Microsoft to continue.');
    return {
      callbackURL: `${continuation}?${params.toString()}`,
      cancelURL,
    };
  }

  async microsoftLinkPage(
    req: ExpressRequest,
    res: ExpressResponse
  ): Promise<void | ExpressResponse> {
    const session = await this.auth.api.getSession({ headers: convertExpressHeaders(req) });
    if (!session?.user.emailVerified) {
      return res.redirect(`${AUTH_BASE_PATH}/microsoft/confirm`);
    }
    const cookieState = extractStateFromCookie(req);
    const continuationState = isAppSignInState(cookieState)
      ? cookieState
      : !cookieState
        ? await this.resumeAppSignIn?.(req, res)
        : undefined;
    sendSecureHtml(
      res,
      TemplateService.renderMicrosoftLink({
        email: session.user.email,
        ...this.microsoftLinkReturnPaths(continuationState),
        gtmContainerId: this.gtmContainerId,
      })
    );
  }

  registerRoutes(express: Express): void {
    express.get(`${AUTH_BASE_PATH}/microsoft/link`, this.microsoftLinkPage.bind(this));
    express.post(`${AUTH_BASE_PATH}/api/magic-link`, this.sendMagicLink.bind(this));
    express.get(`${AUTH_BASE_PATH}/password/setup`, this.passwordSetupPage.bind(this));
    express.post(`${AUTH_BASE_PATH}/password/setup`, this.setPassword.bind(this));
    express.get(`${AUTH_BASE_PATH}/password/success`, this.passwordSuccessPage.bind(this));
  }
}
