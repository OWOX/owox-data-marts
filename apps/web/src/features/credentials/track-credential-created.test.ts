import { beforeEach, describe, expect, it, vi } from 'vitest';
import { trackCredentialCreated } from './track-credential-created';
import type { Credential } from './types';

const trackEvent = vi.hoisted(() => vi.fn());

vi.mock('../../utils/data-layer', () => ({
  trackEvent: (...args: unknown[]) => trackEvent(...args) as unknown,
}));

const credential = { id: 'cred-1', definition: { id: 'google-oauth' } } as Credential;

describe('trackCredentialCreated', () => {
  beforeEach(() => {
    trackEvent.mockReset();
  });

  it('sends a null surface and no details when no surface is given', () => {
    trackCredentialCreated('storage', 'GOOGLE_BIGQUERY', credential, undefined, undefined);

    expect(trackEvent).toHaveBeenCalledExactlyOnceWith({
      event: 'storage_credential_created',
      category: 'DataStorage',
      action: 'google-oauth',
      label: 'GOOGLE_BIGQUERY',
      context: null,
      value: null,
      surface: null,
    });
    expect(trackEvent.mock.calls[0][0]).not.toHaveProperty('details');
  });

  it.each(['inline', 'sheet'] as const)('sends the %s surface and the same in details', surface => {
    trackCredentialCreated('destination', 'GOOGLE_SHEETS', credential, 'data-mart', surface);

    expect(trackEvent).toHaveBeenCalledExactlyOnceWith({
      event: 'destination_credential_created',
      category: 'DataDestination',
      action: 'google-oauth',
      label: 'GOOGLE_SHEETS',
      context: 'data-mart',
      value: null,
      surface,
      details: JSON.stringify({ surface }),
    });
  });
});
