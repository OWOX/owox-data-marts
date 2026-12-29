import axios, {
  type AxiosInstance,
  type AxiosRequestConfig as OriginalAxiosRequestConfig,
  AxiosError,
  type InternalAxiosRequestConfig,
  AxiosHeaders,
} from 'axios';
import { showApiErrorToast } from '../../shared/utils';
import {
  isBlockedUserError,
  isSessionServiceUnavailable,
} from '../../features/idp/services/auth-api.service';
import { AuthStateManager } from './auth-state-manager';
import { getTokenProvider, type TokenProvider } from './token-provider';
import { withLoadingIndicator } from './api-loading';
import {
  ConnectProjectMismatchError,
  ConnectAccountMismatchError,
  getConnectProjectTarget,
  getPendingConnectProjectTarget,
  type ConnectProjectTarget,
} from '../../features/idp/utils/connect-project';

interface RequestSession {
  projectId: string;
  userId: string;
  viewOnly?: boolean;
}

// Extend AxiosRequestConfig to include our custom properties
export interface AxiosRequestConfig extends OriginalAxiosRequestConfig {
  skipLoadingIndicator?: boolean;
  skipAuthHeader?: boolean;
  skipErrorToast?: boolean;
  skipLogoutOnUnauthorizedRetry?: boolean;
  expectedSession?: RequestSession;
}

// Extend InternalAxiosRequestConfig to include our custom properties
interface ExtendedInternalAxiosRequestConfig extends InternalAxiosRequestConfig {
  skipAuthHeader?: boolean;
  _retry?: boolean;
  connectProjectTarget?: ConnectProjectTarget | null;
  connectUserId?: string | null;
  skipLogoutOnUnauthorizedRetry?: AxiosRequestConfig['skipLogoutOnUnauthorizedRetry'];
  skipErrorToast?: AxiosRequestConfig['skipErrorToast'];
  expectedSession?: AxiosRequestConfig['expectedSession'];
}

// Default config for the axios instance
const axiosConfig: AxiosRequestConfig = {
  // Base URL for API requests
  baseURL: import.meta.env.VITE_PUBLIC_API_URL || '/api',

  // Request timeout in milliseconds
  timeout: 30000,

  headers: {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  },
};

const apiClient: AxiosInstance = withLoadingIndicator(axios.create(axiosConfig));

/**
 * Rejections this interceptor already reported with a toast (400, 403, 404, 5xx). A caller that
 * catches the rejection asks `wasErrorToastShown` before reporting it again, so a failure is
 * shown exactly once — and one the interceptor stays silent on (a network failure, a 409) is
 * not lost.
 */
const toastedErrors = new WeakSet();

export function wasErrorToastShown(error: unknown): boolean {
  return typeof error === 'object' && error !== null && toastedErrors.has(error);
}

const authStateManager = new AuthStateManager();

/**
 * Refreshes the member's access token through the same shared refresh the 401 handling
 * below joins, so a caller outside axios never runs a second refresh beside it.
 */
export function refreshMemberAccessToken(): Promise<string> {
  const tokenProvider = getTokenProvider();
  if (!tokenProvider) {
    return Promise.reject(new Error('No token provider available'));
  }
  return authStateManager.refreshToken(() => tokenProvider.refreshToken());
}

function getRequestSession(provider: TokenProvider | null): RequestSession | undefined {
  const projectId = provider?.getProjectId?.();
  const userId = provider?.getUserId?.();
  if (!projectId || !userId || !provider?.getAccessToken()) return;
  return { projectId, userId, viewOnly: provider.isViewOnly?.() };
}

function assertExpectedSession(request: ExtendedInternalAxiosRequestConfig, token?: string | null) {
  const expected = request.expectedSession;
  if (!expected) return;
  const provider = getTokenProvider();
  if (
    provider?.getProjectId?.() !== expected.projectId ||
    provider.getUserId?.() !== expected.userId ||
    (expected.viewOnly !== undefined && provider.isViewOnly?.() !== expected.viewOnly) ||
    !provider.getAccessToken() ||
    (token !== undefined && token !== provider.getAccessToken())
  ) {
    throw new Error('The active project or account changed');
  }
}

function assertConnectSession(request: ExtendedInternalAxiosRequestConfig, token: string | null) {
  const target = request.connectProjectTarget;
  if (!target) return;
  const provider = getTokenProvider();
  const projectMatches =
    provider?.getProjectId?.() === target.projectId && provider.getAccessToken() === token;
  const userMatches =
    Boolean(request.connectUserId) && provider?.getUserId?.() === request.connectUserId;
  if (projectMatches && userMatches) return;
  const error = projectMatches
    ? new ConnectAccountMismatchError(target)
    : new ConnectProjectMismatchError(target);
  // Reject stale requests without redirecting a different page the user has since opened.
  if (getPendingConnectProjectTarget()?.url === target.url) {
    window.dispatchEvent(
      new CustomEvent('auth:logout', {
        detail: {
          reason: projectMatches ? 'connect_account_changed' : 'connect_project_mismatch',
          connectTarget: target.url,
        },
      })
    );
  }
  throw error;
}

/**
 * An ID from the address bar is a part of the request path, and the browser resolves dot segments
 * in it. No object has such an ID, so the page gets a 404 and no request is sent.
 */
function assertNoDotSegments(config: ExtendedInternalAxiosRequestConfig) {
  // The browser drops tabs, line breaks and the spaces at the end, and reads `\` as `/` and `%2e`
  // as a dot.
  const path = (config.url ?? '').split(/[?#]/, 1)[0].replace(/[^!-\uffff]/g, '');
  if (!path.split(/[/\\]/).some(segment => /^(\.|%2e){1,2}$/i.test(segment))) return;
  const message = 'The link has an ID that is not valid';
  throw new AxiosError(message, AxiosError.ERR_BAD_REQUEST, config, null, {
    status: 404,
    statusText: 'Not Found',
    data: { statusCode: 404, message },
    headers: {},
    config,
  });
}

// Request interceptor to add auth headers
apiClient.interceptors.request.use(
  (config: ExtendedInternalAxiosRequestConfig) => {
    assertNoDotSegments(config);
    if (config.skipAuthHeader) {
      return config;
    }
    const tokenProvider = getTokenProvider();
    if (!config._retry) {
      if (config.expectedSession) {
        config.expectedSession = {
          ...config.expectedSession,
          viewOnly: config.expectedSession.viewOnly ?? tokenProvider?.isViewOnly?.(),
        };
      } else {
        config.expectedSession = getRequestSession(tokenProvider);
      }
    }
    assertExpectedSession(config);

    // Keep the original target when a request is retried after navigation or token refresh.
    if (config.connectProjectTarget === undefined) {
      config.connectProjectTarget = getConnectProjectTarget(
        window.location.pathname + window.location.search + window.location.hash
      );
      config.connectUserId = config.connectProjectTarget
        ? (tokenProvider?.getUserId?.() ?? null)
        : null;
    }

    const headers = new AxiosHeaders(config.headers);
    if (headers.has('X-OWOX-Authorization')) {
      const authorization = headers.get('X-OWOX-Authorization');
      const token =
        typeof authorization === 'string' ? authorization.replace(/^Bearer /, '') : null;
      assertExpectedSession(config, token);
      assertConnectSession(config, token);
      return config;
    }

    const accessToken = tokenProvider?.getAccessToken() ?? null;
    assertConnectSession(config, accessToken);

    if (accessToken) {
      config.headers['X-OWOX-Authorization'] = `Bearer ${accessToken}`;
    }

    return config;
  },
  (error: unknown) => {
    return Promise.reject(error instanceof Error ? error : new Error('Unknown error'));
  }
);

// Response interceptor for error handling and token refresh
apiClient.interceptors.response.use(
  response => response,
  async (error: AxiosError) => {
    const originalRequest = error.config as ExtendedInternalAxiosRequestConfig | undefined;

    if (
      error.response?.status === 401 &&
      originalRequest?.expectedSession &&
      !originalRequest.skipAuthHeader &&
      !originalRequest._retry
    ) {
      assertConnectSession(originalRequest, getTokenProvider()?.getAccessToken() ?? null);
      assertExpectedSession(originalRequest);
      originalRequest._retry = true;

      const signOut = (cause: unknown) => {
        const connectTarget = getPendingConnectProjectTarget();
        if (
          (cause instanceof ConnectProjectMismatchError ||
            cause instanceof ConnectAccountMismatchError) &&
          cause.target.url !== connectTarget?.url
        ) {
          return Promise.reject(cause);
        }
        authStateManager.clear();

        window.dispatchEvent(
          new CustomEvent('auth:logout', {
            detail: {
              reason:
                cause instanceof ConnectAccountMismatchError
                  ? 'connect_account_changed'
                  : cause instanceof ConnectProjectMismatchError
                    ? 'connect_project_mismatch'
                    : isBlockedUserError(cause)
                      ? 'user_blocked'
                      : 'token_refresh_failed',
              ...(connectTarget ? { connectTarget: connectTarget.url } : {}),
            },
          })
        );

        return Promise.reject(new Error('Token refresh failed'));
      };

      let newAccessToken: string;
      try {
        const tokenProvider = getTokenProvider();
        if (!tokenProvider) {
          throw new Error('No token provider available');
        }

        newAccessToken = await authStateManager.refreshToken(() => tokenProvider.refreshToken());
      } catch (refreshError) {
        if (isSessionServiceUnavailable(refreshError)) {
          if (!originalRequest.skipErrorToast) {
            showApiErrorToast(undefined, (refreshError as Error).message, {
              id: 'server-error:session-refresh',
            });
            toastedErrors.add(refreshError as Error);
          }
          return Promise.reject(refreshError as Error);
        }
        return signOut(refreshError);
      }

      // Each request must check a shared refresh result against its original project and account.
      assertConnectSession(originalRequest, newAccessToken);
      assertExpectedSession(originalRequest, newAccessToken);
      originalRequest.headers['X-OWOX-Authorization'] = `Bearer ${newAccessToken}`;
      try {
        return await apiClient(originalRequest);
      } catch (retryError) {
        // A secondary service can refuse a fresh token while the App session is still valid.
        if (
          (retryError as AxiosError | undefined)?.response?.status === 401 &&
          !originalRequest.skipLogoutOnUnauthorizedRetry
        ) {
          return signOut(retryError);
        }
        throw retryError;
      }
    }

    const skipErrorToast = (error.config as AxiosRequestConfig | undefined)?.skipErrorToast;

    if (error.response?.status === 404 && !skipErrorToast) {
      showApiErrorToast(error, 'Resource not found');
      toastedErrors.add(error);
    }

    if (error.response?.status === 403 && !skipErrorToast) {
      const errorCode = (error.response.data as { code?: string } | undefined)?.code;
      const message =
        errorCode === 'ACTION_NOT_ALLOWED_IN_VIEW_ONLY_MODE'
          ? 'This action is not available in view-only mode'
          : 'Access forbidden - insufficient permissions';
      showApiErrorToast(error, message, { persistent: true });
      toastedErrors.add(error);
    }

    if (error.response?.status === 400 && !skipErrorToast) {
      showApiErrorToast(error, 'Bad request');
      toastedErrors.add(error);
    }

    // A 5xx used to show the user NOTHING: only 400/403/404 were toasted, and the backend
    // deliberately sends no `message` for a non-HTTP exception (it could carry SQL or internals),
    // so a failed action just looked like it did nothing. Report the failure and the request id —
    // that id is the only handle support has to find the matching server log.
    const status = error.response?.status;
    if (status !== undefined && status >= 500 && !skipErrorToast) {
      const requestId = (error.response?.data as { requestId?: string } | undefined)?.requestId;
      // Passing `undefined` rather than the error on purpose: the server body carries no usable
      // message for a 5xx, and forwarding it risks surfacing an internal one if that ever changes.
      // Toast id keys on the status, not the message: every 5xx carries a fresh request id.
      showApiErrorToast(
        undefined,
        requestId
          ? `Something went wrong on our side. Request id: ${requestId}`
          : 'Something went wrong on our side. Please try again',
        { id: `server-error:${status}` }
      );
      toastedErrors.add(error);
    }
    return Promise.reject(error);
  }
);

export default apiClient;
