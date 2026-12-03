// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isAnalyticsDisabled,
  pushToDataLayer,
  setAnalyticsDisabled,
  suppressClientAnalytics,
  trackEvent,
  trackLogout,
  trackPendingSignUp,
  trackUserIdentified,
} from './data-layer';

describe('data-layer analytics gate', () => {
  beforeEach(() => {
    setAnalyticsDisabled(false);
    window.dataLayer = { push: vi.fn() } as unknown as typeof window.dataLayer;
  });

  afterEach(() => {
    setAnalyticsDisabled(false);
    vi.restoreAllMocks();
  });

  it('pushes events when analytics are enabled', () => {
    trackEvent({ event: 'test_event', category: 'Test', action: 'Click' });

    expect(window.dataLayer?.push).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'test_event',
        category: 'Test',
        action: 'Click',
        eventType: 'app',
      })
    );
  });

  // GTM keeps the last value pushed for a key. A push that leaves `details` out would hand the
  // PostHog tag whatever an earlier event put there, so every event sets it.
  it('always sends details, empty when the event has none', () => {
    trackEvent({ event: 'test_event', category: 'Test' });

    const pushed = vi.mocked(window.dataLayer!.push).mock.calls[0][0] as Record<string, unknown>;
    expect(Object.keys(pushed)).toContain('details');
    expect(pushed.details).toBeUndefined();
  });

  it('does not push trackEvent / identify / logout when analytics are disabled', () => {
    setAnalyticsDisabled(true);

    trackEvent({ event: 'should_not_fire' });
    trackUserIdentified({ userId: 'u1', userEmail: 'a@b.c' });
    trackLogout();
    pushToDataLayer({ projectId: 'p1' });

    expect(window.dataLayer?.push).not.toHaveBeenCalled();
    expect(isAnalyticsDisabled()).toBe(true);
  });

  it('reports a marked sign-up once, and only for the marked user', () => {
    document.cookie = 'idp-owox-sign-up=user-1%7Cclaude; Path=/';

    trackPendingSignUp('user-1');
    trackPendingSignUp('user-1');

    expect(window.dataLayer?.push).toHaveBeenCalledTimes(1);
    expect(window.dataLayer?.push).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'sign_up',
        eventType: 'app',
        category: 'UserSession',
        action: 'signUp',
        label: null,
        details: 'claude',
      })
    );
    expect(document.cookie).not.toContain('idp-owox-sign-up');

    document.cookie = 'idp-owox-sign-up=user-1%7Cclaude; Path=/';
    trackPendingSignUp('user-2');

    expect(window.dataLayer?.push).toHaveBeenCalledTimes(1);
    expect(document.cookie).not.toContain('idp-owox-sign-up');
  });

  it('keeps a creation source that contains the separator', () => {
    document.cookie = 'idp-owox-sign-up=user-1%7Ca%7Cb; Path=/';

    trackPendingSignUp('user-1');

    expect(window.dataLayer?.push).toHaveBeenCalledWith(
      expect.objectContaining({ details: 'a|b' })
    );
  });

  it('reports a sign-up that has no creation source', () => {
    document.cookie = 'idp-owox-sign-up=user-1%7C; Path=/';

    trackPendingSignUp('user-1');

    expect(window.dataLayer?.push).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'sign_up', details: undefined })
    );
  });

  it('drops a sign-up marker that cannot be decoded', () => {
    document.cookie = 'idp-owox-sign-up=%E0%A4%A; Path=/';
    expect(document.cookie).toContain('idp-owox-sign-up');

    expect(() => {
      trackPendingSignUp('user-1');
    }).not.toThrow();

    expect(window.dataLayer?.push).not.toHaveBeenCalled();
    expect(document.cookie).not.toContain('idp-owox-sign-up');
  });

  it('suppressClientAnalytics disables dataLayer pushes', () => {
    suppressClientAnalytics();
    trackEvent({ event: 'blocked' });

    expect(isAnalyticsDisabled()).toBe(true);
    expect(window.dataLayer?.push).not.toHaveBeenCalled();
  });

  it('re-enables pushes after setAnalyticsDisabled(false)', () => {
    setAnalyticsDisabled(true);
    trackEvent({ event: 'blocked' });
    expect(window.dataLayer?.push).not.toHaveBeenCalled();

    setAnalyticsDisabled(false);
    trackEvent({ event: 'allowed' });
    expect(window.dataLayer?.push).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'allowed' })
    );
  });
});
