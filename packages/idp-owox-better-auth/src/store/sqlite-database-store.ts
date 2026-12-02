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

/**
 * SQLite-backed DatabaseStore implementation.
 */
export class SqliteDatabaseStore implements DatabaseStore {
  private db?: SqliteDb;
  private readonly logger = createServiceLogger(SqliteDatabaseStore.name);
  private authTableReady = false;
  private projectTablesReady = false;
  private onboardingTableReady = false;
  private userProjectOnboardingTableReady = false;
  private userSignalTableReady = false;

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

  private ensureAuthStatesTable(): void {
    if (this.authTableReady) return;
    const db = this.getDb();
    db.prepare(
      `CREATE TABLE IF NOT EXISTS auth_states (
      state TEXT NOT NULL PRIMARY KEY,
      code_verifier TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
      expires_at TEXT NULL,
      platform_params TEXT NULL
    )`
    ).run();
    const columns = db.prepare('PRAGMA table_info(auth_states)').all() as Array<{
      name?: string;
    }>;
    if (!columns.some(column => column.name === 'platform_params')) {
      db.prepare('ALTER TABLE auth_states ADD COLUMN platform_params TEXT NULL').run();
    }
    try {
      db.prepare(`CREATE INDEX idx_auth_states_expires_at ON auth_states (expires_at)`).run();
    } catch {
      // index already exists
    }
    this.authTableReady = true;
  }

  async shutdown(): Promise<void> {
    try {
      (this.db as { close?: () => void } | undefined)?.close?.();
    } catch (error) {
      this.logger.error(
        'Failed to close SQLite database',
        undefined,
        error instanceof Error ? error : undefined
      );
    } finally {
      this.db = undefined;
    }
  }

  async getAdapter(): Promise<unknown> {
    await this.connect();
    this.ensureAuthStatesTable();
    return this.getDb();
  }

  async ensureVerificationIdLength(): Promise<void> {
    // SQLite does not enforce VARCHAR lengths.
  }

  async isHealthy(): Promise<boolean> {
    try {
      await this.connect();
      this.ensureAuthStatesTable();
      this.getDb().prepare('SELECT 1').get();
      return true;
    } catch {
      return false;
    }
  }

  async initialize(): Promise<void> {
    await this.connect();
    this.ensureAuthStatesTable();
  }

  async cleanupExpiredSessions(): Promise<DatabaseOperationResult> {
    await this.connect();
    const stmt = this.getDb().prepare('DELETE FROM session WHERE expiresAt < datetime("now")');
    const result = stmt.run();
    return { changes: Number(result.changes ?? 0) };
  }

  async getUserById(userId: string): Promise<DatabaseUser | null> {
    await this.connect();
    const stmt = this.getDb().prepare('SELECT * FROM user WHERE id = ?');
    const row = stmt.get(userId) as Record<string, unknown> | undefined;
    return row ? this.mapUser(row) : null;
  }

  async getUserByBiUserId(biUserId: string): Promise<DatabaseUser | null> {
    await this.connect();
    const stmt = this.getDb().prepare('SELECT * FROM user WHERE biUserId = ?');
    const row = stmt.get(biUserId) as Record<string, unknown> | undefined;
    return row ? this.mapUser(row) : null;
  }

  async getUserByEmail(email: string): Promise<DatabaseUser | null> {
    await this.connect();
    const stmt = this.getDb().prepare('SELECT * FROM user WHERE lower(email) = lower(?)');
    const row = stmt.get(email) as Record<string, unknown> | undefined;
    return row ? this.mapUser(row) : null;
  }

  async getAccountByUserId(userId: string): Promise<DatabaseAccount | null> {
    await this.connect();
    const stmt = this.getDb().prepare(
      'SELECT id, accountId, providerId, userId, createdAt FROM account WHERE userId = ? ORDER BY updatedAt DESC LIMIT 1'
    );
    const row = stmt.get(userId) as Record<string, unknown> | undefined;
    return row ? this.mapAccount(row) : null;
  }

  async getAccountsByUserId(userId: string): Promise<DatabaseAccount[]> {
    await this.connect();
    const stmt = this.getDb().prepare(
      'SELECT id, accountId, providerId, userId, createdAt FROM account WHERE userId = ? ORDER BY updatedAt DESC'
    );
    const rows = stmt.all(userId) as Array<Record<string, unknown>>;
    return rows.map(row => this.mapAccount(row));
  }

  async getAccountByUserIdAndProvider(
    userId: string,
    providerId: string
  ): Promise<DatabaseAccount | null> {
    await this.connect();
    const stmt = this.getDb().prepare(
      'SELECT id, accountId, providerId, userId, createdAt FROM account WHERE userId = ? AND providerId = ? ORDER BY updatedAt DESC LIMIT 1'
    );
    const row = stmt.get(userId, providerId) as Record<string, unknown> | undefined;
    return row ? this.mapAccount(row) : null;
  }

  async updateUserLastLoginMethod(userId: string, loginMethod: string): Promise<void> {
    await this.connect();
    this.getDb()
      .prepare('UPDATE user SET lastLoginMethod = ? WHERE id = ?')
      .run(loginMethod, userId);
  }

  async updateUserFirstLoginMethod(userId: string, loginMethod: string): Promise<void> {
    await this.connect();
    this.getDb()
      .prepare('UPDATE user SET firstLoginMethod = ? WHERE id = ? AND firstLoginMethod IS NULL')
      .run(loginMethod, userId);
  }

  async updateUserBiUserId(userId: string, biUserId: string): Promise<void> {
    await this.connect();
    this.getDb()
      .prepare('UPDATE user SET biUserId = ? WHERE id = ? AND biUserId IS NULL')
      .run(biUserId, userId);
  }

  async saveAuthState(
    state: string,
    codeVerifier: string,
    expiresAt?: Date | null,
    authFlowParams?: AuthFlowParams
  ): Promise<void> {
    await this.connect();
    this.ensureAuthStatesTable();
    const exp: string | null = expiresAt ? expiresAt.toISOString() : null;
    const serializedAuthFlowParams = serializeAuthFlowParams(authFlowParams);
    this.getDb()
      .prepare(
        `INSERT INTO auth_states (state, code_verifier, expires_at, platform_params)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(state) DO UPDATE SET
           code_verifier = excluded.code_verifier,
           expires_at = excluded.expires_at,
           platform_params = excluded.platform_params,
           created_at = CURRENT_TIMESTAMP`
      )
      .run(state, codeVerifier, exp, serializedAuthFlowParams);
  }

  async getAuthState(state: string): Promise<StoreResult> {
    await this.connect();
    this.ensureAuthStatesTable();
    const row = this.getDb()
      .prepare(
        'SELECT code_verifier, expires_at, platform_params FROM auth_states WHERE state = ? LIMIT 1'
      )
      .get(state) as
      | { code_verifier?: string; expires_at?: string | null; platform_params?: string | null }
      | undefined;

    if (!row || !row.code_verifier) return StoreResult.notFound();

    const exp = row.expires_at ? new Date(row.expires_at) : null;
    if (exp && exp.getTime() <= Date.now()) {
      await this.deleteAuthState(state);
      return StoreResult.expired();
    }

    const deleted = this.getDb().prepare('DELETE FROM auth_states WHERE state = ?').run(state);
    if (deleted.changes !== 1) return StoreResult.notFound();
    return StoreResult.withCode(
      row.code_verifier,
      parseSerializedAuthFlowParams(row.platform_params)
    );
  }

  async deleteAuthState(state: string): Promise<void> {
    await this.connect();
    this.ensureAuthStatesTable();
    this.getDb().prepare('DELETE FROM auth_states WHERE state = ?').run(state);
  }

  async purgeExpiredAuthStates(): Promise<number> {
    await this.connect();
    this.ensureAuthStatesTable();
    const res = this.getDb()
      .prepare('DELETE FROM auth_states WHERE expires_at IS NOT NULL AND expires_at <= ?')
      .run(new Date().toISOString());
    return Number(res.changes ?? 0);
  }

  /**
   * Escapes special LIKE pattern characters (%, _, \) to prevent SQL injection.
   */
  private escapeLikePattern(value: string): string {
    return value.replace(/[%_\\]/g, '\\$&');
  }

  async findActiveMagicLink(
    email: string
  ): Promise<{ id: string; createdAt?: Date | null; expiresAt?: Date | null } | null> {
    await this.connect();
    const escapedEmail = this.escapeLikePattern(email.toLowerCase());
    const pattern = `%\\"email\\":\\"${escapedEmail}\\"%`;
    const row = this.getDb()
      .prepare(
        `SELECT id, createdAt, expiresAt 
         FROM verification 
         WHERE lower(value) LIKE ? 
         ORDER BY expiresAt DESC 
         LIMIT 1`
      )
      .get(pattern) as
      | { id?: string; createdAt?: string | Date | null; expiresAt?: string | Date | null }
      | undefined;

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

  // Project Members Cache methods

  private ensureProjectTables(): void {
    if (this.projectTablesReady) return;
    const db = this.getDb();

    // Project table - stores project-level metadata
    db.prepare(
      `CREATE TABLE IF NOT EXISTS project (
        projectId TEXT NOT NULL PRIMARY KEY,
        updatedAt TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
        expiresAt TEXT NOT NULL
      )`
    ).run();

    // Project member table - stores individual member details
    db.prepare(
      `CREATE TABLE IF NOT EXISTS project_member (
        projectId TEXT NOT NULL,
        userId TEXT NOT NULL,
        email TEXT NOT NULL,
        fullName TEXT,
        avatar TEXT,
        projectRole TEXT NOT NULL,
        userStatus TEXT NOT NULL,
        hasNotificationsEnabled INTEGER NOT NULL DEFAULT 1,
        isOutbound INTEGER NOT NULL DEFAULT 0,
        createdAt TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
        updatedAt TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
        PRIMARY KEY (projectId, userId),
        FOREIGN KEY (projectId) REFERENCES project(projectId) ON DELETE CASCADE
      )`
    ).run();

    try {
      db.prepare(`CREATE INDEX idx_project_member_user ON project_member(userId)`).run();
    } catch {
      // index already exists
    }
    try {
      db.prepare(`CREATE INDEX idx_project_expires ON project(expiresAt)`).run();
    } catch {
      // index already exists
    }

    this.projectTablesReady = true;
  }

  async saveProjectMembers(
    projectId: string,
    members: ProjectMember[],
    ttlSeconds: number
  ): Promise<void> {
    await this.connect();
    this.ensureProjectTables();

    const db = this.getDb();
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();

    // Update project table with sync timestamp
    const projectUpsertStmt = db.prepare(
      `INSERT INTO project (projectId, updatedAt, expiresAt)
       VALUES (?, CURRENT_TIMESTAMP, ?)
       ON CONFLICT(projectId) DO UPDATE SET
         updatedAt = CURRENT_TIMESTAMP,
         expiresAt = excluded.expiresAt`
    );
    projectUpsertStmt.run(projectId, expiresAt);

    // UPSERT members: Insert new or update existing without deleting anything
    // This preserves historical data - members not in the update remain with their current status
    const memberUpsertStmt = db.prepare(
      `INSERT INTO project_member
       (projectId, userId, email, fullName, avatar, projectRole, userStatus, hasNotificationsEnabled, isOutbound, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(projectId, userId) DO UPDATE SET
         email = excluded.email,
         fullName = excluded.fullName,
         avatar = excluded.avatar,
         projectRole = excluded.projectRole,
         userStatus = excluded.userStatus,
         hasNotificationsEnabled = excluded.hasNotificationsEnabled,
         isOutbound = excluded.isOutbound,
         updatedAt = CURRENT_TIMESTAMP`
    );

    for (const member of members) {
      memberUpsertStmt.run(
        projectId,
        member.userId,
        member.email,
        member.fullName ?? null,
        member.avatar ?? null,
        member.projectRole,
        member.userStatus,
        member.hasNotificationsEnabled ? 1 : 0,
        member.isOutbound ? 1 : 0
      );
    }
  }

  async getProjectMembers(projectId: string): Promise<ProjectMember[] | null> {
    await this.connect();
    this.ensureProjectTables();

    const db = this.getDb();
    const rows = db
      .prepare(
        `SELECT userId, email, fullName, avatar, projectRole, userStatus, hasNotificationsEnabled, isOutbound
         FROM project_member
         WHERE projectId = ?`
      )
      .all(projectId) as Array<{
      userId: string;
      email: string;
      fullName: string | null;
      avatar: string | null;
      projectRole: string;
      userStatus: string;
      hasNotificationsEnabled: number;
      isOutbound: number;
    }>;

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
      hasNotificationsEnabled: row.hasNotificationsEnabled === 1,
      isOutbound: row.isOutbound === 1,
    }));

    return members;
  }

  async getProjectSyncInfo(
    projectId: string
  ): Promise<{ expiresAt: Date | null; updatedAt: Date | null } | null> {
    await this.connect();
    this.ensureProjectTables();

    const db = this.getDb();
    const row = db
      .prepare(
        `SELECT expiresAt, updatedAt
         FROM project
         WHERE projectId = ?`
      )
      .get(projectId) as { expiresAt: string | null; updatedAt: string | null } | undefined;

    if (!row) {
      return null;
    }

    return {
      expiresAt: row.expiresAt ? new Date(row.expiresAt) : null,
      updatedAt: row.updatedAt ? new Date(row.updatedAt) : null,
    };
  }

  // Onboarding Questionnaire methods

  private ensureOnboardingTable(): void {
    if (this.onboardingTableReady) return;
    const db = this.getDb();

    db.prepare(
      `CREATE TABLE IF NOT EXISTS onboarding_answer (
        id TEXT NOT NULL PRIMARY KEY,
        userId TEXT NOT NULL,
        projectId TEXT NOT NULL,
        biUserId TEXT NOT NULL,
        questionId TEXT NOT NULL,
        answerValue TEXT NOT NULL,
        otherText TEXT NULL,
        userRole TEXT NOT NULL,
        createdAt TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
        UNIQUE (userId, projectId, questionId)
      )`
    ).run();

    this.onboardingTableReady = true;
  }

  async saveOnboardingAnswers(answers: OnboardingAnswer[]): Promise<void> {
    await this.connect();
    this.ensureOnboardingTable();

    const db = this.getDb();
    const stmt = db.prepare(
      `INSERT INTO onboarding_answer (id, userId, projectId, biUserId, questionId, answerValue, otherText, userRole)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(userId, projectId, questionId) DO UPDATE SET
         answerValue = excluded.answerValue,
         otherText = excluded.otherText,
         userRole = excluded.userRole,
         biUserId = excluded.biUserId`
    );

    for (const answer of answers) {
      stmt.run(
        answer.id,
        answer.userId,
        answer.projectId,
        answer.biUserId,
        answer.questionId,
        answer.answerValue,
        answer.otherText ?? null,
        answer.userRole
      );
    }
  }

  async hasOnboardingAnswers(userId: string, projectId: string): Promise<boolean> {
    await this.connect();
    this.ensureOnboardingTable();

    const row = this.getDb()
      .prepare(`SELECT COUNT(*) AS cnt FROM onboarding_answer WHERE userId = ? AND projectId = ?`)
      .get(userId, projectId) as { cnt: number } | undefined;

    return (row?.cnt ?? 0) > 0;
  }

  async getOnboardingAnswers(userId: string, projectId: string): Promise<OnboardingAnswer[]> {
    await this.connect();
    this.ensureOnboardingTable();

    const rows = this.getDb()
      .prepare(
        `SELECT id, userId, projectId, biUserId, questionId, answerValue, otherText, userRole, createdAt
         FROM onboarding_answer
         WHERE userId = ? AND projectId = ?`
      )
      .all(userId, projectId) as Array<Record<string, unknown>>;

    return rows.map(row => ({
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

  private ensureUserSignalTable(): void {
    if (this.userSignalTableReady) return;
    const db = this.getDb();

    db.prepare(
      `CREATE TABLE IF NOT EXISTS user_signal (
        id TEXT NOT NULL PRIMARY KEY,
        userId TEXT NOT NULL,
        name TEXT NOT NULL,
        value TEXT NOT NULL,
        valueHash TEXT NOT NULL,
        context TEXT,
        occurredAt INTEGER,
        firstSeenAt TEXT NOT NULL,
        lastSeenAt TEXT NOT NULL,
        seenCount INTEGER NOT NULL DEFAULT 1,
        UNIQUE (userId, name, valueHash)
      )`
    ).run();

    this.userSignalTableReady = true;
  }

  async recordUserSignal(signal: UserSignalInput): Promise<void> {
    await this.connect();
    this.ensureUserSignalTable();

    const db = this.getDb();
    const now = new Date().toISOString();
    const countedBefore = new Date(Date.now() - USER_SIGNAL_RECOUNT_MS).toISOString();
    const valueHash = createHash('sha256').update(signal.value).digest('hex');
    const context = signal.context ?? null;
    const occurredAt = signal.occurredAt ?? null;

    const updated = db
      .prepare(
        `UPDATE user_signal SET lastSeenAt = ?, seenCount = seenCount + (lastSeenAt < ?),
           context = COALESCE(?, context), occurredAt = COALESCE(?, occurredAt)
         WHERE userId = ? AND name = ? AND valueHash = ?`
      )
      .run(now, countedBefore, context, occurredAt, signal.userId, signal.name, valueHash);
    if (Number(updated.changes ?? 0) > 0) return;

    const row = db
      .prepare(`SELECT COUNT(*) AS cnt FROM user_signal WHERE userId = ?`)
      .get(signal.userId) as { cnt: number } | undefined;
    const excess = (row?.cnt ?? 0) - MAX_USER_SIGNALS + 1;
    if (excess > 0) {
      db.prepare(
        `DELETE FROM user_signal WHERE id IN (
           SELECT id FROM user_signal WHERE userId = ? ORDER BY lastSeenAt ASC LIMIT ?
         )`
      ).run(signal.userId, excess);
    }

    db.prepare(
      `INSERT INTO user_signal
         (id, userId, name, value, valueHash, context, occurredAt, firstSeenAt, lastSeenAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(userId, name, valueHash) DO UPDATE SET
         lastSeenAt = excluded.lastSeenAt,
         context = COALESCE(excluded.context, context),
         occurredAt = COALESCE(excluded.occurredAt, occurredAt)`
    ).run(
      randomUUID(),
      signal.userId,
      signal.name,
      signal.value,
      valueHash,
      context,
      occurredAt,
      now,
      now
    );
  }

  async getUserSignals(userId: string): Promise<UserSignal[]> {
    await this.connect();
    this.ensureUserSignalTable();

    const rows = this.getDb()
      .prepare(
        `SELECT userId, name, value, context, occurredAt, firstSeenAt, lastSeenAt, seenCount
         FROM user_signal
         WHERE userId = ?
         ORDER BY lastSeenAt DESC`
      )
      .all(userId) as Array<Record<string, unknown>>;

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

  private ensureUserProjectOnboardingTable(): void {
    if (this.userProjectOnboardingTableReady) return;
    const db = this.getDb();

    db.prepare(
      `CREATE TABLE IF NOT EXISTS onboarding_user_project (
        biUserId TEXT NOT NULL,
        projectId TEXT NOT NULL,
        onboardingStatus TEXT NOT NULL,
        createdAt TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
        updatedAt TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
        PRIMARY KEY (biUserId, projectId)
      )`
    ).run();

    this.userProjectOnboardingTableReady = true;
  }

  async getUserProjectOnboardingStatus(
    biUserId: string,
    projectId: string
  ): Promise<string | null> {
    await this.connect();
    this.ensureUserProjectOnboardingTable();

    const row = this.getDb()
      .prepare(
        'SELECT onboardingStatus FROM onboarding_user_project WHERE biUserId = ? AND projectId = ?'
      )
      .get(biUserId, projectId) as { onboardingStatus: string } | undefined;

    return row?.onboardingStatus ?? null;
  }

  async setUserProjectOnboardingStatus(
    biUserId: string,
    projectId: string,
    status: string
  ): Promise<void> {
    await this.connect();
    this.ensureUserProjectOnboardingTable();

    this.getDb()
      .prepare(
        `INSERT INTO onboarding_user_project (biUserId, projectId, onboardingStatus)
         VALUES (?, ?, ?)
         ON CONFLICT(biUserId, projectId) DO UPDATE SET
           onboardingStatus = excluded.onboardingStatus,
           updatedAt = CURRENT_TIMESTAMP`
      )
      .run(biUserId, projectId, status);
  }
}
