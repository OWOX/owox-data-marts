import { DatabaseAccount, DatabaseOperationResult, DatabaseUser } from '../types/index.js';
import type { OnboardingAnswer, UserSignal, UserSignalInput } from '../types/index.js';
import type { ProjectMember } from '@owox/idp-protocol';
import type { AuthFlowParams } from '../utils/request-utils.js';
import { StoreResult } from './store-result.js';

/**
 * Contract for database operations used by Better Auth and PKCE storage.
 */
export interface DatabaseStore {
  // Init/maintenance
  initialize(): Promise<void>;
  // Generic health/maintenance
  isHealthy(): Promise<boolean>;
  cleanupExpiredSessions(): Promise<DatabaseOperationResult>;
  shutdown(): Promise<void>;

  // Expose underlying DB adapter (pool/connection)
  getAdapter(): Promise<unknown>;
  // Runs after Better Auth's migrations: widens verification.id where they size it too small.
  ensureVerificationIdLength(): Promise<void>;

  // Users
  getUserById(userId: string): Promise<DatabaseUser | null>;
  getUserByBiUserId(biUserId: string): Promise<DatabaseUser | null>;
  getUserByEmail(email: string): Promise<DatabaseUser | null>;
  getAccountByUserId(userId: string): Promise<DatabaseAccount | null>;
  /**
   * Returns all accounts linked to the user, ordered by update time desc if available.
   */
  getAccountsByUserId(userId: string): Promise<DatabaseAccount[]>;
  getAccountByUserIdAndProvider(
    userId: string,
    providerId: string
  ): Promise<DatabaseAccount | null>;
  updateUserLastLoginMethod(userId: string, loginMethod: string): Promise<void>;

  /**
   * Updates the user's first login method if not already set.
   * This should only be called once per user during initial authentication.
   */
  updateUserFirstLoginMethod(userId: string, loginMethod: string): Promise<void>;

  /**
   * Updates the user's BI user ID if not already set.
   * This should only be called once per user during initial authentication.
   */
  updateUserBiUserId(userId: string, biUserId: string): Promise<void>;

  /**
   * Returns active (non-expired) magic-link verification entry for the email, if any.
   */
  findActiveMagicLink(
    email: string
  ): Promise<{ id: string; createdAt?: Date | null; expiresAt?: Date | null } | null>;

  // PKCE
  saveAuthState(
    state: string,
    codeVerifier: string,
    expiresAt?: Date | null,
    authFlowParams?: AuthFlowParams
  ): Promise<void>;
  getAuthState(state: string): Promise<StoreResult>;
  deleteAuthState(state: string): Promise<void>;
  purgeExpiredAuthStates(): Promise<number>;

  // Project Members Storage
  /**
   * Save project members to persistent storage.
   * Uses UPSERT logic: updates existing members, adds new ones.
   * Members not present in the update remain in storage with their current status.
   */
  saveProjectMembers(
    projectId: string,
    members: ProjectMember[],
    ttlSeconds: number
  ): Promise<void>;

  /**
   * Get all project members for a specific project.
   * Returns all members including those marked as outbound.
   */
  getProjectMembers(projectId: string): Promise<ProjectMember[] | null>;

  /**
   * Get project sync info (expires_at and updated_at) from the project table.
   * Used to determine if project members data needs to be refreshed.
   */
  getProjectSyncInfo(
    projectId: string
  ): Promise<{ expiresAt: Date | null; updatedAt: Date | null } | null>;

  // Onboarding Questionnaire
  /**
   * Save onboarding answers using UPSERT logic (userId + projectId + questionId).
   */
  saveOnboardingAnswers(answers: OnboardingAnswer[]): Promise<void>;

  /**
   * Get the onboarding status for a specific user-project pair.
   * Returns null if no status has been set yet.
   */
  getUserProjectOnboardingStatus(biUserId: string, projectId: string): Promise<string | null>;

  /**
   * Set the onboarding status for a specific user-project pair.
   * Uses UPSERT logic: creates new record or updates existing.
   */
  setUserProjectOnboardingStatus(
    biUserId: string,
    projectId: string,
    status: string
  ): Promise<void>;

  /**
   * Check if a user has already completed the onboarding questionnaire for a project.
   */
  hasOnboardingAnswers(userId: string, projectId: string): Promise<boolean>;

  /**
   * Get all onboarding answers for a user within a project.
   */
  getOnboardingAnswers(userId: string, projectId: string): Promise<OnboardingAnswer[]>;

  // User Signals
  /**
   * Record a user signal: a repeated value is counted, at most once per
   * USER_SIGNAL_RECOUNT_MS, and takes the new context and occurrence time when given; a new value is added, replacing the least recently seen
   * rows once the user has MAX_USER_SIGNALS. Throws only on database errors.
   */
  recordUserSignal(signal: UserSignalInput): Promise<void>;

  /**
   * Get all signals of a user, most recently seen first.
   */
  getUserSignals(userId: string): Promise<UserSignal[]>;
}
