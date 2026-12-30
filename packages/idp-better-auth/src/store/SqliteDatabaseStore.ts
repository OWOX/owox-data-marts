import { randomUUID } from 'crypto';
import type {
  AdminUserDetailsView,
  AdminUserView,
  Role,
  DatabaseOperationResult,
  DatabaseUser,
} from '../types/index.js';
import { type DatabaseStore, magicLinkValue, USER_ROLE_SQL } from './DatabaseStore.js';
import { logger } from '../logger.js';

type SqliteRunResult = { changes?: number };
type SqliteStmt = {
  get: (...args: unknown[]) => unknown;
  all: (...args: unknown[]) => unknown[];
  run: (...args: unknown[]) => SqliteRunResult;
};
type SqliteDb = {
  prepare: (sql: string) => SqliteStmt;
  pragma?: (p: string) => void;
  close?: () => void;
};

export class SqliteDatabaseStore implements DatabaseStore {
  private db?: SqliteDb;

  constructor(private readonly dbPath: string) {}

  async connect(): Promise<void> {
    if (this.db) return;
    const { default: DatabaseCtor } = await import('better-sqlite3');
    this.db = new (DatabaseCtor as unknown as new (filename: string, opts?: unknown) => SqliteDb)(
      this.dbPath,
      { fileMustExist: false }
    );
    // Ensure sane defaults
    try {
      this.db.pragma?.('journal_mode = WAL');
    } catch {
      // noop
    }
  }

  private getDb(): SqliteDb {
    if (!this.db) throw new Error('SqliteDatabaseStore is not connected');
    return this.db;
  }

  private generateId(): string {
    return randomUUID();
  }

  async shutdown(): Promise<void> {
    try {
      (this.db as { close?: () => void } | undefined)?.close?.();
    } catch (error) {
      logger.error('Failed to close SQLite database', {}, error as Error);
    } finally {
      this.db = undefined;
    }
  }

  async getAdapter(): Promise<unknown> {
    await this.connect();
    return this.getDb();
  }

  async ensureVerificationIdLength(): Promise<void> {
    // SQLite does not enforce VARCHAR lengths.
  }

  async isHealthy(): Promise<boolean> {
    try {
      await this.connect();
      this.getDb().prepare('SELECT 1').get();
      return true;
    } catch {
      return false;
    }
  }

  async cleanupExpiredSessions(): Promise<DatabaseOperationResult> {
    await this.connect();
    const stmt = this.getDb().prepare('DELETE FROM session WHERE expiresAt < datetime("now")');
    const result = stmt.run();
    return { changes: Number(result.changes ?? 0) };
  }

  async getUserCount(): Promise<number> {
    await this.connect();
    const row = this.getDb().prepare('SELECT COUNT(*) as count FROM user').get() as {
      count: number;
    };
    return row?.count ?? 0;
  }

  async getUsers(): Promise<DatabaseUser[]> {
    await this.connect();
    const stmt = this.getDb().prepare(
      'SELECT id, email, name, createdAt FROM user ORDER BY createdAt DESC'
    );
    return stmt.all() as DatabaseUser[];
  }

  async getUserById(userId: string): Promise<DatabaseUser | null> {
    await this.connect();
    const stmt = this.getDb().prepare('SELECT id, email, name, createdAt FROM user WHERE id = ?');
    const row = stmt.get(userId) as DatabaseUser | undefined;
    return row ?? null;
  }

  async getUserByEmail(email: string): Promise<DatabaseUser | null> {
    await this.connect();
    const stmt = this.getDb().prepare(
      'SELECT id, email, name, createdAt FROM user WHERE email = ?'
    );
    const row = stmt.get(email) as DatabaseUser | undefined;
    return row ?? null;
  }

  async createUserStub(
    email: string,
    name?: string
  ): Promise<{ userId: string; created: boolean }> {
    await this.connect();

    const existing = this.getDb().prepare('SELECT id FROM user WHERE email = ?').get(email) as
      | { id: string }
      | undefined;
    if (existing) {
      return { userId: existing.id, created: false };
    }

    const userId = this.generateId();
    const now = new Date().toISOString();
    this.getDb()
      .prepare(
        'INSERT INTO user (id, email, emailVerified, name, createdAt, updatedAt) VALUES (?, ?, 0, ?, ?, ?)'
      )
      .run(userId, email, name ?? '', now, now);
    return { userId, created: true };
  }

  async userHasPassword(userId: string): Promise<boolean> {
    await this.connect();
    try {
      const stmt = this.getDb().prepare(
        "SELECT password FROM account WHERE userId = ? AND providerId = 'credential'"
      );
      const row = stmt.get(userId) as { password?: string } | undefined;
      logger.debug('Checking user password', { userId, hasPassword: !!row?.password });
      return !!(row?.password && row.password.length > 0);
    } catch (e) {
      logger.error('Error checking user password', { userId }, e as Error);
      return false;
    }
  }

  async clearUserPassword(userId: string): Promise<void> {
    await this.connect();
    this.getDb()
      .prepare("DELETE FROM account WHERE userId = ? AND providerId = 'credential'")
      .run(userId);
  }

  async revokeUserSessions(userId: string): Promise<void> {
    await this.connect();
    this.getDb().prepare('DELETE FROM session WHERE userId = ?').run(userId);
  }

  async revokeOtherUserSessions(userId: string, exceptSessionToken: string): Promise<void> {
    await this.connect();
    this.getDb()
      .prepare('DELETE FROM session WHERE userId = ? AND token != ?')
      .run(userId, exceptSessionToken);
  }

  async revokeMagicLinks(email: string): Promise<void> {
    await this.connect();
    this.getDb().prepare('DELETE FROM verification WHERE value = ?').run(magicLinkValue(email));
  }

  async revokeUnverifiedUserSessions(): Promise<void> {
    await this.connect();
    this.getDb()
      .prepare('DELETE FROM session WHERE userId IN (SELECT id FROM user WHERE emailVerified = 0)')
      .run();
  }

  async updateUserName(userId: string, name: string): Promise<void> {
    await this.connect();
    const stmt = this.getDb().prepare('UPDATE user SET name = ? WHERE id = ?');
    const res = stmt.run(name, userId);
    if (!res.changes) throw new Error(`User ${userId} not found or not updated`);
  }

  async deleteUserCascade(userId: string): Promise<DatabaseOperationResult> {
    await this.connect();
    try {
      try {
        this.getDb().prepare('DELETE FROM session WHERE userId = ?').run(userId);
      } catch (error) {
        // Continue the cascade, but a failed session removal is security-relevant
        // (orphaned sessions could outlive the user) — log rather than swallow.
        logger.error('Failed to delete user sessions during cascade', { userId }, error as Error);
      }
      try {
        this.getDb().prepare('DELETE FROM account WHERE userId = ?').run(userId);
      } catch (error) {
        logger.error('Failed to delete user accounts during cascade', { userId }, error as Error);
      }
      try {
        this.getDb().prepare('DELETE FROM member WHERE userId = ?').run(userId);
      } catch (error) {
        logger.error(
          'Failed to delete user memberships during cascade',
          { userId },
          error as Error
        );
      }
      try {
        const user = await this.getUserById(userId);
        if (user) await this.revokeMagicLinks(user.email);
      } catch (error) {
        logger.error(
          'Failed to delete user magic links during cascade',
          { userId },
          error as Error
        );
      }
      const res = this.getDb().prepare('DELETE FROM user WHERE id = ?').run(userId);
      if (!res.changes) throw new Error(`User ${userId} not found`);
      return { changes: Number(res.changes ?? 0) };
    } catch (e) {
      throw new Error(
        `Failed to delete user ${userId}: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  }

  async defaultOrganizationExists(slug: string): Promise<boolean> {
    await this.connect();
    const stmt = this.getDb().prepare('SELECT id FROM organization WHERE slug = ? LIMIT 1');
    const row = stmt.get(slug) as { id: string } | undefined;
    return !!row;
  }

  async createDefaultOrganizationForUser(
    org: { id: string; name: string; slug: string },
    userId: string,
    role: Role
  ): Promise<void> {
    await this.connect();
    const now = new Date().toISOString();
    try {
      this.getDb()
        .prepare(
          'INSERT INTO organization (id, name, slug, metadata, createdAt) VALUES (?, ?, ?, ?, ?)'
        )
        .run(
          org.id,
          org.name,
          org.slug,
          JSON.stringify({ isDefault: true, createdBy: userId }),
          now
        );

      this.getDb()
        .prepare(
          'INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)'
        )
        .run(this.generateId(), org.id, userId, role, now);
    } catch (err) {
      const msg = String(err);
      if (msg.includes('UNIQUE constraint failed') || msg.includes('already exists')) {
        await this.addUserToOrganization(org.id, userId, role);
        return;
      }
      throw err;
    }
  }

  async addUserToOrganization(orgId: string, userId: string, role: Role): Promise<void> {
    await this.connect();
    const existing = this.getDb()
      .prepare('SELECT role FROM member WHERE userId = ? AND organizationId = ?')
      .get(userId, orgId) as { role: string } | undefined;

    if (existing) {
      this.getDb()
        .prepare('UPDATE member SET role = ? WHERE userId = ? AND organizationId = ?')
        .run(role, userId, orgId);
    } else {
      const now = new Date().toISOString();
      this.getDb()
        .prepare(
          'INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)'
        )
        .run(this.generateId(), orgId, userId, role, now);
    }
  }

  async getUserRole(orgId: string, userId: string): Promise<string | null> {
    await this.connect();
    const row = this.getDb().prepare(USER_ROLE_SQL).get(userId, orgId) as
      | { role: string }
      | undefined;
    return row?.role ?? null;
  }

  async getUsersForAdmin(): Promise<AdminUserView[]> {
    await this.connect();
    const stmt = this.getDb().prepare(
      `SELECT 
        u.id, u.email, u.name, u.createdAt, u.updatedAt,
        COALESCE(m.role, 'viewer') as role
       FROM user u
       LEFT JOIN member m ON u.id = m.userId
       ORDER BY u.createdAt DESC`
    );
    return stmt.all() as AdminUserView[];
  }

  async getUserDetails(userId: string): Promise<AdminUserDetailsView | null> {
    await this.connect();
    const stmt = this.getDb().prepare(
      `SELECT 
        u.id, u.email, u.name, u.createdAt, u.updatedAt,
        COALESCE(m.role, 'viewer') as role,
        m.organizationId
       FROM user u
       LEFT JOIN member m ON u.id = m.userId
       WHERE u.id = ?`
    );
    const row = stmt.get(userId) as AdminUserDetailsView | undefined;
    return row ?? null;
  }
}
