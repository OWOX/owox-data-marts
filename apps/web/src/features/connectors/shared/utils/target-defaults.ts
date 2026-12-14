import { DataStorageType } from '../../../data-storage/shared/model/types/data-storage-type.enum';
import { quoteIdentifier } from '../../edit/utils/snowflake-identifier.utils';

export interface TargetParts {
  datasetName?: string;
  catalogName?: string;
  schemaName?: string;
  tableName: string;
}

export type TargetErrors = Partial<
  Record<'datasetName' | 'catalogName' | 'schemaName' | 'tableName', string>
>;

/** The table name of a target; '' while a part the storage needs is missing. */
export function buildTargetFqn(parts: TargetParts, storageType: DataStorageType): string {
  const { datasetName, catalogName, schemaName, tableName } = parts;
  switch (storageType) {
    case DataStorageType.SNOWFLAKE:
      // Snowflake quotes the schema and table, but not the database.
      return datasetName && schemaName && tableName
        ? `${datasetName}.${quoteIdentifier(schemaName)}.${quoteIdentifier(tableName)}`
        : '';
    case DataStorageType.AWS_REDSHIFT:
      return schemaName && tableName
        ? `${quoteIdentifier(schemaName)}.${quoteIdentifier(tableName)}`
        : '';
    case DataStorageType.DATABRICKS:
      // Backticks are added on the backend.
      return catalogName && schemaName && tableName
        ? `${catalogName}.${schemaName}.${tableName}`
        : '';
    default:
      return datasetName && tableName ? `${datasetName}.${tableName}` : '';
  }
}

export function getDefaultTarget(input: {
  connectorDisplayName: string;
  destinationName: string;
  storageType: DataStorageType;
  fixedDatasetName?: string;
}): TargetParts & { fullyQualifiedName: string } {
  const { storageType, fixedDatasetName } = input;
  const connector = input.connectorDisplayName.replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase();
  const parts: TargetParts = {
    datasetName: fixedDatasetName ?? `${connector}_owox`,
    tableName: input.destinationName.replace(/[^a-zA-Z0-9_]/g, '_'),
  };
  if (storageType === DataStorageType.SNOWFLAKE) {
    parts.schemaName = 'PUBLIC';
  } else if (storageType === DataStorageType.DATABRICKS) {
    parts.catalogName = 'main';
    parts.schemaName = `${connector}_owox`;
  } else if (storageType === DataStorageType.AWS_REDSHIFT) {
    parts.schemaName = `${connector}_owox`;
  }
  return { ...parts, fullyQualifiedName: buildTargetFqn(parts, storageType) };
}

function validateIdentifier(name: string, allowQuoted: boolean): string | undefined {
  if (!name.trim()) return 'This field is required';

  // Snowflake and Redshift take quoted identifiers; unquoted ones are quoted when saving.
  if (allowQuoted && name.startsWith('"') && name.endsWith('"')) {
    return name.slice(1, -1) ? undefined : 'Quoted identifier cannot be empty';
  }

  return /^[A-Za-z][A-Za-z0-9_]*$/.test(name)
    ? undefined
    : 'Use letters, numbers, and underscores; start with a letter';
}

/** The error of each part the storage uses; an empty object for a valid target. */
export function validateTarget(target: TargetParts, storageType: DataStorageType): TargetErrors {
  const errors: TargetErrors = {};
  const check = (field: keyof TargetErrors, allowQuoted = false) => {
    const error = validateIdentifier(target[field] ?? '', allowQuoted);
    if (error) errors[field] = error;
  };
  const allowsQuoted =
    storageType === DataStorageType.SNOWFLAKE || storageType === DataStorageType.AWS_REDSHIFT;

  if (storageType !== DataStorageType.AWS_REDSHIFT && storageType !== DataStorageType.DATABRICKS) {
    check('datasetName');
  }
  if (storageType === DataStorageType.DATABRICKS) {
    check('catalogName');
    check('schemaName');
  }
  if (allowsQuoted) check('schemaName', true);
  check('tableName', allowsQuoted);
  return errors;
}
