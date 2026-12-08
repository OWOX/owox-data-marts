import { DataMartDefinitionType } from '../../../../shared';
import type { DataMart } from '../../../model/types';

/**
 * The connector fields that the Output Schema does not list yet. A storage adds the column of a
 * new connector field only when the connector writes data, so the field gets into the schema
 * after the next successful run.
 *
 * Names compare without case: Athena and Redshift keep column names in lower case.
 */
export function getPendingConnectorFields(
  dataMart: Pick<DataMart, 'definitionType' | 'definition'> | null | undefined,
  schemaFieldNames: readonly string[]
): string[] {
  const definition = dataMart?.definition;
  if (
    dataMart?.definitionType !== DataMartDefinitionType.CONNECTOR ||
    !definition ||
    !('connector' in definition)
  ) {
    return [];
  }

  const listed = new Set(schemaFieldNames.map(name => name.toLowerCase()));
  return definition.connector.source.fields.filter(name => !listed.has(name.toLowerCase()));
}
