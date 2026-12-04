const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const formatter = new Intl.RelativeTimeFormat('en-US', { numeric: 'always' });

/** Returns null for an unparsable date. */
export function releaseAge(date: string, now: Date = new Date()): string | null {
  const time = new Date(date).getTime();
  if (Number.isNaN(time)) return null;

  // A GitHub clock ahead of the browser would otherwise read as a future date.
  const elapsed = Math.max(0, now.getTime() - time);
  if (elapsed < MINUTE) return 'just now';

  const days = Math.floor(elapsed / DAY);
  const [value, unit]: [number, Intl.RelativeTimeFormatUnit] =
    elapsed < HOUR
      ? [Math.floor(elapsed / MINUTE), 'minute']
      : elapsed < DAY
        ? [Math.floor(elapsed / HOUR), 'hour']
        : days < 30
          ? [days, 'day']
          : days < 365
            ? [Math.floor(days / 30), 'month']
            : [Math.floor(days / 365), 'year'];
  return formatter.format(-value, unit);
}
