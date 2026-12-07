import axios from 'axios';
import type { AccessTokenResponse, AuthError, CurrentUserResponse, Projects, User } from '../types';
import { isSafePath, RedirectStorageService } from './redirect-storage.service';
import { currentUserResponseToUser } from './auth.service.ts';

/**
 * Auth API endpoints configuration
 * These should match the routes defined in IdP Protocol middleware
 */
const AUTH_ENDPOINTS = {
  SIGN_IN: '/auth/sign-in',
  SIGN_OUT: '/auth/sign-out',
  ACCESS_TOKEN: '/auth/access-token',
  SWITCH_PROJECT: '/auth/project/switch',
  API_USER: '/auth/api/user',
  API_PROJECTS: '/auth/api/projects',
} as const;

/**
 * Handle authentication-specific errors
 */
function handleAuthError(error: unknown): AuthError {
  if (error && typeof error === 'object' && 'response' in error) {
    const axiosError = error as { response: { status: number; data?: { message?: string } } };
    const { status, data } = axiosError.response;

    switch (status) {
      case 401:
        return {
          message: data?.message ?? 'Invalid credentials or session expired',
          code: 'UNAUTHORIZED',
          statusCode: 401,
        };
      case 403:
        return {
          message: data?.message ?? 'Access forbidden',
          code: 'FORBIDDEN',
          statusCode: 403,
        };
      case 422:
        return {
          message: data?.message ?? 'Invalid request data',
          code: 'VALIDATION_ERROR',
          statusCode: 422,
        };
      default:
        return {
          message: data?.message ?? 'Authentication error',
          code: 'AUTH_ERROR',
          statusCode: status,
        };
    }
  }

  if (error && typeof error === 'object' && 'request' in error) {
    return {
      message: 'Network error - please check your connection',
      code: 'NETWORK_ERROR',
    };
  }

  const message = error instanceof Error ? error.message : 'Unknown authentication error';
  return {
    message,
    code: 'UNKNOWN_ERROR',
  };
}

const authClient = axios.create({
  baseURL: import.meta.env.VITE_PUBLIC_API_URL || '/',
  timeout: 30000,
  headers: {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  },
  withCredentials: true,
});

const AUTH_NAVIGATION_WINDOW_MS = 2_000;
let lastAuthNavigationAt = -Infinity;

// The browser keeps only the last navigation, and a dropped one can rotate the refresh token.
function claimAuthNavigation(): boolean {
  const now = Date.now();
  if (now - lastAuthNavigationAt < AUTH_NAVIGATION_WINDOW_MS) return false;
  lastAuthNavigationAt = now;
  return true;
}

/**
 * Redirect to sign-in page
 * The sign-in page will handle authentication and set http-only cookies
 */
export function signIn(options?: {
  projectId?: string;
  redirect?: string;
  skipRedirectSave?: boolean;
}): void {
  if (!claimAuthNavigation()) return;
  const currentPath = window.location.pathname + window.location.search + window.location.hash;
  const signInUrl = new URL(AUTH_ENDPOINTS.SIGN_IN, window.location.origin);
  const redirectTarget =
    options?.redirect && isSafePath(options.redirect) ? options.redirect : currentPath;

  if (!options?.skipRedirectSave) {
    RedirectStorageService.save(redirectTarget);
  }

  if (options?.projectId) {
    signInUrl.searchParams.set('projectId', options.projectId);
  }

  window.location.href = signInUrl.toString();
}

/**
 * Redirect to sign-out page
 * The sign-out page will clear cookies and redirect appropriately
 */
export function signOut(): void {
  if (!claimAuthNavigation()) return;
  const signOutUrl = new URL(AUTH_ENDPOINTS.SIGN_OUT, window.location.origin);

  signOutUrl.searchParams.set('redirect', AUTH_ENDPOINTS.SIGN_IN);

  window.location.href = signOutUrl.toString();
}

/**
 * Check if the error indicates a blocked/inactive user
 */
export function isBlockedUserError(error: unknown): boolean {
  if (error instanceof Error) {
    return error.message.includes('atm9');
  }
  return false;
}

// Both routes rotate the same cookie. Serialize them across App tabs when Web Locks is available.
async function withRefreshSessionLock<T>(request: () => Promise<T>): Promise<T> {
  const { locks } = navigator as Partial<Navigator>;
  return locks ? await locks.request('owox-refresh-session', request) : request();
}

// A different response may still be delivering its rotated cookie to the browser.
async function retryWithCurrentCookie<T>(
  request: () => Promise<T>,
  isRefreshRejected?: (response: T) => boolean
): Promise<T> {
  try {
    const response = await request();
    if (!isRefreshRejected?.(response)) return response;
  } catch (error) {
    if (!axios.isAxiosError(error) || error.response?.status !== 401) throw error;
  }
  await new Promise(resolve => window.setTimeout(resolve, 150));
  return request();
}

export async function switchProject(projectId: string, expectedUserId: string): Promise<void> {
  await withRefreshSessionLock(async () => {
    const response = await retryWithCurrentCookie(() =>
      authClient.post(AUTH_ENDPOINTS.SWITCH_PROJECT, { projectId, expectedUserId })
    );
    if (response.status !== 204) throw new Error('Project switch was not completed');
  });
}

export class SessionServiceUnavailableError extends Error {
  constructor() {
    super('Something went wrong on our side. Please try again');
    // Minifiers rename classes, so callers match on this fixed name.
    this.name = 'SessionServiceUnavailableError';
  }
}

export function isSessionServiceUnavailable(error: unknown): boolean {
  return error instanceof Error && error.name === 'SessionServiceUnavailableError';
}

// The identity backend failed or never answered; the session itself was not rejected.
function isRefreshFailedUpstream(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false;
  if (!error.response) return true;
  const { status } = error.response;
  const data: unknown = error.response.data;
  const reason = (data as { reason?: unknown } | null | undefined)?.reason;
  return reason === 'atm5' || (status >= 500 && typeof reason !== 'string');
}

/**
 * Get new access token using refresh token from http-only cookie
 */
export async function refreshAccessToken(): Promise<AccessTokenResponse> {
  try {
    const response = await withRefreshSessionLock(() =>
      retryWithCurrentCookie(
        () =>
          authClient.post<AccessTokenResponse & { reason?: string }>(
            AUTH_ENDPOINTS.ACCESS_TOKEN,
            {}
          ),
        ({ data }) => data.reason === 'atm4' || data.reason === 'atm9'
      )
    );

    // Check if server returned an error reason instead of access token
    if (typeof response.data.reason === 'string') {
      throw new Error(`Token refresh failed: ${response.data.reason}`);
    }

    return response.data;
  } catch (error: unknown) {
    if (isRefreshFailedUpstream(error)) throw new SessionServiceUnavailableError();
    const authError = handleAuthError(error);
    throw new Error(authError.message);
  }
}

export async function getUserApi(token: string): Promise<User> {
  try {
    const response = await authClient.get<CurrentUserResponse>(AUTH_ENDPOINTS.API_USER, {
      headers: {
        'X-OWOX-Authorization': `Bearer ${token}`,
      },
    });
    return currentUserResponseToUser(response.data);
  } catch (error: unknown) {
    // A restarting backend must not end a session that was not rejected.
    if (axios.isAxiosError(error) && (!error.response || error.response.status >= 500)) {
      throw new SessionServiceUnavailableError();
    }
    throw error;
  }
}

export async function getProjectsApi(token: string): Promise<Projects> {
  const response = await authClient.get<Projects>(AUTH_ENDPOINTS.API_PROJECTS, {
    headers: {
      'X-OWOX-Authorization': `Bearer ${token}`,
    },
  });
  return response.data;
}

/**
 * Authentication API service object for backward compatibility
 */
export const AuthApiService = {
  signIn,
  signOut,
  refreshAccessToken,
  getUserApi,
  getProjectsApi,
};

// Export as default for convenience
export default AuthApiService;
