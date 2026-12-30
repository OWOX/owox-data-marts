import { randomUUID } from 'crypto';
import { Logger, LoggerFactory } from '@owox/internal-helpers';
import type {
  DatabaseOperationResult,
  DatabaseUser,
  AdminUserDetailsView,
  AdminUserView,
  Role,
} from '../types/index.js';
import { type DatabaseStore, magicLinkValue, USER_ROLE_SQL } from './DatabaseStore.js';

type MysqlExecResult = { affectedRows?: number };
type MysqlExecute = (
  sql: string,
  params?: unknown[]
) => Promise<[Array<Record<string, unknown>> | MysqlExecResult, unknown]>;
type MysqlConnection = {
  execute: MysqlExecute;
  beginTransaction: () => Promise<void>;
  commit: () => Promise<void>;
  release: () => void;
  destroy: () => void;
};
type MysqlPool = {
  query: (sql: string, params?: unknown[]) => Promise<[Array<Record<string, unknown>>, unknown]>;
  execute: MysqlExecute;
  getConnection: () => Promise<MysqlConnection>;
  end?: () => Promise<void>;
};

function isDuplicateEntry(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'ER_DUP_ENTRY';
}

export interface MysqlConnectionConfig {
  host: string;
  user: string;
  password: string;
  database: string;
  port?: number;
  ssl?: unknown;
}

export class MysqlDatabaseStore implements DatabaseStore {
  private pool?: MysqlPool;
  private readonly logger: Logger;

  constructor(private readonly config: MysqlConnectionConfig) {
    this.logger = LoggerFactory.createNamedLogger('BetterAuthMysqlDatabaseStore');
  }

  private async getPool(): Promise<MysqlPool> {
    if (this.pool) return this.pool;

    try {
      const mysql = await import('mysql2/promise');

      this.pool = (
        mysql as { default: { createPool: (config: unknown) => unknown } }
      ).default.createPool({
        host: this.config.host,
        user: this.config.user,
        password: this.config.password,
        database: this.config.database,
        port: this.config.port || 3306,
        waitForConnections: true,
        connectionLimit: 10,
        queueLimit: 0,
        ssl: this.config.ssl,
        allowPublicKeyRetrieval: true,
      }) as MysqlPool;
    } catch (error) {
      this.logger.error('Failed to initialize MySQL pool', { error });
      throw new Error('mysql2 is required for MySQL support. Install it with: npm install mysql2');
    }

    return this.pool;
  }

  private toIso(val: unknown): string | null {
    if (val == null) return null;
    if (val instanceof Date) return val.toISOString();
    return String(val);
  }

  private generateId(): string {
    return randomUUID();
  }

  async isHealthy(): Promise<boolean> {
    try {
      const pool = await this.getPool();
      await pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async cleanupExpiredSessions(): Promise<DatabaseOperationResult> {
    const pool = await this.getPool();
    const [result] = (await pool.execute('DELETE FROM session WHERE expiresAt < NOW()')) as [
      MysqlExecResult,
      unknown,
    ];
    return { changes: Number((result as MysqlExecResult)?.affectedRows ?? 0) };
  }

  async getUserCount(): Promise<number> {
    const pool = await this.getPool();
    const [rows] = (await pool.query('SELECT COUNT(*) as count FROM user')) as [
      Array<Record<string, unknown>>,
      unknown,
    ];
    const row = rows[0] as Record<string, unknown> & { count?: number };
    return row?.count ?? 0;
  }

  async getUsers(): Promise<DatabaseUser[]> {
    const pool = await this.getPool();
    const [rows] = (await pool.query(
      'SELECT id, email, name, createdAt FROM user ORDER BY createdAt DESC'
    )) as [Array<Record<string, unknown>>, unknown];
    return (rows as Array<Record<string, unknown>>).map((r: Record<string, unknown>) => ({
      id: String(r.id),
      email: String(r.email),
      name: r.name != null ? String(r.name) : undefined,
      createdAt: this.toIso(r.createdAt) ?? undefined,
    }));
  }

  async getUserById(userId: string): Promise<DatabaseUser | null> {
    const pool = await this.getPool();
    const [rows] = (await pool.execute(
      'SELECT id, email, name, createdAt FROM user WHERE id = ? LIMIT 1',
      [userId]
    )) as [Array<Record<string, unknown>>, unknown];
    const r = (rows as Array<Record<string, unknown>>)[0];
    if (!r) return null;
    return {
      id: String(r.id),
      email: String(r.email),
      name: r.name != null ? String(r.name) : undefined,
      createdAt: this.toIso(r.createdAt) ?? undefined,
    };
  }

  async getUserByEmail(email: string): Promise<DatabaseUser | null> {
    const pool = await this.getPool();
    const [rows] = (await pool.execute(
      'SELECT id, email, name, createdAt FROM user WHERE email = ? LIMIT 1',
      [email]
    )) as [Array<Record<string, unknown>>, unknown];
    const r = (rows as Array<Record<string, unknown>>)[0];
    if (!r) return null;
    return {
      id: String(r.id),
      email: String(r.email),
      name: r.name != null ? String(r.name) : undefined,
      createdAt: this.toIso(r.createdAt) ?? undefined,
    };
  }

  async createUserStub(
    email: string,
    name?: string
  ): Promise<{ userId: string; created: boolean }> {
    const pool = await this.getPool();

    const [existingRows] = (await pool.execute('SELECT id FROM user WHERE email = ? LIMIT 1', [
      email,
    ])) as [Array<Record<string, unknown>>, unknown];
    const existing = (existingRows as Array<Record<string, unknown>>)[0];
    if (existing) {
      return { userId: String(existing.id), created: false };
    }

    const userId = randomUUID();
    const now = new Date();
    try {
      await pool.execute(
        'INSERT INTO user (id, email, emailVerified, name, createdAt, updatedAt) VALUES (?, ?, 0, ?, ?, ?)',
        [userId, email, name ?? '', now, now]
      );
    } catch (error) {
      const winner = isDuplicateEntry(error) ? await this.getUserByEmail(email) : null;
      if (!winner) throw error;
      return { userId: winner.id, created: false };
    }
    return { userId, created: true };
  }

  async userHasPassword(userId: string): Promise<boolean> {
    const pool = await this.getPool();
    try {
      const [rows] = (await pool.execute(
        "SELECT password FROM account WHERE userId = ? AND providerId = 'credential' LIMIT 1",
        [userId]
      )) as [Array<Record<string, unknown>>, unknown];
      const r = (rows as Array<Record<string, unknown>>)[0];
      return !!(r?.password && String(r.password).length > 0);
    } catch {
      return false;
    }
  }

  async clearUserPassword(userId: string): Promise<void> {
    const pool = await this.getPool();
    await pool.execute("DELETE FROM account WHERE userId = ? AND providerId = 'credential'", [
      userId,
    ]);
  }

  async revokeUserSessions(userId: string): Promise<void> {
    const pool = await this.getPool();
    await pool.execute('DELETE FROM session WHERE userId = ?', [userId]);
  }

  async revokeOtherUserSessions(userId: string, exceptSessionToken: string): Promise<void> {
    const pool = await this.getPool();
    await pool.execute('DELETE FROM session WHERE userId = ? AND token != ?', [
      userId,
      exceptSessionToken,
    ]);
  }

  async revokeMagicLinks(email: string): Promise<void> {
    const pool = await this.getPool();
    await pool.execute('DELETE FROM verification WHERE value = ?', [magicLinkValue(email)]);
  }

  async revokeUnverifiedUserSessions(): Promise<void> {
    const pool = await this.getPool();
    await pool.execute(
      'DELETE FROM session WHERE userId IN (SELECT id FROM user WHERE emailVerified = 0)'
    );
  }

  async updateUserName(userId: string, name: string): Promise<void> {
    const pool = await this.getPool();
    const [res] = (await pool.execute('UPDATE user SET name = ? WHERE id = ?', [name, userId])) as [
      MysqlExecResult,
      unknown,
    ];
    if (!(res as MysqlExecResult)?.affectedRows)
      throw new Error(`User ${userId} not found or not updated`);
  }

  async deleteUserCascade(userId: string): Promise<DatabaseOperationResult> {
    const pool = await this.getPool();
    try {
      try {
        await pool.execute('DELETE FROM session WHERE userId = ?', [userId]);
      } catch (error) {
        // Continue the cascade, but a failed session removal is security-relevant
        // (orphaned sessions could outlive the user) — log rather than swallow.
        this.logger.error('Failed to delete user sessions during cascade', { userId, error });
      }
      try {
        await pool.execute('DELETE FROM account WHERE userId = ?', [userId]);
      } catch (error) {
        this.logger.error('Failed to delete user accounts during cascade', { userId, error });
      }
      try {
        await pool.execute('DELETE FROM member WHERE userId = ?', [userId]);
      } catch (error) {
        this.logger.error('Failed to delete user memberships during cascade', { userId, error });
      }
      try {
        const user = await this.getUserById(userId);
        if (user) await this.revokeMagicLinks(user.email);
      } catch (error) {
        this.logger.error('Failed to delete user magic links during cascade', { userId, error });
      }
      const [res] = (await pool.execute('DELETE FROM user WHERE id = ?', [userId])) as [
        MysqlExecResult,
        unknown,
      ];
      if (!(res as MysqlExecResult)?.affectedRows) throw new Error(`User ${userId} not found`);
      return { changes: Number((res as MysqlExecResult).affectedRows ?? 0) };
    } catch (e) {
      throw new Error(
        `Failed to delete user ${userId}: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  }

  async defaultOrganizationExists(slug: string): Promise<boolean> {
    const pool = await this.getPool();
    const [rows] = (await pool.execute('SELECT id FROM organization WHERE slug = ? LIMIT 1', [
      slug,
    ])) as [Array<Record<string, unknown>>, unknown];
    return (rows as Array<Record<string, unknown>>).length > 0;
  }

  async createDefaultOrganizationForUser(
    org: { id: string; name: string; slug: string },
    userId: string,
    role: Role
  ): Promise<void> {
    const pool = await this.getPool();
    const now = new Date();
    try {
      await pool.execute(
        'INSERT INTO organization (id, name, slug, metadata, createdAt) VALUES (?, ?, ?, ?, ?)',
        [org.id, org.name, org.slug, JSON.stringify({ isDefault: true, createdBy: userId }), now]
      );
    } catch (error) {
      if (!isDuplicateEntry(error)) throw error;
    }
    await this.addUserToOrganization(org.id, userId, role);
  }

  async addUserToOrganization(orgId: string, userId: string, role: Role): Promise<void> {
    const pool = await this.getPool();
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      // `member` has no unique key, so parallel calls for one user must wait for each other here.
      const [users] = (await connection.execute('SELECT id FROM user WHERE id = ? FOR UPDATE', [
        userId,
      ])) as [Array<Record<string, unknown>>, unknown];
      if (users.length === 0) throw new Error(`User ${userId} no longer exists`);
      const [rows] = (await connection.execute(
        'SELECT role FROM member WHERE userId = ? AND organizationId = ?',
        [userId, orgId]
      )) as [Array<Record<string, unknown>>, unknown];
      if ((rows as Array<Record<string, unknown>>).length > 0) {
        await connection.execute(
          'UPDATE member SET role = ? WHERE userId = ? AND organizationId = ?',
          [role, userId, orgId]
        );
      } else {
        const now = new Date();
        await connection.execute(
          'INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)',
          [this.generateId(), orgId, userId, role, now]
        );
      }
      await connection.commit();
    } catch (error) {
      // Closing the connection also rolls back. After a failover the server can be read-only, so a
      // failed connection must not go back to the pool.
      connection.destroy();
      throw error;
    } finally {
      connection.release();
    }
  }

  async getUserRole(orgId: string, userId: string): Promise<string | null> {
    const pool = await this.getPool();
    const [rows] = (await pool.execute(USER_ROLE_SQL, [userId, orgId])) as [
      Array<Record<string, unknown>>,
      unknown,
    ];
    const list = rows as Array<Record<string, unknown>>;
    if (list.length === 0) return null;
    const first = list[0] as Record<string, unknown>;
    return String(first.role);
  }

  async getUsersForAdmin(): Promise<AdminUserView[]> {
    const pool = await this.getPool();
    const [rows] = (await pool.query(
      `SELECT 
        u.id, u.email, u.name, u.createdAt, u.updatedAt,
        COALESCE(m.role, 'viewer') as role
       FROM user u
       LEFT JOIN member m ON u.id = m.userId
       ORDER BY u.createdAt DESC`
    )) as [Array<Record<string, unknown>>, unknown];
    return (rows as Array<Record<string, unknown>>).map((r: Record<string, unknown>) => ({
      id: String(r.id),
      email: String(r.email),
      name: r.name != null ? String(r.name) : null,
      role: String(r.role),
      createdAt: this.toIso(r.createdAt) ?? '',
      updatedAt: this.toIso(r.updatedAt),
    }));
  }

  async getUserDetails(userId: string): Promise<AdminUserDetailsView | null> {
    const pool = await this.getPool();
    const [rows] = (await pool.execute(
      `SELECT 
        u.id, u.email, u.name, u.createdAt, u.updatedAt,
        COALESCE(m.role, 'viewer') as role,
        m.organizationId
       FROM user u
       LEFT JOIN member m ON u.id = m.userId
       WHERE u.id = ?`,
      [userId]
    )) as [Array<Record<string, unknown>>, unknown];
    const r = (rows as Array<Record<string, unknown>>)[0];
    if (!r) return null;
    return {
      id: String(r.id),
      email: String(r.email),
      name: r.name != null ? String(r.name) : null,
      role: String(r.role),
      createdAt: this.toIso(r.createdAt) ?? '',
      updatedAt: this.toIso(r.updatedAt),
      organizationId: r.organizationId != null ? String(r.organizationId) : null,
    };
  }

  async shutdown(): Promise<void> {
    if (this.pool && typeof this.pool.end === 'function') {
      try {
        await this.pool.end();
      } catch (error) {
        this.logger.error('Failed to close MySQL pool', { error });
      } finally {
        this.pool = undefined;
      }
    }
  }

  async getAdapter(): Promise<unknown> {
    return await this.getPool();
  }

  async ensureVerificationIdLength(): Promise<void> {
    const pool = await this.getPool();
    const [[column]] = await pool.query(
      `SELECT CHARACTER_MAXIMUM_LENGTH AS len FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'verification' AND COLUMN_NAME = 'id'`
    );
    // Better Auth 1.7 writes 43-character lock ids (e.g. on a first magic-link sign-in of an
    // unverified user), but its MySQL migrations create verification.id as VARCHAR(36).
    if (column && Number(column.len) < 255) {
      await pool.query('ALTER TABLE verification MODIFY id VARCHAR(255) NOT NULL');
    }
  }
}
