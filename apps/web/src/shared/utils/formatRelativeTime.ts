const RELATIVE_FORMAT = new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' });

const RELATIVE_STEPS: { limitMs: number; divisorMs: number; unit: Intl.RelativeTimeFormatUnit }[] =
  [
    { limitMs: 60_000, divisorMs: 1_000, unit: 'second' },
    { limitMs: 3_600_000, divisorMs: 60_000, unit: 'minute' },
    { limitMs: 86_400_000, divisorMs: 3_600_000, unit: 'hour' },
    { limitMs: 30 * 86_400_000, divisorMs: 86_400_000, unit: 'day' },
    { limitMs: 365 * 86_400_000, divisorMs: 30 * 86_400_000, unit: 'month' },
    { limitMs: Number.POSITIVE_INFINITY, divisorMs: 365 * 86_400_000, unit: 'year' },
  ];

/** "5 minutes ago" / "2 days ago"; `now` is injectable for tests. */
export function formatRelativeTime(iso: string, now: Date = new Date()): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const elapsedMs = Math.max(0, now.getTime() - then);
  // The last step has an Infinity limit, so find() always matches.
  const step =
    RELATIVE_STEPS.find(s => elapsedMs < s.limitMs) ?? RELATIVE_STEPS[RELATIVE_STEPS.length - 1];
  return RELATIVE_FORMAT.format(-Math.round(elapsedMs / step.divisorMs), step.unit);
}
