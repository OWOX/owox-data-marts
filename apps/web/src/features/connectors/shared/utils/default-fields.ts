import type { ConnectorFieldsResponseApiDto } from '../api/types/response';

/** The unique keys of a node, at the data level when it has its own. */
export function getUniqueKeys(
  node: ConnectorFieldsResponseApiDto | undefined,
  dataLevel?: string | null
): string[] {
  return (
    (dataLevel ? node?.uniqueKeysByDataLevel?.[dataLevel] : undefined) ?? node?.uniqueKeys ?? []
  );
}

/** The fields a node starts with: its unique keys, then its default fields. */
export function getDefaultFields(
  connectorFields: ConnectorFieldsResponseApiDto[],
  node: string,
  dataLevel?: string | null
): string[] {
  const nodeFields = connectorFields.find(field => field.name === node);
  const available = new Set(nodeFields?.fields?.map(field => field.name));
  return [
    ...new Set([...getUniqueKeys(nodeFields, dataLevel), ...(nodeFields?.defaultFields ?? [])]),
  ].filter(name => available.has(name));
}
