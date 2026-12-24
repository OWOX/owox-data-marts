import { DataStorageType } from '../../data-storage/shared/model/types/data-storage-type.enum';
import type { DestinationKind } from './types';
import type { EntryPoint } from './entry-link';
import { getDataMartPreset } from '../../data-marts/shared/utils/data-mart-presets';
import { DataMartDefinitionType } from '../../data-marts/shared';

/** What the user likely came for, in the setup's own terms; the setup chooses it for a new goal */
export interface SetupHint {
  /** The kind of source; a connector one may come without a name, to be picked from the list */
  source?: 'connector' | 'sql' | 'table';
  /** A connector name, matched ignoring case and separators: `tik-tok-ads` is TikTokAds */
  connector?: string;
  storage?: DataStorageType | 'OWOX';
  destinations?: DestinationKind[];
  /** The signals the hint came from, for analytics */
  from?: string[];
}

/** One signal of what the user came for; a new signal is one more of these */
export interface HintSource {
  name: string;
  read: () => Omit<SetupHint, 'from'>;
}

const DESTINATION_KEYS: Record<string, DestinationKind> = {
  'google-sheets': 'google-sheets',
  'data-studio': 'looker-studio',
  'microsoft-excel': 'excel',
  email: 'email',
  slack: 'slack',
  'microsoft-teams': 'ms-teams',
  'google-chat': 'google-chat',
  claude: 'claude',
  chatgpt: 'chatgpt',
};

const STORAGE_TYPES: string[] = Object.values(DataStorageType).filter(
  t => t !== DataStorageType.LEGACY_GOOGLE_BIGQUERY
);

const cookie = (cookies: string, name: string) => {
  for (const pair of cookies.split(';')) {
    const at = pair.indexOf('=');
    if (at > 0 && pair.slice(0, at).trim() === name) {
      try {
        return decodeURIComponent(pair.slice(at + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
};

/**
 * The `app_source`, `app_storage` and `app_destination` cookies owox.com writes, for 30 days,
 * when a visitor clicks a card there. Each holds the item's key on the site, such as
 * `facebook-marketing`, `google-bigquery` or `data-studio`.
 */
export function owoxComCookies(cookies: string): Omit<SetupHint, 'from'> {
  const source = cookie(cookies, 'app_source');
  const storage = cookie(cookies, 'app_storage');
  const destination = cookie(cookies, 'app_destination');
  const storageType = storage?.toUpperCase().replace(/-/g, '_');
  const kind = destination ? DESTINATION_KEYS[destination] : undefined;
  return {
    ...(source && { connector: source }),
    ...(storage === 'owox-storage'
      ? { storage: 'OWOX' as const }
      : storageType &&
        STORAGE_TYPES.includes(storageType) && { storage: storageType as DataStorageType }),
    ...(kind && { destinations: [kind] }),
  };
}

/** The `preset` a newcomer clicked on the empty Data Marts page, such as `facebook` or `sql` */
export function emptyStatePreset(search: string): Omit<SetupHint, 'from'> {
  const preset = getDataMartPreset(new URLSearchParams(search).get('preset'));
  if (preset?.definitionType === DataMartDefinitionType.CONNECTOR) {
    return {
      source: 'connector',
      ...(preset.connectorSourceTitle && { connector: preset.connectorSourceTitle }),
    };
  }
  if (preset?.definitionType === DataMartDefinitionType.SQL) return { source: 'sql' };
  if (preset?.definitionType === DataMartDefinitionType.TABLE) return { source: 'table' };
  return {};
}

/** The connector card picked on the page the link names */
export function entryLinkHint(search: string, name: EntryPoint): Omit<SetupHint, 'from'> {
  const params = new URLSearchParams(search);
  const connector = params.get('connector');
  return connector && params.get('from') === name ? { source: 'connector', connector } : {};
}

const linkHint = (name: EntryPoint) => {
  const hint = entryLinkHint(window.location.search, name);
  return name === 'empty_state' && !hint.connector
    ? emptyStatePreset(window.location.search)
    : hint;
};

// The click in the product is newer than the one on owox.com, so it comes first
export const HINT_SOURCES: HintSource[] = [
  { name: 'empty_state', read: () => linkHint('empty_state') },
  { name: 'connectors_page', read: () => linkHint('connectors_page') },
  { name: 'owox_com', read: () => owoxComCookies(document.cookie) },
];

const siteHintUsedKey = (projectId: string) => `quick-setup-site-hint-used:${projectId}`;

/** A click on owox.com is what the first setup in a project came for, not every later one */
export function markSiteHintUsed(projectId: string) {
  try {
    localStorage.setItem(siteHintUsedKey(projectId), '1');
  } catch {
    // Without storage the hint keeps applying, as before it was used
  }
}

export function hintSourcesFor(projectId: string): HintSource[] {
  try {
    if (localStorage.getItem(siteHintUsedKey(projectId))) {
      return HINT_SOURCES.filter(s => s.name !== 'owox_com');
    }
  } catch {
    // Without storage the hint keeps applying
  }
  return HINT_SOURCES;
}

/** Each part from the first signal that has it */
export function readSetupHint(sources: HintSource[] = HINT_SOURCES): SetupHint {
  const hint: SetupHint = {};
  const from = new Set<string>();
  for (const source of sources) {
    let read: Omit<SetupHint, 'from'>;
    try {
      read = source.read();
    } catch {
      continue;
    }
    for (const key of ['source', 'connector', 'storage', 'destinations'] as const) {
      if (hint[key] === undefined && read[key] !== undefined) {
        Object.assign(hint, { [key]: read[key] });
        from.add(source.name);
      }
    }
  }
  return from.size ? { ...hint, from: [...from] } : hint;
}

const compact = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

export const sameConnector = (name: string, hinted: string) => compact(name) === compact(hinted);
