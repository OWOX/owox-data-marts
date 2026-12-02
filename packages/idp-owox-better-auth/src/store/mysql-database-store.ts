import { createHash, randomUUID } from 'node:crypto';
import type { ProjectMember } from '@owox/idp-protocol';
import { createServiceLogger } from '../core/logger.js';
import { MAX_USER_SIGNALS, USER_SIGNAL_RECOUNT_MS } from '../types/index.js';
import type {
  DatabaseAccount,
  DatabaseOperationResult,
  DatabaseUser,
  OnboardingAnswer,
  UserSignal,
  UserSignalInput,
} from '../types/index.js';
import {
  parseSerializedAuthFlowParams,
  serializeAuthFlowParams,
  type AuthFlowParams,
} from '../utils/request-utils.js';
import type { DatabaseStore } from './database-store.js';
import { StoreResult } from './store-result.js';

type MysqlExecResult = { affectedRows?: number };
type MysqlPool = {
  query: (sql: string, params?: unknown[]) => Promise<[Array<Record<string, unknown>>, unknown]>;
  execute: (
    sql: string,
    params?: unknown[]
  ) => Promise<[Array<Record<string, unknown>> | MysqlExecResult, unknown]>;
  end?: () => Promise<void>;
};

export interface MysqlConnectionConfig {
  host: string;
  user: string;
  password: string;
  database: string;
  port?: number;
  ssl?: unknown;
}

/**
 * MySQL-backed DatabaseStore implementation.
 */
export class MysqlDatabaseStore implements DatabaseStore {
  private pool?: MysqlPool;
  private readonly logger = createServiceLogger(MysqlDatabaseStore.name);
  private authTableReady = false;
  private projectTablesReady = false;
  private onboardingTableReady = false;
  private userProjectOnboardingTableReady = false;
  private userSignalTableReady = false;

  constructor(private readonly config: MysqlConnectionConfig) {}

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
      }) as MysqlPool;
    } catch (error) {
      this.logger.error(
        'Failed to initialize MySQL pool',
        undefined,
        error instanceof Error ? error : undefined
      );
      throw new Error('mysql2 is required for MySQL support. Install it with: npm install mysql2');
    }

    return this.pool;
  }

  private toIso(val: unknown): string | undefined {
    if (val == null) return undefined;
    if (val instanceof Date) return val.toISOString();
    try {
      const parsed = new Date(String(val));
      if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
    } catch {
      // ignore parse errors
    }
    return String(val);
  }

  private toBoolean(val: unknown): boolean | undefined {
    if (val == null) return undefined;
    if (typeof val === 'boolean') return val;
    if (typeof val === 'number') return val !== 0;
    if (val instanceof Date) return true;

    if (val instanceof Uint8Array) {
      return val.length > 0 ? val[0] !== 0 : undefined;
    }

    if (typeof val === 'string') {
      const normalized = val.trim().toLowerCase();
      if (!normalized) return undefined;
      if (['1', 'true', 't', 'yes', 'y'].includes(normalized)) return true;
      if (['0', 'false', 'f', 'no', 'n'].includes(normalized)) return false;
      if (!Number.isNaN(Date.parse(normalized))) return true;
    }

    return undefined;
  }

  private mapUser(row: Record<string, unknown>): DatabaseUser {
    const lastLoginMethod = row.lastLoginMethod ?? row.last_login_method;
    const firstLoginMethod = row.firstLoginMethod ?? row.first_login_method;
    const biUserId = row.biUserId ?? row.bi_user_id;
    return {
      id: String(row.id),
      email: String(row.email),
      emailVerified: this.toBoolean(row.emailVerified),
      name: row.name != null ? String(row.name) : undefined,
      image: row.image != null ? String(row.image) : null,
      lastLoginMethod: lastLoginMethod != null ? String(lastLoginMethod) : undefined,
      firstLoginMethod: firstLoginMethod != null ? String(firstLoginMethod) : undefined,
      biUserId: biUserId != null ? String(biUserId) : undefined,
      createdAt: this.toIso(row.createdAt),
    };
  }

  private mapAccount(row: Record<string, unknown>): DatabaseAccount {
    return {
      id: String(row.id),
      accountId: String(row.accountId),
      providerId: String(row.providerId),
      userId: String(row.userId),
      createdAt: this.toIso(row.createdAt),
    };
  }

  async initialize(): Promise<void> {
    const pool = await this.getPool();
    await this.ensureAuthStatesTable(pool);
  }

  async isHealthy(): Promise<boolean> {
    try {
      const pool = await this.getPool();
      await pool.query('SELECT 1');
      await this.ensureAuthStatesTable(pool);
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

  async getUserById(userId: string): Promise<DatabaseUser | null> {
    const pool = await this.getPool();
    const [rows] = (await pool.execute('SELECT * FROM user WHERE id = ? LIMIT 1', [userId])) as [
      Array<Record<string, unknown>>,
      unknown,
    ];
    const row = (rows as Array<Record<string, unknown>>)[0];
    return row ? this.mapUser(row) : null;
  }

  async getUserByBiUserId(biUserId: string): Promise<DatabaseUser | null> {
    const pool = await this.getPool();
    const [rows] = (await pool.execute('SELECT * FROM user WHERE biUserId = ? LIMIT 1', [
      biUserId,
    ])) as [Array<Record<string, unknown>>, unknown];
    const row = (rows as Array<Record<string, unknown>>)[0];
    return row ? this.mapUser(row) : null;
  }

  async getUserByEmail(email: string): Promise<DatabaseUser | null> {
    const pool = await this.getPool();
    const [rows] = (await pool.execute('SELECT * FROM user WHERE LOWER(email) = LOWER(?) LIMIT 1', [
      email,
    ])) as [Array<Record<string, unknown>>, unknown];
    const row = (rows as Array<Record<string, unknown>>)[0];
    return row ? this.mapUser(row) : null;
  }

  async getAccountByUserId(userId: string): Promise<DatabaseAccount | null> {
    const pool = await this.getPool();
    const [rows] = (await pool.execute(
      'SELECT id, accountId, providerId, userId, createdAt FROM account WHERE userId = ? ORDER BY updatedAt DESC LIMIT 1',
      [userId]
    )) as [Array<Record<string, unknown>>, unknown];
    const row = (rows as Array<Record<string, unknown>>)[0];
    return row ? this.mapAccount(row) : null;
  }

  async getAccountsByUserId(userId: string): Promise<DatabaseAccount[]> {
    const pool = await this.getPool();
    const [rows] = (await pool.execute(
      'SELECT id, accountId, providerId, userId, createdAt FROM account WHERE userId = ? ORDER BY updatedAt DESC',
      [userId]
    )) as [Array<Record<string, unknown>>, unknown];
    return (rows as Array<Record<string, unknown>>).map(row => this.mapAccount(row));
  }

  async getAccountByUserIdAndProvider(
    userId: string,
    providerId: string
  ): Promise<DatabaseAccount | null> {
    const pool = await this.getPool();
    const [rows] = (await pool.execute(
      'SELECT id, accountId, providerId, userId, createdAt FROM account WHERE userId = ? AND providerId = ? ORDER BY updatedAt DESC LIMIT 1',
      [userId, providerId]
    )) as [Array<Record<string, unknown>>, unknown];
    const row = (rows as Array<Record<string, unknown>>)[0];
    return row ? this.mapAccount(row) : null;
  }

  async updateUserLastLoginMethod(userId: string, loginMethod: string): Promise<void> {
    const pool = await this.getPool();
    await pool.execute('UPDATE user SET lastLoginMethod = ? WHERE id = ?', [loginMethod, userId]);
  }

  async updateUserFirstLoginMethod(userId: string, loginMethod: string): Promise<void> {
    const pool = await this.getPool();
    await pool.execute(
      'UPDATE user SET firstLoginMethod = ? WHERE id = ? AND firstLoginMethod IS NULL',
      [loginMethod, userId]
    );
  }

  async updateUserBiUserId(userId: string, biUserId: string): Promise<void> {
    const pool = await this.getPool();
    await pool.execute('UPDATE user SET biUserId = ? WHERE id = ? AND biUserId IS NULL', [
      biUserId,
      userId,
    ]);
  }

  async saveAuthState(
    state: string,
    codeVerifier: string,
    expiresAt?: Date | null,
    authFlowParams?: AuthFlowParams
  ): Promise<void> {
    const pool = await this.getPool();
    await this.ensureAuthStatesTable(pool);
    const exp: Date | null = expiresAt ?? null;
    const serializedAuthFlowParams = serializeAuthFlowParams(authFlowParams);
    await pool.execute(
      `INSERT INTO auth_states (state, code_verifier, expires_at, platform_params)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
          code_verifier = VALUES(code_verifier),
          expires_at    = VALUES(expires_at),
          platform_params = VALUES(platform_params),
          created_at    = CURRENT_TIMESTAMP`,
      [state, codeVerifier, exp, serializedAuthFlowParams]
    );
  }

  async getAuthState(state: string): Promise<StoreResult> {
    const pool = await this.getPool();
    await this.ensureAuthStatesTable(pool);
    const [rows] = await pool.execute(
      `SELECT code_verifier, expires_at, platform_params FROM auth_states WHERE state = ? LIMIT 1`,
      [state]
    );

    const row =
      Array.isArray(rows) && rows.length > 0
        ? (
            rows as Array<{
              code_verifier: string;
              expires_at: Date | null;
              platform_params?: string | null;
            }>
          )[0]
        : null;
    if (!row) return StoreResult.notFound();

    const exp = row.expires_at ? new Date(row.expires_at) : null;
    if (exp && exp.getTime() <= Date.now()) {
      await this.deleteAuthState(state);
      return StoreResult.expired();
    }

    const [deleted] = await pool.execute('DELETE FROM auth_states WHERE state = ?', [state]);
    if (Array.isArray(deleted) || deleted.affectedRows !== 1) return StoreResult.notFound();
    return StoreResult.withCode(
      row.code_verifier,
      parseSerializedAuthFlowParams(row.platform_params)
    );
  }

  async deleteAuthState(state: string): Promise<void> {
    const pool = await this.getPool();
    await this.ensureAuthStatesTable(pool);
    await pool.execute(`DELETE FROM auth_states WHERE state = ?`, [state]);
  }

  async purgeExpiredAuthStates(): Promise<number> {
    const pool = await this.getPool();
    await this.ensureAuthStatesTable(pool);
    const [result] = await pool.execute(
      'DELETE FROM auth_states WHERE expires_at IS NOT NULL AND expires_at <= ?',
      [new Date()]
    );
    return (result as MysqlExecResult).affectedRows ?? 0;
  }

  /**
   * Escapes special LIKE pattern characters (%, _, \) to prevent SQL injection.
   */
  private escapeLikePattern(value: string): string {
    return value.replace(/[%_\\]/g, '\\$&');
  }

  async shutdown(): Promise<void> {
    if (this.pool && typeof this.pool.end === 'function') {
      try {
        await this.pool.end();
      } catch (error) {
        this.logger.error(
          'Failed to close MySQL pool',
          undefined,
          error instanceof Error ? error : undefined
        );
      } finally {
        this.pool = undefined;
      }
    }
  }

  async getAdapter(): Promise<unknown> {
    const pool = await this.getPool();
    await this.ensureAuthStatesTable(pool);
    return pool;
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

  private async ensureAuthStatesTable(pool: MysqlPool): Promise<void> {
    if (this.authTableReady) return;
    await pool.query(`
        CREATE TABLE IF NOT EXISTS auth_states (
            state VARCHAR(255) NOT NULL PRIMARY KEY,
            code_verifier VARCHAR(255) NOT NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            expires_at TIMESTAMP NULL,
            platform_params TEXT NULL
            )
    `);

    const [columns] = await pool.query(`SHOW COLUMNS FROM auth_states LIKE 'platform_params'`);
    if (!Array.isArray(columns) || columns.length === 0) {
      await pool.query(`ALTER TABLE auth_states ADD COLUMN platform_params TEXT NULL`);
    }

    try {
      await pool.query(`CREATE INDEX idx_auth_states_expires_at ON auth_states (expires_at)`);
    } catch {
      // index already exists
    }
    this.authTableReady = true;
  }

  async findActiveMagicLink(
    email: string
  ): Promise<{ id: string; createdAt?: Date | null; expiresAt?: Date | null } | null> {
    const pool = await this.getPool();
    const escapedEmail = this.escapeLikePattern(email.toLowerCase());
    const pattern = `%\\"email\\":\\"${escapedEmail}\\"%`;
    const [rows] = (await pool.execute(
      `SELECT id, createdAt, expiresAt 
       FROM verification 
       WHERE LOWER(value) LIKE ? 
       ORDER BY expiresAt DESC 
       LIMIT 1`,
      [pattern]
    )) as [
      Array<{ id?: string; createdAt?: Date | string | null; expiresAt?: Date | string | null }>,
      unknown,
    ];

    const row = (
      rows as Array<{
        id?: string;
        createdAt?: Date | string | null;
        expiresAt?: Date | string | null;
      }>
    )[0];
    if (!row?.id) {
      return null;
    }

    const expiresAt =
      row.expiresAt instanceof Date
        ? row.expiresAt
        : row.expiresAt
          ? new Date(String(row.expiresAt))
          : null;
    const createdAt =
      row.createdAt instanceof Date
        ? row.createdAt
        : row.createdAt
          ? new Date(String(row.createdAt))
          : null;

    return {
      id: String(row.id),
      createdAt: createdAt && !Number.isNaN(createdAt.getTime()) ? createdAt : null,
      expiresAt: expiresAt && !Number.isNaN(expiresAt.getTime()) ? expiresAt : null,
    };
  }

  // Project Members Storage methods

  private async ensureProjectTables(pool: MysqlPool): Promise<void> {
    if (this.projectTablesReady) return;

    // Project table - stores project-level metadata
    await pool.query(`
      CREATE TABLE IF NOT EXISTS project (
        projectId VARCHAR(255) NOT NULL PRIMARY KEY,
        updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        expiresAt TIMESTAMP NOT NULL
      )
    `);

    // Project member table - stores individual member details
    await pool.query(`
      CREATE TABLE IF NOT EXISTS project_member (
        projectId VARCHAR(255) NOT NULL,
        userId VARCHAR(255) NOT NULL,
        email VARCHAR(255) NOT NULL,
        fullName VARCHAR(255),
        avatar TEXT,
        projectRole VARCHAR(50) NOT NULL,
        userStatus VARCHAR(50) NOT NULL,
        hasNotificationsEnabled BOOLEAN NOT NULL DEFAULT TRUE,
        isOutbound BOOLEAN NOT NULL DEFAULT FALSE,
        createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (projectId, userId),
        INDEX idx_project_member_user (userId),
        FOREIGN KEY (projectId) REFERENCES project(projectId) ON DELETE CASCADE
      )
    `);

    this.projectTablesReady = true;
  }

  async saveProjectMembers(
    projectId: string,
    members: ProjectMember[],
    ttlSeconds: number
  ): Promise<void> {
    const pool = await this.getPool();
    await this.ensureProjectTables(pool);

    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);

    // Update project table with sync timestamp
    await pool.execute(
      `INSERT INTO project (projectId, updatedAt, expiresAt)
       VALUES (?, CURRENT_TIMESTAMP, ?)
       ON DUPLICATE KEY UPDATE
         updatedAt = CURRENT_TIMESTAMP,
         expiresAt = VALUES(expiresAt)`,
      [projectId, expiresAt]
    );

    // UPSERT members: Insert new or update existing without deleting anything
    // This preserves historical data - members not in the update remain with their current status
    for (const member of members) {
      await pool.execute(
        `INSERT INTO project_member
         (projectId, userId, email, fullName, avatar, projectRole, userStatus, hasNotificationsEnabled, isOutbound)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           email = VALUES(email),
           fullName = VALUES(fullName),
           avatar = VALUES(avatar),
           projectRole = VALUES(projectRole),
           userStatus = VALUES(userStatus),
           hasNotificationsEnabled = VALUES(hasNotificationsEnabled),
           isOutbound = VALUES(isOutbound)`,
        [
          projectId,
          member.userId,
          member.email,
          member.fullName ?? null,
          member.avatar ?? null,
          member.projectRole,
          member.userStatus,
          member.hasNotificationsEnabled ? 1 : 0,
          member.isOutbound ? 1 : 0,
        ]
      );
    }
  }

  async getProjectMembers(projectId: string): Promise<ProjectMember[] | null> {
    const pool = await this.getPool();
    await this.ensureProjectTables(pool);

    const [rows] = (await pool.execute(
      `SELECT userId, email, fullName, avatar, projectRole, userStatus, hasNotificationsEnabled, isOutbound
       FROM project_member
       WHERE projectId = ?`,
      [projectId]
    )) as [
      Array<{
        userId: string;
        email: string;
        fullName: string | null;
        avatar: string | null;
        projectRole: string;
        userStatus: string;
        hasNotificationsEnabled: number | boolean;
        isOutbound: number | boolean;
      }>,
      unknown,
    ];

    if (!rows || rows.length === 0) {
      return null;
    }

    const members: ProjectMember[] = rows.map(row => ({
      userId: row.userId,
      email: row.email,
      fullName: row.fullName ?? undefined,
      avatar: row.avatar ?? undefined,
      projectRole: row.projectRole,
      userStatus: row.userStatus as ProjectMember['userStatus'],
      hasNotificationsEnabled:
        typeof row.hasNotificationsEnabled === 'boolean'
          ? row.hasNotificationsEnabled
          : row.hasNotificationsEnabled === 1,
      isOutbound: typeof row.isOutbound === 'boolean' ? row.isOutbound : row.isOutbound === 1,
    }));

    return members;
  }

  async getProjectSyncInfo(
    projectId: string
  ): Promise<{ expiresAt: Date | null; updatedAt: Date | null } | null> {
    const pool = await this.getPool();
    await this.ensureProjectTables(pool);

    const [rows] = (await pool.execute(
      `SELECT expiresAt, updatedAt
       FROM project
       WHERE projectId = ?`,
      [projectId]
    )) as [Array<{ expiresAt: Date | string | null; updatedAt: Date | string | null }>, unknown];

    const row = rows[0];
    if (!row) {
      return null;
    }

    return {
      expiresAt:
        row.expiresAt instanceof Date
          ? row.expiresAt
          : row.expiresAt
            ? new Date(row.expiresAt)
            : null,
      updatedAt:
        row.updatedAt instanceof Date
          ? row.updatedAt
          : row.updatedAt
            ? new Date(row.updatedAt)
            : null,
    };
  }

  // Onboarding Questionnaire methods

  private async ensureOnboardingTable(pool: MysqlPool): Promise<void> {
    if (this.onboardingTableReady) return;

    await pool.query(`
      CREATE TABLE IF NOT EXISTS onboarding_answer (
        id VARCHAR(36) NOT NULL PRIMARY KEY,
        userId VARCHAR(255) NOT NULL,
        projectId VARCHAR(255) NOT NULL,
        biUserId VARCHAR(255) NOT NULL,
        questionId VARCHAR(50) NOT NULL,
        answerValue VARCHAR(500) NOT NULL,
        otherText TEXT NULL,
        userRole VARCHAR(50) NOT NULL,
        createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_user_project_question (userId, projectId, questionId)
      )
    `);

    this.onboardingTableReady = true;
  }

  async saveOnboardingAnswers(answers: OnboardingAnswer[]): Promise<void> {
    const pool = await this.getPool();
    await this.ensureOnboardingTable(pool);

    for (const answer of answers) {
      await pool.execute(
        `INSERT INTO onboarding_answer (id, userId, projectId, biUserId, questionId, answerValue, otherText, userRole)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           answerValue = VALUES(answerValue),
           otherText = VALUES(otherText),
           userRole = VALUES(userRole),
           biUserId = VALUES(biUserId)`,
        [
          answer.id,
          answer.userId,
          answer.projectId,
          answer.biUserId,
          answer.questionId,
          answer.answerValue,
          answer.otherText ?? null,
          answer.userRole,
        ]
      );
    }
  }

  async hasOnboardingAnswers(userId: string, projectId: string): Promise<boolean> {
    const pool = await this.getPool();
    await this.ensureOnboardingTable(pool);

    const [rows] = (await pool.execute(
      `SELECT COUNT(*) AS cnt FROM onboarding_answer WHERE userId = ? AND projectId = ?`,
      [userId, projectId]
    )) as [Array<{ cnt: number | bigint }>, unknown];

    const count = Number(rows[0]?.cnt ?? 0);
    return count > 0;
  }

  async getOnboardingAnswers(userId: string, projectId: string): Promise<OnboardingAnswer[]> {
    const pool = await this.getPool();
    await this.ensureOnboardingTable(pool);

    const [rows] = (await pool.execute(
      `SELECT id, userId, projectId, biUserId, questionId, answerValue, otherText, userRole, createdAt
       FROM onboarding_answer
       WHERE userId = ? AND projectId = ?`,
      [userId, projectId]
    )) as [Array<Record<string, unknown>>, unknown];

    return (rows as Array<Record<string, unknown>>).map(row => ({
      id: String(row.id),
      userId: String(row.userId),
      projectId: String(row.projectId),
      biUserId: String(row.biUserId),
      questionId: String(row.questionId),
      answerValue: String(row.answerValue),
      otherText: row.otherText != null ? String(row.otherText) : null,
      userRole: String(row.userRole),
      createdAt: this.toIso(row.createdAt),
    }));
  }

  // User Signal methods

  private async ensureUserSignalTable(pool: MysqlPool): Promise<void> {
    if (this.userSignalTableReady) return;

    await pool.query(`
      CREATE TABLE IF NOT EXISTS user_signal (
        id VARCHAR(36) NOT NULL PRIMARY KEY,
        userId VARCHAR(255) NOT NULL,
        name VARCHAR(32) NOT NULL,
        value VARCHAR(1024) NOT NULL,
        valueHash CHAR(64) NOT NULL,
        context VARCHAR(1024) NULL,
        occurredAt BIGINT NULL,
        firstSeenAt TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        lastSeenAt TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        seenCount INT NOT NULL DEFAULT 1,
        UNIQUE KEY uq_user_signal (userId, name, valueHash)
      )
    `);

    this.userSignalTableReady = true;
  }

  async recordUserSignal(signal: UserSignalInput): Promise<void> {
    const pool = await this.getPool();
    await this.ensureUserSignalTable(pool);

    const valueHash = createHash('sha256').update(signal.value).digest('hex');
    const context = signal.context ?? null;
    const occurredAt = signal.occurredAt ?? null;
    const recountSeconds = Math.trunc(USER_SIGNAL_RECOUNT_MS / 1000);

    const [result] = (await pool.execute(
      // seenCount is assigned first: it compares against the previous lastSeenAt.
      `UPDATE user_signal SET
         seenCount = seenCount + (lastSeenAt < CURRENT_TIMESTAMP(3) - INTERVAL ${recountSeconds} SECOND),
         lastSeenAt = CURRENT_TIMESTAMP(3),
         context = COALESCE(?, context), occurredAt = COALESCE(?, occurredAt)
       WHERE userId = ? AND name = ? AND valueHash = ?`,
      [context, occurredAt, signal.userId, signal.name, valueHash]
    )) as [{ affectedRows: number }, unknown];
    if (result.affectedRows > 0) return;

    const [rows] = (await pool.execute(`SELECT COUNT(*) AS cnt FROM user_signal WHERE userId = ?`, [
      signal.userId,
    ])) as [Array<{ cnt: number | bigint }>, unknown];
    const excess = Number(rows[0]?.cnt ?? 0) - MAX_USER_SIGNALS + 1;
    if (excess > 0) {
      await pool.execute(
        `DELETE FROM user_signal WHERE userId = ? ORDER BY lastSeenAt ASC LIMIT ${Math.trunc(excess)}`,
        [signal.userId]
      );
    }

    await pool.execute(
      `INSERT INTO user_signal (id, userId, name, value, valueHash, context, occurredAt)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         lastSeenAt = CURRENT_TIMESTAMP(3),
         context = COALESCE(VALUES(context), context),
         occurredAt = COALESCE(VALUES(occurredAt), occurredAt)`,
      [randomUUID(), signal.userId, signal.name, signal.value, valueHash, context, occurredAt]
    );
  }

  async getUserSignals(userId: string): Promise<UserSignal[]> {
    const pool = await this.getPool();
    await this.ensureUserSignalTable(pool);

    const [rows] = (await pool.execute(
      `SELECT userId, name, value, context, occurredAt, firstSeenAt, lastSeenAt, seenCount
       FROM user_signal
       WHERE userId = ?
       ORDER BY lastSeenAt DESC`,
      [userId]
    )) as [Array<Record<string, unknown>>, unknown];

    return rows.map(row => ({
      userId: String(row.userId),
      name: String(row.name),
      value: String(row.value),
      ...(row.context == null ? {} : { context: String(row.context) }),
      ...(row.occurredAt == null
        ? {}
        : { occurredAt: new Date(Number(row.occurredAt)).toISOString() }),
      firstSeenAt: String(this.toIso(row.firstSeenAt)),
      lastSeenAt: String(this.toIso(row.lastSeenAt)),
      seenCount: Number(row.seenCount),
    }));
  }

  // User Project Onboarding Status methods

  private async ensureUserProjectOnboardingTable(pool: MysqlPool): Promise<void> {
    if (this.userProjectOnboardingTableReady) return;

    await pool.query(`
      CREATE TABLE IF NOT EXISTS onboarding_user_project (
        biUserId VARCHAR(255) NOT NULL,
        projectId VARCHAR(255) NOT NULL,
        onboardingStatus VARCHAR(20) NOT NULL,
        createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (biUserId, projectId)
      )
    `);

    this.userProjectOnboardingTableReady = true;
  }

  async getUserProjectOnboardingStatus(
    biUserId: string,
    projectId: string
  ): Promise<string | null> {
    const pool = await this.getPool();
    await this.ensureUserProjectOnboardingTable(pool);

    const [rows] = (await pool.execute(
      `SELECT onboardingStatus FROM onboarding_user_project WHERE biUserId = ? AND projectId = ?`,
      [biUserId, projectId]
    )) as [Array<{ onboardingStatus: string }>, unknown];

    const row = (rows as Array<{ onboardingStatus: string }>)[0];
    return row?.onboardingStatus ?? null;
  }

  async setUserProjectOnboardingStatus(
    biUserId: string,
    projectId: string,
    status: string
  ): Promise<void> {
    const pool = await this.getPool();
    await this.ensureUserProjectOnboardingTable(pool);

    await pool.execute(
      `INSERT INTO onboarding_user_project (biUserId, projectId, onboardingStatus)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE
         onboardingStatus = VALUES(onboardingStatus),
         updatedAt = CURRENT_TIMESTAMP`,
      [biUserId, projectId, status]
    );
  }
}
