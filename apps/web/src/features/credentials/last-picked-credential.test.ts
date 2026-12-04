import { afterEach, describe, expect, it, vi } from 'vitest';
import { lastPickedKey, readLastPicked, rememberPicked } from './last-picked-credential';

describe('last picked Credential', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('keys by user, project, consumer and type', () => {
    expect(lastPickedKey('u1', 'p1', 'storage', 'GOOGLE_BIGQUERY')).toBe(
      'owox.credentials.last-picked.u1.p1.storage.GOOGLE_BIGQUERY'
    );
  });

  it('stores only the id and reads it back', () => {
    rememberPicked('k', 'cred-1');
    expect(localStorage.getItem('k')).toBe('cred-1');
    expect(readLastPicked('k')).toBe('cred-1');
  });

  it('does not throw when localStorage throws', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(readLastPicked('k')).toBeNull();
    expect(() => {
      rememberPicked('k', 'cred-1');
    }).not.toThrow();
  });
});
