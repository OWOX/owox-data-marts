import { createBetterAuthConfig } from '../auth/auth-config.js';
import { CryptoService } from './crypto-service.js';
import { Payload, AuthResult, type Role } from '@owox/idp-protocol';
import type { UserManagementService } from './user-management-service.js';
import { logger } from '../logger.js';

type ProjectMemberApiKeyPayload = Payload & {
  userId: string;
  projectId: string;
  email: string;
  fullName: string;
  roles: [Role];
  authFlow: 'api_key';
  apiKeyId: string;
};

type ProjectMemberApiKeyAccessTokenPayload = ProjectMemberApiKeyPayload & {
  expiresAt: string;
};

type PluginRuntimePayload = Payload & {
  userId: string;
  projectId: string;
  email: string;
  fullName: string;
  roles: [Role];
  authFlow: 'plugin';
  pluginId: string;
  installationId: string;
};

type PluginRuntimeAccessTokenPayload = PluginRuntimePayload & {
  expiresAt: string;
};

const DELEGATED_ACCESS_TOKEN_ROLES: ReadonlySet<Role> = new Set<Role>([
  'admin',
  'editor',
  'viewer',
]);

export class TokenService {
  private static readonly DEFAULT_ORGANIZATION_ID = '0';
  private static readonly DELEGATED_ACCESS_TOKEN_TTL_SECONDS = 15 * 60;

  constructor(
    private readonly auth: Awaited<ReturnType<typeof createBetterAuthConfig>>,
    private readonly cryptoService: CryptoService,
    private readonly userManagementService: UserManagementService
  ) {}

  async introspectToken(token: string): Promise<Payload | null> {
    try {
      const cleanToken = token.replace('Bearer ', '');
      const decrypted = await this.cryptoService.decrypt(cleanToken);
      const payload = JSON.parse(decrypted) as Payload;

      if (!payload || !payload.userId || payload.authFlow === 'mcp') {
        return null;
      }

      if (
        payload.authFlow === 'api_key' &&
        !this.isProjectMemberApiKeyAccessTokenPayload(payload)
      ) {
        return null;
      }

      if (payload.authFlow === 'plugin' && !this.isPluginRuntimeAccessTokenPayload(payload)) {
        return null;
      }

      return payload;
    } catch (error) {
      logger.error('Token introspection failed', {}, error as Error);
      throw new Error('Token introspection failed');
    }
  }

  async parseToken(token: string): Promise<Payload | null> {
    return this.introspectToken(token);
  }

  async issueProjectMemberApiKeyAccessToken(
    payload: ProjectMemberApiKeyPayload
  ): Promise<AuthResult> {
    this.assertProjectMemberApiKeyPayload(payload);

    try {
      const tokenPayload: ProjectMemberApiKeyAccessTokenPayload = {
        ...payload,
        expiresAt: this.getProjectMemberApiKeyAccessTokenExpiresAt(),
      };
      const encryptedToken = await this.cryptoService.encrypt(JSON.stringify(tokenPayload));
      return {
        accessToken: encryptedToken,
        accessTokenExpiresIn: TokenService.DELEGATED_ACCESS_TOKEN_TTL_SECONDS,
      };
    } catch (error) {
      logger.error('Project member API key token issuing failed', {}, error as Error);
      throw new Error('Project member API key token issuing failed');
    }
  }

  async issuePluginRuntimeAccessToken(payload: PluginRuntimePayload): Promise<AuthResult> {
    this.assertPluginRuntimePayload(payload);

    try {
      const tokenPayload: PluginRuntimeAccessTokenPayload = {
        ...payload,
        expiresAt: this.getDelegatedAccessTokenExpiresAt(),
      };
      const encryptedToken = await this.cryptoService.encrypt(JSON.stringify(tokenPayload));
      return {
        accessToken: encryptedToken,
        accessTokenExpiresIn: TokenService.DELEGATED_ACCESS_TOKEN_TTL_SECONDS,
      };
    } catch (error) {
      logger.error('Plugin runtime token issuing failed', {}, error as Error);
      throw new Error('Plugin runtime token issuing failed');
    }
  }

  private assertProjectMemberApiKeyPayload(
    payload: Payload
  ): asserts payload is ProjectMemberApiKeyPayload {
    if (!this.isProjectMemberApiKeyPayload(payload)) {
      throw new Error('Invalid project member API key token payload');
    }
  }

  private isProjectMemberApiKeyAccessTokenPayload(
    payload: Payload
  ): payload is ProjectMemberApiKeyAccessTokenPayload {
    return this.isProjectMemberApiKeyPayload(payload) && this.isFutureDateString(payload.expiresAt);
  }

  private assertPluginRuntimePayload(payload: Payload): asserts payload is PluginRuntimePayload {
    if (!this.isPluginRuntimePayload(payload)) {
      throw new Error('Invalid plugin runtime token payload');
    }
  }

  private isPluginRuntimeAccessTokenPayload(
    payload: Payload
  ): payload is PluginRuntimeAccessTokenPayload {
    return this.isPluginRuntimePayload(payload) && this.isFutureDateString(payload.expiresAt);
  }

  private isProjectMemberApiKeyPayload(payload: Payload): payload is ProjectMemberApiKeyPayload {
    const roles = payload.roles;
    const role = Array.isArray(roles) && roles.length === 1 ? roles[0] : undefined;

    return (
      payload.authFlow === 'api_key' &&
      this.isNonEmptyString(payload.userId) &&
      this.isNonEmptyString(payload.projectId) &&
      this.isNonEmptyString(payload.email) &&
      this.isNonEmptyString(payload.fullName) &&
      this.isNonEmptyString(payload.apiKeyId) &&
      role !== undefined &&
      DELEGATED_ACCESS_TOKEN_ROLES.has(role)
    );
  }

  private isPluginRuntimePayload(payload: Payload): payload is PluginRuntimePayload {
    const roles = payload.roles;
    const role = Array.isArray(roles) && roles.length === 1 ? roles[0] : undefined;

    return (
      payload.authFlow === 'plugin' &&
      this.isNonEmptyString(payload.userId) &&
      this.isNonEmptyString(payload.projectId) &&
      this.isNonEmptyString(payload.email) &&
      this.isNonEmptyString(payload.fullName) &&
      this.isNonEmptyString(payload.pluginId) &&
      this.isNonEmptyString(payload.installationId) &&
      role !== undefined &&
      DELEGATED_ACCESS_TOKEN_ROLES.has(role)
    );
  }

  private getProjectMemberApiKeyAccessTokenExpiresAt(): string {
    return this.getDelegatedAccessTokenExpiresAt();
  }

  private getDelegatedAccessTokenExpiresAt(): string {
    return new Date(
      Date.now() + TokenService.DELEGATED_ACCESS_TOKEN_TTL_SECONDS * 1000
    ).toISOString();
  }

  private isFutureDateString(value: unknown): value is string {
    if (typeof value !== 'string') {
      return false;
    }

    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) && timestamp > Date.now();
  }

  private isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
  }

  async refreshToken(refreshToken: string): Promise<AuthResult> {
    try {
      // Better Auth picks the __Secure- name from the base URL scheme alone, so send both names.
      const session = await this.auth.api.getSession({
        headers: new Headers({
          Cookie: `__Secure-refreshToken=${refreshToken}; refreshToken=${refreshToken}`,
        }),
      });

      if (!session) {
        throw new Error('Invalid refresh token');
      }

      const userRole = await this.userManagementService.getUserRole(session.user.id);

      const payload = {
        userId: session.user.id,
        projectId: TokenService.DEFAULT_ORGANIZATION_ID,
        email: session.user.email,
        fullName: session.user.name || session.user.email,
        ...(userRole ? { roles: [userRole] } : {}),
        credentialVersion: await this.getSessionCredentialVersion(session),
      };

      const encryptedToken = await this.cryptoService.encrypt(JSON.stringify(payload));
      return {
        accessToken: encryptedToken,
      };
    } catch (error) {
      logger.error('Token refresh failed', {}, error as Error);
      throw new Error('Token refresh failed');
    }
  }

  /**
   * A password change or reset deletes the existing sessions before it writes the password. The
   * session is read after the version, so none of those sessions gets the version of the new
   * password. A sign-in with the old password at the moment of a change is not covered.
   */
  private async getSessionCredentialVersion({
    user,
    session,
  }: {
    user: { id: string };
    session: { token: string };
  }): Promise<string | undefined> {
    const version = await this.userManagementService.getCredentialVersion(user.id);
    const { internalAdapter } = await this.auth.$context;
    return version && (await internalAdapter.findSession(session.token)) ? version : undefined;
  }

  async revokeToken(token: string): Promise<void> {
    try {
      const cleanToken = token.replace('Bearer ', '');
      const decryptedToken = await this.cryptoService.decrypt(cleanToken);
      const betterAuthTokenPrefix = this.auth.options.advanced?.cookies?.session_token?.attributes
        ?.secure
        ? '__Secure-'
        : '';
      const session = await this.auth.api.getSession({
        headers: new Headers({
          Authorization: `Bearer ${decryptedToken}`,
          Cookie: `${betterAuthTokenPrefix}refreshToken=${decryptedToken}`,
        }),
      });

      if (session) {
        await this.auth.api.signOut({
          headers: new Headers({
            Cookie: `${betterAuthTokenPrefix}refreshToken=${decryptedToken}`,
          }),
        });
      }
    } catch (error) {
      logger.error('Failed to revoke token', {}, error as Error);
      throw new Error('Failed to revoke token');
    }
  }
}
