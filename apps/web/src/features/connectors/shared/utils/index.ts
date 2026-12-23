import type { AxiosRequestConfig } from '../../../../app/api';
import type { ConnectorConfig } from '../../../data-marts/edit';
import { ConnectorBuilderApiService } from '../../../connector-builder/shared/api/connector-builder-api.service';
import type { CustomConnectorListItemDto } from '../../../connector-builder/shared/api/types';
import { ConnectorApiService } from '../api/connector-api.service.ts';
import type { ConnectorDefinitionDto } from '../api/index.ts';
import { mapConnectorListFromDto } from '../model/mappers/connector-list.mapper.ts';
import type { ConnectorListItem } from '../model/types/connector.ts';

// Module-level cache for connectors list; the promise is cached so parallel callers share one request
let connectorsCache: Promise<ConnectorListItem[]> | null = null;

function getConnectors(): Promise<ConnectorListItem[]> {
  connectorsCache ??= loadConnectors()
    .then(mapConnectorListFromDto)
    .catch((error: unknown) => {
      connectorsCache = null;
      throw error;
    });
  return connectorsCache;
}

/** The logo of a bundled connector; null when it has none or the list cannot load. */
export async function getBundledConnectorLogo(name: string): Promise<string | null> {
  try {
    return (await getConnectors()).find(c => c.name === name)?.logoBase64 ?? null;
  } catch {
    return null;
  }
}

/**
 * Loads and caches the list of available connectors
 * Uses module-level cache to ensure only one API call during the app lifetime
 */
async function loadConnectors(): Promise<ConnectorDefinitionDto[]> {
  const connectorApiService = new ConnectorApiService();
  return await connectorApiService.getAvailableConnectors();
}

export async function loadCustomConnectors(
  config?: AxiosRequestConfig
): Promise<ConnectorListItem[]> {
  const customs: CustomConnectorListItemDto[] = await new ConnectorBuilderApiService().list(config);
  return customs.map(toCustomConnectorItem);
}

export function toCustomConnectorItem(c: CustomConnectorListItemDto): ConnectorListItem {
  return {
    name: c.name,
    displayName: c.title || c.name,
    description: c.description ?? '',
    logoBase64: c.logo,
    docUrl: c.docUrl,
    isCustom: true,
    id: c.id,
    version: c.activeVersion ?? undefined,
  };
}

/**
 * Finds connector info for a DataMart, loading connectors list if needed.
 * Bundled connectors are checked first; if not found, falls through to the
 * custom (DB) connector list. Custom connectors are project-scoped and can be
 * created/published mid-session, so they are not permanently cached. A fetch
 * failure degrades to "not found" (no throw).
 * @param name - The connector name to look up
 * @returns ConnectorListItem if found, or null otherwise
 */
export async function getConnectorInfoByName(name: string): Promise<ConnectorListItem | null> {
  const bundled = (await getConnectors()).find(c => c.name === name);
  if (bundled) {
    return bundled;
  }

  // Fetch fresh — custom (DB) connectors can be created/published mid-session.
  try {
    const customs = await loadCustomConnectors();
    return customs.find(c => c.name === name) ?? null;
  } catch {
    return null;
  }
}

/**
 * Gets the display name for a connector
 * @param connector The connector configuration
 * @param connectorsList List of available connectors with display names
 * @returns The display name of the connector, or the source name if not found
 */
export function getConnectorDisplayName(
  connector: ConnectorConfig,
  connectorsList: ConnectorListItem[]
): string {
  const connectorInfo = connectorsList.find(c => c.name === connector.source.name);
  return connectorInfo?.displayName ?? connector.info?.displayName ?? connector.source.name;
}
