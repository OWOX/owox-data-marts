import { ProtocolRoute } from '@owox/idp-protocol';
import { sendSecureHtml } from '@owox/internal-helpers';
import {
  type Express,
  type Request as ExpressRequest,
  type Response as ExpressResponse,
} from 'express';
import { AUTH_BASE_PATH, MAGIC_LINK_INTENT, parseMagicLinkIntent } from '../core/constants.js';
import type { ServerEventsService } from '../services/analytics/server-events-service.js';
import {
  SIGN_IN_PAGE_TITLE,
  SIGN_UP_PAGE_TITLE,
  TemplateService,
} from '../services/rendering/template-service.js';
import type { UiAuthProviders } from '../types/index.js';
import { extractAuthFlowParams, persistAuthFlowContext } from '../utils/request-utils.js';
import { consumeVerifiedSocialIntent, type SocialProvider } from '../utils/social-intent.js';

function resolveAutoSubmitProvider(
  hasQueryState: boolean,
  pendingAction: SocialProvider | undefined,
  enabledProviders: UiAuthProviders
): SocialProvider | undefined {
  if (!hasQueryState) return undefined;
  if (!pendingAction) return undefined;
  return enabledProviders[pendingAction] ? pendingAction : undefined;
}

/**
 * Renders static auth pages and persists auth-flow context.
 */
export class PageController {
  constructor(
    private readonly providers: UiAuthProviders,
    private readonly gtmContainerId?: string,
    private readonly serverEvents?: ServerEventsService
  ) {}

  private persistAuthFlowContext(req: ExpressRequest, res: ExpressResponse): void {
    const state = typeof req.query?.state === 'string' ? req.query.state : undefined;
    const params = extractAuthFlowParams(req);
    persistAuthFlowContext(req, res, { state, params });
  }

  /**
   * Auto-submit requires a return leg with state in the URL and a verified
   * social intent from the one-time button POST.
   */
  private hasQueryState(req: ExpressRequest): boolean {
    return typeof req.query?.state === 'string' && req.query.state.length > 0;
  }

  isSocialProviderEnabled(provider: SocialProvider): boolean {
    return Boolean(this.providers[provider]);
  }

  async signInPage(
    req: ExpressRequest,
    res: ExpressResponse,
    appStatePrepared = false
  ): Promise<void> {
    const hasQueryState = !appStatePrepared && this.hasQueryState(req);
    const autoSubmitProvider = resolveAutoSubmitProvider(
      hasQueryState,
      consumeVerifiedSocialIntent(req, res),
      this.providers
    );
    if (!appStatePrepared) this.persistAuthFlowContext(req, res);
    const errorMessage = typeof req.query?.error === 'string' ? req.query.error : undefined;
    const infoMessage = typeof req.query?.info === 'string' ? req.query.info : undefined;
    sendSecureHtml(
      res,
      TemplateService.renderSignIn({
        errorMessage,
        infoMessage,
        providers: this.providers,
        gtmContainerId: this.gtmContainerId,
        autoSubmitProvider,
      })
    );
    // An auto-submitting page is a redirect leg, not a view.
    if (!autoSubmitProvider) this.serverEvents?.pageView(req, SIGN_IN_PAGE_TITLE);
  }

  async signUpPage(
    req: ExpressRequest,
    res: ExpressResponse,
    appStatePrepared = false
  ): Promise<void> {
    const hasState = !appStatePrepared && this.hasQueryState(req);
    const autoSubmitProvider = resolveAutoSubmitProvider(
      hasState,
      consumeVerifiedSocialIntent(req, res),
      this.providers
    );
    if (!appStatePrepared) this.persistAuthFlowContext(req, res);
    const errorMessage = typeof req.query?.error === 'string' ? req.query.error : undefined;
    const infoMessage = typeof req.query?.info === 'string' ? req.query.info : undefined;
    sendSecureHtml(
      res,
      TemplateService.renderSignUp({
        errorMessage,
        infoMessage,
        providers: this.providers,
        gtmContainerId: this.gtmContainerId,
        autoSubmitProvider,
      })
    );
    // An auto-submitting page is a redirect leg, not a view.
    if (!autoSubmitProvider) this.serverEvents?.pageView(req, SIGN_UP_PAGE_TITLE);
  }

  private sanitizeCallbackURL(rawCallbackURL: string, req: ExpressRequest): string {
    if (!rawCallbackURL) {
      return '';
    }
    try {
      const requestOrigin = `${req.protocol}://${req.get('host')}`;
      const callback = new URL(rawCallbackURL, requestOrigin);
      if (callback.origin !== requestOrigin) {
        return '';
      }
      return callback.toString();
    } catch {
      return '';
    }
  }

  async magicLinkConfirmPage(req: ExpressRequest, res: ExpressResponse): Promise<void> {
    const token = typeof req.query?.token === 'string' ? req.query.token : '';
    const callbackURL = this.sanitizeCallbackURL(
      typeof req.query?.callbackURL === 'string' ? req.query.callbackURL : '',
      req
    );
    const intent = parseMagicLinkIntent(req.query?.intent);
    sendSecureHtml(
      res,
      TemplateService.renderMagicLinkConfirm({
        token,
        callbackURL,
        intent,
        gtmContainerId: this.gtmContainerId,
      })
    );
  }

  async forgotPasswordPage(req: ExpressRequest, res: ExpressResponse): Promise<void> {
    const errorMessage = typeof req.query?.error === 'string' ? req.query.error : undefined;
    const infoMessage = typeof req.query?.info === 'string' ? req.query.info : undefined;
    sendSecureHtml(
      res,
      TemplateService.renderForgotPassword({
        errorMessage,
        infoMessage,
        gtmContainerId: this.gtmContainerId,
      })
    );
  }

  registerRoutes(express: Express): void {
    const signInPath = `${AUTH_BASE_PATH}${ProtocolRoute.SIGN_IN}`;
    express.get(AUTH_BASE_PATH, (_req, res) => res.redirect(signInPath));
    express.get(`${AUTH_BASE_PATH}/magic-link`, this.magicLinkConfirmPage.bind(this));
    if (this.providers.microsoft) {
      express.get(`${AUTH_BASE_PATH}/microsoft/confirm`, (_req, res) => {
        sendSecureHtml(
          res,
          TemplateService.renderSignUp({
            providers: { email: true, google: false, microsoft: false },
            magicLinkSignupIntent: MAGIC_LINK_INTENT.MICROSOFT,
            infoMessage:
              'Enter the email you use with Microsoft. Confirm it by email, then choose which Microsoft account to link to OWOX.',
            errorMessage: undefined,
            gtmContainerId: this.gtmContainerId,
          })
        );
      });
    }
    express.get(`${AUTH_BASE_PATH}/forgot-password`, this.forgotPasswordPage.bind(this));
  }
}
