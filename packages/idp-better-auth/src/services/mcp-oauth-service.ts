import { createHash, randomBytes } from 'crypto';
import {
  AuthenticationError,
  AuthorizationError,
  type McpOAuthProjectMemberContext,
  type McpScope,
  type McpTokenPayload,
  type OAuthAuthorizationCode,
  type OAuthAuthorizationRequest,
  type OAuthTokenExchangeRequest,
  type OAuthTokenExchangeResult,
  type Role,
} from '@owox/idp-protocol';
import type { createBetterAuthConfig } from '../auth/auth-config.js';
import type { DatabaseStore } from '../store/DatabaseStore.js';
import type { CryptoService } from './crypto-service.js';
import type { UserManagementService } from './user-management-service.js';

const CODE_TTL_SECONDS = 5 * 60;
const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
const ROLES: ReadonlySet<string> = new Set<Role>(['admin', 'editor', 'viewer']);

interface McpGrant {
  userId: string;
  projectId: string;
  clientId: string;
  resource: string;
  scopes: McpScope[];
  credentialVersion: string;
}

interface McpCodeGrant extends McpGrant {
  redirectUri: string;
  codeChallenge: string;
}

interface McpRefreshGrant extends McpGrant {
  secretHash: string;
}

type McpAccessTokenPayload = McpGrant & { authFlow: 'mcp' };

/**
 * MCP OAuth for self-managed deployments. Codes and grants are rows of Better Auth's
 * `verification` table, stored under a hash. A refresh token is `<grant id>.<secret>`:
 * each refresh replaces the secret in place, and a replaced secret coming back revokes the
 * grant (RFC 9700 §4.14.2). Access tokens use the same encrypted format as the other
 * delegated tokens. Codes, grants and access tokens carry the credential version of the sign-in
 * behind them, so a password change or reset ends them all, also when a request is in flight.
 */
export class McpOAuthService {
  constructor(
    private readonly auth: Awaited<ReturnType<typeof createBetterAuthConfig>>,
    private readonly cryptoService: CryptoService,
    private readonly store: DatabaseStore,
    private readonly userManagementService: UserManagementService
  ) {}

  async createAuthorizationCode(
    request: OAuthAuthorizationRequest,
    member: McpOAuthProjectMemberContext,
    accessToken: string
  ): Promise<OAuthAuthorizationCode> {
    const { credentialVersion } = JSON.parse(await this.cryptoService.decrypt(accessToken));
    const code = randomToken();
    const grant: McpCodeGrant = {
      ...toGrant({
        ...request,
        userId: member.userId,
        projectId: member.projectId,
        credentialVersion,
      }),
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge,
    };
    if (!(await this.loadMember(grant))) {
      throw new AuthorizationError('MCP authorization needs a sign-in with the current password');
    }
    const expiresAt = await this.save('code', code, grant, CODE_TTL_SECONDS);

    return {
      code,
      clientId: request.clientId,
      redirectUri: request.redirectUri,
      resource: request.resource,
      scopes: request.scopes,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async exchangeToken(request: OAuthTokenExchangeRequest): Promise<OAuthTokenExchangeResult> {
    return request.grantType === 'authorization_code'
      ? this.exchangeCode(request)
      : this.refresh(request);
  }

  async verifyAccessToken(
    token: string,
    resource: string,
    requiredScopes: McpScope[]
  ): Promise<McpTokenPayload | null> {
    let payload: Partial<McpAccessTokenPayload>;
    try {
      payload = JSON.parse(await this.cryptoService.decrypt(token));
    } catch {
      return null;
    }

    const { userId, projectId, clientId, scopes, credentialVersion } = payload;
    if (
      payload.authFlow !== 'mcp' ||
      payload.resource !== resource ||
      !userId ||
      !projectId ||
      !clientId ||
      !Array.isArray(scopes) ||
      !requiredScopes.every(scope => scopes.includes(scope))
    ) {
      return null;
    }

    const member = await this.loadMember({ userId, credentialVersion });
    return (
      member && {
        userId,
        projectId,
        email: member.email,
        fullName: member.fullName,
        avatar: undefined,
        roles: [member.role],
        clientId,
        resource,
        scopes,
        authFlow: 'mcp',
      }
    );
  }

  private async exchangeCode(
    request: OAuthTokenExchangeRequest
  ): Promise<OAuthTokenExchangeResult> {
    const { internalAdapter } = await this.auth.$context;
    const row = request.code
      ? await internalAdapter.consumeVerificationValue(toIdentifier('code', request.code))
      : null;
    const grant = row && (JSON.parse(row.value) as McpCodeGrant);
    const challenge =
      request.codeVerifier && createHash('sha256').update(request.codeVerifier).digest('base64url');
    if (!grant || grant.redirectUri !== request.redirectUri || grant.codeChallenge !== challenge) {
      throw invalidGrant();
    }

    await this.assertGrant(grant, request);
    const grantId = randomToken();
    const tokens = await this.prepareTokens(grant, grantId);
    await this.save('refresh', grantId, tokens.refreshGrant, REFRESH_TOKEN_TTL_SECONDS);
    return tokens.response;
  }

  private async refresh(request: OAuthTokenExchangeRequest): Promise<OAuthTokenExchangeResult> {
    const [grantId = '', secret = ''] = request.refreshToken?.split('.') ?? [];
    const identifier = toIdentifier('refresh', grantId);
    const { internalAdapter, adapter } = await this.auth.$context;
    const row = await internalAdapter.findVerificationValue(identifier);
    if (!row || new Date(row.expiresAt) <= new Date()) {
      throw invalidGrant();
    }
    const grant = JSON.parse(row.value) as McpRefreshGrant;
    if (grant.secretHash === sha256(secret)) {
      await this.assertGrant(grant, request);
      const tokens = await this.prepareTokens(grant, grantId);
      // One conditional update keeps the grant row in place, so a concurrent replay always finds it.
      const rotated = await adapter.updateMany({
        model: 'verification',
        where: [
          { field: 'identifier', value: identifier },
          { field: 'value', value: row.value },
        ],
        update: {
          value: JSON.stringify(tokens.refreshGrant),
          expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000),
        },
      });
      if (rotated === 1) {
        return tokens.response;
      }
    }

    // A replaced secret came back, or another request spent this one first: another
    // party may hold the current secret, so end the grant.
    await internalAdapter.deleteVerificationByIdentifier(identifier);
    throw invalidGrant();
  }

  private async assertGrant(grant: McpGrant, request: OAuthTokenExchangeRequest): Promise<void> {
    if (grant.clientId !== request.clientId || grant.resource !== request.resource) {
      throw invalidGrant();
    }
    if (!(await this.loadMember(grant))) {
      throw new AuthenticationError('MCP grant user left the project or changed the password');
    }
  }

  private async prepareTokens(
    grant: McpGrant,
    grantId: string
  ): Promise<{ refreshGrant: McpRefreshGrant; response: OAuthTokenExchangeResult }> {
    const accessToken: McpAccessTokenPayload = { ...toGrant(grant), authFlow: 'mcp' };
    const secret = randomToken();
    return {
      refreshGrant: { ...toGrant(grant), secretHash: sha256(secret) },
      response: {
        access_token: await this.cryptoService.encrypt(JSON.stringify(accessToken)),
        refresh_token: `${grantId}.${secret}`,
        token_type: 'Bearer',
        expires_in: this.cryptoService.expiresIn,
        scope: grant.scopes.join(' '),
      },
    };
  }

  private async loadMember({
    userId,
    credentialVersion,
  }: Pick<McpGrant, 'userId'> & Partial<McpGrant>): Promise<{
    email: string;
    fullName: string;
    role: Role;
  } | null> {
    const currentVersion = await this.userManagementService.getCredentialVersion(userId);
    if (!currentVersion || currentVersion !== credentialVersion) {
      return null;
    }
    const user = await this.store.getUserById(userId);
    const role = user && (await this.userManagementService.getUserRole(userId));
    return user && role && ROLES.has(role)
      ? { email: user.email, fullName: user.name || user.email, role: role as Role }
      : null;
  }

  private async save(
    kind: 'code' | 'refresh',
    key: string,
    grant: McpCodeGrant | McpRefreshGrant,
    ttlSeconds: number
  ): Promise<Date> {
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const { internalAdapter } = await this.auth.$context;
    await internalAdapter.createVerificationValue({
      identifier: toIdentifier(kind, key),
      value: JSON.stringify(grant),
      expiresAt,
    });
    return expiresAt;
  }
}

function toGrant(grant: McpGrant): McpGrant {
  const { userId, projectId, clientId, resource, scopes, credentialVersion } = grant;
  return { userId, projectId, clientId, resource, scopes, credentialVersion };
}

function invalidGrant(): AuthenticationError {
  return new AuthenticationError('Invalid MCP authorization grant');
}

function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function toIdentifier(kind: 'code' | 'refresh', key: string): string {
  return `mcp-oauth-${kind}:${sha256(key)}`;
}
