import type { ZodType } from 'zod';
import { DataMartDefinitionType } from '../../../enums/data-mart-definition-type.enum';
import { ConnectorDefinition, ConnectorDefinitionSchema } from './connector-definition.schema';
import { DataMartDefinition } from './data-mart-definition';
import { SqlDefinition, SqlDefinitionSchema } from './sql-definition.schema';
import { TableDefinition, TableDefinitionSchema } from './table-definition.schema';
import {
  TablePatternDefinition,
  TablePatternDefinitionSchema,
} from './table-pattern-definition.schema';
import { ViewDefinition, ViewDefinitionSchema } from './view-definition.schema';

const SCHEMA_OF_TYPE: Record<DataMartDefinitionType, ZodType<DataMartDefinition>> = {
  [DataMartDefinitionType.SQL]: SqlDefinitionSchema,
  [DataMartDefinitionType.TABLE]: TableDefinitionSchema,
  [DataMartDefinitionType.VIEW]: ViewDefinitionSchema,
  [DataMartDefinitionType.TABLE_PATTERN]: TablePatternDefinitionSchema,
  [DataMartDefinitionType.CONNECTOR]: ConnectorDefinitionSchema,
};

export function parseDefinitionOfType(type: DataMartDefinitionType, definition: unknown) {
  return SCHEMA_OF_TYPE[type].safeParse(definition);
}

export function isSqlDefinition(definition: DataMartDefinition): definition is SqlDefinition {
  return SqlDefinitionSchema.safeParse(definition).success;
}

// Only a SQL Data Mart has references.
export function sqlDefinitionOf(dataMart: {
  definitionType?: DataMartDefinitionType | null;
  definition?: DataMartDefinition | null;
}): SqlDefinition | undefined {
  return dataMart.definitionType === DataMartDefinitionType.SQL &&
    dataMart.definition &&
    isSqlDefinition(dataMart.definition)
    ? dataMart.definition
    : undefined;
}

export function isTableDefinition(definition: DataMartDefinition): definition is TableDefinition {
  return TableDefinitionSchema.safeParse(definition).success;
}

export function isTablePatternDefinition(
  definition: DataMartDefinition
): definition is TablePatternDefinition {
  return TablePatternDefinitionSchema.safeParse(definition).success;
}

export function isViewDefinition(definition: DataMartDefinition): definition is ViewDefinition {
  return ViewDefinitionSchema.safeParse(definition).success;
}

export function isConnectorDefinition(
  definition: DataMartDefinition
): definition is ConnectorDefinition {
  return ConnectorDefinitionSchema.safeParse(definition).success;
}
