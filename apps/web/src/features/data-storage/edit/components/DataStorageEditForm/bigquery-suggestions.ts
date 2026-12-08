import type { StorageLocationSummaryDto, StorageNamespaceNodeDto } from '../../../shared/api/types';
import { googleBigQueryLocationOptions } from '../../../shared';

export function projectFillIn(
  projects: StorageNamespaceNodeDto[]
): { value: string; hint: string } | null {
  if (projects.length !== 1) return null;
  const [project] = projects;
  return {
    value: project.id,
    hint:
      project.source === 'service_account_key'
        ? 'From the Service Account key.'
        : 'Only project available.',
  };
}

export function matchLocationOption(location: string): string | null {
  const lower = location.toLowerCase();
  return googleBigQueryLocationOptions.find(o => o.value.toLowerCase() === lower)?.value ?? null;
}

export function locationSuggestion(
  summary: StorageLocationSummaryDto
): { value: string; count: number; total: number } | null {
  if (!summary.suggestedLocation) return null;
  const value = matchLocationOption(summary.suggestedLocation);
  if (!value) return null;
  const suggested = summary.suggestedLocation.toLowerCase();
  const count = summary.locations
    .filter(l => l.location.toLowerCase() === suggested)
    .reduce((sum, l) => sum + l.datasetCount, 0);
  const total = summary.locations.reduce((sum, l) => sum + l.datasetCount, 0);
  return { value, count, total };
}
