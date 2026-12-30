import type { AdminUserDetailsView, AdminUserView, Role } from '../types/index.js';
import { DatabaseOperationResult, DatabaseUser } from '../types/index.js';

export const USER_ROLE_SQL = `
  SELECT m.role FROM member m
  JOIN user u ON u.id = m.userId
  WHERE m.userId = ? AND m.organizationId = ? AND u.emailVerified = 1
  LIMIT 1`;

/** What Better Auth saves in `verification.value` for a magic link of this email. */
export function magicLinkValue(email: string): string {
  return JSON.stringify({ type: 'magic-link', email: email.toLowerCase() });
}

export interface DatabaseStore {
  // Generic health/maintenance
  isHealthy(): Promise<boolean>;
  cleanupExpiredSessions(): Promise<DatabaseOperationResult>;
  getUserCount(): Promise<number>;
  shutdown(): Promise<void>;

  // Expose underlying DB adapter (pool/connection) for Better Auth
  getAdapter(): Promise<unknown>;
  // Runs after Better Auth's migrations: widens verification.id where they size it too small.
  ensureVerificationIdLength(): Promise<void>;

  // Users
  getUsers(): Promise<DatabaseUser[]>;
  getUserById(userId: string): Promise<DatabaseUser | null>;
  getUserByEmail(email: string): Promise<DatabaseUser | null>;
  updateUserName(userId: string, name: string): Promise<void>;
  deleteUserCascade(userId: string): Promise<DatabaseOperationResult>;
  userHasPassword(userId: string): Promise<boolean>;
  clearUserPassword(userId: string): Promise<void>;
  revokeUserSessions(userId: string): Promise<void>;
  /**
   * Revoke every session for the user except the one identified by
   * `exceptSessionToken`. Used for self-service password resets where the
   * acting session must stay valid while all other sessions are invalidated.
   */
  revokeOtherUserSessions(userId: string, exceptSessionToken: string): Promise<void>;
  /** Deletes the magic links of this email that nobody opened. */
  revokeMagicLinks(email: string): Promise<void>;
  /** An unverified account cannot sign in, but it can have a session from before version 0.50.0. */
  revokeUnverifiedUserSessions(): Promise<void>;

  /**
   * Pre-provision a user record for a pending invitation. If a user with the
   * given email already exists, returns that user's id unchanged (idempotent,
   * so repeated invites and re-invitations do not create duplicates).
   *
   * The stub is created with `emailVerified = false`; Better Auth will flip it
   * to `true` on the first successful magic-link verification. Callers must
   * not rely on the presence of this row for authentication — it only exists
   * so the application can attach authorization scope before sign-in.
   *
   * Returns `{ userId, created }` where `created` is true when a fresh row was
   * inserted and false when the user already existed.
   */
  createUserStub(email: string, name?: string): Promise<{ userId: string; created: boolean }>;

  // Organization and roles
  defaultOrganizationExists(slug: string): Promise<boolean>;
  createDefaultOrganizationForUser(
    org: { id: string; name: string; slug: string },
    userId: string,
    role: Role
  ): Promise<void>;
  addUserToOrganization(orgId: string, userId: string, role: Role): Promise<void>;
  /** The saved role works only after the user opened a magic link (`emailVerified`); null before. */
  getUserRole(orgId: string, userId: string): Promise<string | null>;

  // Admin views
  getUsersForAdmin(): Promise<AdminUserView[]>;
  getUserDetails(userId: string): Promise<AdminUserDetailsView | null>;
}
