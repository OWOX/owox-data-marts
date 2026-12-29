import { IdpProvider } from '../types/provider.js';
import {
  AuthResult,
  Payload,
  Project,
  Projects,
  ProjectMember,
  ProjectMemberInvitation,
  ProjectMembershipRequest,
  ApproveMembershipRequestResult,
  Role,
  UserProvisioningSettings,
  UserProvisioningSettingsUpdate,
  UserProvisioningRequestAccessContext,
  RequestProjectAccessResult,
  CreateNewProjectResult,
} from '../types/models.js';
import {
  McpOAuthProjectMemberContext,
  McpScope,
  McpTokenPayload,
  OAuthAuthorizationCode,
  OAuthAuthorizationRequest,
  OAuthJwksResult,
  OAuthTokenExchangeRequest,
  OAuthTokenExchangeResult,
} from '../types/oauth.js';
import { IdpOperationNotSupportedError } from '../types/errors.js';
import { Express, Request, Response, NextFunction } from 'express';

/**
 * NULL IDP Provider - single user, single project
 * Used for deployments without user management and development
 */
export class NullIdpProvider implements IdpProvider {
  private defaultPayload: Payload;
  private defaultAccessToken: string;
  private defaultRefreshToken: string;
  private readonly issuedAccessTokens = new Map<string, Payload>();

  constructor() {
    this.defaultPayload = {
      userId: '0',
      email: 'admin@localhost',
      roles: ['admin'],
      fullName: 'Admin',
      projectId: '0',
    };
    this.defaultAccessToken = 'accessToken';
    this.defaultRefreshToken = 'refreshToken';
  }

  async refreshToken(_refreshToken: string): Promise<AuthResult> {
    return {
      accessToken: this.defaultAccessToken,
    };
  }

  async issueAccessTokenForProjectMemberApiKey(
    apiKeyId: string,
    userId: string,
    projectId: string,
    _role: Role | null,
    _readOnly: boolean
  ): Promise<AuthResult> {
    const accessToken = `apiKeyAccessToken:${apiKeyId}`;
    this.issuedAccessTokens.set(accessToken, {
      ...this.defaultPayload,
      userId,
      projectId,
      roles: this.defaultPayload.roles,
      authFlow: 'api_key',
      apiKeyId,
    });

    return { accessToken };
  }

  async issueAccessTokenForPluginRuntime(
    pluginId: string,
    installationId: string,
    userId: string,
    projectId: string
  ): Promise<AuthResult> {
    const accessToken = `pluginRuntimeAccessToken:${installationId}`;
    this.issuedAccessTokens.set(accessToken, {
      ...this.defaultPayload,
      userId,
      projectId,
      roles: this.defaultPayload.roles,
      authFlow: 'plugin',
      pluginId,
      installationId,
    });

    return { accessToken, accessTokenExpiresIn: 15 * 60 };
  }

  async createMcpOAuthAuthorizationCode(
    _request: OAuthAuthorizationRequest,
    _projectMember: McpOAuthProjectMemberContext
  ): Promise<OAuthAuthorizationCode> {
    throw new IdpOperationNotSupportedError('createMcpOAuthAuthorizationCode');
  }

  async exchangeMcpOAuthToken(
    _request: OAuthTokenExchangeRequest
  ): Promise<OAuthTokenExchangeResult> {
    throw new IdpOperationNotSupportedError('exchangeMcpOAuthToken');
  }

  async verifyMcpAccessToken(
    _token: string,
    _resource: string,
    _requiredScopes: McpScope[]
  ): Promise<McpTokenPayload | null> {
    return null;
  }

  async getMcpOAuthJwks(): Promise<OAuthJwksResult> {
    throw new IdpOperationNotSupportedError('getMcpOAuthJwks');
  }

  signInMiddleware(req: Request, res: Response, _next: NextFunction): Promise<void> {
    return this.setAuthCookieAndRedirect(req, res);
  }

  signUpMiddleware(req: Request, res: Response, _next: NextFunction): Promise<void> {
    return this.setAuthCookieAndRedirect(req, res);
  }

  signOutMiddleware(_req: Request, res: Response, _next: NextFunction): Promise<void> {
    res.clearCookie('refreshToken');
    return Promise.resolve(res.redirect('/'));
  }

  accessTokenMiddleware(req: Request, res: Response, _next: NextFunction): Promise<Response> {
    if (!req.cookies.refreshToken) {
      return Promise.resolve(res.status(401).json({ message: 'Unauthorized' }));
    }
    return Promise.resolve(res.json({ accessToken: this.defaultAccessToken }));
  }

  userApiMiddleware(req: Request, res: Response, _next: NextFunction): Promise<Response<Payload>> {
    if (!req.cookies.refreshToken) {
      return Promise.resolve(res.status(401).json({ message: 'Unauthorized' }));
    }
    return Promise.resolve(res.json(this.defaultPayload));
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

  async getProjectForUser(_userId: string, projectId: string): Promise<Project> {
    return {
      id: projectId,
      title:
        projectId === this.defaultPayload.projectId
          ? (this.defaultPayload.projectTitle ?? projectId)
          : projectId,
      status: 'active',
      roles: this.defaultPayload.roles,
    };
  }

  registerRoutes(_app: Express): void {
    // Nothing to register
  }

  async initialize(): Promise<void> {
    // Nothing to initialize
  }

  async isHealthy(): Promise<boolean> {
    // Null provider has no external dependencies
    return true;
  }

  async shutdown(): Promise<void> {
    // Nothing to cleanup
  }

  async introspectToken(token: string): Promise<Payload | null> {
    return this.parseToken(token);
  }

  /** Any token stands for the only user. A request without one gets no user: a form on another website cannot send it. */
  async parseToken(token: string): Promise<Payload | null> {
    const normalized = this.normalizeBearer(token);
    if (!normalized) return null;
    return this.issuedAccessTokens.get(normalized) ?? this.defaultPayload;
  }

  async revokeToken(_token: string): Promise<void> {
    // No-op for NULL provider
  }

  async getProjectMembers(_projectId: string): Promise<ProjectMember[]> {
    return [
      {
        userId: '0',
        email: 'admin@localhost',
        fullName: 'Admin',
        avatar: undefined,
        projectRole: 'admin',
        userStatus: 'active',
        hasNotificationsEnabled: true,
        isOutbound: false,
      },
    ];
  }

  async inviteMember(
    _projectId: string,
    _email: string,
    _role: Role,
    _actorUserId: string
  ): Promise<ProjectMemberInvitation> {
    throw new IdpOperationNotSupportedError('inviteMember');
  }

  async removeMember(_projectId: string, _userId: string, _actorUserId: string): Promise<void> {
    throw new IdpOperationNotSupportedError('removeMember');
  }

  async changeMemberRole(
    _projectId: string,
    _userId: string,
    _newRole: Role,
    _actorUserId: string
  ): Promise<void> {
    throw new IdpOperationNotSupportedError('changeMemberRole');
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

  /**
   * Sets the authentication cookie in the response and redirects the user to the root path.
   *
   * @param {Request} req The HTTP request object containing the client's request.
   * @param {Response} res The HTTP response object used to send back the response, including the cookie and redirect.
   * @return {Promise<void>} A promise that resolves when the cookie is set and the redirect response is sent to the client.
   */
  private setAuthCookieAndRedirect(req: Request, res: Response): Promise<void> {
    const isSecure =
      req.protocol !== 'http' && !(req.hostname === 'localhost' || req.hostname === '127.0.0.1');

    res.cookie('refreshToken', this.defaultRefreshToken, {
      httpOnly: true,
      secure: isSecure,
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 30 * 1000,
    });
    return Promise.resolve(res.redirect('/'));
  }

  private normalizeBearer(rawToken: string): string {
    const token = rawToken.trim();
    return token.toLowerCase().startsWith('bearer ') ? token.slice(7).trim() : token;
  }
}
