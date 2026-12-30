/** Cookie name for core refresh token. */
export const CORE_REFRESH_TOKEN_COOKIE = 'refreshToken';
/** Cookie name for Better Auth session token. */
export const BETTER_AUTH_SESSION_COOKIE = 'better-auth.session_token';
/** Cookie name for Better Auth CSRF token. */
export const BETTER_AUTH_CSRF_COOKIE = 'better-auth.csrf_token';
/** Cookie name for Better Auth OAuth state. */
export const BETTER_AUTH_STATE_COOKIE = 'better-auth.state';

/** Internal request header that gives Better Auth the client address. */
export const CLIENT_IP_HEADER = 'x-owox-client-ip';

/** Base path for IDP auth routes. */
export const AUTH_BASE_PATH = '/auth';
/** Base path for Better Auth routes. */
export const BETTER_AUTH_BASE_PATH = `${AUTH_BASE_PATH}/better-auth`;

/** Magic-link intent values used in query/body contracts. */
export const MAGIC_LINK_INTENT = {
  SIGNUP: 'signup',
  RESET: 'reset',
  MICROSOFT: 'microsoft',
} as const;

export type MagicLinkIntentValue = (typeof MAGIC_LINK_INTENT)[keyof typeof MAGIC_LINK_INTENT];

export function isMagicLinkIntent(value: unknown): value is MagicLinkIntentValue {
  return (
    value === MAGIC_LINK_INTENT.SIGNUP ||
    value === MAGIC_LINK_INTENT.RESET ||
    value === MAGIC_LINK_INTENT.MICROSOFT
  );
}

export function parseMagicLinkIntent(value: unknown): MagicLinkIntentValue | undefined {
  return isMagicLinkIntent(value) ? value : undefined;
}

/** Source parameter values used across IDP requests. */
export const SOURCE = {
  APP: 'app',
  PLATFORM: 'platform',
} as const;

/** Default TTL for project members cache in seconds (15 minutes). */
export const DEFAULT_PROJECT_MEMBERS_CACHE_TTL_SECONDS = 15 * 60;

/** Default timeout for OWOX Client requests in milliseconds (10 seconds). */
export const DEFAULT_OWOX_CLIENT_TIMEOUT_MS = 10000;
export const DEFAULT_INVITATION_LOOKUP_TIMEOUT_MS = 3000;
/** How long an access request waits to learn whether the same request was already pending. */
export const DEFAULT_PENDING_REQUEST_CHECK_TIMEOUT_MS = 3000;
/** How long the access approval email waits for the project title before it goes without it. */
export const DEFAULT_APPROVAL_TITLE_LOOKUP_TIMEOUT_MS = 3000;

/**
 * Timeout for inviting a project member, in milliseconds. Longer than the Identity API's
 * own wait for the legacy invite (3 s), so an invite that completes upstream is not reported
 * as failed here.
 */
export const INVITE_PROJECT_MEMBER_TIMEOUT_MS = 10000;

/** Sign-in page message for an unverified email. The sign-up link on that page verifies it. */
export const UNVERIFIED_EMAIL_MESSAGE =
  'Your email address is not verified. Select Create your account, enter the same email and set a new password.';

/** Error messages for session and user resolution. */
export const SESSION_ERROR_MESSAGES = {
  RESOLVE_FAILED: 'Failed to resolve session from Better Auth token',
  USER_ACCOUNT_NOT_FOUND: 'User or account not found for session',
  GET_SESSION_FAILED: 'Failed to get Better Auth session',
} as const;
