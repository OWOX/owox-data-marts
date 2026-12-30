import { Project, ProjectSchema, Projects, ProjectsSchema } from '@owox/idp-protocol';
import { ImpersonatedIdTokenFetcher } from '@owox/internal-helpers';
import axios, { AxiosError, AxiosInstance } from 'axios';
import ms from 'ms';
import { IdentityOwoxClientConfig } from '../config/idp-owox-config.js';
import { INVITE_PROJECT_MEMBER_TIMEOUT_MS } from '../core/constants.js';
import {
  AuthenticationException,
  ForbiddenException,
  IdentityApiException,
  IdpFailedException,
  IdpNotFoundException,
  NoSignInProjectException,
} from '../core/exceptions.js';
import {
  AppSignInNoProjectResponseSchema,
  AppSignInRequest,
  AuthFlowRequest,
  AuthFlowResponse,
  AuthFlowResponseSchema,
  AppSignInResponse,
  AppSignInResponseSchema,
  GoogleIdentityExchangeRequest,
  IdpAuthenticationErrorResponseSchema,
  IntrospectionRequest,
  IntrospectionResponse,
  IntrospectionResponseSchema,
  JwksResponse,
  JwksResponseSchema,
  McpOAuthAuthorizationCodeRequest,
  McpOAuthAuthorizationCodeRequestSchema,
  McpOAuthAuthorizationCodeResponse,
  McpOAuthAuthorizationCodeResponseSchema,
  McpOAuthTokenExchangeRequest,
  McpOAuthTokenExchangeRequestSchema,
  McpOAuthTokenExchangeResponse,
  McpOAuthTokenExchangeResponseSchema,
  McpOAuthTokenVerificationRequest,
  McpOAuthTokenVerificationRequestSchema,
  McpOAuthTokenVerificationResponseSchema,
  MicrosoftExtensionIdentityExchangeRequest,
  OwoxApproveMembershipRequestResponse,
  OwoxApproveMembershipRequestResponseSchema,
  OwoxInviteProjectMemberResponse,
  OwoxInviteProjectMemberResponseSchema,
  OwoxListMembershipRequestsResponse,
  OwoxListMembershipRequestsResponseSchema,
  OwoxProjectMembersResponse,
  OwoxProjectMembersResponseSchema,
  ProjectMemberApiKeyAuthFlowRequest,
  ProjectMemberApiKeyAuthFlowRequestSchema,
  PluginRuntimeAuthFlowRequest,
  PluginRuntimeAuthFlowRequestSchema,
  PluginRuntimeAuthFlowResponse,
  PluginRuntimeAuthFlowResponseSchema,
  OwoxCreateNewProjectResponse,
  OwoxCreateNewProjectResponseSchema,
  OwoxRequestProjectAccessRequestSchema,
  OwoxRequestProjectAccessResponse,
  OwoxRequestProjectAccessResponseSchema,
  OwoxUpdateUserProvisioningSettingsRequest,
  OwoxUpdateUserProvisioningSettingsRequestSchema,
  OwoxUserProvisioningRequestAccessContextResponse,
  OwoxUserProvisioningRequestAccessContextResponseSchema,
  OwoxUserProvisioningSettingsResponse,
  OwoxUserProvisioningSettingsResponseSchema,
  RevocationRequest,
  RevocationResponse,
  TokenRequest,
  TokenResponse,
  TokenResponseSchema,
} from './dto/index.js';

/**
 * Represents a client for interacting with the Identity OWOX API.
 * Provides methods for token management, validation, and retrieval of key sets.
 */
export class IdentityOwoxClient {
  private readonly http: AxiosInstance;
  private readonly impersonatedIdTokenFetcher?: ImpersonatedIdTokenFetcher;
  private readonly c2cServiceAccountEmail?: string;
  private readonly c2cTargetAudience?: string;
  private readonly clientBackchannelPrefix: string;
  private readonly timeoutMs: number;

  constructor(config: IdentityOwoxClientConfig) {
    const timeout =
      typeof config.clientTimeout === 'number' ? config.clientTimeout : ms(config.clientTimeout);
    this.timeoutMs = timeout;
    this.http = axios.create({
      baseURL: config.clientBaseUrl,
      timeout,
      headers: {
        'Content-Type': 'application/json',
        ...(config.defaultHeaders ?? {}),
      },
    });

    this.clientBackchannelPrefix = config.clientBackchannelPrefix.replace(/\/+$/, '');

    // Initialize service account authentication if configured
    if (config.c2cServiceAccountEmail && config.c2cTargetAudience) {
      this.impersonatedIdTokenFetcher = new ImpersonatedIdTokenFetcher();
      this.c2cServiceAccountEmail = config.c2cServiceAccountEmail;
      this.c2cTargetAudience = config.c2cTargetAudience;
    }
  }

  /**
   * POST /api/idp/token
   */
  async getToken(req: TokenRequest): Promise<TokenResponse> {
    try {
      const { data } = await this.http.post<TokenResponse>('/api/idp/token', req);
      return TokenResponseSchema.parse(data);
    } catch (err) {
      this.handleAxiosError(err, { grantType: req.grantType }, 'Failed to get token');
    }
  }

  /**
   * POST auth-flow/extension/identity
   */
  async exchangeGoogleIdentityToken(req: GoogleIdentityExchangeRequest): Promise<TokenResponse> {
    const context = { projectId: req.biProjectId };
    const authHeader = await this.getC2cAuthHeader('exchange Google identity token', context);

    try {
      const { data } = await this.http.post<TokenResponse>(
        `${this.clientBackchannelPrefix}/idp/auth-flow/extension/identity`,
        req,
        { headers: authHeader }
      );
      return TokenResponseSchema.parse(data);
    } catch (err) {
      this.handleAxiosError(err, context, 'Failed to exchange Google identity token');
    }
  }

  /** POST /idp/auth-flow/extension/microsoft-identity. */
  async exchangeMicrosoftExtensionIdentity(
    req: MicrosoftExtensionIdentityExchangeRequest
  ): Promise<TokenResponse> {
    const authHeader = await this.getC2cAuthHeader('exchange Microsoft extension identity', {
      hasProjectId: Boolean(req.biProjectId),
      projectId: req.biProjectId,
    });

    try {
      const { data } = await this.http.post<TokenResponse>(
        `${this.clientBackchannelPrefix}/idp/auth-flow/extension/microsoft-identity`,
        req,
        { headers: authHeader }
      );
      return TokenResponseSchema.parse(data);
    } catch (err) {
      this.handleAxiosError(
        err,
        { projectId: req.biProjectId },
        'Failed to exchange Microsoft extension identity'
      );
    }
  }

  /**
   * POST /idp/auth-flow/project-member-api-key
   */
  async issueAccessTokenForProjectMemberApiKey(
    req: ProjectMemberApiKeyAuthFlowRequest
  ): Promise<TokenResponse> {
    const parsed = ProjectMemberApiKeyAuthFlowRequestSchema.parse(req);
    const authHeader = await this.getC2cAuthHeader('issue project member API key token', {
      projectId: parsed.projectId,
      userId: parsed.userId,
      apiKeyId: parsed.apiKeyId,
      hasRole: parsed.role !== null,
    });
    const body = {
      projectId: parsed.projectId,
      userId: parsed.userId,
      ...(parsed.role === null ? {} : { roles: [parsed.role] }),
      readOnly: parsed.readOnly,
      apiKeyId: parsed.apiKeyId,
    };

    try {
      const { data } = await this.http.post<TokenResponse>(
        `${this.clientBackchannelPrefix}/idp/auth-flow/project-member-api-key`,
        body,
        { headers: authHeader }
      );
      return TokenResponseSchema.parse(data);
    } catch (err) {
      this.handleAxiosError(err, { req }, 'Failed to issue project member API key token');
    }
  }

  /**
   * POST /idp/auth-flow/plugin-runtime
   */
  async issueAccessTokenForPluginRuntime(
    req: PluginRuntimeAuthFlowRequest
  ): Promise<PluginRuntimeAuthFlowResponse> {
    const parsed = PluginRuntimeAuthFlowRequestSchema.parse(req);
    const authHeader = await this.getC2cAuthHeader('issue plugin runtime token', {
      projectId: parsed.projectId,
      userId: parsed.userId,
      pluginId: parsed.pluginId,
      installationId: parsed.installationId,
    });

    try {
      const { data } = await this.http.post<unknown>(
        `${this.clientBackchannelPrefix}/idp/auth-flow/plugin-runtime`,
        parsed,
        { headers: authHeader }
      );
      return PluginRuntimeAuthFlowResponseSchema.parse(data);
    } catch (err) {
      this.handleAxiosError(err, { req }, 'Failed to issue plugin runtime token');
    }
  }

  /**
   * POST /idp/oauth/authorization-code.
   */
  async createMcpOAuthAuthorizationCode(
    req: McpOAuthAuthorizationCodeRequest
  ): Promise<McpOAuthAuthorizationCodeResponse> {
    const parsed = McpOAuthAuthorizationCodeRequestSchema.parse(req);
    const context = {
      clientId: parsed.request.clientId,
      projectId: parsed.projectMember.projectId,
      userId: parsed.projectMember.userId,
    };
    const authHeader = await this.getC2cAuthHeader('create MCP OAuth authorization code', context);

    try {
      const { data } = await this.http.post<unknown>(
        `${this.clientBackchannelPrefix}/idp/oauth/authorization-code`,
        parsed,
        { headers: authHeader }
      );
      return McpOAuthAuthorizationCodeResponseSchema.parse(data);
    } catch (err) {
      this.handleAxiosError(err, context, 'Failed to create MCP OAuth authorization code');
    }
  }

  /**
   * POST /idp/oauth/token.
   */
  async exchangeMcpOAuthToken(
    req: McpOAuthTokenExchangeRequest
  ): Promise<McpOAuthTokenExchangeResponse> {
    const parsed = McpOAuthTokenExchangeRequestSchema.parse(req);
    const context = {
      grantType: parsed.grantType,
      clientId: parsed.clientId,
      resource: parsed.resource,
    };
    const authHeader = await this.getC2cAuthHeader('exchange MCP OAuth token', context);

    try {
      const { data } = await this.http.post<unknown>(
        `${this.clientBackchannelPrefix}/idp/oauth/token`,
        parsed,
        { headers: authHeader }
      );
      return McpOAuthTokenExchangeResponseSchema.parse(data);
    } catch (err) {
      this.handleMcpOAuthTokenExchangeError(err, context);
    }
  }

  /**
   * POST /idp/oauth/token/verify.
   */
  async verifyMcpAccessToken(req: McpOAuthTokenVerificationRequest) {
    const parsed = McpOAuthTokenVerificationRequestSchema.parse(req);
    const context = { resource: parsed.resource, requiredScopes: parsed.requiredScopes };
    const authHeader = await this.getC2cAuthHeader('verify MCP access token', context);

    try {
      const { data } = await this.http.post<unknown>(
        `${this.clientBackchannelPrefix}/idp/oauth/token/verify`,
        parsed,
        { headers: authHeader }
      );
      const result = McpOAuthTokenVerificationResponseSchema.parse(data);
      return result.active && result.payload.roles.length > 0 ? result.payload : null;
    } catch (err) {
      this.handleAxiosError(err, context, 'Failed to verify MCP access token');
    }
  }

  /**
   * POST /api/idp/revocation
   */
  async revokeToken(req: RevocationRequest): Promise<RevocationResponse> {
    try {
      const resp = await this.http.post<void>('/api/idp/revocation', req);
      return { success: resp.status >= 200 && resp.status < 300 };
    } catch (err) {
      if (axios.isAxiosError(err)) {
        const status = err.response?.status;
        return { success: status === 400 || status === 401 || status === 404 };
      }
      throw err;
    }
  }

  /**
   * GET /api/idp/introspection
   */
  async introspectToken(req: IntrospectionRequest): Promise<IntrospectionResponse> {
    try {
      const { data } = await this.http.get<IntrospectionResponse>('/api/idp/introspection', {
        headers: {
          Authorization: req.token,
        },
      });

      return IntrospectionResponseSchema.parse(data);
    } catch (err) {
      // Empty context: the token must not reach the error.
      this.handleAxiosError(err, {}, 'Failed to introspect token');
    }
  }

  /**
   * GET /api/idp/projects
   */
  async getProjects(accessToken: string): Promise<Projects> {
    try {
      const { data } = await this.http.get<Projects>('/api/idp/projects', {
        headers: {
          Authorization: accessToken,
        },
      });

      return ProjectsSchema.parse(data);
    } catch (err) {
      this.handleAxiosError(err, {}, 'Failed to fetch projects');
    }
  }

  /**
   * GET one project for a user via C2C (component-to-component) authentication.
   */
  async getProjectForUser(userId: string, projectId: string): Promise<Project> {
    const authHeader = await this.getC2cAuthHeader('fetch project for user', {
      userId,
      projectId,
    });
    const url = `${this.clientBackchannelPrefix}/idp/users/${pathSegment(userId)}/projects/${pathSegment(projectId)}`;

    try {
      const { data } = await this.http.get<Project>(url, { headers: authHeader });
      return ProjectSchema.parse(data);
    } catch (err) {
      this.handleAxiosError(err, { userId, projectId }, 'Failed to fetch project for user');
    }
  }

  /**
   * GET /api/idp/.well-known/jwks.json
   */
  async getJwks(): Promise<JwksResponse> {
    try {
      const { data } = await this.http.get<JwksResponse>('/api/idp/.well-known/jwks.json');
      return JwksResponseSchema.parse(data);
    } catch (err) {
      this.handleAxiosError(err, {}, 'Failed to fetch JWKS');
    }
  }

  /**
   * Completes auth flow by exchanging user info for a one-time authorization code.
   * Requires service account authentication for the private internal endpoint.
   */
  async completeAuthFlow(request: AuthFlowRequest): Promise<AuthFlowResponse> {
    const authHeader = await this.getC2cAuthHeader('complete auth flow', {
      hasRequest: Boolean(request),
    });

    try {
      const { data } = await this.http.post<AuthFlowResponse>(
        `${this.clientBackchannelPrefix}/idp/auth-flow/complete`,
        request,
        { headers: authHeader }
      );
      return AuthFlowResponseSchema.parse(data);
    } catch (err) {
      this.handleAxiosError(err, { userId: request.userInfo.uid }, 'Failed to complete auth flow');
    }
  }

  async authorizeAppSignIn(request: AppSignInRequest): Promise<AppSignInResponse> {
    const headers = await this.getC2cAuthHeader('authorize App sign-in', {});
    try {
      const { data } = await this.http.post<unknown>(
        `${this.clientBackchannelPrefix}/idp/app-session/authorize`,
        request,
        { headers }
      );
      return AppSignInResponseSchema.parse(data);
    } catch (error) {
      if (!axios.isAxiosError(error)) throw error;
      const response = error.response;
      if (response?.status === 400) {
        const missingProject = AppSignInNoProjectResponseSchema.safeParse(response.data);
        if (missingProject.success) {
          throw new NoSignInProjectException(missingProject.data.viewOnly);
        }
      }
      if (response?.status === 403) {
        throw new ForbiddenException('The selected project is unavailable');
      }
      if (
        response?.status === 401 &&
        IdpAuthenticationErrorResponseSchema.safeParse(response.data).success
      ) {
        throw new AuthenticationException('The OWOX account or project is unavailable');
      }
      throw new IdpFailedException('Could not authorize App sign-in', {
        status: response?.status,
      });
    }
  }

  async switchProject(
    refreshToken: string,
    clientId: string,
    projectId: string,
    expectedUserId: string
  ): Promise<TokenResponse> {
    const headers = await this.getC2cAuthHeader('switch App project', { projectId });
    try {
      const { data } = await this.http.post<unknown>(
        `${this.clientBackchannelPrefix}/idp/project-session/switch`,
        { refreshToken, clientId, projectId, expectedUserId },
        { headers }
      );
      return TokenResponseSchema.parse(data);
    } catch (error) {
      // The Axios error can contain both credentials in its request config.
      if (axios.isAxiosError(error)) {
        const response = error.response;
        if (
          response?.status === 401 &&
          IdpAuthenticationErrorResponseSchema.safeParse(response.data).success
        ) {
          throw new AuthenticationException('Invalid or expired App session');
        }
        if (response?.status === 400 || response?.status === 403) {
          throw new ForbiddenException('Project is unavailable');
        }
      }
      throw new IdpFailedException('Failed to switch App project');
    }
  }

  /**
   * GET project members via C2C (component-to-component) authentication.
   */
  async getProjectMembers(projectId: string): Promise<OwoxProjectMembersResponse> {
    const authHeader = await this.getC2cAuthHeader('fetch project members', { projectId });

    try {
      const { data } = await this.http.get<unknown>(
        `${this.clientBackchannelPrefix}/idp/bi-project/${pathSegment(projectId)}/members`,
        { headers: authHeader }
      );
      return OwoxProjectMembersResponseSchema.parse(data);
    } catch (err) {
      this.handleAxiosError(err, { projectId }, 'Failed to fetch project members');
    }
  }

  /**
   * POST /idp/bi-project/:projectId/members — invite a new member by email.
   *
   * The Java endpoint owns validation, duplicate detection and pending-user
   * provisioning. It returns the resolved userUid (new or pre-existing) so
   * callers can attach authorization scope immediately. The invitation email
   * is sent by `ProjectMembersService`.
   *
   * Path mirrors the existing `getProjectMembers` (GET on the same collection)
   * on the C2C backchannel — the public `/api/idp/projects/...` variant is
   * user-JWT authed and not reachable from this service-to-service client.
   */
  async inviteProjectMember(
    projectId: string,
    email: string,
    role: string,
    actorUserId: string
  ): Promise<OwoxInviteProjectMemberResponse> {
    const context = { projectId, role, actorUserId };
    const authHeader = await this.getC2cAuthHeader('invite project member', context);

    const url = `${this.clientBackchannelPrefix}/idp/bi-project/${pathSegment(projectId)}/members`;
    const body = { biUserId: actorUserId, inviteeEmail: email, role };
    // The Identity API waits for the legacy invite itself; giving up first would report
    // an invite that still completes upstream as failed, and no invitation email would follow.
    const timeout = Math.max(this.timeoutMs, INVITE_PROJECT_MEMBER_TIMEOUT_MS);

    try {
      const { data } = await this.http.post<unknown>(url, body, { headers: authHeader, timeout });
      return OwoxInviteProjectMemberResponseSchema.parse(data);
    } catch (err) {
      this.handleAxiosError(err, context, 'Failed to invite project member');
    }
  }

  /**
   * DELETE /idp/bi-project/:projectId/members/:userId — remove a member.
   * See `inviteProjectMember` for path rationale.
   */
  async removeProjectMember(projectId: string, userId: string, actorUserId: string): Promise<void> {
    const authHeader = await this.getC2cAuthHeader('remove project member', {
      projectId,
      userId,
      actorUserId,
    });
    const url = `${this.clientBackchannelPrefix}/idp/bi-project/${pathSegment(projectId)}/members/${pathSegment(userId)}`;
    const body = { biUserId: actorUserId };

    try {
      // Java contract requires `biUserId` in the request body even for DELETE —
      // axios forwards it via the `data` option.
      await this.http.delete(url, { headers: authHeader, data: body });
    } catch (err) {
      this.handleAxiosError(
        err,
        { projectId, userId, actorUserId },
        'Failed to remove project member'
      );
    }
  }

  /**
   * PUT /idp/bi-project/:projectId/members/:userId/role — change a member's role.
   * See `inviteProjectMember` for path rationale.
   */
  async changeProjectMemberRole(
    projectId: string,
    userId: string,
    newRole: string,
    actorUserId: string
  ): Promise<void> {
    const authHeader = await this.getC2cAuthHeader('change project member role', {
      projectId,
      userId,
      newRole,
      actorUserId,
    });
    const url = `${this.clientBackchannelPrefix}/idp/bi-project/${pathSegment(projectId)}/members/${pathSegment(userId)}/role`;
    const body = { biUserId: actorUserId, role: newRole };

    try {
      await this.http.put(url, body, { headers: authHeader });
    } catch (err) {
      this.handleAxiosError(
        err,
        { projectId, userId, newRole },
        'Failed to change project member role'
      );
    }
  }

  /**
   * GET /idp/bi-project/:projectId/user-provisioning-settings.
   * See `inviteProjectMember` for C2C backchannel rationale.
   */
  async getUserProvisioningSettings(
    projectId: string,
    actorUserId: string
  ): Promise<OwoxUserProvisioningSettingsResponse> {
    const authHeader = await this.getC2cAuthHeader('fetch user provisioning settings', {
      projectId,
      actorUserId,
    });
    const url = `${this.clientBackchannelPrefix}/idp/bi-project/${pathSegment(projectId)}/user-provisioning-settings`;

    try {
      const { data } = await this.http.get<unknown>(url, {
        headers: authHeader,
        params: { biUserId: actorUserId },
      });
      return OwoxUserProvisioningSettingsResponseSchema.parse(data);
    } catch (err) {
      this.handleAxiosError(
        err,
        { projectId, actorUserId },
        'Failed to fetch user provisioning settings'
      );
    }
  }

  /**
   * PUT /idp/bi-project/:projectId/user-provisioning-settings.
   * See `inviteProjectMember` for C2C backchannel rationale.
   */
  async updateUserProvisioningSettings(
    projectId: string,
    actorUserId: string,
    settings: OwoxUpdateUserProvisioningSettingsRequest
  ): Promise<OwoxUserProvisioningSettingsResponse> {
    const authHeader = await this.getC2cAuthHeader('update user provisioning settings', {
      projectId,
      actorUserId,
      settings,
    });
    const url = `${this.clientBackchannelPrefix}/idp/bi-project/${pathSegment(projectId)}/user-provisioning-settings`;
    const parsedSettings = OwoxUpdateUserProvisioningSettingsRequestSchema.parse(settings);
    const body = { biUserId: actorUserId, ...parsedSettings };

    try {
      const { data } = await this.http.put<unknown>(url, body, { headers: authHeader });
      return OwoxUserProvisioningSettingsResponseSchema.parse(data);
    } catch (err) {
      this.handleAxiosError(
        err,
        { projectId, actorUserId, settings },
        'Failed to update user provisioning settings'
      );
    }
  }

  /**
   * GET /idp/bi-project/:projectId/membership-requests — list pending requests.
   *
   * `actorUserId` is forwarded as the `biUserId` query parameter as required
   * by the Java contract.
   */
  async listProjectMembershipRequests(
    projectId: string,
    actorUserId: string
  ): Promise<OwoxListMembershipRequestsResponse> {
    const authHeader = await this.getC2cAuthHeader('list project membership requests', {
      projectId,
      actorUserId,
    });
    const url = `${this.clientBackchannelPrefix}/idp/bi-project/${pathSegment(projectId)}/membership-requests`;
    try {
      const { data } = await this.http.get<unknown>(url, {
        headers: authHeader,
        params: { biUserId: actorUserId },
      });
      return OwoxListMembershipRequestsResponseSchema.parse(data);
    } catch (err) {
      this.handleAxiosError(
        err,
        { projectId, actorUserId },
        'Failed to list project membership requests'
      );
    }
  }

  /**
   * POST /idp/bi-project/:projectId/membership-requests/:requestId/approve.
   *
   * Response: 200 OK with body `{ userUid: string }` — the resolved user uid
   * of the approved requester. `MembershipRequestsService` maps `userUid → userId`
   * on `ApproveMembershipRequestResult`.
   */
  async approveProjectMembershipRequest(
    projectId: string,
    requestId: string,
    role: string,
    actorUserId: string
  ): Promise<OwoxApproveMembershipRequestResponse> {
    const authHeader = await this.getC2cAuthHeader('approve project membership request', {
      projectId,
      requestId,
      role,
      actorUserId,
    });
    const url = `${this.clientBackchannelPrefix}/idp/bi-project/${pathSegment(projectId)}/membership-requests/${pathSegment(requestId)}/approve`;
    const body = { biUserId: actorUserId, role };
    try {
      const { data } = await this.http.post<unknown>(url, body, { headers: authHeader });
      return OwoxApproveMembershipRequestResponseSchema.parse(data);
    } catch (err) {
      this.handleAxiosError(
        err,
        { projectId, requestId, role },
        'Failed to approve project membership request'
      );
    }
  }

  /**
   * POST /idp/bi-project/:projectId/membership-requests/:requestId/decline.
   * See `listProjectMembershipRequests` for wiring status.
   */
  async declineProjectMembershipRequest(
    projectId: string,
    requestId: string,
    actorUserId: string
  ): Promise<void> {
    const authHeader = await this.getC2cAuthHeader('decline project membership request', {
      projectId,
      requestId,
      actorUserId,
    });
    const url = `${this.clientBackchannelPrefix}/idp/bi-project/${pathSegment(projectId)}/membership-requests/${pathSegment(requestId)}/decline`;
    const body = { biUserId: actorUserId };
    try {
      await this.http.post(url, body, { headers: authHeader });
    } catch (err) {
      this.handleAxiosError(
        err,
        { projectId, requestId, actorUserId },
        'Failed to decline project membership request'
      );
    }
  }

  /**
   * GET /idp/bi-project/:projectId/user-provisioning/request-access-context.
   */
  async getUserProvisioningRequestAccessContext(
    userUid: string,
    projectId: string
  ): Promise<OwoxUserProvisioningRequestAccessContextResponse> {
    const authHeader = await this.getC2cAuthHeader('get user provisioning request-access context', {
      userUid,
      projectId,
    });
    const url = `${this.clientBackchannelPrefix}/idp/bi-project/${pathSegment(projectId)}/user-provisioning/request-access-context`;

    try {
      const { data } = await this.http.get<unknown>(url, {
        headers: authHeader,
        params: {
          biUserId: userUid,
        },
      });
      return OwoxUserProvisioningRequestAccessContextResponseSchema.parse(data);
    } catch (err) {
      this.handleAxiosError(
        err,
        { userUid, projectId },
        'Failed to get user provisioning request-access context'
      );
    }
  }

  /**
   * POST /idp/bi-project/:projectId/user-provisioning/request-access.
   */
  async requestProjectAccess(
    userUid: string,
    projectId: string,
    role: string
  ): Promise<OwoxRequestProjectAccessResponse> {
    const authHeader = await this.getC2cAuthHeader('request project access', {
      userUid,
      projectId,
      role,
    });
    const url = `${this.clientBackchannelPrefix}/idp/bi-project/${pathSegment(projectId)}/user-provisioning/request-access`;
    const body = OwoxRequestProjectAccessRequestSchema.parse({ biUserId: userUid, role });

    try {
      const { data } = await this.http.post<unknown>(url, body, { headers: authHeader });
      return OwoxRequestProjectAccessResponseSchema.parse(data);
    } catch (err) {
      this.handleAxiosError(err, { userUid, projectId, role }, 'Failed to request project access');
    }
  }

  /**
   * POST /idp/user-provisioning/create-new-project.
   */
  async createNewProject(
    userUid: string,
    integration: string
  ): Promise<OwoxCreateNewProjectResponse> {
    const authHeader = await this.getC2cAuthHeader('create new project', {
      userUid,
      integration,
    });
    const url = `${this.clientBackchannelPrefix}/idp/user-provisioning/create-new-project`;
    const body = { biUserId: userUid, integration };

    try {
      const { data } = await this.http.post<unknown>(url, body, { headers: authHeader });
      return OwoxCreateNewProjectResponseSchema.parse(data);
    } catch (err) {
      this.handleAxiosError(err, { userUid, integration }, 'Failed to create new project');
    }
  }

  /**
   * Validate the C2C configuration and mint an `Authorization` header for a
   * single backchannel call. Used by every method that hits the OWOX Identity
   * service over service-to-service auth — keeps the preflight (check + token
   * fetch) in one place so future additions to the C2C config surface in one
   * spot, not nine.
   */
  private async getC2cAuthHeader(
    operationLabel: string,
    context: Record<string, unknown>
  ): Promise<{ Authorization: string }> {
    if (
      !this.impersonatedIdTokenFetcher ||
      !this.c2cServiceAccountEmail ||
      !this.c2cTargetAudience
    ) {
      throw new IdpFailedException(
        `C2C authentication is not configured. Cannot ${operationLabel}.`,
        { context }
      );
    }
    const idToken = await this.impersonatedIdTokenFetcher.getIdToken(
      this.c2cServiceAccountEmail,
      this.c2cTargetAudience
    );
    return { Authorization: `Bearer ${idToken}` };
  }

  private handleAxiosError(
    error: unknown,
    context: Record<string, unknown>,
    defaultMessage: string
  ): never {
    if (!axios.isAxiosError(error)) {
      throw error;
    }

    const status = error.response?.status;
    const rawBody = error.response?.data;
    const cause = requestSummary(error);

    // Handle specific status codes.
    switch (status) {
      case 400:
        throw new IdentityApiException('Bad request', {
          cause,
          context: { ...context, body: rawBody },
          status: 400,
        });
      case 401:
        throw new AuthenticationException('Invalid or expired credentials', {
          cause,
          context,
          status,
          description:
            typeof rawBody === 'object' && rawBody !== null && 'error' in rawBody
              ? ((rawBody as Record<string, unknown>).description as string | null | undefined)
              : undefined,
        });
      case 403:
        throw new ForbiddenException('Identity inactive or blocked', {
          cause,
          context,
          status,
        });
      case 404:
        throw new IdpNotFoundException('Upstream resource not found', {
          cause,
          context: { ...context, responseData: rawBody },
          status,
        });
      default:
        throw new IdpFailedException(`${defaultMessage}${status ? `: ${status}` : ''}`, {
          cause,
          context: { ...context, responseData: rawBody },
          status,
        });
    }
  }

  private handleMcpOAuthTokenExchangeError(
    error: unknown,
    context: Record<string, unknown>
  ): never {
    if (
      axios.isAxiosError(error) &&
      error.response?.status === 401 &&
      !IdpAuthenticationErrorResponseSchema.safeParse(error.response.data).success
    ) {
      throw new IdpFailedException('Failed to exchange MCP OAuth token: 401', {
        cause: requestSummary(error),
        context,
        status: 401,
      });
    }

    this.handleAxiosError(error, context, 'Failed to exchange MCP OAuth token');
  }
}

// URL parsers drop a dot segment even when it is encoded, so such an id cannot be sent.
function pathSegment(id: string): string {
  if (/^\.{0,2}$/.test(id)) throw new IdpNotFoundException('Upstream resource not found');
  return encodeURIComponent(id);
}

// The raw AxiosError holds request headers and bodies, so logs get only this summary.
function requestSummary(error: AxiosError): Error {
  const summary = new Error(error.message);
  summary.name = error.name || 'AxiosError';
  const timeout = error.config?.timeout;
  const fields = {
    name: summary.name,
    message: error.message || undefined,
    code: error.code,
    method: error.config?.method?.toUpperCase(),
    path: error.config?.url?.split('?')[0],
    status: error.response?.status,
    timeoutMs: timeout || undefined,
  };
  Object.defineProperty(summary, 'toJSON', { value: () => fields, enumerable: false });
  return summary;
}
