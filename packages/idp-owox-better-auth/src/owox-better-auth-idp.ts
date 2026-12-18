import {
  ApproveMembershipRequestResult,
  AuthResult,
  GetProjectMembersOptions,
  IdpProvider,
  McpOAuthProjectMemberContext,
  McpScope,
  McpTokenPayload,
  OAuthAuthorizationCode,
  OAuthAuthorizationRequest,
  OAuthJwksResult,
  OAuthJwksResultSchema,
  OAuthTokenExchangeRequest,
  OAuthTokenExchangeResult,
  Payload,
  Project,
  ProjectMember,
  ProjectMemberInvitation,
  ProjectMembershipRequest,
  Projects,
  ProtocolRoute,
  RequestProjectAccessResult,
  Role,
  UserProvisioningRequestAccessContext,
} from '@owox/idp-protocol';
import type {
  CreateNewProjectResult,
  UserProvisioningSettings,
  UserProvisioningSettingsUpdate,
} from '@owox/idp-protocol';
import { castError, createMailingProvider } from '@owox/internal-helpers';
import { getMigrations } from 'better-auth/db/migration';
import cookieParser from 'cookie-parser';
import e, { Express, NextFunction } from 'express';
import { IdentityOwoxClient } from './client/index.js';
import type { BetterAuthProviderConfig } from './config/index.js';
import { createBetterAuthConfig } from './config/index.js';
import { AuthErrorController } from './controllers/auth-error-controller.js';
import { PageController } from './controllers/page-controller.js';
import { PasswordFlowController } from './controllers/password-flow-controller.js';
import { GoogleSheetsExtensionAuthController } from './controllers/google-sheets-auth.controller.js';
import { ExtensionAuthController } from './controllers/extension-auth.controller.js';
import { AUTH_BASE_PATH, CORE_REFRESH_TOKEN_COOKIE, SOURCE } from './core/constants.js';
import {
  AuthenticationException,
  BaseException,
  ForbiddenException,
  IdpFailedException,
  NoSignInProjectException,
  UnverifiedEmailException,
} from './core/exceptions.js';
import { isPersonalEmailDomain } from './core/personal-email-domains.js';
import { createServiceLogger } from './core/logger.js';
import { isAppSignInState } from './core/pkce.js';
import { ServerEventsService } from './services/analytics/server-events-service.js';
import { OwoxTokenFacade, type TokenResponseWithContext } from './facades/owox-token-facade.js';
import { AppSignInService } from './services/auth/app-sign-in-service.js';
import { BetterAuthSessionService } from './services/auth/better-auth-session-service.js';
import { ExtensionAuthService } from './services/auth/extension-auth-service.js';
import { MagicLinkService } from './services/auth/magic-link-service.js';
import { PkceFlowOrchestrator } from './services/auth/pkce-flow-orchestrator.js';
import { PlatformAuthFlowClient } from './services/auth/platform-auth-flow-client.js';
import { MicrosoftEntraAccessTokenVerifier } from './services/auth/microsoft-entra-access-token-verifier.js';
import { AccessRequestService } from './services/core/access-request-service.js';
import { MembershipRequestsService } from './services/core/membership-requests-service.js';
import { ProjectMembersService } from './services/core/project-members-service.js';
import type { ProjectMembersServiceOptions } from './types/index.js';
import { UserAccountResolver } from './services/core/user-account-resolver.js';
import { UserAuthInfoPersistenceService } from './services/core/user-auth-info-persistence-service.js';
import { UserContextService } from './services/core/user-context-service.js';
import { AccessRequestEmailService } from './services/email/access-request-email-service.js';
import { EmailValidationService } from './services/email/email-validation-service.js';
import { MagicLinkEmailService } from './services/email/magic-link-email-service.js';
import { ProjectInvitationEmailService } from './services/email/project-invitation-email-service.js';
import { AuthFlowMiddleware } from './services/middleware/auth-flow-middleware.js';
import { BetterAuthProxyHandler } from './services/middleware/better-auth-proxy-handler.js';
import { OnboardingService } from './services/onboarding/onboarding-service.js';
import { OnboardingController } from './controllers/onboarding-controller.js';
import { createDatabaseStore } from './store/database-store-factory.js';
import type { DatabaseStore } from './store/database-store.js';
import { buildCookieOptions, clearCookie } from './utils/cookie-policy.js';
import {
  buildPlatformEntryUrl,
  projectHomePath,
  sanitizeAppRedirect,
} from './utils/platform-redirect-builder.js';
import {
  clearBetterAuthCookies,
  clearAuthFlowCookies,
  clearAuthFlowStateCookie,
  extractAuthFlowParams,
  extractRefreshToken,
  extractStateFromCookie,
  getStateManager,
  persistAuthFlowParams,
  readAuthFlowParamsCookie,
  resetAuthFlowForRetry,
  type AuthFlowParams,
} from './utils/request-utils.js';
import {
  clearVerifiedSocialIntent,
  consumeSocialIntentNonce,
  issueSocialIntentNonce,
  persistVerifiedSocialIntent,
  readVerifiedSocialIntent,
} from './utils/social-intent.js';

const MCP_PROJECT_ID_PATTERN = /^[a-f0-9]{32}$/;
// Read once by the web app to report the sign-up to client analytics.
const SIGN_UP_COOKIE = 'idp-owox-sign-up';
const SIGN_UP_COOKIE_TTL_MS = 30 * 60 * 1000;

/**
 * Main IdP implementation that wires core PKCE flow and Better Auth.
 */
export class OwoxBetterAuthIdp implements IdpProvider {
  private readonly auth: Awaited<ReturnType<typeof createBetterAuthConfig>>;
  private readonly store: DatabaseStore;
  private readonly appSignInService: AppSignInService;
  private readonly betterAuthProxyHandler: BetterAuthProxyHandler;
  private readonly authErrorController: AuthErrorController;
  private readonly pageController: PageController;
  private readonly passwordFlowController: PasswordFlowController;
  private readonly googleSheetsAuthController: GoogleSheetsExtensionAuthController;
  private readonly extensionAuthController?: ExtensionAuthController;
  private readonly betterAuthSessionService: BetterAuthSessionService;
  private readonly authFlowMiddleware: AuthFlowMiddleware;
  private readonly identityClient: IdentityOwoxClient;
  private readonly logger = createServiceLogger(OwoxBetterAuthIdp.name);
  private readonly tokenFacade: OwoxTokenFacade;
  private readonly userContextService: UserContextService;
  private readonly userAuthInfoPersistenceService: UserAuthInfoPersistenceService;
  private readonly platformAuthFlowClient: PlatformAuthFlowClient;
  private readonly pkceFlowOrchestrator: PkceFlowOrchestrator;
  private readonly projectMembersService: ProjectMembersService;
  private readonly membershipRequestsService: MembershipRequestsService;
  private readonly accessRequestService: AccessRequestService;
  private readonly onboardingService: OnboardingService;
  private readonly onboardingController: OnboardingController;
  private readonly serverEvents: ServerEventsService;

  private constructor(
    auth: Awaited<ReturnType<typeof createBetterAuthConfig>>,
    store: DatabaseStore,
    private readonly config: BetterAuthProviderConfig,
    private readonly magicLinkService: MagicLinkService,
    projectInvitationEmailService: ProjectInvitationEmailService,
    accessRequestEmailService: AccessRequestEmailService
  ) {
    this.auth = auth;
    this.store = store;
    this.identityClient = new IdentityOwoxClient(config.idpOwox.identityOwoxClientConfig);
    this.tokenFacade = new OwoxTokenFacade(
      this.identityClient,
      this.store,
      this.config.idpOwox,
      CORE_REFRESH_TOKEN_COOKIE
    );

    // Create UserAccountResolver to be shared between services
    const userAccountResolver = new UserAccountResolver(this.store);

    this.userContextService = new UserContextService(userAccountResolver, this.tokenFacade);
    this.userAuthInfoPersistenceService = new UserAuthInfoPersistenceService(
      this.store,
      this.tokenFacade
    );
    this.platformAuthFlowClient = new PlatformAuthFlowClient(this.identityClient);

    const serviceOptions: ProjectMembersServiceOptions = {
      ttlSeconds: this.config.idpOwox.projectMembersCacheTtlSeconds,
    };
    this.projectMembersService = new ProjectMembersService(
      this.store,
      this.identityClient,
      projectInvitationEmailService,
      serviceOptions
    );
    this.membershipRequestsService = new MembershipRequestsService(
      this.identityClient,
      this.store,
      accessRequestEmailService
    );
    this.accessRequestService = new AccessRequestService(
      this.store,
      this.identityClient,
      accessRequestEmailService
    );

    this.onboardingService = new OnboardingService(this.store, this.projectMembersService);

    this.betterAuthSessionService = new BetterAuthSessionService(
      this.auth,
      this.store,
      this.platformAuthFlowClient,
      userAccountResolver
    );
    this.googleSheetsAuthController = new GoogleSheetsExtensionAuthController(this.tokenFacade);
    if (this.config.idpOwox.extensionAuth) {
      const extensionAuthConfig = this.config.idpOwox.extensionAuth;
      const microsoftVerifier = new MicrosoftEntraAccessTokenVerifier({
        ...extensionAuthConfig.microsoft,
        clockTolerance: extensionAuthConfig.clockTolerance,
      });
      const extensionAuthService = new ExtensionAuthService(microsoftVerifier, this.tokenFacade);
      this.extensionAuthController = new ExtensionAuthController(extensionAuthService, {
        allowedOrigins: extensionAuthConfig.allowedOrigins,
      });
    }
    this.pkceFlowOrchestrator = new PkceFlowOrchestrator(
      this.config.idpOwox,
      this.tokenFacade,
      this.userContextService,
      this.platformAuthFlowClient,
      this.betterAuthSessionService
    );
    this.appSignInService = new AppSignInService(
      this.store,
      this.betterAuthSessionService,
      this.identityClient,
      this.tokenFacade
    );
    this.betterAuthProxyHandler = new BetterAuthProxyHandler(
      this.auth,
      this.pkceFlowOrchestrator,
      this.completeAppSignIn.bind(this)
    );
    this.authErrorController = new AuthErrorController(this.config.gtmContainerId);
    this.serverEvents = new ServerEventsService(this.config.serverEvents);
    this.pageController = new PageController(
      this.config.uiProviders,
      this.config.gtmContainerId,
      this.serverEvents
    );
    this.onboardingController = new OnboardingController(
      this.onboardingService,
      this.tokenFacade,
      this.config.gtmContainerId
    );
    this.passwordFlowController = new PasswordFlowController(
      this.auth,
      this.betterAuthSessionService,
      this.magicLinkService,
      this.config.gtmContainerId,
      this.revokePlatformRefreshTokenFromRequest.bind(this),
      this.resumeAppSignInFromCookie.bind(this)
    );
    this.authFlowMiddleware = new AuthFlowMiddleware(
      this.pageController,
      this.pkceFlowOrchestrator
    );
  }

  async getProjectMembers(
    projectId: string,
    options?: GetProjectMembersOptions
  ): Promise<ProjectMember[]> {
    return this.projectMembersService.getMembers(projectId, options);
  }

  async inviteMember(
    projectId: string,
    email: string,
    role: Role,
    actorUserId: string
  ): Promise<ProjectMemberInvitation> {
    return this.projectMembersService.inviteMember(projectId, email, role, actorUserId);
  }

  async removeMember(projectId: string, userId: string, actorUserId: string): Promise<void> {
    return this.projectMembersService.removeMember(projectId, userId, actorUserId);
  }

  async changeMemberRole(
    projectId: string,
    userId: string,
    newRole: Role,
    actorUserId: string
  ): Promise<void> {
    return this.projectMembersService.changeMemberRole(projectId, userId, newRole, actorUserId);
  }

  async getUserProvisioningSettings(
    projectId: string,
    actorUserId: string
  ): Promise<UserProvisioningSettings> {
    return this.identityClient.getUserProvisioningSettings(projectId, actorUserId);
  }

  async updateUserProvisioningSettings(
    projectId: string,
    actorUserId: string,
    settings: UserProvisioningSettingsUpdate
  ): Promise<UserProvisioningSettings> {
    return this.identityClient.updateUserProvisioningSettings(projectId, actorUserId, settings);
  }

  async listMembershipRequests(
    projectId: string,
    actorUserId: string,
    _options?: { forceFresh?: boolean }
  ): Promise<ProjectMembershipRequest[]> {
    return this.membershipRequestsService.listMembershipRequests(projectId, actorUserId);
  }

  async approveMembershipRequest(
    projectId: string,
    requestId: string,
    role: Role,
    actorUserId: string
  ): Promise<ApproveMembershipRequestResult> {
    return this.membershipRequestsService.approveMembershipRequest(
      projectId,
      requestId,
      role,
      actorUserId
    );
  }

  async declineMembershipRequest(
    projectId: string,
    requestId: string,
    actorUserId: string
  ): Promise<void> {
    return this.membershipRequestsService.declineMembershipRequest(
      projectId,
      requestId,
      actorUserId
    );
  }

  async getUserProvisioningRequestAccessContext(
    userId: string,
    projectId: string
  ): Promise<UserProvisioningRequestAccessContext> {
    const requestAccessContext = await this.identityClient.getUserProvisioningRequestAccessContext(
      userId,
      projectId
    );
    return {
      decision: requestAccessContext.decision,
      user: {
        userId: requestAccessContext.user.userUid,
        email: requestAccessContext.user.email,
      },
      organization: requestAccessContext.organization,
      project: {
        projectId: requestAccessContext.project.projectName,
        projectTitle: requestAccessContext.project.projectTitle,
      },
      availableRoles: requestAccessContext.availableRoles,
      defaultRole: requestAccessContext.defaultRole,
      existingRequest: requestAccessContext.existingRequest ?? null,
    };
  }

  async requestProjectAccess(
    userId: string,
    projectId: string,
    role: Role
  ): Promise<RequestProjectAccessResult> {
    return this.accessRequestService.requestAccess(userId, projectId, role);
  }

  async createNewProject(userId: string, integration: string): Promise<CreateNewProjectResult> {
    const response = await this.identityClient.createNewProject(userId, integration);
    return {
      projectId: response.projectName,
      projectTitle: response.projectTitle,
    };
  }

  static async create(config: BetterAuthProviderConfig): Promise<OwoxBetterAuthIdp> {
    const store = createDatabaseStore(config.idpOwox.dbConfig);
    const adapter = await store.getAdapter();
    const mailProvider = createMailingProvider(config.email);
    const magicLinkEmailService = new MagicLinkEmailService(mailProvider);
    const { baseUrl } = config.idpOwox;
    const projectInvitationEmailService = new ProjectInvitationEmailService(mailProvider, baseUrl);
    const accessRequestEmailService = new AccessRequestEmailService(mailProvider, baseUrl);
    const emailValidationService = new EmailValidationService({
      forbiddenDomains: config.betterAuth.forbiddenEmailDomains,
    });
    const magicLinkService = new MagicLinkService(
      store,
      magicLinkEmailService,
      config.betterAuth.baseURL || config.idpOwox.baseUrl,
      emailValidationService
    );

    const auth = await createBetterAuthConfig(config.betterAuth, {
      adapter,
      magicLinkSender: magicLinkService.buildSender(),
      resetPasswordSender: magicLinkService.buildResetPasswordSender(),
    });

    magicLinkService.setAuth(auth);

    return new OwoxBetterAuthIdp(
      auth,
      store,
      config,
      magicLinkService,
      projectInvitationEmailService,
      accessRequestEmailService
    );
  }

  async initialize(): Promise<void> {
    const { runMigrations } = await getMigrations(this.auth.options);
    await this.store.initialize();
    await runMigrations();
    await this.store.ensureVerificationIdLength();
    if (this.config.betterAuth.socialProviders?.microsoft) {
      await this.store.ensureMicrosoftAccountUniqueness();
    }
  }

  registerRoutes(app: Express): void {
    app.use(AUTH_BASE_PATH, e.json());
    app.use(AUTH_BASE_PATH, e.urlencoded({ extended: true }));
    app.use(cookieParser());

    this.betterAuthProxyHandler.setupBetterAuthHandler(app);
    this.authErrorController.registerRoutes(app);
    this.onboardingController.registerRoutes(app);
    this.pageController.registerRoutes(app);
    app.post(`${AUTH_BASE_PATH}/project/switch`, (req, res) =>
      this.tokenFacade.switchProjectMiddleware(req, res)
    );
    app.post(`${AUTH_BASE_PATH}/social-intent/nonce`, (req, res) => {
      const host = req.get('host');
      if (!host || req.get('origin') !== `${req.protocol}://${host}`) {
        return res.sendStatus(403);
      }
      res.set('Cache-Control', 'no-store');
      return res.json({ nonce: issueSocialIntentNonce(req, res) });
    });
    app.post(`${AUTH_BASE_PATH}/sign-in/social-intent`, (req, res) =>
      this.handleSocialIntent(req, res, ProtocolRoute.SIGN_IN)
    );
    app.post(`${AUTH_BASE_PATH}/sign-up/social-intent`, (req, res) =>
      this.handleSocialIntent(req, res, ProtocolRoute.SIGN_UP)
    );
    this.passwordFlowController.registerRoutes(app);
    this.googleSheetsAuthController.registerRoutes(app);
    this.extensionAuthController?.registerRoutes(app);

    // Keep completing legacy Platform handoffs already started before the App rollout.
    // Remove this callback after the Platform handoff stops and its issued states expire.
    app.get(`${AUTH_BASE_PATH}/callback`, async (req, res) => {
      const code = typeof req.query.code === 'string' ? req.query.code : undefined;
      const state = typeof req.query.state === 'string' ? req.query.state : undefined;
      if (!code) {
        this.logger.warn('Redirect url should contain code param', { path: req.path });
        resetAuthFlowForRetry(req, res);
        clearVerifiedSocialIntent(req, res);
        return res.redirect(
          this.signInErrorRedirect('Your sign-in session expired. Please try again.')
        );
      }

      if (!state || isAppSignInState(state)) {
        this.logger.warn('Legacy callback requires a Platform sign-in state', { path: req.path });
        resetAuthFlowForRetry(req, res);
        clearVerifiedSocialIntent(req, res);
        return res.redirect(
          this.signInErrorRedirect('Your sign-in session expired. Please try again.')
        );
      }

      try {
        const response: TokenResponseWithContext = await this.tokenFacade.changeAuthCode(
          code,
          state
        );

        res.redirect(await this.finishAppSignIn(req, res, response));
      } catch (error: unknown) {
        if (error instanceof AuthenticationException) {
          this.logger.info('Token exchange callback rejected', {
            path: req.path,
            ...error.context,
          });
        } else if (error instanceof IdpFailedException) {
          this.logger.error(
            'Token exchange callback failed with unexpected code',
            { path: req.path, ...error.context },
            error
          );
        } else {
          this.logger.error(
            'Token exchange callback failed',
            { path: req.path },
            error instanceof Error ? error : undefined
          );
        }
        resetAuthFlowForRetry(req, res);
        clearVerifiedSocialIntent(req, res);
        return res.redirect(
          this.signInErrorRedirect('Your sign-in session expired. Please try again.')
        );
      }
    });
  }

  private async completeAppSignIn(
    req: e.Request,
    res: e.Response,
    sessionToken: string,
    provider: string,
    state: string
  ): Promise<URL> {
    try {
      if (!state || state !== extractStateFromCookie(req)) {
        throw new AuthenticationException('The App sign-in attempt has changed');
      }
      const tokens = await this.appSignInService.complete(state, sessionToken, provider);
      return new URL(await this.finishAppSignIn(req, res, tokens), this.config.idpOwox.baseUrl);
    } catch (error) {
      this.logger.warn('App sign-in could not complete', {
        path: req.path,
        provider,
        errorName: castError(error).name,
        status: error instanceof BaseException ? error.status : undefined,
      });
      resetAuthFlowForRetry(req, res);
      clearVerifiedSocialIntent(req, res);
      clearBetterAuthCookies(res, req);
      let message = 'Unable to complete sign-in. Please try again.';
      if (error instanceof NoSignInProjectException) {
        const explanation = error.viewOnly
          ? ' OWOX cannot create a project automatically in view-only mode.'
          : '';
        message = `This account has no OWOX project.${explanation} Sign in with a different account or ask a project admin for access.`;
      } else if (error instanceof UnverifiedEmailException) {
        message = 'Verify your email address, then try signing in again.';
      } else if (error instanceof ForbiddenException) {
        message =
          'This account cannot access the selected project. Ask your admin for access or sign in with a different account.';
      } else if (error instanceof AuthenticationException) {
        message = 'Your sign-in session expired or your project is unavailable. Please try again.';
      }
      return new URL(this.signInErrorRedirect(message), this.config.idpOwox.baseUrl);
    }
  }

  private async finishAppSignIn(
    req: e.Request,
    res: e.Response,
    response: TokenResponseWithContext
  ): Promise<string> {
    const payload = await this.tokenFacade.parseToken(response.accessToken);
    if (!payload) throw new AuthenticationException('The App session could not be verified');
    if (!payload.viewOnly) {
      await this.userAuthInfoPersistenceService.persistAuthInfo(response.accessToken);
    }

    this.tokenFacade.setTokenToCookie(
      res,
      req,
      response.refreshToken,
      response.refreshTokenExpiresIn
    );

    const callbackAuthFlowParams = response.authFlowParams ?? extractAuthFlowParams(req);
    this.serverEvents.login(req, payload.userId);
    if (response.signUp && !payload.viewOnly) {
      const { creationSource } = response.signUp;
      this.serverEvents.signUp(req, payload.userId, payload.projectId, creationSource);
      res.cookie(SIGN_UP_COOKIE, `${payload.userId}|${creationSource ?? ''}`, {
        ...buildCookieOptions(req, { maxAgeMs: SIGN_UP_COOKIE_TTL_MS }),
        httpOnly: false,
      });
    }
    const resolvedAuthFlowParams = this.resolveUserBoundProjectRedirect(
      callbackAuthFlowParams,
      payload.userId
    );
    const redirectTarget = this.resolveAppRedirect(resolvedAuthFlowParams, payload.projectId);
    this.logger.info('Completed IDP callback', {
      path: req.path,
      redirectTarget,
      redirectTo: resolvedAuthFlowParams.redirectTo,
      appRedirectTo: resolvedAuthFlowParams.appRedirectTo,
    });

    clearAuthFlowCookies(res, req);
    clearBetterAuthCookies(res, req);
    clearVerifiedSocialIntent(req, res);

    // Check if onboarding questionnaire should be shown
    if (!payload.viewOnly && (payload.roles?.length ?? 0) > 0) {
      try {
        await this.onboardingService.evaluateAndSetOnboardingStatus(
          payload.userId,
          payload.projectId
        );
        const shouldOnboard = await this.onboardingService.shouldShowQuestionnaire(
          payload.userId,
          payload.projectId
        );
        if (shouldOnboard) {
          const onboardingUrl = new URL('/auth/onboarding', this.config.idpOwox.baseUrl);
          onboardingUrl.searchParams.set('redirect', redirectTarget);
          if (payload.email?.includes('@')) {
            const domain = payload.email.split('@')[1]!;
            if (!isPersonalEmailDomain(domain)) {
              onboardingUrl.searchParams.set('domain', domain);
            }
          }
          return onboardingUrl.toString();
        }
      } catch (error: unknown) {
        this.logger.error(
          'Failed to check if onboarding questionnaire should be shown',
          { path: req.path, userId: payload.userId, projectId: payload.projectId },
          error instanceof Error ? error : undefined
        );
      }
    }

    return redirectTarget;
  }

  async signInMiddleware(
    req: e.Request,
    res: e.Response,
    next: NextFunction
  ): Promise<void | e.Response> {
    const stateManager = getStateManager(req);
    const queryState = typeof req.query?.state === 'string' ? req.query.state : '';
    if (req.query?.prompt === 'login') return this.handleNoState(req, res);
    if (!queryState || isAppSignInState(queryState)) {
      if (queryState && queryState === stateManager.extractFromCookie()) {
        return this.pageController.signInPage(req, res);
      }
      return this.handleNoState(req, res);
    }

    // Preserve requests already started by Platform during the cutover.
    if (stateManager.hasMismatch()) {
      clearAuthFlowCookies(res, req);
      clearVerifiedSocialIntent(req, res);
      return this.redirectToPlatform(req, res, this.config.idpOwox.idpConfig.platformSignInUrl);
    }
    stateManager.persist(res, queryState);
    return this.authFlowMiddleware.signInMiddleware(req, res, next);
  }

  private async startAppSignIn(req: e.Request, res: e.Response): Promise<string> {
    const explicitlyReauthenticate = req.query?.prompt === 'login';
    const params: AuthFlowParams = explicitlyReauthenticate
      ? {
          ...extractAuthFlowParams(req, { includeCookie: false }),
          forceReauthentication: true,
        }
      : await this.resolveAppSignInParams(req);
    const state = await this.appSignInService.start(params);
    if (explicitlyReauthenticate) clearAuthFlowCookies(res, req);
    getStateManager(req).persist(res, state);
    persistAuthFlowParams(req, res, params);
    return state;
  }

  private async resumeAppSignInFromCookie(
    req: e.Request,
    res: e.Response
  ): Promise<string | undefined> {
    const params = readAuthFlowParamsCookie(req);
    if (!params || (!params.redirectTo && !params.appRedirectTo && !params.projectId)) {
      return undefined;
    }

    const state = await this.appSignInService.start(params);
    getStateManager(req).persist(res, state);
    return state;
  }

  private async resolveAppSignInParams(req: e.Request): Promise<AuthFlowParams> {
    const params = extractAuthFlowParams(req);
    if (
      params.forceReauthentication ||
      !params.projectId ||
      params.appRedirectTo ||
      params.redirectTo
    ) {
      return params;
    }
    const refreshToken = extractRefreshToken(req);
    if (!refreshToken) return params;

    const session = await this.tokenFacade.parseToken(refreshToken);
    if (!session) return { ...params, projectId: undefined, projectRedirectUserId: undefined };
    return {
      ...params,
      appRedirectTo: projectHomePath(params.projectId),
      projectRedirectUserId: session.userId,
      generatedProjectRedirect: true,
    };
  }

  private async handleNoState(req: e.Request, res: e.Response): Promise<void | e.Response> {
    const refreshToken = extractRefreshToken(req);
    if (
      refreshToken &&
      req.query?.prompt !== 'login' &&
      !extractAuthFlowParams(req).forceReauthentication &&
      !req.query?.error &&
      !readVerifiedSocialIntent(req)
    ) {
      const handled = await this.handleExistingRefreshToken(req, res, refreshToken);
      if (handled) return;
    }

    await this.startAppSignIn(req, res);
    return this.pageController.signInPage(req, res, true);
  }

  private async handleSocialIntent(
    req: e.Request,
    res: e.Response,
    route: ProtocolRoute.SIGN_IN | ProtocolRoute.SIGN_UP
  ): Promise<void | e.Response> {
    const provider = req.body?.provider;
    if (
      (provider !== 'google' && provider !== 'microsoft') ||
      !this.pageController.isSocialProviderEnabled(provider) ||
      !consumeSocialIntentNonce(req, res, req.body?.nonce)
    ) {
      return res.status(403).send('Sign-in page expired. Please reload and try again.');
    }

    persistVerifiedSocialIntent(req, res, provider);
    const state = extractStateFromCookie(req);
    if (
      state &&
      !isAppSignInState(state) &&
      req.query?.prompt !== 'login' &&
      !extractAuthFlowParams(req).forceReauthentication
    ) {
      clearAuthFlowStateCookie(res, req);
      const { platformSignInUrl, platformSignUpUrl } = this.config.idpOwox.idpConfig;
      return this.redirectToPlatform(
        req,
        res,
        route === ProtocolRoute.SIGN_IN ? platformSignInUrl : platformSignUpUrl
      );
    }

    const appState = await this.startAppSignIn(req, res);
    return res.redirect(`${AUTH_BASE_PATH}${route}?state=${encodeURIComponent(appState)}`);
  }

  /**
   * Attempts to use an existing refresh token for silent re-authentication.
   * Returns true if the user was redirected, false if the token was invalid.
   */
  private async handleExistingRefreshToken(
    req: e.Request,
    res: e.Response,
    refreshToken: string
  ): Promise<boolean> {
    try {
      const isProjectNavigation = typeof req.query?.projectId === 'string';
      const requestParams = extractAuthFlowParams(req, { includeCookie: !isProjectNavigation });
      const switchTo = isProjectNavigation ? requestParams.projectId : undefined;
      const session =
        switchTo || requestParams.projectRedirectUserId
          ? await this.tokenFacade.parseToken(refreshToken)
          : undefined;
      if (switchTo && !session) return false;

      const params = this.resolveUserBoundProjectRedirect(requestParams, session?.userId);
      const auth =
        session && switchTo && switchTo !== session.projectId
          ? await this.tokenFacade.switchProject(refreshToken, switchTo, session.userId)
          : await this.tokenFacade.refreshToken(refreshToken);
      if (auth.refreshToken && auth.refreshTokenExpiresIn !== undefined) {
        this.tokenFacade.setTokenToCookie(res, req, auth.refreshToken, auth.refreshTokenExpiresIn);
      }
      // The App root restores the originating tab's saved deep link using the new session.
      const redirectTarget = this.resolveAppRedirect(params);
      this.logger.info('Completed silent sign-in refresh', {
        path: req.path,
        redirectTarget,
      });
      res.redirect(redirectTarget);
      return true;
    } catch (error: unknown) {
      if (error instanceof AuthenticationException) {
        this.logger.warn('Refresh token rejected during sign-in', {
          path: req.path,
        });
      } else if (error instanceof IdpFailedException) {
        this.logger.warn('Sign-in refresh failed due to upstream IdP error', {
          path: req.path,
          status: error.status,
        });
      } else {
        this.logger.error(
          'Sign-in refresh failed unexpectedly',
          { path: req.path },
          error instanceof Error ? error : undefined
        );
      }
      return false;
    }
  }

  /**
   * A bare `/auth/sign-in` redirect after a failure mid-flow renders
   * identically to a fresh, never-touched page - the user has no way to
   * tell a real failure apart from their click having done nothing at all.
   */
  private signInErrorRedirect(reason: string): string {
    const params = new URLSearchParams({ error: reason });
    return `${AUTH_BASE_PATH}${ProtocolRoute.SIGN_IN}?${params.toString()}`;
  }

  private resolveAppRedirect(params: AuthFlowParams, projectId?: string): string {
    const allowedRedirectOrigins = this.config.idpOwox.idpConfig.allowedRedirectOrigins;
    return (
      sanitizeAppRedirect(params.redirectTo, allowedRedirectOrigins) ??
      sanitizeAppRedirect(params.appRedirectTo, allowedRedirectOrigins) ??
      (projectId && params.projectId === projectId ? projectHomePath(projectId) : '/')
    );
  }

  private resolveUserBoundProjectRedirect(
    params: AuthFlowParams,
    authenticatedUserId?: string
  ): AuthFlowParams {
    if (!params.projectRedirectUserId) {
      return params;
    }
    if (authenticatedUserId && params.projectRedirectUserId === authenticatedUserId) {
      return params;
    }

    this.logger.info('Discarding user-bound project redirect', {
      reason: authenticatedUserId ? 'different-user' : 'unknown-user',
    });
    return {
      ...params,
      appRedirectTo: undefined,
      projectId: undefined,
      projectRedirectUserId: undefined,
      generatedProjectRedirect: undefined,
    };
  }

  async signUpMiddleware(
    req: e.Request,
    res: e.Response,
    _next: NextFunction
  ): Promise<void | e.Response> {
    const stateManager = getStateManager(req);
    const queryState = typeof req.query?.state === 'string' ? req.query.state : '';
    if (req.query?.prompt === 'login') {
      await this.startAppSignIn(req, res);
      return this.pageController.signUpPage(req, res, true);
    }
    if (queryState && !isAppSignInState(queryState) && stateManager.hasMismatch()) {
      this.logger.warn('State mismatch detected during sign-up', { path: req.path });
      clearAuthFlowCookies(res, req);
      clearVerifiedSocialIntent(req, res);
      return this.redirectToPlatform(req, res, this.config.idpOwox.idpConfig.platformSignUpUrl);
    }
    if (!queryState || isAppSignInState(queryState)) {
      if (!queryState || queryState !== stateManager.extractFromCookie()) {
        await this.startAppSignIn(req, res);
        return this.pageController.signUpPage(req, res, true);
      }
      return this.pageController.signUpPage(req, res);
    }
    stateManager.persist(res, queryState);
    return this.authFlowMiddleware.signUpMiddleware(req, res, _next);
  }

  async signOutMiddleware(
    req: e.Request,
    res: e.Response,
    _next: NextFunction
  ): Promise<void | e.Response> {
    const refreshToken = extractRefreshToken(req);
    if (refreshToken) {
      await this.revokeToken(refreshToken);
    }
    clearCookie(res, CORE_REFRESH_TOKEN_COOKIE, req);
    clearBetterAuthCookies(res, req);
    // A later sign-in must not reuse the previous state or social choice.
    clearAuthFlowCookies(res, req);
    clearVerifiedSocialIntent(req, res);
    const redirectUrl =
      this.config.idpOwox.idpConfig.signOutRedirectUrl ??
      `${AUTH_BASE_PATH}${ProtocolRoute.SIGN_IN}`;
    res.redirect(redirectUrl);
  }

  async userApiMiddleware(
    req: e.Request,
    res: e.Response,
    _next: NextFunction
  ): Promise<e.Response<Payload>> {
    const accessToken = req.headers['x-owox-authorization'] as string | undefined;
    if (!accessToken) {
      return res.status(401).json({ message: 'Unauthorized', reason: 'uam1' });
    }

    const payload: Payload | null = await this.parseToken(accessToken);

    if (!payload) {
      return res.status(401).json({ message: 'Unauthorized', reason: 'uam2' });
    }

    const onboarding = await this.onboardingService.getAnswersForPayload(
      payload.userId,
      payload.projectId
    );
    const mcpServerUrl = this.resolveMcpServerUrl(payload.projectId);

    return res.json({ ...payload, onboarding, ...(mcpServerUrl ? { mcpServerUrl } : {}) });
  }

  async projectsApiMiddleware(
    req: e.Request,
    res: e.Response,
    _next: NextFunction
  ): Promise<e.Response<Projects>> {
    const accessToken = req.headers['x-owox-authorization'] as string | undefined;
    if (!accessToken) {
      return res.status(401).json({ message: 'Unauthorized', reason: 'pam1' });
    }

    return res.json(await this.getProjects(accessToken));
  }

  async getProjects(accessToken: string): Promise<Projects> {
    const normalized = accessToken.trim();
    return this.identityClient.getProjects(
      /^Bearer\s+/i.test(normalized) ? normalized : `Bearer ${normalized}`
    );
  }

  async getProjectForUser(userId: string, projectId: string): Promise<Project> {
    return this.identityClient.getProjectForUser(userId, projectId);
  }

  async introspectToken(token: string): Promise<Payload | null> {
    return this.tokenFacade.introspectToken(token);
  }

  async parseToken(token: string): Promise<Payload | null> {
    return this.tokenFacade.parseToken(token);
  }

  async verifyToken(token: string): Promise<Payload | null> {
    return this.tokenFacade.verifyToken(token);
  }

  private resolveMcpServerUrl(projectId: string): string | undefined {
    if (!MCP_PROJECT_ID_PATTERN.test(projectId)) {
      return undefined;
    }

    const publicBaseUrl = this.config.mcp?.publicBaseUrl;
    if (!publicBaseUrl) {
      return undefined;
    }

    try {
      const parsed = new URL(publicBaseUrl);
      return `${parsed.protocol}//${projectId}.${parsed.host}/mcp`;
    } catch {
      return undefined;
    }
  }

  async refreshToken(refreshToken: string): Promise<AuthResult> {
    return this.tokenFacade.refreshToken(refreshToken);
  }

  async issueAccessTokenForProjectMemberApiKey(
    apiKeyId: string,
    userId: string,
    projectId: string,
    role: Role | null,
    readOnly: boolean
  ): Promise<AuthResult> {
    const response = await this.identityClient.issueAccessTokenForProjectMemberApiKey({
      apiKeyId,
      userId,
      projectId,
      role,
      readOnly,
    });

    return {
      accessToken: response.accessToken,
      refreshToken: response.refreshToken,
      accessTokenExpiresIn: response.accessTokenExpiresIn,
      refreshTokenExpiresIn: response.refreshTokenExpiresIn,
    };
  }

  async issueAccessTokenForPluginRuntime(
    pluginId: string,
    installationId: string,
    userId: string,
    projectId: string
  ): Promise<AuthResult> {
    const response = await this.identityClient.issueAccessTokenForPluginRuntime({
      pluginId,
      installationId,
      userId,
      projectId,
    });

    return {
      accessToken: response.accessToken,
      accessTokenExpiresIn: response.accessTokenExpiresIn,
    };
  }

  createMcpOAuthAuthorizationCode(
    request: OAuthAuthorizationRequest,
    projectMember: McpOAuthProjectMemberContext
  ): Promise<OAuthAuthorizationCode> {
    return this.identityClient.createMcpOAuthAuthorizationCode({
      request,
      projectMember,
    });
  }

  exchangeMcpOAuthToken(request: OAuthTokenExchangeRequest): Promise<OAuthTokenExchangeResult> {
    return this.identityClient.exchangeMcpOAuthToken(request);
  }

  verifyMcpAccessToken(
    token: string,
    resource: string,
    requiredScopes: McpScope[]
  ): Promise<McpTokenPayload | null> {
    return this.identityClient.verifyMcpAccessToken({
      token,
      resource,
      requiredScopes,
    });
  }

  async getMcpOAuthJwks(): Promise<OAuthJwksResult> {
    return OAuthJwksResultSchema.parse(await this.identityClient.getJwks());
  }

  async revokeToken(token: string): Promise<void> {
    await this.tokenFacade.revokeToken(token);
  }

  /**
   * Best-effort revocation of the OWOX platform refresh token carried by the
   * current request (the `refreshToken` cookie), then clears that cookie.
   *
   * Used after a password reset so the platform session tied to THIS request
   * is invalidated at the OWOX Identity level — not only the Better Auth UI
   * session. Revocation failures are non-fatal (logged, not thrown) so they
   * never block completing the password flow.
   *
   * Scope note: this revokes the platform token carried by the request. Broader
   * multi-device platform-session revocation is handled by the OWOX Identity
   * service and tracked separately.
   */
  private async revokePlatformRefreshTokenFromRequest(
    req: e.Request,
    res: e.Response
  ): Promise<void> {
    const refreshToken = extractRefreshToken(req);
    if (refreshToken) {
      try {
        await this.revokeToken(refreshToken);
      } catch (error) {
        this.logger.warn(
          'Failed to revoke OWOX refresh token during password flow',
          { path: req.path },
          error instanceof Error ? error : undefined
        );
      }
    }
    clearCookie(res, CORE_REFRESH_TOKEN_COOKIE, req);
  }

  async accessTokenMiddleware(
    req: e.Request,
    res: e.Response,
    _next: NextFunction
  ): Promise<void | e.Response> {
    return this.tokenFacade.accessTokenMiddleware(req, res, _next);
  }

  async shutdown(): Promise<void> {
    try {
      await this.store.shutdown();
    } catch (error) {
      this.logger.error(
        'Failed to shutdown BetterAuth store',
        undefined,
        error instanceof Error ? error : undefined
      );
    }
  }

  async isHealthy(): Promise<boolean> {
    return this.store.isHealthy();
  }

  private async redirectToPlatform(
    req: e.Request,
    res: e.Response,
    authUrl: string
  ): Promise<void | e.Response> {
    const params = extractAuthFlowParams(req);
    const generatedProjectId = params.projectId && !params.appRedirectTo ? params.projectId : null;
    let projectRedirectUserId = params.projectRedirectUserId;
    let preserveGeneratedProjectRedirect = true;
    const refreshToken = generatedProjectId ? extractRefreshToken(req) : undefined;
    if (refreshToken) {
      const payload = await this.tokenFacade.parseToken(refreshToken);
      if (payload) {
        projectRedirectUserId = payload.userId;
      } else {
        preserveGeneratedProjectRedirect = false;
        projectRedirectUserId = undefined;
        this.logger.warn(
          'Discarding unbound project redirect because the current user is unknown',
          { path: req.path }
        );
      }
    }
    const enhancedParams: AuthFlowParams = {
      ...params,
      projectId:
        generatedProjectId && !preserveGeneratedProjectRedirect ? undefined : params.projectId,
      appRedirectTo:
        generatedProjectId && preserveGeneratedProjectRedirect
          ? projectHomePath(generatedProjectId)
          : params.appRedirectTo,
      generatedProjectRedirect:
        generatedProjectId && preserveGeneratedProjectRedirect
          ? true
          : params.generatedProjectRedirect,
      projectRedirectUserId,
    };
    persistAuthFlowParams(req, res, enhancedParams);
    const platformUrl = buildPlatformEntryUrl({
      authUrl,
      params: enhancedParams,
      defaultSource: SOURCE.APP,
      allowedRedirectOrigins: this.config.idpOwox.idpConfig.allowedRedirectOrigins,
    });
    this.logger.info('Redirecting sign-in request to platform', {
      path: req.path,
      authUrl,
      redirectTo: enhancedParams.redirectTo,
      appRedirectTo: enhancedParams.appRedirectTo,
      projectId: enhancedParams.projectId,
      platformUrl: platformUrl.toString(),
    });
    return res.redirect(platformUrl.toString());
  }
}
