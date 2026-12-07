import { StrictMode, useContext, useEffect } from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from './AuthContext';
import { AuthContext } from './AuthContext.types';
import { clearTokenProvider, getTokenProvider } from '../../../app/api/token-provider';
import type { AuthContextType } from './AuthContext.types';

const api = vi.hoisted(() => ({
  refreshAccessToken: vi.fn(),
  getUserApi: vi.fn(),
  signIn: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock('../services', async () => ({
  ...api,
  RedirectStorageService: (await import('../services/redirect-storage.service'))
    .RedirectStorageService,
  isBlockedUserError: () => false,
  isSessionServiceUnavailable: (e: unknown) =>
    (e as Error | undefined)?.name === 'SessionServiceUnavailableError',
  isViewOnlySession: () => false,
}));
vi.mock('../../../utils', () => ({
  pushToDataLayer: vi.fn(),
  trackUserIdentified: vi.fn(),
  trackLogout: vi.fn(),
  suppressClientAnalytics: vi.fn(),
  setAnalyticsDisabled: vi.fn(),
}));
vi.mock('../../../app/services/app-flags.service', () => ({
  appFlagsService: { getFlags: vi.fn().mockResolvedValue({}) },
}));

const unavailable = () =>
  Object.assign(new Error('Something went wrong on our side. Please try again'), {
    name: 'SessionServiceUnavailableError',
  });

let auth: AuthContextType | null = null;

function Status() {
  const context = useContext(AuthContext);
  useEffect(() => {
    auth = context;
  });
  return <span>{context?.status}</span>;
}

function renderAuth() {
  return render(
    <StrictMode>
      <AuthProvider>
        <Status />
      </AuthProvider>
    </StrictMode>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  auth = null;
  clearTokenProvider();
  window.history.replaceState({}, '', '/ui/project-a/data-marts');
  api.getUserApi.mockResolvedValue({ id: 'user-1', projectId: 'project-a', roles: ['editor'] });
});

afterEach(() => {
  clearTokenProvider();
  window.history.replaceState({}, '', '/');
});

describe('AuthProvider refresh', () => {
  it('keeps the user signed in when the refresh service is unavailable', async () => {
    api.refreshAccessToken.mockResolvedValue({ accessToken: 'token-a' });
    renderAuth();
    await screen.findByText('authenticated');
    api.refreshAccessToken.mockRejectedValue(unavailable());
    api.signIn.mockClear();

    await act(async () => {
      await expect(auth?.refreshToken()).rejects.toMatchObject({
        name: 'SessionServiceUnavailableError',
      });
    });

    expect(screen.getByText('authenticated')).toBeInTheDocument();
    expect(getTokenProvider()).not.toBeNull();
    expect(api.signIn).not.toHaveBeenCalled();
  });

  it('keeps the user signed in when the user lookup is unavailable after a refresh', async () => {
    api.refreshAccessToken.mockResolvedValue({ accessToken: 'token-a' });
    renderAuth();
    await screen.findByText('authenticated');
    api.getUserApi.mockRejectedValue(unavailable());

    await act(async () => {
      await expect(auth?.refreshToken()).rejects.toMatchObject({
        name: 'SessionServiceUnavailableError',
      });
    });

    expect(screen.getByText('authenticated')).toBeInTheDocument();
    expect(getTokenProvider()).not.toBeNull();
  });

  it('still goes to sign-in when the first refresh of the page fails upstream', async () => {
    api.refreshAccessToken.mockRejectedValue(unavailable());
    renderAuth();

    await screen.findByText('unauthenticated');
    expect(getTokenProvider()).toBeNull();
    expect(api.signIn).toHaveBeenCalled();
  });
});
