import { ModuleRef } from '@nestjs/core';
import { TypeResolver } from '../../common/resolver/type-resolver';
import {
  DATA_QUALITY_SQL_DIALECTS,
  DataQualitySqlDialect,
} from '../data-quality/data-quality-sql-dialect';
import {
  createFormulaFunctionDialectRegistry,
  FORMULA_FUNCTION_DIALECT_RESOLVER,
} from '../calculated-fields/formula-function-dialect';
import { AthenaApiAdapterFactory } from './athena/adapters/athena-api-adapter.factory';
import { S3ApiAdapterFactory } from './athena/adapters/s3-api-adapter.factory';
import { AthenaAccessValidator } from './athena/services/athena-access.validator';
import { AthenaCreateViewExecutor } from './athena/services/athena-create-view.executor';
import { AthenaDataMartSchemaParser } from './athena/services/athena-data-mart-schema.parser';
import { AthenaDataMartSchemaProvider } from './athena/services/athena-data-mart-schema.provider';
import { AthenaDataMartValidator } from './athena/services/athena-datamart.validator';
import { AthenaIdentifierEscaper } from './athena/services/athena-identifier.escaper';
import { AthenaQueryBuilder } from './athena/services/athena-query.builder';
import { AthenaReportHeadersGenerator } from './athena/services/athena-report-headers-generator.service';
import { AthenaReportReader } from './athena/services/athena-report-reader.service';
import { AthenaSchemaMerger } from './athena/services/athena-schema-merger';
import { AthenaSqlDryRunExecutor } from './athena/services/athena-sql-dry-run.executor';
import { AthenaBlendedQueryBuilder } from './athena/services/athena-blended-query-builder';
import { AthenaClauseRenderer } from './athena/services/athena-clause-renderer';
import { AthenaSqlRunExecutor } from './athena/services/athena-sql-run.executor';
import { AthenaStorageErrorMapper } from './athena/services/athena-storage-error.mapper';
import { BigQueryApiAdapterFactory } from './bigquery/adapters/bigquery-api-adapter.factory';
import { BigQueryAccessValidator } from './bigquery/services/bigquery-access.validator';
import { BigQueryBlendedQueryBuilder } from './bigquery/services/bigquery-blended-query-builder';
import { BigQueryClauseRenderer } from './bigquery/services/bigquery-clause-renderer';
import { BigQueryCreateViewExecutor } from './bigquery/services/bigquery-create-view.executor';
import { BigQueryDataMartSchemaParser } from './bigquery/services/bigquery-data-mart-schema.parser';
import { BigQueryDataMartSchemaProvider } from './bigquery/services/bigquery-data-mart-schema.provider';
import { BigQueryDataMartValidator } from './bigquery/services/bigquery-datamart.validator';
import { BigQueryIdentifierEscaper } from './bigquery/services/bigquery-identifier.escaper';
import { BigQueryQueryBuilder } from './bigquery/services/bigquery-query.builder';
import { BigQueryReportHeadersGenerator } from './bigquery/services/bigquery-report-headers-generator.service';
import { BigQueryReportReader } from './bigquery/services/bigquery-report-reader.service';
import { BigQuerySchemaMerger } from './bigquery/services/bigquery-schema-merger';
import { BigquerySqlDryRunExecutor } from './bigquery/services/bigquery-sql-dry-run.executor';
import { BigQuerySqlRunExecutor } from './bigquery/services/bigquery-sql-run.executor';
import { BigQueryStorageErrorMapper } from './bigquery/services/bigquery-storage-error.mapper';
import { LegacyBigQueryAccessValidator } from './bigquery/services/legacy/legacy-bigquery-access.validator';
import { LegacyBigQueryCreateViewExecutor } from './bigquery/services/legacy/legacy-bigquery-create-view.executor';
import { LegacyBigQueryDataMartSchemaParser } from './bigquery/services/legacy/legacy-bigquery-data-mart-schema.parser';
import { LegacyBigQueryDataMartSchemaProvider } from './bigquery/services/legacy/legacy-bigquery-data-mart-schema.provider';
import { LegacyBigQueryDataMartValidator } from './bigquery/services/legacy/legacy-bigquery-datamart.validator';
import { LegacyBigQueryIdentifierEscaper } from './bigquery/services/legacy/legacy-bigquery-identifier.escaper';
import { LegacyBigQueryQueryBuilder } from './bigquery/services/legacy/legacy-bigquery-query.builder';
import { LegacyBigQueryReportHeadersGenerator } from './bigquery/services/legacy/legacy-bigquery-report-headers-generator.service';
import { LegacyBigQueryReportReader } from './bigquery/services/legacy/legacy-bigquery-report-reader.service';
import { LegacyBigQuerySchemaMerger } from './bigquery/services/legacy/legacy-bigquery-schema-merger';
import { LegacyBigQuerySqlDryRunExecutor } from './bigquery/services/legacy/legacy-bigquery-sql-dry-run.executor';
import { LegacyBigQuerySqlPreprocessor } from './bigquery/services/legacy/legacy-bigquery-sql-preprocessor.service';
import { LegacyBigQuerySqlRunExecutor } from './bigquery/services/legacy/legacy-bigquery-sql-run.executor';
import { LegacyBigQueryStorageErrorMapper } from './bigquery/services/legacy/legacy-bigquery-storage-error.mapper';
import { LegacyBigQueryBlendedQueryBuilder } from './bigquery/services/legacy/legacy-bigquery-blended-query-builder';
import { DatabricksStorageResourceBrowser } from './databricks/services/databricks-storage-resource-browser.service';
import { AthenaStorageResourceBrowser } from './athena/services/athena-storage-resource-browser.service';
import { BigQueryStorageResourceBrowser } from './bigquery/services/bigquery-storage-resource-browser.service';
import { BigQuerySourceDataLastUpdatedResolver } from './bigquery/services/bigquery-source-data-last-updated.resolver';
import { RedshiftSourceDataLastUpdatedResolver } from './redshift/services/redshift-source-data-last-updated.resolver';
import { AthenaSourceDataLastUpdatedResolver } from './athena/services/athena-source-data-last-updated.resolver';
import { SnowflakeSourceDataLastUpdatedResolver } from './snowflake/services/snowflake-source-data-last-updated.resolver';
import { DatabricksSourceDataLastUpdatedResolver } from './databricks/services/databricks-source-data-last-updated.resolver';
import { DatabricksApiAdapterFactory } from './databricks/adapters/databricks-api-adapter.factory';
import { DatabricksAccessValidator } from './databricks/services/databricks-access.validator';
import { DatabricksCreateViewExecutor } from './databricks/services/databricks-create-view.executor';
import { DatabricksDataMartSchemaParser } from './databricks/services/databricks-data-mart-schema.parser';
import { DatabricksDataMartSchemaProvider } from './databricks/services/databricks-data-mart-schema.provider';
import { DatabricksDataMartValidator } from './databricks/services/databricks-datamart.validator';
import { DatabricksIdentifierEscaper } from './databricks/services/databricks-identifier.escaper';
import { DatabricksQueryBuilder } from './databricks/services/databricks-query.builder';
import { DatabricksReportHeadersGenerator } from './databricks/services/databricks-report-headers-generator.service';
import { DatabricksReportReader } from './databricks/services/databricks-report-reader.service';
import { DatabricksSchemaMerger } from './databricks/services/databricks-schema-merger';
import { DatabricksSqlDryRunExecutor } from './databricks/services/databricks-sql-dry-run.executor';
import { DatabricksBlendedQueryBuilder } from './databricks/services/databricks-blended-query-builder';
import { DatabricksClauseRenderer } from './databricks/services/databricks-clause-renderer';
import { DatabricksSqlRunExecutor } from './databricks/services/databricks-sql-run.executor';
import { DatabricksStorageErrorMapper } from './databricks/services/databricks-storage-error.mapper';
import { DuckDbApiAdapterFactory } from './duckdb/adapters/duckdb-api-adapter.factory';
import { DuckDbAccessValidator } from './duckdb/services/duckdb-access.validator';
import { DuckDbBlendedQueryBuilder } from './duckdb/services/duckdb-blended-query.builder';
import { DuckDbClauseRenderer } from './duckdb/services/duckdb-clause-renderer';
import { DuckDbCreateViewExecutor } from './duckdb/services/duckdb-create-view.executor';
import { DuckDbDataMartSchemaParser } from './duckdb/services/duckdb-data-mart-schema.parser';
import { DuckDbDataMartSchemaProvider } from './duckdb/services/duckdb-data-mart-schema.provider';
import { DuckDbDataMartValidator } from './duckdb/services/duckdb-datamart.validator';
import { DuckDbIdentifierEscaper } from './duckdb/services/duckdb-identifier.escaper';
import { DuckDbQueryBuilder } from './duckdb/services/duckdb-query.builder';
import { DuckDbReportHeadersGenerator } from './duckdb/services/duckdb-report-headers-generator.service';
import { DuckDbReportReader } from './duckdb/services/duckdb-report-reader.service';
import { DuckDbSchemaMerger } from './duckdb/services/duckdb-schema-merger';
import { DuckDbSqlDryRunExecutor } from './duckdb/services/duckdb-sql-dry-run.executor';
import { DuckDbSqlRunExecutor } from './duckdb/services/duckdb-sql-run.executor';
import { DuckDbStorageErrorMapper } from './duckdb/services/duckdb-storage-error.mapper';
import { DataStorageType } from './enums/data-storage-type.enum';
import { BlendedQueryBuilder } from './interfaces/blended-query-builder.interface';
import { CreateViewExecutor } from './interfaces/create-view-executor.interface';
import { IStorageResourceBrowserProvider } from './interfaces/storage-resource-browser.interface';
import {
  DataMartQueryBuilder,
  DataMartQueryBuilderAsync,
} from './interfaces/data-mart-query-builder.interface';
import { DataMartSchemaMerger } from './interfaces/data-mart-schema-merger.interface';
import { DataMartSchemaParser } from './interfaces/data-mart-schema-parser.interface';
import { DataMartSchemaProvider } from './interfaces/data-mart-schema-provider.interface';
import { DataMartValidator } from './interfaces/data-mart-validator.interface';
import { IdentifierEscaper } from './interfaces/identifier-escaper.interface';
import { DataStorageAccessValidator } from './interfaces/data-storage-access-validator.interface';
import { DataStorageErrorMapper } from './interfaces/data-storage-error-mapper.interface';
import { DataStorageReportReader } from './interfaces/data-storage-report-reader.interface';
import { DataMartDefinitionResolver } from './interfaces/data-mart-definition-resolver.interface';
import { DefinitionResolvingReportReaderResolver } from './definition-resolving-report-reader';
import { ReportHeadersGenerator } from './interfaces/report-headers-generator.interface';
import { SourceDataLastUpdatedResolver } from './interfaces/source-data-last-updated-resolver.interface';
import { SqlDryRunExecutor } from './interfaces/sql-dry-run-executor.interface';
import { SqlRunExecutor } from './interfaces/sql-run-executor.interface';
import { RedshiftApiAdapterFactory } from './redshift/adapters/redshift-api-adapter.factory';
import { RedshiftAccessValidator } from './redshift/services/redshift-access.validator';
import { RedshiftCreateViewExecutor } from './redshift/services/redshift-create-view.executor';
import { RedshiftDataMartSchemaParser } from './redshift/services/redshift-data-mart-schema.parser';
import { RedshiftDataMartSchemaProvider } from './redshift/services/redshift-data-mart-schema.provider';
import { RedshiftDataMartValidator } from './redshift/services/redshift-datamart.validator';
import { RedshiftIdentifierEscaper } from './redshift/services/redshift-identifier.escaper';
import { RedshiftQueryBuilder } from './redshift/services/redshift-query.builder';
import { RedshiftReportHeadersGenerator } from './redshift/services/redshift-report-headers-generator.service';
import { RedshiftReportReader } from './redshift/services/redshift-report-reader.service';
import { RedshiftSchemaMerger } from './redshift/services/redshift-schema-merger';
import { RedshiftSqlDryRunExecutor } from './redshift/services/redshift-sql-dry-run.executor';
import { RedshiftBlendedQueryBuilder } from './redshift/services/redshift-blended-query-builder';
import { RedshiftClauseRenderer } from './redshift/services/redshift-clause-renderer';
import { RedshiftSqlRunExecutor } from './redshift/services/redshift-sql-run.executor';
import { RedshiftStorageErrorMapper } from './redshift/services/redshift-storage-error.mapper';
import { SnowflakeApiAdapterFactory } from './snowflake/adapters/snowflake-api-adapter.factory';
import { SnowflakeAccessValidator } from './snowflake/services/snowflake-access.validator';
import { SnowflakeCreateViewExecutor } from './snowflake/services/snowflake-create-view.executor';
import { SnowflakeDataMartSchemaParser } from './snowflake/services/snowflake-data-mart-schema.parser';
import { SnowflakeDataMartSchemaProvider } from './snowflake/services/snowflake-data-mart-schema.provider';
import { SnowflakeDataMartValidator } from './snowflake/services/snowflake-datamart.validator';
import { SnowflakeIdentifierEscaper } from './snowflake/services/snowflake-identifier.escaper';
import { SnowflakeQueryBuilder } from './snowflake/services/snowflake-query.builder';
import { SnowflakeReportHeadersGenerator } from './snowflake/services/snowflake-report-headers-generator.service';
import { SnowflakeReportReader } from './snowflake/services/snowflake-report-reader.service';
import { SnowflakeSchemaMerger } from './snowflake/services/snowflake-schema-merger';
import { SnowflakeSqlDryRunExecutor } from './snowflake/services/snowflake-sql-dry-run.executor';
import { SnowflakeBlendedQueryBuilder } from './snowflake/services/snowflake-blended-query-builder';
import { SnowflakeClauseRenderer } from './snowflake/services/snowflake-clause-renderer';
import { SnowflakeSqlRunExecutor } from './snowflake/services/snowflake-sql-run.executor';
import { SnowflakeStorageErrorMapper } from './snowflake/services/snowflake-storage-error.mapper';

export const STORAGE_RESOURCE_BROWSER_RESOLVER = Symbol('STORAGE_RESOURCE_BROWSER_RESOLVER');
/** Bound in the module to the service that resolves Data Mart references in SQL definitions. */
export const DATA_MART_DEFINITION_RESOLVER = Symbol('DATA_MART_DEFINITION_RESOLVER');
export const BLENDED_QUERY_BUILDER_RESOLVER = Symbol('BLENDED_QUERY_BUILDER_RESOLVER');
export const DATA_STORAGE_ACCESS_VALIDATOR_RESOLVER = Symbol(
  'DATA_STORAGE_ACCESS_VALIDATOR_RESOLVER'
);
export const DATA_STORAGE_REPORT_READER_RESOLVER = Symbol('DATA_STORAGE_REPORT_READER_RESOLVER');
export const DATA_STORAGE_ERROR_MAPPER_RESOLVER = Symbol('DATA_STORAGE_ERROR_MAPPER_RESOLVER');
export const DATA_MART_VALIDATOR_RESOLVER = Symbol('DATA_MART_VALIDATOR_RESOLVER');
export const DATA_MART_SCHEMA_PROVIDER_RESOLVER = Symbol('DATA_MART_SCHEMA_PROVIDER_RESOLVER');
export const DATA_MART_SCHEMA_MERGER_RESOLVER = Symbol('DATA_MART_SCHEMA_MERGER_RESOLVER');
export const DATA_MART_SCHEMA_PARSER_RESOLVER = Symbol('DATA_MART_SCHEMA_PARSER_RESOLVER');
export const DATA_MART_QUERY_BUILDER_RESOLVER = Symbol('DATA_MART_QUERY_BUILDER_RESOLVER');
export const REPORT_HEADERS_GENERATOR_RESOLVER = Symbol('REPORT_HEADERS_GENERATOR_RESOLVER');
export const SQL_DRY_RUN_EXECUTOR_RESOLVER = Symbol('SQL_DRY_RUN_EXECUTOR_RESOLVER');
export const SQL_RUN_EXECUTOR_RESOLVER = Symbol('SQL_RUN_EXECUTOR_RESOLVER');
export const CREATE_VIEW_EXECUTOR_RESOLVER = Symbol('CREATE_VIEW_EXECUTOR_RESOLVER');
export const IDENTIFIER_ESCAPER_RESOLVER = Symbol('IDENTIFIER_ESCAPER_RESOLVER');
export const DATA_QUALITY_SQL_DIALECT_RESOLVER = Symbol('DATA_QUALITY_SQL_DIALECT_RESOLVER');
export const SOURCE_DATA_LAST_UPDATED_RESOLVER = Symbol('SOURCE_DATA_LAST_UPDATED_RESOLVER');

const accessValidatorProviders = [
  BigQueryAccessValidator,
  LegacyBigQueryAccessValidator,
  AthenaAccessValidator,
  SnowflakeAccessValidator,
  RedshiftAccessValidator,
  DatabricksAccessValidator,
  DuckDbAccessValidator,
];
const storageDataProviders = [
  BigQueryReportReader,
  LegacyBigQueryReportReader,
  AthenaReportReader,
  SnowflakeReportReader,
  RedshiftReportReader,
  DatabricksReportReader,
  DuckDbReportReader,
];
const storageErrorMapperProviders = [
  BigQueryStorageErrorMapper,
  LegacyBigQueryStorageErrorMapper,
  AthenaStorageErrorMapper,
  SnowflakeStorageErrorMapper,
  RedshiftStorageErrorMapper,
  DatabricksStorageErrorMapper,
  DuckDbStorageErrorMapper,
];
const adapterFactories = [
  BigQueryApiAdapterFactory,
  AthenaApiAdapterFactory,
  S3ApiAdapterFactory,
  SnowflakeApiAdapterFactory,
  RedshiftApiAdapterFactory,
  DatabricksApiAdapterFactory,
  DuckDbApiAdapterFactory,
];
const queryBuilderProviders = [
  AthenaQueryBuilder,
  BigQueryQueryBuilder,
  LegacyBigQueryQueryBuilder,
  SnowflakeQueryBuilder,
  RedshiftQueryBuilder,
  DatabricksQueryBuilder,
  DuckDbQueryBuilder,
];
export const validatorProviders = [
  BigQueryDataMartValidator,
  LegacyBigQueryDataMartValidator,
  AthenaDataMartValidator,
  SnowflakeDataMartValidator,
  RedshiftDataMartValidator,
  DatabricksDataMartValidator,
  DuckDbDataMartValidator,
];
const dataMartSchemaProviders = [
  BigQueryDataMartSchemaProvider,
  LegacyBigQueryDataMartSchemaProvider,
  AthenaDataMartSchemaProvider,
  SnowflakeDataMartSchemaProvider,
  RedshiftDataMartSchemaProvider,
  DatabricksDataMartSchemaProvider,
  DuckDbDataMartSchemaProvider,
];
const dataMartSchemaMergerProviders = [
  BigQuerySchemaMerger,
  LegacyBigQuerySchemaMerger,
  AthenaSchemaMerger,
  SnowflakeSchemaMerger,
  RedshiftSchemaMerger,
  DatabricksSchemaMerger,
  DuckDbSchemaMerger,
];
const schemaParserProviders = [
  BigQueryDataMartSchemaParser,
  LegacyBigQueryDataMartSchemaParser,
  AthenaDataMartSchemaParser,
  SnowflakeDataMartSchemaParser,
  RedshiftDataMartSchemaParser,
  DatabricksDataMartSchemaParser,
  DuckDbDataMartSchemaParser,
];
const reportHeadersGeneratorProviders = [
  BigQueryReportHeadersGenerator,
  LegacyBigQueryReportHeadersGenerator,
  AthenaReportHeadersGenerator,
  SnowflakeReportHeadersGenerator,
  RedshiftReportHeadersGenerator,
  DatabricksReportHeadersGenerator,
  DuckDbReportHeadersGenerator,
];
const sqlDryRunExecutorProviders = [
  BigquerySqlDryRunExecutor,
  LegacyBigQuerySqlDryRunExecutor,
  AthenaSqlDryRunExecutor,
  SnowflakeSqlDryRunExecutor,
  RedshiftSqlDryRunExecutor,
  DatabricksSqlDryRunExecutor,
  DuckDbSqlDryRunExecutor,
];
const sqlRunExecutorProviders = [
  BigQuerySqlRunExecutor,
  LegacyBigQuerySqlRunExecutor,
  AthenaSqlRunExecutor,
  SnowflakeSqlRunExecutor,
  RedshiftSqlRunExecutor,
  DatabricksSqlRunExecutor,
  DuckDbSqlRunExecutor,
];
const createViewExecutorProviders = [
  BigQueryCreateViewExecutor,
  LegacyBigQueryCreateViewExecutor,
  AthenaCreateViewExecutor,
  SnowflakeCreateViewExecutor,
  RedshiftCreateViewExecutor,
  DatabricksCreateViewExecutor,
  DuckDbCreateViewExecutor,
];
const identifierEscaperProviders = [
  BigQueryIdentifierEscaper,
  LegacyBigQueryIdentifierEscaper,
  AthenaIdentifierEscaper,
  SnowflakeIdentifierEscaper,
  RedshiftIdentifierEscaper,
  DatabricksIdentifierEscaper,
  DuckDbIdentifierEscaper,
];
// Best-effort family: a storage with no entry here resolves to nothing and the caller reports
// `unavailable`, so storages can be added one at a time without a placeholder implementation.
const sourceDataLastUpdatedProviders = [
  BigQuerySourceDataLastUpdatedResolver,
  RedshiftSourceDataLastUpdatedResolver,
  AthenaSourceDataLastUpdatedResolver,
  SnowflakeSourceDataLastUpdatedResolver,
  DatabricksSourceDataLastUpdatedResolver,
];
const legacyBigQueryProviders = [LegacyBigQuerySqlPreprocessor];
const storageResourceBrowserProviders = [
  BigQueryStorageResourceBrowser,
  AthenaStorageResourceBrowser,
  DatabricksStorageResourceBrowser,
];
const blendedQueryBuilderProviders = [
  BigQueryClauseRenderer,
  AthenaClauseRenderer,
  RedshiftClauseRenderer,
  DatabricksClauseRenderer,
  SnowflakeClauseRenderer,
  DuckDbClauseRenderer,
  BigQueryBlendedQueryBuilder,
  SnowflakeBlendedQueryBuilder,
  RedshiftBlendedQueryBuilder,
  AthenaBlendedQueryBuilder,
  DatabricksBlendedQueryBuilder,
  LegacyBigQueryBlendedQueryBuilder,
  DuckDbBlendedQueryBuilder,
];

export const dataStorageResolverProviders = [
  ...accessValidatorProviders,
  ...storageDataProviders,
  ...storageErrorMapperProviders,
  ...adapterFactories,
  ...queryBuilderProviders,
  ...validatorProviders,
  ...dataMartSchemaProviders,
  ...dataMartSchemaMergerProviders,
  ...schemaParserProviders,
  ...reportHeadersGeneratorProviders,
  ...sqlDryRunExecutorProviders,
  ...sqlRunExecutorProviders,
  ...createViewExecutorProviders,
  ...identifierEscaperProviders,
  ...legacyBigQueryProviders,
  ...blendedQueryBuilderProviders,
  ...storageResourceBrowserProviders,
  ...DATA_QUALITY_SQL_DIALECTS,
  {
    provide: DATA_QUALITY_SQL_DIALECT_RESOLVER,
    useFactory: (...dialects: DataQualitySqlDialect[]) =>
      new TypeResolver<DataStorageType, DataQualitySqlDialect>(dialects),
    inject: [...DATA_QUALITY_SQL_DIALECTS],
  },
  {
    provide: FORMULA_FUNCTION_DIALECT_RESOLVER,
    useFactory: () => createFormulaFunctionDialectRegistry(),
  },
  ...sourceDataLastUpdatedProviders,
  {
    provide: SOURCE_DATA_LAST_UPDATED_RESOLVER,
    useFactory: (...resolvers: SourceDataLastUpdatedResolver[]) =>
      new TypeResolver<DataStorageType, SourceDataLastUpdatedResolver>(resolvers),
    inject: sourceDataLastUpdatedProviders,
  },
  {
    provide: STORAGE_RESOURCE_BROWSER_RESOLVER,
    useFactory: (...providers: IStorageResourceBrowserProvider[]) =>
      new TypeResolver<DataStorageType, IStorageResourceBrowserProvider>(providers),
    inject: storageResourceBrowserProviders,
  },
  {
    provide: DATA_MART_QUERY_BUILDER_RESOLVER,
    useFactory: async (...builders: (DataMartQueryBuilder | DataMartQueryBuilderAsync)[]) =>
      new TypeResolver<DataStorageType, DataMartQueryBuilder | DataMartQueryBuilderAsync>(builders),
    inject: queryBuilderProviders,
  },
  {
    provide: DATA_STORAGE_ACCESS_VALIDATOR_RESOLVER,
    useFactory: (...validators: DataStorageAccessValidator[]) =>
      new TypeResolver<DataStorageType, DataStorageAccessValidator>(validators),
    inject: accessValidatorProviders,
  },
  {
    provide: DATA_STORAGE_REPORT_READER_RESOLVER,
    useFactory: (
      moduleRef: ModuleRef,
      definitions: DataMartDefinitionResolver,
      ...storageDataProviders: DataStorageReportReader[]
    ) => new DefinitionResolvingReportReaderResolver(storageDataProviders, moduleRef, definitions),
    inject: [ModuleRef, DATA_MART_DEFINITION_RESOLVER, ...storageDataProviders],
  },
  {
    provide: DATA_STORAGE_ERROR_MAPPER_RESOLVER,
    useFactory: (...mappers: DataStorageErrorMapper[]) =>
      new TypeResolver<DataStorageType, DataStorageErrorMapper>(mappers),
    inject: storageErrorMapperProviders,
  },
  {
    provide: DATA_MART_VALIDATOR_RESOLVER,
    useFactory: (...validators: DataMartValidator[]) =>
      new TypeResolver<DataStorageType, DataMartValidator>(validators),
    inject: validatorProviders,
  },
  {
    provide: DATA_MART_SCHEMA_PROVIDER_RESOLVER,
    useFactory: (...providers: DataMartSchemaProvider[]) =>
      new TypeResolver<DataStorageType, DataMartSchemaProvider>(providers),
    inject: dataMartSchemaProviders,
  },
  {
    provide: DATA_MART_SCHEMA_MERGER_RESOLVER,
    useFactory: (...mergers: DataMartSchemaMerger[]) =>
      new TypeResolver<DataStorageType, DataMartSchemaMerger>(mergers),
    inject: dataMartSchemaMergerProviders,
  },
  {
    provide: DATA_MART_SCHEMA_PARSER_RESOLVER,
    useFactory: (...parsers: DataMartSchemaParser[]) =>
      new TypeResolver<DataStorageType, DataMartSchemaParser>(parsers),
    inject: schemaParserProviders,
  },
  {
    provide: REPORT_HEADERS_GENERATOR_RESOLVER,
    useFactory: (...generators: ReportHeadersGenerator[]) =>
      new TypeResolver<DataStorageType, ReportHeadersGenerator>(generators),
    inject: reportHeadersGeneratorProviders,
  },
  {
    provide: SQL_DRY_RUN_EXECUTOR_RESOLVER,
    useFactory: (...executors: SqlDryRunExecutor[]) =>
      new TypeResolver<DataStorageType, SqlDryRunExecutor>(executors),
    inject: sqlDryRunExecutorProviders,
  },
  {
    provide: SQL_RUN_EXECUTOR_RESOLVER,
    useFactory: (...executors: SqlRunExecutor[]) =>
      new TypeResolver<DataStorageType, SqlRunExecutor>(executors),
    inject: sqlRunExecutorProviders,
  },
  {
    provide: CREATE_VIEW_EXECUTOR_RESOLVER,
    useFactory: (...executors: CreateViewExecutor[]) =>
      new TypeResolver<DataStorageType, CreateViewExecutor>(executors),
    inject: createViewExecutorProviders,
  },
  {
    provide: IDENTIFIER_ESCAPER_RESOLVER,
    useFactory: (...escapers: IdentifierEscaper[]) =>
      new TypeResolver<DataStorageType, IdentifierEscaper>(escapers),
    inject: identifierEscaperProviders,
  },
  {
    provide: BLENDED_QUERY_BUILDER_RESOLVER,
    useFactory: (...builders: BlendedQueryBuilder[]) =>
      new TypeResolver<DataStorageType, BlendedQueryBuilder>(builders),
    inject: blendedQueryBuilderProviders,
  },
];
