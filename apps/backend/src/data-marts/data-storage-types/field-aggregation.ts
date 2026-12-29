import { AthenaFieldType } from './athena/enums/athena-field-type.enum';
import { BigQueryFieldType } from './bigquery/enums/bigquery-field-type.enum';
import { DatabricksFieldType } from './databricks/enums/databricks-field-type.enum';
import { DuckdbFieldType } from './duckdb/enums/duckdb-field-type.enum';
import { DataStorageType } from './enums/data-storage-type.enum';
import { RedshiftFieldType } from './redshift/enums/redshift-field-type.enum';
import { SnowflakeFieldType } from './snowflake/enums/snowflake-field-type.enum';
import { ReportAggregateFunction } from '../dto/schemas/aggregate-function.schema';
import { StorageFieldType } from '../dto/domain/storage-field-type';
import { FilterRule } from '../dto/schemas/filter-config.schema';

export function computeEffectiveType(
  rawType: StorageFieldType,
  aggFunc: ReportAggregateFunction | undefined,
  storageType: DataStorageType
): StorageFieldType {
  if (!aggFunc) return rawType;
  switch (aggFunc) {
    case 'COUNT':
    case 'COUNT_DISTINCT':
      return integerTypeFor(storageType);
    case 'STRING_AGG':
      return getStringType(storageType);
    // The average of integers is fractional, so AVG widens to the storage's float type.
    case 'AVG':
      return getFloatType(storageType);
    case 'SUM':
    case 'MIN':
    case 'MAX':
    case 'ANY_VALUE':
    case 'BOOL_OR':
    case 'BOOL_AND':
      return rawType;
    case 'P25':
    case 'P50':
    case 'P75':
    case 'P95':
      return getFloatType(storageType);
    default: {
      const _exhaustive: never = aggFunc;
      return _exhaustive;
    }
  }
}

/**
 * The comparison type a filter value should be cast to. For a plain WHERE rule it is the
 * raw column type; for a HAVING rule (one carrying an aggregate `function`) the comparison
 * is against the AGGREGATE's value, so it is the aggregate's EFFECTIVE type. Without this,
 * e.g. `COUNT(DISTINCT date_col) >= 5` would cast the RHS to the raw DATE type
 * (`>= CAST(@h AS TIMESTAMP)`) and the warehouse rejects integer-vs-date at run time.
 */
export function effectiveComparisonType(
  rawType: string | undefined,
  rule: FilterRule,
  storageType: DataStorageType
): string | undefined {
  if (rawType === undefined || !rule.function) return rawType;
  return computeEffectiveType(rawType as StorageFieldType, rule.function, storageType);
}

/**
 * Storage-specific integer type. Used for COUNT/COUNT_DISTINCT effective types.
 */
export function integerTypeFor(storageType: DataStorageType): StorageFieldType {
  switch (storageType) {
    case DataStorageType.GOOGLE_BIGQUERY:
    case DataStorageType.LEGACY_GOOGLE_BIGQUERY:
      return BigQueryFieldType.INTEGER;
    case DataStorageType.AWS_ATHENA:
      return AthenaFieldType.INTEGER;
    case DataStorageType.SNOWFLAKE:
      return SnowflakeFieldType.INTEGER;
    case DataStorageType.AWS_REDSHIFT:
      return RedshiftFieldType.INTEGER;
    case DataStorageType.DATABRICKS:
      return DatabricksFieldType.INT;
    case DataStorageType.DUCKDB:
      return DuckdbFieldType.BIGINT;
    default: {
      // Compile-time exhaustiveness + runtime guard: a future storage type must fail loudly,
      // never silently return undefined.
      const _exhaustive: never = storageType;
      throw new Error(`integerTypeFor: unhandled storage type ${String(_exhaustive)}`);
    }
  }
}

/**
 * Every field type a schema of this storage may spell. Derived from the SAME enums the storages'
 * zod schemas wrap in `z.nativeEnum(...)`, so a caller checking a type against this set cannot
 * accept what the schema save would reject (or the reverse) — it is one vocabulary, read twice,
 * not two lists to keep in step.
 */
export function storageFieldTypesFor(storageType: DataStorageType): ReadonlySet<string> {
  switch (storageType) {
    case DataStorageType.GOOGLE_BIGQUERY:
    case DataStorageType.LEGACY_GOOGLE_BIGQUERY:
      return new Set(Object.values(BigQueryFieldType));
    case DataStorageType.AWS_ATHENA:
      return new Set(Object.values(AthenaFieldType));
    case DataStorageType.SNOWFLAKE:
      return new Set(Object.values(SnowflakeFieldType));
    case DataStorageType.AWS_REDSHIFT:
      return new Set(Object.values(RedshiftFieldType));
    case DataStorageType.DATABRICKS:
      return new Set(Object.values(DatabricksFieldType));
    case DataStorageType.DUCKDB:
      return new Set(Object.values(DuckdbFieldType));
    default: {
      // Compile-time exhaustiveness + runtime guard: a future storage type must fail loudly,
      // never silently return undefined.
      const _exhaustive: never = storageType;
      throw new Error(`storageFieldTypesFor: unhandled storage type ${String(_exhaustive)}`);
    }
  }
}

function getFloatType(storageType: DataStorageType): StorageFieldType {
  switch (storageType) {
    case DataStorageType.GOOGLE_BIGQUERY:
    case DataStorageType.LEGACY_GOOGLE_BIGQUERY:
      return BigQueryFieldType.FLOAT;
    case DataStorageType.AWS_ATHENA:
      return AthenaFieldType.DOUBLE;
    case DataStorageType.SNOWFLAKE:
      return SnowflakeFieldType.FLOAT;
    case DataStorageType.AWS_REDSHIFT:
      return RedshiftFieldType.DOUBLE_PRECISION;
    case DataStorageType.DATABRICKS:
      return DatabricksFieldType.DOUBLE;
    case DataStorageType.DUCKDB:
      return DuckdbFieldType.DOUBLE;
    default: {
      // Compile-time exhaustiveness + runtime guard: a future storage type must fail loudly,
      // never silently return undefined.
      const _exhaustive: never = storageType;
      throw new Error(`getFloatType: unhandled storage type ${String(_exhaustive)}`);
    }
  }
}

function getStringType(storageType: DataStorageType): StorageFieldType {
  switch (storageType) {
    case DataStorageType.GOOGLE_BIGQUERY:
    case DataStorageType.LEGACY_GOOGLE_BIGQUERY:
      return BigQueryFieldType.STRING;
    case DataStorageType.AWS_ATHENA:
      return AthenaFieldType.STRING;
    case DataStorageType.SNOWFLAKE:
      return SnowflakeFieldType.STRING;
    case DataStorageType.AWS_REDSHIFT:
      return RedshiftFieldType.VARCHAR;
    case DataStorageType.DATABRICKS:
      return DatabricksFieldType.STRING;
    case DataStorageType.DUCKDB:
      return DuckdbFieldType.VARCHAR;
    default: {
      // Compile-time exhaustiveness + runtime guard: a future storage type must fail loudly,
      // never silently return undefined.
      const _exhaustive: never = storageType;
      throw new Error(`getStringType: unhandled storage type ${String(_exhaustive)}`);
    }
  }
}
