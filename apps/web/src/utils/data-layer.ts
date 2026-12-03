export interface DataLayerEvent {
  event: string;
  eventType?: 'app' | 'system';
  category?: string;
  action?: string;
  // Null clears what an earlier push set: GTM keeps the last value pushed for a key.
  label?: string | null;
  context?: string | null;
  value?: string | null;
  details?: string;
  error?: string | null;
  timestamp?: number;
  [key: string]: unknown;
}

export interface UserIdentifiedEvent extends DataLayerEvent {
  event: 'system_user_identified';
  userId: string;
  userEmail?: string;
  userFullName?: string;
}

export type AnalyticsEvent = DataLayerEvent | UserIdentifiedEvent;

export interface DataLayer {
  push: (data: AnalyticsEvent | Record<string, unknown>) => void;
}

declare global {
  interface Window {
    dataLayer?: DataLayer;
  }
}

/**
 * When true, no events are pushed to dataLayer (GTM / GA4 / PostHog tags).
 * Used for view-only sessions so product analytics stay off for these users.
 */
let analyticsDisabled = false;

/**
 * Enable or disable client analytics emission (dataLayer pushes).
 */
export function setAnalyticsDisabled(disabled: boolean): void {
  analyticsDisabled = disabled;
}

export function isAnalyticsDisabled(): boolean {
  return analyticsDisabled;
}

/**
 * Suppress client analytics for view-only sessions by no-op'ing dataLayer pushes.
 * GTM is not bootstrapped for these sessions separately in GoogleTagManager.
 */
export function suppressClientAnalytics(): void {
  setAnalyticsDisabled(true);
}

const initializeDataLayer = (): void => {
  if (typeof window !== 'undefined' && !window.dataLayer) {
    window.dataLayer = [] as unknown as DataLayer;
  }
};

export const trackEvent = (eventData: AnalyticsEvent): void => {
  if (analyticsDisabled) {
    return;
  }
  eventData.timestamp = eventData.timestamp ?? Date.now();
  eventData.eventType = eventData.eventType ?? 'app';
  // Always present, if only as undefined: GTM keeps the last value pushed for a key, and the
  // PostHog tag forwards `details`, so an event without it would carry an earlier event's.
  pushToDataLayer({ ...eventData, details: eventData.details });
};

export const trackUserIdentified = (identifiedEvent: Omit<UserIdentifiedEvent, 'event'>): void => {
  trackEvent({
    event: 'system_user_identified',
    eventType: 'system',
    category: 'UserSession',
    action: 'Identified',
    ...identifiedEvent,
  });
};

// Set by the sign-in backend on the first sign-in of a user: `<userId>|<creationSource>`.
const SIGN_UP_COOKIE = 'idp-owox-sign-up';

/** Reports the sign-up the backend marked for `userId`, once: the marker is removed on read. */
export const trackPendingSignUp = (userId: string): void => {
  const marker = new RegExp(`(?:^|; )${SIGN_UP_COOKIE}=([^;]*)`).exec(document.cookie);
  if (!marker) return;
  document.cookie = `${SIGN_UP_COOKIE}=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/`;
  let value: string;
  try {
    value = decodeURIComponent(marker[1]);
  } catch {
    return;
  }
  const [markedUserId, ...rest] = value.split('|');
  const creationSource = rest.join('|');
  if (markedUserId !== userId) return;
  trackEvent({
    event: 'sign_up',
    category: 'UserSession',
    action: 'signUp',
    label: null,
    details: creationSource || undefined,
  });
};

export const trackLogout = (): void => {
  trackEvent({
    event: 'system_user_logged_out',
    eventType: 'system',
    category: 'UserSession',
    action: 'Logout',
  });
};

export const pushToDataLayer = (data: Record<string, unknown>): void => {
  if (analyticsDisabled) {
    return;
  }
  if (typeof window !== 'undefined') {
    initializeDataLayer();
    try {
      window.dataLayer?.push(data);
    } catch (error) {
      console.error('Failed to push data to dataLayer', error);
    }
  }
};
