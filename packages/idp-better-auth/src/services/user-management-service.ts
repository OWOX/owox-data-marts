import { createHash } from 'crypto';
import { createBetterAuthConfig } from '../auth/auth-config.js';
import { MagicLinkService } from './magic-link-service.js';
import { Payload, AddUserCommandResponse } from '@owox/idp-protocol';
import type { Role } from '../types/index.js';
import type { DatabaseStore } from '../store/DatabaseStore.js';
import { logger } from '../logger.js';

export class UserManagementService {
  private static readonly DEFAULT_ORGANIZATION_ID = 'owox_data_marts_organization';
  private static readonly DEFAULT_ORGANIZATION_NAME = 'OWOX Data Marts';
  private static readonly DEFAULT_ORGANIZATION_SLUG = 'owox-data-marts';

  /**
   * Role hierarchy permissions
   * admin can invite: admin, editor, viewer
   * editor can invite: editor, viewer
   * viewer can invite: viewer
   */
  private static readonly roleHierarchy: Record<Role, Role[]> = {
    admin: ['admin', 'editor', 'viewer'],
    editor: ['editor', 'viewer'],
    viewer: ['viewer'],
  };

  constructor(
    private readonly auth: Awaited<ReturnType<typeof createBetterAuthConfig>>,
    private readonly magicLinkService: MagicLinkService,
    private readonly store: DatabaseStore
  ) {}

  async addUserViaMagicLink(username: string): Promise<AddUserCommandResponse> {
    try {
      const { magicLink } = await this.inviteAndCreateStub(username, 'admin');

      return {
        username,
        magicLink,
      };
    } catch (error) {
      logger.error('Error adding user', { username }, error as Error);
      throw new Error(
        `Failed to add user: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * Pre-provision an invitation: generate a magic link, upsert a stub user,
   * then ensure membership with the role. Returns the userId so the caller can
   * attach contexts / role scope before first sign-in. An existing user's role
   * changes at once. A new user gets access after they open the link.
   *
   * Idempotent w.r.t. user creation: re-invites reuse the existing user row
   * and just rotate the magic-link token.
   */
  async inviteAndCreateStub(
    email: string,
    role: Role
  ): Promise<{ userId: string; magicLink: string }> {
    try {
      // Better Auth finds users by the lower-case email, but SQLite compares emails exactly.
      const normalizedEmail = email.toLowerCase();
      // The link comes first because Better Auth validates the email there.
      const magicLink = await this.magicLinkService.generateMagicLink(normalizedEmail);
      const { userId } = await this.store.createUserStub(normalizedEmail);
      await this.ensureUserInDefaultOrganization(userId, role);
      return { userId, magicLink };
    } catch (error) {
      logger.error('Error pre-provisioning invitation', { email, role }, error as Error);
      throw new Error(
        `Failed to prepare invitation: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  async listUsers(): Promise<Payload[]> {
    try {
      const users = await this.store.getUsersForAdmin();

      return users.map((user): Payload => {
        const role: Role = this.isValidRole(user.role) ? user.role : 'viewer';
        return {
          userId: user.id,
          projectId: UserManagementService.DEFAULT_ORGANIZATION_ID,
          email: user.email,
          fullName: user.name || user.email,
          roles: [role],
        };
      });
    } catch (error) {
      logger.error('Error listing users', {}, error as Error);
      throw new Error('Failed to list users');
    }
  }

  async removeUser(userId: string): Promise<void> {
    try {
      await this.store.deleteUserCascade(userId);
    } catch (error) {
      logger.error('Error removing user', { userId }, error as Error);
      throw new Error(
        `Failed to remove user: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  async getUsersForAdmin(): Promise<
    Array<{
      id: string;
      email: string;
      name: string | null;
      role: string;
      createdAt: string;
      updatedAt: string | null;
    }>
  > {
    try {
      return await this.store.getUsersForAdmin();
    } catch (error) {
      logger.error('Error getting users for admin', {}, error as Error);
      throw new Error('Failed to get users for admin');
    }
  }

  async getUserDetails(userId: string): Promise<{
    id: string;
    email: string;
    name: string | null;
    role: string;
    createdAt: string;
    updatedAt: string | null;
    organizationId: string | null;
    hasPassword?: boolean;
  } | null> {
    try {
      const userDetails = await this.store.getUserDetails(userId);
      if (!userDetails) {
        return null;
      }

      const hasPassword = await this.store.userHasPassword(userId);

      return {
        ...userDetails,
        hasPassword,
      };
    } catch (error) {
      logger.error('Error getting user details', { userId }, error as Error);
      throw new Error('Failed to get user details');
    }
  }

  async updateUserName(userId: string, name: string): Promise<void> {
    try {
      await this.store.updateUserName(userId, name);
    } catch (error) {
      logger.error('Error updating user name', { userId, name }, error as Error);
      throw new Error('Failed to update user name');
    }
  }

  async getUserRole(userId: string): Promise<string | null> {
    try {
      return await this.store.getUserRole(UserManagementService.DEFAULT_ORGANIZATION_ID, userId);
    } catch (error) {
      logger.error('Failed to get user role', { userId }, error as Error);
      throw new Error('Failed to get user role');
    }
  }

  /** Changes when the password changes. Undefined for a user without a password. */
  async getCredentialVersion(userId: string): Promise<string | undefined> {
    const { internalAdapter } = await this.auth.$context;
    const account = await internalAdapter.findCredentialAccount(userId);
    return account?.password
      ? createHash('sha256').update(account.password).digest('hex')
      : undefined;
  }

  // ========== Role Permission Methods ==========

  /**
   * Check if current user role can invite target role
   */
  canInviteRole(currentUserRole: Role, targetRole: Role): boolean {
    const allowedRoles = UserManagementService.roleHierarchy[currentUserRole];
    return allowedRoles.includes(targetRole);
  }

  /**
   * Get roles that current user can invite
   */
  getAllowedRolesForInvite(currentUserRole: Role): Role[] {
    return UserManagementService.roleHierarchy[currentUserRole];
  }

  /**
   * Validate if role exists
   */
  isValidRole(role: string): role is Role {
    return ['admin', 'editor', 'viewer'].includes(role);
  }

  /**
   * Get role priority (higher number = more permissions)
   */
  getRolePriority(role: Role): number {
    const priorities: Record<Role, number> = {
      admin: 3,
      editor: 2,
      viewer: 1,
    };
    return priorities[role];
  }

  /**
   * Check if current role has higher or equal priority than target role
   */
  hasHigherOrEqualPriority(currentRole: Role, targetRole: Role): boolean {
    return this.getRolePriority(currentRole) >= this.getRolePriority(targetRole);
  }

  /**
   * Reset user password (admin-only operation)
   * Clears existing password, revokes sessions and earlier magic links, and generates new magic link
   *
   * Session handling:
   * - Resetting another user's password revokes ALL of that user's sessions.
   * - Resetting your own password (self-reset) revokes every OTHER session but
   *   keeps the acting session valid, provided `currentSessionToken` is given.
   *   Without it we fall back to revoking all sessions to stay fail-safe.
   */
  async resetUserPassword(
    userId: string,
    adminUserId: string,
    currentSessionToken?: string
  ): Promise<{ magicLink: string }> {
    try {
      const adminRole = await this.getUserRole(adminUserId);
      if (adminRole !== 'admin') {
        throw new Error('Only administrators can reset user passwords');
      }

      const user = await this.store.getUserDetails(userId);
      if (!user) {
        throw new Error(`User ${userId} not found`);
      }

      if (!user.organizationId || !this.isValidRole(user.role)) {
        throw new Error(`User ${userId} has invalid or missing role`);
      }

      const revokeSessions = () =>
        userId === adminUserId && currentSessionToken
          ? this.store.revokeOtherUserSessions(userId, currentSessionToken)
          : this.store.revokeUserSessions(userId);

      // Old sessions must be gone before the account has no password.
      await revokeSessions();
      await this.store.revokeMagicLinks(user.email);

      // Generate the magic link before clearing the password so a failure here
      // can't leave the user password-less and without a way back in.
      const { magicLink } = await this.inviteAndCreateStub(user.email, user.role);

      await this.store.clearUserPassword(userId);
      // A sign-in can create a session while the old password is still valid.
      await revokeSessions();

      logger.info('Password reset initiated', {
        userEmail: user.email,
        userId,
        userRole: user.role,
        adminUserId,
      });

      return { magicLink };
    } catch (error) {
      logger.error('Error resetting user password', { userId, adminUserId }, error as Error);
      throw new Error(
        `Failed to reset password: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * Ensure user is added to default organization with specified role
   * Creates organization if it doesn't exist
   */
  async ensureUserInDefaultOrganization(userId: string, role: Role): Promise<void> {
    try {
      const defaultOrg = {
        id: UserManagementService.DEFAULT_ORGANIZATION_ID,
        name: UserManagementService.DEFAULT_ORGANIZATION_NAME,
        slug: UserManagementService.DEFAULT_ORGANIZATION_SLUG,
      } as const;

      if (!(await this.store.defaultOrganizationExists(defaultOrg.slug))) {
        await this.store.createDefaultOrganizationForUser(defaultOrg, userId, role);
      } else {
        await this.store.addUserToOrganization(defaultOrg.id, userId, role);
      }
    } catch (error) {
      logger.error('Error ensuring user in default organization', { userId, role }, error as Error);
      throw new Error(
        `Failed to add user to organization: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }
}
