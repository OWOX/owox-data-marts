import { describe, expect, it } from 'vitest';
import { releaseAge } from './releaseAge';

const now = new Date('2026-12-04T12:00:00.000Z');

describe('releaseAge', () => {
  it.each([
    ['2026-12-04T11:59:30.000Z', 'just now'],
    ['2026-12-04T12:01:00.000Z', 'just now'], // GitHub clock ahead of the browser
    ['2026-12-04T11:55:00.000Z', '5 minutes ago'],
    ['2026-12-04T09:00:00.000Z', '3 hours ago'],
    ['2026-12-03T12:00:00.000Z', '1 day ago'],
    ['2026-11-25T13:07:00.000Z', '8 days ago'],
    ['2026-10-05T12:00:00.000Z', '2 months ago'],
    ['2024-12-04T12:00:00.000Z', '2 years ago'],
    ['2026-12-04T11:59:01.000Z', 'just now'],
    ['2026-12-04T11:59:00.000Z', '1 minute ago'],
    ['2026-12-04T11:01:00.000Z', '59 minutes ago'],
    ['2026-12-04T11:00:00.000Z', '1 hour ago'],
    ['2026-12-03T13:00:00.000Z', '23 hours ago'],
    ['2026-11-05T12:00:00.000Z', '29 days ago'],
    ['2026-11-04T12:00:00.000Z', '1 month ago'],
    ['2025-12-05T12:00:00.000Z', '12 months ago'],
    ['2025-12-04T12:00:00.000Z', '1 year ago'],
  ])('%s is %s', (date, text) => {
    expect(releaseAge(date, now)).toBe(text);
  });

  it('returns null for an unparsable date', () => {
    expect(releaseAge('nope', now)).toBeNull();
  });
});
