import type {
  ConnectorConfig,
  ConnectorDefinitionConfig,
} from '../../../data-marts/edit/model/types/connector-definition-config';
import type { ConnectorFieldsResponseApiDto } from '../api/types/response';
import { resolveEffectiveDataLevel } from '../constants/connector-config';
import { getUniqueKeys } from './default-fields';
import { GOOGLE_SHEETS_CONNECTOR_NAME } from './google-sheets-fields.utils';

/** Applies a configuration-only save to the configuration at `configIndex`. */
export function mergeConnectorConfiguration(
  currentDefinition: ConnectorDefinitionConfig,
  configIndex: number,
  connector: ConnectorConfig
): ConnectorDefinitionConfig {
  const isGoogleSheets = currentDefinition.connector.source.name === GOOGLE_SHEETS_CONNECTOR_NAME;
  const updatedConfigurations = isGoogleSheets
    ? [connector.source.configuration[0] || {}]
    : [...currentDefinition.connector.source.configuration];
  if (!isGoogleSheets) {
    updatedConfigurations[configIndex] = connector.source.configuration[0] || {};
  }

  // connector.source.fields may add fields required by a changed config parameter
  // (e.g. TikTok Ads Data Level). Union rather than overwrite so editing
  // configuration can never drop previously selected fields, regardless of what
  // triggered the update.
  const updatedFields = isGoogleSheets
    ? connector.source.fields
    : Array.from(
        new Set([...currentDefinition.connector.source.fields, ...connector.source.fields])
      );

  return {
    connector: {
      ...currentDefinition.connector,
      source: {
        ...currentDefinition.connector.source,
        configuration: updatedConfigurations,
        fields: updatedFields,
        // The edit form carries the source's version, re-picked or not; absent = follow active.
        version: connector.source.version,
      },
    },
  };
}

/**
 * Applies a full setup save: the source and storage come from `connector`, and the saved
 * configurations after the first are kept while the connector stays the same.
 */
export function mergeFullConnectorDefinition(
  serverDefinition: ConnectorDefinitionConfig | undefined,
  connector: ConnectorConfig,
  connectorFields?: ConnectorFieldsResponseApiDto[] | null,
  connectorSpecification?: readonly { name: string; default?: unknown }[] | null
): ConnectorDefinitionConfig {
  const saved = serverDefinition?.connector.source;
  if (saved?.name !== connector.source.name || saved.name === GOOGLE_SHEETS_CONNECTOR_NAME) {
    return { connector };
  }

  const kept = saved.configuration.slice(1);
  const node = connectorFields?.find(field => field.name === connector.source.node);
  const keptKeys = kept.flatMap(configuration =>
    getUniqueKeys(node, resolveEffectiveDataLevel(configuration, connectorSpecification))
  );

  return {
    connector: {
      ...connector,
      source: {
        ...connector.source,
        configuration: [...connector.source.configuration.slice(0, 1), ...kept],
        fields: [...new Set([...connector.source.fields, ...keptKeys])],
      },
    },
  };
}
