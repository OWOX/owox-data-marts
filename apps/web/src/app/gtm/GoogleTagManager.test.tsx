// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RequestStatus } from '../../shared/types/request-status';
import { GoogleTagManager } from './GoogleTagManager';

vi.mock('../store/hooks', () => ({
  useFlags: vi.fn(),
}));

vi.mock('../../features/idp', () => ({
  useAuth: vi.fn(),
  isViewOnlySession: (user: { viewOnly?: boolean } | null | undefined) => user?.viewOnly === true,
}));

const { useFlags } = await import('../store/hooks');
const { useAuth } = await import('../../features/idp');

describe('GoogleTagManager', () => {
  beforeEach(() => {
    cleanup();
    document.head.innerHTML = '';
    document.body.innerHTML = '';
    window.dataLayer = undefined;
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('does nothing when flags are not loaded', () => {
    vi.mocked(useFlags).mockReturnValue({ flags: null, callState: RequestStatus.LOADING } as never);
    vi.mocked(useAuth).mockReturnValue({ user: { id: 'u', projectId: 'p' } } as never);

    render(<GoogleTagManager />);

    expect(document.getElementById('gtm-script')).toBeNull();
    expect(document.getElementById('gtm-noscript')).toBeNull();
  });

  it('does not install GTM for view-only sessions', () => {
    vi.mocked(useFlags).mockReturnValue({
      flags: { GOOGLE_TAG_MANAGER_CONTAINER_ID: 'GTM-TEST123' },
      callState: RequestStatus.LOADED,
    } as never);
    vi.mocked(useAuth).mockReturnValue({
      user: { id: 'u', projectId: 'p', viewOnly: true },
    } as never);

    render(<GoogleTagManager />);

    expect(document.getElementById('gtm-script')).toBeNull();
    expect(document.getElementById('gtm-noscript')).toBeNull();
  });

  it('does not install GTM when user is still null', () => {
    vi.mocked(useFlags).mockReturnValue({
      flags: { GOOGLE_TAG_MANAGER_CONTAINER_ID: 'GTM-TEST123' },
      callState: RequestStatus.LOADED,
    } as never);
    vi.mocked(useAuth).mockReturnValue({ user: null } as never);

    render(<GoogleTagManager />);

    expect(document.getElementById('gtm-script')).toBeNull();
  });

  it('does not install GTM when project roles are empty', () => {
    vi.mocked(useFlags).mockReturnValue({
      flags: { GOOGLE_TAG_MANAGER_CONTAINER_ID: 'GTM-TEST123' },
      callState: RequestStatus.LOADED,
    } as never);
    vi.mocked(useAuth).mockReturnValue({
      user: { id: 'u', projectId: 'p', roles: [], viewOnly: false },
    } as never);

    render(<GoogleTagManager />);

    expect(document.getElementById('gtm-script')).toBeNull();
    expect(document.getElementById('gtm-noscript')).toBeNull();
  });

  it('installs GTM after project access becomes available', () => {
    vi.mocked(useFlags).mockReturnValue({
      flags: { GOOGLE_TAG_MANAGER_CONTAINER_ID: 'GTM-TEST123' },
      callState: RequestStatus.LOADED,
    } as never);
    vi.mocked(useAuth).mockReturnValue({ user: { id: 'u', roles: [] } } as never);
    const { rerender } = render(<GoogleTagManager />);
    expect(document.getElementById('gtm-script')).toBeNull();

    vi.mocked(useAuth).mockReturnValue({ user: { id: 'u', roles: ['viewer'] } } as never);
    rerender(<GoogleTagManager />);

    expect(document.getElementById('gtm-script')).not.toBeNull();
    expect(document.getElementById('gtm-noscript')).not.toBeNull();
  });

  it('keeps a pending sign-up until project roles let GTM load', () => {
    const push = vi.fn();
    window.dataLayer = { push } as unknown as typeof window.dataLayer;
    document.cookie = 'idp-owox-sign-up=u%7Cclaude; Path=/';
    vi.mocked(useFlags).mockReturnValue({
      flags: { GOOGLE_TAG_MANAGER_CONTAINER_ID: 'GTM-TEST123' },
      callState: RequestStatus.LOADED,
    } as never);
    vi.mocked(useAuth).mockReturnValue({ user: { id: 'u', roles: [] } } as never);
    const { rerender } = render(<GoogleTagManager />);

    expect(push).not.toHaveBeenCalled();
    expect(document.cookie).toContain('idp-owox-sign-up');

    vi.mocked(useAuth).mockReturnValue({ user: { id: 'u', roles: ['viewer'] } } as never);
    rerender(<GoogleTagManager />);

    expect(push).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'sign_up', details: 'claude' })
    );
    expect(document.cookie).not.toContain('idp-owox-sign-up');
  });

  it('installs GTM when container id is set and session is not view-only', () => {
    vi.mocked(useFlags).mockReturnValue({
      flags: { GOOGLE_TAG_MANAGER_CONTAINER_ID: 'GTM-TEST123' },
      callState: RequestStatus.LOADED,
    } as never);
    vi.mocked(useAuth).mockReturnValue({
      user: { id: 'u', projectId: 'p' },
    } as never);

    render(<GoogleTagManager />);

    expect(document.getElementById('gtm-script')).not.toBeNull();
    expect(document.getElementById('gtm-noscript')).not.toBeNull();
    expect(document.getElementById('gtm-script')?.innerHTML).toContain('GTM-TEST123');
  });

  it('does nothing when container id flag is empty', () => {
    vi.mocked(useFlags).mockReturnValue({
      flags: { GOOGLE_TAG_MANAGER_CONTAINER_ID: '  ' },
      callState: RequestStatus.LOADED,
    } as never);
    vi.mocked(useAuth).mockReturnValue({
      user: { id: 'u', projectId: 'p' },
    } as never);

    render(<GoogleTagManager />);

    expect(document.getElementById('gtm-script')).toBeNull();
  });
});
