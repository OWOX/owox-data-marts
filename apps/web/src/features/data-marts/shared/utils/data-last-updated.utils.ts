import type {
  DataLastUpdatedCoverage,
  DataLastUpdatedDto,
} from '../types/api/response/data-mart-data-last-updated.dto';
import { formatRelativeTime } from '../../../../shared/utils';

const ABSOLUTE_FORMAT = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

/** "Jul 25, 2026, 08:30 AM" — the exact-value companion to the relative label. */
export function formatAbsoluteTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : ABSOLUTE_FORMAT.format(date);
}

/**
 * The headline label for a snapshot. Semantics are deliberate:
 * - null block → the check never ran → "Unknown";
 * - null timestamp → the warehouse could not tell → "Unknown", never "stale";
 * - partial coverage → the true time can only be more recent, so the value is a floor.
 */
export function formatDataLastUpdatedLabel(block: DataLastUpdatedDto | null | undefined): string {
  if (!block?.dataLastUpdatedAt) return 'Unknown';
  const relative = formatRelativeTime(block.dataLastUpdatedAt);
  return block.coverage === 'partial' ? `≥ ${relative}` : relative;
}

/** One-line explanation of the coverage flag for tooltips. */
export function describeCoverage(coverage: DataLastUpdatedCoverage): string {
  switch (coverage) {
    case 'complete':
      return 'All source tables were checked.';
    case 'partial':
      return 'Some source tables could not be checked — the actual time can only be more recent.';
    case 'unavailable':
      return 'The storage did not report when the source tables last changed.';
  }
}
