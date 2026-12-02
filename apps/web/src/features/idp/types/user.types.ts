export type Role = 'admin' | 'editor' | 'viewer';

/**
 * Onboarding answer from the onboarding questionnaire
 */
export interface OnboardingAnswer {
  questionId: string;
  answerValue: string | string[];
}

/**
 * Signal recorded for the user
 */
export interface UserSignal {
  name: string;
  value: Record<string, string>;
  context?: Record<string, string>;
  occurredAt?: string;
  firstSeenAt: string;
  lastSeenAt: string;
  seenCount: number;
}

/**
 * User information
 */
export interface User {
  id: string;
  email?: string;
  fullName?: string;
  avatar?: string;
  roles?: Role[];
  projectId: string;
  projectTitle?: string;
  mcpServerUrl?: string;
  onboarding?: OnboardingAnswer[];
  signals?: UserSignal[];
  /**
   * True when the session is in view-only mode.
   * Server rejects mutating API methods; client uses this to suppress analytics.
   * UI controls may stay enabled — blocked actions fail after the request.
   */
  viewOnly?: boolean;
}

/**
 * Authentication state enumeration
 */
export enum AuthStatus {
  LOADING = 'loading',
  AUTHENTICATED = 'authenticated',
  UNAUTHENTICATED = 'unauthenticated',
  ERROR = 'error',
}

/**
 * Authentication session data
 */
export interface AuthSession {
  accessToken: string | null;
}

/**
 * Authentication state
 */
export interface AuthState {
  status: AuthStatus;
  session: AuthSession | null;
  user: User | null;
  error?: string;
  errorCode?: 'CONNECT_ACCOUNT_CHANGED';
}

/**
 * Authentication actions
 */
export interface AuthActions {
  signIn: (options?: { projectId?: string; redirect?: string; skipRedirectSave?: boolean }) => void;
  signOut: () => void;
  refreshToken: () => Promise<void>;
  clearError: () => void;
}
