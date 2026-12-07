import { describe, expect, it } from 'vitest';
import { formatRelativeTime } from './formatRelativeTime';

const NOW = new Date('2026-07-28T12:00:00.000Z');

describe('formatRelativeTime', () => {
  it.each([
    ['2026-07-28T11:59:30.000Z', '30 seconds ago'],
    ['2026-07-28T11:55:00.000Z', '5 minutes ago'],
    ['2026-07-28T09:00:00.000Z', '3 hours ago'],
    ['2026-07-25T12:00:00.000Z', '3 days ago'],
    ['2026-05-28T12:00:00.000Z', '2 months ago'],
    ['2024-07-28T12:00:00.000Z', '2 years ago'],
  ])('formats %s as "%s"', (iso, expected) => {
    expect(formatRelativeTime(iso, NOW)).toBe(expected);
  });

  it('clamps future timestamps (clock skew) to now instead of "in N minutes"', () => {
    expect(formatRelativeTime('2026-07-28T12:05:00.000Z', NOW)).toBe('now');
  });

  it('returns empty for garbage input', () => {
    expect(formatRelativeTime('not-a-date', NOW)).toBe('');
  });
});
