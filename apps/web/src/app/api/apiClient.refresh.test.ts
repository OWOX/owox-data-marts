import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { showApiErrorToast } from '../../shared/utils';

vi.mock('../../shared/utils', () => ({ showApiErrorToast: vi.fn() }));

const refreshToken = vi.hoisted(() => vi.fn<() => Promise<string>>());
const session = vi.hoisted(() => ({
  projectId: 'project-a',
  userId: 'user-a',
  token: 'expired-token',
}));

vi.mock('./token-provider', () => ({
  getTokenProvider: () => ({
    getAccessToken: () => session.token,
    getProjectId: () => session.projectId,
    getUserId: () => session.userId,
    refreshToken: async () => {
      session.token = await refreshToken();
      return session.token;
    },
  }),
}));

// The instance must be callable: the interceptor retries the original request through it.
vi.mock('axios', () => {
  const instance = Object.assign(vi.fn(), {
    interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } },
  });
  return {
    __esModule: true,
    default: { create: vi.fn().mockReturnValue(instance) },
    AxiosHeaders: vi.fn(),
  };
});

type Retry = ReturnType<typeof vi.fn> & {
  interceptors: { response: { use: ReturnType<typeof vi.fn> } };
};

async function load() {
  const axios = await import('axios');
  const { refreshMemberAccessToken } = await import('./apiClient');
  const instance = (axios.default.create as unknown as ReturnType<typeof vi.fn>).mock.results[0]
    .value as Retry;
  const onRejected = instance.interceptors.response.use.mock.calls[0][1] as (
    e: unknown
  ) => Promise<unknown>;
  return { retry: instance, onRejected, refreshMemberAccessToken };
}

const expired = () => ({
  response: { status: 401 },
  config: {
    headers: {},
    expectedSession: { projectId: session.projectId, userId: session.userId },
  },
});

describe('apiClient — token refresh', () => {
  const onLogout = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    session.token = 'expired-token';
    window.addEventListener('auth:logout', onLogout);
  });

  afterEach(() => {
    window.removeEventListener('auth:logout', onLogout);
  });

  it('does not refresh or replay a request sent without a captured session', async () => {
    const { retry, onRejected } = await load();
    const rejection = { response: { status: 401 }, config: { headers: {} } };
    await expect(onRejected(rejection)).rejects.toBe(rejection);

    expect(refreshToken).not.toHaveBeenCalled();
    expect(retry).not.toHaveBeenCalled();
    expect(onLogout).not.toHaveBeenCalled();
  });

  // The retry used to run inside the refresh's try, so a validation error on it signed the user
  // out — and the form lost the field errors it would have highlighted.
  it('passes a rejected retry on unchanged and keeps the user signed in', async () => {
    refreshToken.mockResolvedValue('fresh-token');
    const { retry, onRejected } = await load();
    const rejectedSave = { response: { status: 400, data: { message: 'Invalid config' } } };
    retry.mockRejectedValue(rejectedSave);

    await expect(onRejected(expired())).rejects.toBe(rejectedSave);

    expect(onLogout).not.toHaveBeenCalled();
  });

  it('returns the retried response after a refresh', async () => {
    refreshToken.mockResolvedValue('fresh-token');
    const { retry, onRejected } = await load();
    retry.mockResolvedValue({ status: 200, data: 'ok' });

    await expect(onRejected(expired())).resolves.toEqual({ status: 200, data: 'ok' });
    const [request] = retry.mock.calls[0] as [{ headers: Record<string, string> }];
    expect(request.headers['X-OWOX-Authorization']).toBe('Bearer fresh-token');
  });

  it('signs the user out when the refresh fails', async () => {
    refreshToken.mockRejectedValue(new Error('refresh token expired'));
    const { retry, onRejected } = await load();

    await expect(onRejected(expired())).rejects.toThrow('Token refresh failed');

    expect(onLogout).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
  });

  it('signs the user out when the fresh token is refused too', async () => {
    refreshToken.mockResolvedValue('fresh-token');
    const { retry, onRejected } = await load();
    retry.mockRejectedValue({ response: { status: 401 } });

    await expect(onRejected(expired())).rejects.toThrow('Token refresh failed');

    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it('keeps the App session when a billing request refuses the fresh token', async () => {
    refreshToken.mockResolvedValue('fresh-token');
    const { retry, onRejected } = await load();
    const rejectedRead = { response: { status: 401 } };
    retry.mockRejectedValue(rejectedRead);
    const request = expired();

    await expect(
      onRejected({ ...request, config: { ...request.config, skipLogoutOnUnauthorizedRetry: true } })
    ).rejects.toBe(rejectedRead);

    expect(refreshToken).toHaveBeenCalledTimes(1);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(onLogout).not.toHaveBeenCalled();
  });

  // A plugin asking for the member token after an idle period must not start a second
  // refreshSession() beside the one a 401 already started.
  it('shares one refresh between the interceptor and refreshMemberAccessToken', async () => {
    let resolve!: (token: string) => void;
    refreshToken.mockReturnValue(new Promise<string>(r => (resolve = r)));
    const { retry, onRejected, refreshMemberAccessToken } = await load();
    retry.mockResolvedValue({ status: 200, data: 'ok' });

    const intercepted = onRejected(expired());
    const shared = refreshMemberAccessToken();
    resolve('fresh-token');

    await expect(shared).resolves.toBe('fresh-token');
    await expect(intercepted).resolves.toEqual({ status: 200, data: 'ok' });
    expect(refreshToken).toHaveBeenCalledTimes(1);
  });

  describe('refresh service unavailable', () => {
    const unavailableError = () =>
      Object.assign(new Error('Something went wrong on our side. Please try again'), {
        name: 'SessionServiceUnavailableError',
      });

    it('keeps the session when the refresh service is unavailable', async () => {
      refreshToken.mockRejectedValue(unavailableError());
      const { retry, onRejected } = await load();

      await expect(onRejected(expired())).rejects.toThrow('Something went wrong on our side');

      expect(onLogout).not.toHaveBeenCalled();
      expect(retry).not.toHaveBeenCalled();
      expect(showApiErrorToast).toHaveBeenCalledOnce();
      expect(showApiErrorToast).toHaveBeenCalledWith(
        undefined,
        'Something went wrong on our side. Please try again',
        expect.objectContaining({ id: expect.any(String) })
      );
    });

    it('does not toast an unavailable refresh for a request that skips toasts', async () => {
      refreshToken.mockRejectedValue(unavailableError());
      const { onRejected } = await load();
      const request = expired();

      await expect(
        onRejected({ ...request, config: { ...request.config, skipErrorToast: true } })
      ).rejects.toThrow();

      expect(showApiErrorToast).not.toHaveBeenCalled();
      expect(onLogout).not.toHaveBeenCalled();
    });

    it('shares one failed refresh between two requests', async () => {
      refreshToken.mockRejectedValue(unavailableError());
      const { onRejected } = await load();

      const results = await Promise.allSettled([onRejected(expired()), onRejected(expired())]);

      expect(results.map(r => r.status)).toEqual(['rejected', 'rejected']);
      expect(refreshToken).toHaveBeenCalledTimes(1);
      expect(onLogout).not.toHaveBeenCalled();
    });

    it('still signs out when the refresh is rejected', async () => {
      refreshToken.mockRejectedValue(new Error('Token refresh failed: atm4'));
      const { onRejected } = await load();

      await expect(onRejected(expired())).rejects.toThrow('Token refresh failed');

      expect(onLogout).toHaveBeenCalledTimes(1);
      expect((onLogout.mock.calls[0][0] as CustomEvent).detail.reason).toBe('token_refresh_failed');
    });
  });
});
