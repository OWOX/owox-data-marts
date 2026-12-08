import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getUserApi,
  isSessionServiceUnavailable,
  refreshAccessToken,
  switchProject,
} from './auth-api.service';

const post = vi.hoisted(() => vi.fn());
const get = vi.hoisted(() => vi.fn());
vi.mock('axios', async importOriginal => {
  const { default: axios } = await importOriginal<typeof import('axios')>();
  return { default: { create: () => ({ post, get }), isAxiosError: axios.isAxiosError } };
});

beforeEach(() => {
  post.mockReset();
  get.mockReset();
});

describe('App session refresh', () => {
  it.each(['atm4', 'atm9'])('reads the shared cookie again after %s', async reason => {
    post
      .mockResolvedValueOnce({ data: { reason } })
      .mockResolvedValueOnce({ data: { accessToken: 'current-token' } });

    await expect(refreshAccessToken()).resolves.toEqual({ accessToken: 'current-token' });
    expect(post.mock.calls).toEqual([
      ['/auth/access-token', {}],
      ['/auth/access-token', {}],
    ]);
  });

  it('stops after one retry when there is still no valid session', async () => {
    post.mockResolvedValue({ data: { reason: 'atm4' } });

    await expect(refreshAccessToken()).rejects.toThrow('Token refresh failed: atm4');
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('retries a rejected project switch using the same account and target', async () => {
    post
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 401 } })
      .mockResolvedValueOnce({ status: 204 });

    await switchProject('project-b', 'user-a');
    expect(post.mock.calls).toEqual([
      ['/auth/project/switch', { projectId: 'project-b', expectedUserId: 'user-a' }],
      ['/auth/project/switch', { projectId: 'project-b', expectedUserId: 'user-a' }],
    ]);
  });

  it('does not retry a forbidden target project', async () => {
    const rejection = { isAxiosError: true, response: { status: 403 } };
    post.mockRejectedValue(rejection);

    await expect(switchProject('project-b', 'user-a')).rejects.toBe(rejection);
    expect(post).toHaveBeenCalledOnce();
  });

  describe('upstream failure', () => {
    const unavailable = async () => {
      const error = await refreshAccessToken().then(
        () => null,
        (e: unknown) => e
      );
      return error;
    };

    it('reports an unavailable session service when the refresh answers 500', async () => {
      post.mockRejectedValue({
        isAxiosError: true,
        response: { status: 500, data: { reason: 'atm5' } },
      });
      expect(isSessionServiceUnavailable(await unavailable())).toBe(true);
      expect(post).toHaveBeenCalledOnce();
    });

    it('reports an unavailable session service on a network error', async () => {
      post.mockRejectedValue({ isAxiosError: true, request: {} });
      expect(isSessionServiceUnavailable(await unavailable())).toBe(true);
    });

    it('reports an unavailable session service for an upstream failure with a 4xx status', async () => {
      post.mockRejectedValue({
        isAxiosError: true,
        response: { status: 429, data: { reason: 'atm5' } },
      });
      expect(isSessionServiceUnavailable(await unavailable())).toBe(true);
    });

    it('reports an unavailable session service for a gateway error', async () => {
      post.mockRejectedValue({
        isAxiosError: true,
        response: { status: 503, data: '<html>Service Unavailable</html>' },
      });
      expect(isSessionServiceUnavailable(await unavailable())).toBe(true);
    });

    it('keeps an identity contract error as a sign-out reason', async () => {
      post.mockRejectedValue({
        isAxiosError: true,
        response: { status: 502, data: { reason: 'atm6' } },
      });
      const error = await unavailable();
      expect(error).toBeInstanceOf(Error);
      expect(isSessionServiceUnavailable(error)).toBe(false);
    });

    it('keeps a rejected refresh as a sign-out reason', async () => {
      post.mockResolvedValue({ data: { reason: 'atm4' } });
      const error = await unavailable();
      expect(error).toBeInstanceOf(Error);
      expect(isSessionServiceUnavailable(error)).toBe(false);
    });
  });
});

describe('getUserApi', () => {
  const rejected = async () =>
    getUserApi('token').then(
      () => null,
      (e: unknown) => e
    );

  it('reports an unavailable session service for a 502', async () => {
    get.mockRejectedValue({ isAxiosError: true, response: { status: 502 } });
    expect(isSessionServiceUnavailable(await rejected())).toBe(true);
  });

  it('reports an unavailable session service when nothing answers', async () => {
    get.mockRejectedValue({ isAxiosError: true, request: {} });
    expect(isSessionServiceUnavailable(await rejected())).toBe(true);
  });

  it('keeps a 401 as a sign-out reason', async () => {
    const rejection = { isAxiosError: true, response: { status: 401, data: { reason: 'uam2' } } };
    get.mockRejectedValue(rejection);
    expect(await rejected()).toBe(rejection);
  });
});

describe('auth page navigation', () => {
  const location = {
    href: '',
    origin: 'https://app.test',
    pathname: '/data-marts',
    search: '',
    hash: '',
  };

  const load = async () => {
    vi.resetModules();
    const service = await import('./auth-api.service');
    const { RedirectStorageService } = await import('./redirect-storage.service');
    const save = vi.spyOn(RedirectStorageService, 'save').mockImplementation(() => undefined);
    return { ...service, save };
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    location.href = '';
    vi.stubGlobal('window', { location });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('navigates one time when sign-in is requested twice', async () => {
    const { signIn, save } = await load();

    signIn({ projectId: 'p1' });
    vi.setSystemTime(46);
    signIn();

    expect(location.href).toBe('https://app.test/auth/sign-in?projectId=p1');
    expect(save).toHaveBeenCalledOnce();
  });

  it('keeps a sign-out when a sign-in follows it', async () => {
    const { signIn, signOut } = await load();

    signOut();
    signIn();

    expect(location.href).toBe('https://app.test/auth/sign-out?redirect=%2Fauth%2Fsign-in');
  });

  it('navigates again after 2 s', async () => {
    const { signIn } = await load();

    signIn();
    vi.setSystemTime(2_001);
    signIn({ projectId: 'p2' });

    expect(location.href).toBe('https://app.test/auth/sign-in?projectId=p2');
  });
});
