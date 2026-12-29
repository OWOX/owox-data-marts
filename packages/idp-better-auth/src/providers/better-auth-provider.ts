import {
  AuthResult,
  AddUserCommandResponse,
  IdpProviderAddUserCommand,
  IdpProviderListUsersCommand,
  IdpProviderRemoveUserCommand,
  IdpProvider,
  Payload,
  Project,
  Projects,
  ProjectMember,
  ProjectMemberInvitation,
  ProjectMembershipRequest,
  ApproveMembershipRequestResult,
  GetProjectMembersOptions,
  AuthenticationError,
  AuthorizationError,
  IdpOperationNotSupportedError,
  McpOAuthProjectMemberContext,
  McpScope,
  McpTokenPayload,
  OAuthAuthorizationCode,
  OAuthAuthorizationRequest,
  OAuthJwksResult,
  OAuthTokenExchangeRequest,
  OAuthTokenExchangeResult,
  Role,
  UserProvisioningSettings,
  UserProvisioningSettingsUpdate,
  UserProvisioningRequestAccessContext,
  RequestProjectAccessResult,
  CreateNewProjectResult,
} from '@owox/idp-protocol';
import { Express, type Request, Response, NextFunction } from 'express';
import express from 'express';
import { BetterAuthConfig } from '../types/index.js';
import { createBetterAuthConfig } from '../auth/auth-config.js';
import { MagicLinkService } from '../services/magic-link-service.js';
import { CryptoService } from '../services/crypto-service.js';
import { AuthenticationService } from '../services/authentication-service.js';
import { TokenService } from '../services/token-service.js';
import { UserManagementService } from '../services/user-management-service.js';
import { RequestHandlerService } from '../services/request-handler-service.js';
import { MiddlewareService } from '../services/middleware-service.js';
import { PageService } from '../services/page-service.js';
import { McpOAuthService } from '../services/mcp-oauth-service.js';
import type { DatabaseStore } from '../store/DatabaseStore.js';
import { createDatabaseStore } from '../store/DatabaseStoreFactory.js';
import { logger } from '../logger.js';
import { getMigrations } from 'better-auth/db/migration';

export class BetterAuthProvider
  implements
    IdpProvider,
    IdpProviderAddUserCommand,
    IdpProviderListUsersCommand,
    IdpProviderRemoveUserCommand
{
  // Services
  private readonly authenticationService: AuthenticationService;
  private readonly tokenService: TokenService;
  private readonly userManagementService: UserManagementService;
  private readonly requestHandlerService: RequestHandlerService;
  private readonly middlewareService: MiddlewareService;
  private readonly pageService: PageService;
  private readonly mcpOAuthService: McpOAuthService;

  private constructor(
    private readonly auth: Awaited<ReturnType<typeof createBetterAuthConfig>>,
    private readonly store: DatabaseStore,
    private readonly config: BetterAuthConfig
  ) {
    // Initialize core services
    const cryptoService = new CryptoService(this.auth);
    const magicLinkService = new MagicLinkService(this.auth);

    // Initialize UserManagementService first
    this.userManagementService = new UserManagementService(this.auth, magicLinkService, this.store);

    // Initialize all other business logic services
    this.authenticationService = new AuthenticationService(this.auth, cryptoService);
    this.tokenService = new TokenService(this.auth, cryptoService, this.userManagementService);
    this.requestHandlerService = new RequestHandlerService(this.auth);
    this.pageService = new PageService(
      this.authenticationService,
      this.userManagementService,
      config
    );
    this.middlewareService = new MiddlewareService(
      this.authenticationService,
      this.pageService,
      this.userManagementService,
      config.mcpServerUrl
    );
    this.mcpOAuthService = new McpOAuthService(
      this.auth,
      cryptoService,
      this.store,
      this.userManagementService
    );

    // Set circular dependency
    this.authenticationService.setUserManagementService(this.userManagementService);
  }

  static async create(config: BetterAuthConfig): Promise<BetterAuthProvider> {
    const store = createDatabaseStore(config.database);
    const adapter = await store.getAdapter();
    const auth = await createBetterAuthConfig(config, { adapter });
    return new BetterAuthProvider(auth, store, config);
  }

  registerRoutes(app: Express): void {
    // Setup middleware
    app.use('/auth', express.json()); // Add JSON parsing middleware
    app.use('/auth', express.urlencoded({ extended: true }));

    // Setup Better Auth handler
    this.requestHandlerService.setupBetterAuthHandler(app);
    this.pageService.registerRoutes(app);

    app.post(
      '/auth/api/sign-in',
      this.authenticationService.signInMiddleware.bind(this.authenticationService)
    );
  }

  async signInMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> {
    return this.middlewareService.signInMiddleware(req, res, next);
  }

  async signUpMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> {
    // Trade-off: Currently redirects to sign-in flow as Better Auth doesn't have
    // a separate sign-up implementation yet. The product uses magic link authentication
    // where sign-up and sign-in are handled through the same flow.
    return this.middlewareService.signInMiddleware(req, res, next);
  }

  async signOutMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> {
    return this.middlewareService.signOutMiddleware(req, res, next);
  }

  async accessTokenMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> {
    return this.middlewareService.accessTokenMiddleware(req, res, next);
  }

  async userApiMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<Response<Payload>> {
    return this.middlewareService.userApiMiddleware(req, res, next);
  }

  async projectsApiMiddleware(
    _req: Request,
    res: Response,
    _next: NextFunction
  ): Promise<Response<Projects>> {
    return res.json(await this.getProjects(''));
  }

  async getProjects(_accessToken: string): Promise<Projects> {
    return [];
  }

  async getProjectForUser(userId: string, projectId: string): Promise<Project> {
    const role = this.toRoleOrViewer(await this.userManagementService.getUserRole(userId));

    return {
      id: projectId,
      title: this.getProjectTitle(projectId),
      status: 'active',
      roles: [role],
    };
  }

  async initialize(): Promise<void> {
    const { runMigrations } = await getMigrations(this.auth.options);
    await runMigrations();
    await this.store.ensureVerificationIdLength();
    await this.store.revokeUnverifiedUserSessions();

    if (this.config.primaryAdminEmail) {
      await this.initializePrimaryAdmin(this.config.primaryAdminEmail.toLowerCase());
    }
  }

  private async initializePrimaryAdmin(email: string): Promise<void> {
    try {
      const existingUser = await this.store.getUserByEmail(email);

      if (!existingUser) {
        logger.warn(`Primary admin not found. Creating admin user with email: ${email}`);
        const result = await this.userManagementService.addUserViaMagicLink(email);
        logger.warn(`Primary admin created. Magic link: ${result.magicLink}`, { email });
        return;
      }

      // Always ensure the primary admin is in the default organization
      await this.userManagementService.ensureUserInDefaultOrganization(existingUser.id, 'admin');

      const hasPassword = await this.store.userHasPassword(existingUser.id);
      const role = await this.userManagementService.getUserRole(existingUser.id);

      if (!hasPassword || !role) {
        logger.warn(
          `Primary admin exists but has no password or did not open a magic link. Generating new magic link with email: ${email}`
        );
        const result = await this.userManagementService.addUserViaMagicLink(email);
        logger.warn(
          `New magic link generated for admin with email: ${email} and magic link: ${result.magicLink}`
        );
        return;
      }
    } catch (error) {
      logger.error('Failed to initialize primary admin', { email }, error as Error);
      throw error;
    }
  }

  async introspectToken(token: string): Promise<Payload | null> {
    return this.refreshIntrospectedPayload(await this.tokenService.introspectToken(token));
  }

  async parseToken(token: string): Promise<Payload | null> {
    return this.tokenService.parseToken(token);
  }

  async verifyToken(token: string): Promise<Payload | null> {
    return this.tokenService.introspectToken(token);
  }

  async refreshToken(refreshToken: string): Promise<AuthResult> {
    return this.tokenService.refreshToken(refreshToken);
  }

  async issueAccessTokenForProjectMemberApiKey(
    apiKeyId: string,
    userId: string,
    projectId: string,
    _role: Role | null,
    _readOnly: boolean
  ): Promise<AuthResult> {
    const user = await this.store.getUserById(userId);
    if (!user) {
      throw new AuthenticationError('Project member API key user not found');
    }

    const currentRole = this.toRoleOrNull(await this.userManagementService.getUserRole(userId));
    if (!currentRole) {
      throw new AuthorizationError('Project member API key user is not an active project member');
    }

    return this.tokenService.issueProjectMemberApiKeyAccessToken({
      userId,
      projectId,
      email: user.email,
      fullName: user.name || user.email,
      roles: [currentRole],
      projectTitle: this.getProjectTitle(projectId),
      authFlow: 'api_key',
      apiKeyId,
    });
  }

  async issueAccessTokenForPluginRuntime(
    pluginId: string,
    installationId: string,
    userId: string,
    projectId: string
  ): Promise<AuthResult> {
    const user = await this.store.getUserById(userId);
    if (!user) {
      throw new AuthenticationError('Plugin runtime user not found');
    }

    const currentRole = this.toRoleOrNull(await this.userManagementService.getUserRole(userId));
    if (!currentRole) {
      throw new AuthorizationError('Plugin runtime user is not an active project member');
    }

    return this.tokenService.issuePluginRuntimeAccessToken({
      userId,
      projectId,
      email: user.email,
      fullName: user.name || user.email,
      roles: [currentRole],
      projectTitle: this.getProjectTitle(projectId),
      authFlow: 'plugin',
      pluginId,
      installationId,
    });
  }

  async createMcpOAuthAuthorizationCode(
    request: OAuthAuthorizationRequest,
    projectMember: McpOAuthProjectMemberContext,
    accessToken: string
  ): Promise<OAuthAuthorizationCode> {
    return this.mcpOAuthService.createAuthorizationCode(request, projectMember, accessToken);
  }

  async exchangeMcpOAuthToken(
    request: OAuthTokenExchangeRequest
  ): Promise<OAuthTokenExchangeResult> {
    return this.mcpOAuthService.exchangeToken(request);
  }

  async verifyMcpAccessToken(
    token: string,
    resource: string,
    requiredScopes: McpScope[]
  ): Promise<McpTokenPayload | null> {
    return this.mcpOAuthService.verifyAccessToken(token, resource, requiredScopes);
  }

  async getMcpOAuthJwks(): Promise<OAuthJwksResult> {
    return { keys: [] };
  }

  async revokeToken(token: string): Promise<void> {
    return this.tokenService.revokeToken(token);
  }

  async shutdown(): Promise<void> {
    try {
      await this.store.shutdown();
    } catch (error) {
      logger.error('Failed to shutdown BetterAuthProvider store', {}, error as Error);
    }
  }

  async isHealthy(): Promise<boolean> {
    return await this.store.isHealthy();
  }

  async addUser(username: string, _password?: string): Promise<AddUserCommandResponse> {
    return this.userManagementService.addUserViaMagicLink(username);
  }

  async listUsers(): Promise<Payload[]> {
    return this.userManagementService.listUsers();
  }

  async removeUser(userId: string): Promise<void> {
    return this.userManagementService.removeUser(userId);
  }

  async getProjectMembers(
    _projectId: string,
    _options?: GetProjectMembersOptions
  ): Promise<ProjectMember[]> {
    const users = await this.userManagementService.listUsers();

    return users.map(user => ({
      userId: user.userId,
      email: user.email || '',
      fullName: user.fullName,
      avatar: user.avatar,
      projectRole: user.roles?.[0] ?? 'viewer',
      userStatus: 'active',
      hasNotificationsEnabled: true, // No preference table yet
      isOutbound: false,
    }));
  }

  async inviteMember(
    projectId: string,
    email: string,
    role: Role,
    _actorUserId: string
  ): Promise<ProjectMemberInvitation> {
    const { userId, magicLink } = await this.userManagementService.inviteAndCreateStub(email, role);
    return {
      projectId,
      email,
      role,
      kind: 'magic-link',
      magicLink,
      userId,
    };
  }

  async removeMember(_projectId: string, userId: string, _actorUserId: string): Promise<void> {
    await this.userManagementService.removeUser(userId);
  }

  async changeMemberRole(
    _projectId: string,
    userId: string,
    newRole: Role,
    _actorUserId: string
  ): Promise<void> {
    await this.userManagementService.ensureUserInDefaultOrganization(userId, newRole);
  }

  async getUserProvisioningSettings(
    _projectId: string,
    _actorUserId: string
  ): Promise<UserProvisioningSettings> {
    return {
      isApplicable: false,
      organization: null,
      settings: null,
    };
  }

  async updateUserProvisioningSettings(
    _projectId: string,
    _actorUserId: string,
    _settings: UserProvisioningSettingsUpdate
  ): Promise<UserProvisioningSettings> {
    throw new IdpOperationNotSupportedError('updateUserProvisioningSettings');
  }

  async listMembershipRequests(
    _projectId: string,
    _actorUserId: string,
    _options?: { forceFresh?: boolean }
  ): Promise<ProjectMembershipRequest[]> {
    return [];
  }

  async approveMembershipRequest(
    _projectId: string,
    _requestId: string,
    _role: Role,
    _actorUserId: string
  ): Promise<ApproveMembershipRequestResult> {
    throw new IdpOperationNotSupportedError('approveMembershipRequest');
  }

  async declineMembershipRequest(
    _projectId: string,
    _requestId: string,
    _actorUserId: string
  ): Promise<void> {
    throw new IdpOperationNotSupportedError('declineMembershipRequest');
  }

  async getUserProvisioningRequestAccessContext(
    _userId: string,
    _projectId: string
  ): Promise<UserProvisioningRequestAccessContext> {
    throw new IdpOperationNotSupportedError('getUserProvisioningRequestAccessContext');
  }

  async requestProjectAccess(
    _userId: string,
    _projectId: string,
    _role: Role
  ): Promise<RequestProjectAccessResult> {
    throw new IdpOperationNotSupportedError('requestProjectAccess');
  }

  async createNewProject(_userId: string, _integration: string): Promise<CreateNewProjectResult> {
    throw new IdpOperationNotSupportedError('createNewProject');
  }

  private toRoleOrViewer(role: string | null): Role {
    return role === 'admin' || role === 'editor' || role === 'viewer' ? role : 'viewer';
  }

  private toRoleOrNull(role: string | null): Role | null {
    return role === 'admin' || role === 'editor' || role === 'viewer' ? role : null;
  }

  private async refreshIntrospectedPayload(payload: Payload | null): Promise<Payload | null> {
    if (!payload) {
      return null;
    }

    const user = await this.store.getUserById(payload.userId);
    if (!user) {
      return null;
    }

    const currentRole = this.toRoleOrNull(await this.userManagementService.getUserRole(user.id));
    if ((payload.authFlow === 'api_key' || payload.authFlow === 'plugin') && !currentRole) {
      return null;
    }

    return {
      ...payload,
      email: user.email,
      fullName: user.name || user.email,
      // A token without a role can belong to a session from before the person opened the link.
      roles: payload.roles?.length && currentRole ? [currentRole] : undefined,
      projectTitle: this.getProjectTitle(payload.projectId),
    };
  }

  private getProjectTitle(projectId: string): string {
    return projectId === '0' ? 'OWOX Data Marts' : projectId;
  }
}
