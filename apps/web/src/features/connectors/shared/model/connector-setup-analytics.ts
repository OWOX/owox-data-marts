import { trackCustomConnectorEvent } from '../../../connector-builder/shared/model/analytics';
import { trackEvent } from '../../../../utils';
import { findListOption, sameListValue, splitListValue } from '../utils/dynamic-options.utils';
import type { ConnectorListItem } from './types/connector';
import type { ConnectorSpecificationResponseApiDto } from '../api';

/**
 * What the Data Mart wizard's `connector_setup` events say about the connector. A custom
 * connector's name is only unique within its project, so its id is what ties these events to
 * the connector builder's. `savedVersion` is the version the Data Mart is saved with: the
 * connector's own `version` is its active one. A bundled connector sends nulls, as GTM keeps
 * the last value pushed for a key a push leaves out. They also travel as JSON in `details`,
 * which the PostHog tag in GTM forwards; it forwards no other key of these.
 */
export function connectorSetupProperties(
  connector: ConnectorListItem | null | undefined,
  savedVersion: number | undefined
) {
  const properties = connector?.isCustom
    ? {
        isCustom: true,
        connectorId: connector.id ?? null,
        connectorVersion: savedVersion ?? connector.version ?? null,
        versionPinned: savedVersion !== undefined,
      }
    : { isCustom: false, connectorId: null, connectorVersion: null, versionPinned: null };
  return { ...properties, details: JSON.stringify(properties) };
}

/** The part of a Data Mart's connector source a pin lives in. */
interface PinnedSource {
  name: string;
  version?: number;
}

/**
 * Reports a Data Mart saved with a different pin of its custom connector than it had. A pick in
 * the version popover is only a pick until the Data Mart is saved with it.
 */
export function trackSavedVersionPin(
  dataMartId: string,
  previous: PinnedSource | undefined,
  saved: PinnedSource,
  connector: ConnectorListItem | null
): void {
  if (!connector?.isCustom || connector.name !== saved.name) return;
  const before = previous?.name === saved.name ? previous.version : undefined;
  if (before === saved.version) return;
  trackCustomConnectorEvent(
    'custom_connector_version_pinned',
    { id: connector.id ?? null, name: connector.name, title: connector.displayName },
    {
      action: saved.version === undefined ? 'FollowActive' : 'Pin',
      version: saved.version ?? null,
      previousVersion: before ?? null,
      activeVersion: connector.version ?? null,
      dataMartId,
    }
  );
}

/** How many values of one list field the member picked, typed, or the form filled in. */
export interface ListValueCounts {
  picked: number;
  typed: number;
  auto: number;
}

/**
 * Sorts the values of a list field by where they came from. A value the form filled in counts
 * as `auto` even when it is an option; the rest match an option (`picked`) or do not (`typed`).
 */
export function countListValues(
  value: unknown,
  options: readonly { value: string }[],
  parse: ConnectorSpecificationResponseApiDto['parse'],
  autoValue: string | undefined,
  multiple: boolean
): ListValueCounts {
  const counts = { picked: 0, typed: 0, auto: 0 };
  const auto = autoValue === undefined ? [] : splitListValue(autoValue, multiple);
  for (const item of typeof value === 'string' ? splitListValue(value, multiple) : []) {
    if (auto.some(filled => sameListValue(filled, item, parse))) counts.auto += 1;
    else if (findListOption(options, item, parse)) counts.picked += 1;
    else counts.typed += 1;
  }
  return counts;
}

/** Reports one list field saved with a changed value. Counts only: never values or labels. */
export function trackFieldOptionsSet(
  connector: ConnectorListItem,
  field: string,
  counts: ListValueCounts
): void {
  trackEvent({
    event: 'connector_field_options_set',
    category: connector.name,
    action: 'saved',
    details: JSON.stringify({
      connector: connector.name,
      field,
      custom: connector.isCustom === true,
      ...counts,
    }),
  });
}

/**
 * The list fields whose value differs from the opened one. A `MULTIPLE` field compares its
 * values as a set, so the order or the separator is not a change.
 */
export function changedListFields(
  fields: readonly { name: string; multiple: boolean }[],
  current: Record<string, unknown>,
  opened: Record<string, unknown>
): string[] {
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  return fields
    .filter(({ name, multiple }) => {
      if (!multiple) return text(current[name]).trim() !== text(opened[name]).trim();
      const before = new Set(splitListValue(text(opened[name])));
      const now = new Set(splitListValue(text(current[name])));
      return before.size !== now.size || [...now].some(value => !before.has(value));
    })
    .map(({ name }) => name);
}
