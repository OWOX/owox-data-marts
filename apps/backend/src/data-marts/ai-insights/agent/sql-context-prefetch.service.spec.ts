import { Logger } from '@nestjs/common';
import { DataMartSchemaFieldStatus } from '../../data-storage-types/enums/data-mart-schema-field-status.enum';
import { escapeBigQueryIdentifier } from '../../data-storage-types/bigquery/utils/bigquery-identifier.utils';
import { DataStorageType } from '../../data-storage-types/enums/data-storage-type.enum';
import { escapeSnowflakeIdentifier } from '../../data-storage-types/snowflake/utils/snowflake-identifier.utils';
import { DataMartDefinitionType } from '../../enums/data-mart-definition-type.enum';
import { restrictSqlToTable } from '../utils/restrict-sql-to-table';
import { AiAssistantSqlContextPrefetchService } from './sql-context-prefetch.service';

describe('AiAssistantSqlContextPrefetchService', () => {
  const createService = () => {
    const dataMartService = {
      actualizeSchemaIfExpired: jest.fn(),
    };
    const tableNameRetrieverTool = {
      retrieveTableName: jest.fn(),
    };

    return {
      service: new AiAssistantSqlContextPrefetchService(
        dataMartService as never,
        tableNameRetrieverTool as never
      ),
      dataMartService,
      tableNameRetrieverTool,
    };
  };

  it('prefetches metadata and fqn in parallel and returns prefetch telemetry', async () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const { service, dataMartService, tableNameRetrieverTool } = createService();

    let metadataStarted = false;
    let fqnStarted = false;

    let resolveMetadata: (value: unknown) => void = () => {};
    let resolveFqn: (value: string) => void = () => {};

    const metadataPromise = new Promise<unknown>(resolve => {
      resolveMetadata = resolve;
    });
    const fqnPromise = new Promise<string>(resolve => {
      resolveFqn = resolve;
    });

    dataMartService.actualizeSchemaIfExpired.mockImplementation(() => {
      metadataStarted = true;
      return metadataPromise;
    });
    tableNameRetrieverTool.retrieveTableName.mockImplementation(() => {
      fqnStarted = true;
      return fqnPromise;
    });

    const prefetchPromise = service.prefetch({
      projectId: 'project-1',
      dataMartId: 'data-mart-1',
    });

    await Promise.resolve();

    expect(metadataStarted).toBe(true);
    expect(fqnStarted).toBe(true);
    expect(dataMartService.actualizeSchemaIfExpired).toHaveBeenCalledWith(
      'data-mart-1',
      'project-1',
      expect.any(Number)
    );

    resolveMetadata({
      title: 'Data Mart',
      description: 'description',
      storage: { type: DataStorageType.GOOGLE_BIGQUERY },
      schema: {
        fields: [
          { name: 'connected_field', status: DataMartSchemaFieldStatus.CONNECTED },
          { name: 'disconnected_field', status: DataMartSchemaFieldStatus.DISCONNECTED },
          {
            name: 'ctr',
            status: DataMartSchemaFieldStatus.CONNECTED,
            calculated: { formula: 'SUM({{ref field="clicks"}})', level: 'metric' },
          },
        ],
      },
    });
    resolveFqn('project.dataset.table_name');

    const result = await prefetchPromise;

    expect(result.result.fullyQualifiedTableName).toBe('`project.dataset.table_name`');
    expect(result.result.metadata.storageType).toBe(DataStorageType.GOOGLE_BIGQUERY);
    expect(result.result.metadata.schema.fields).toEqual([
      { name: 'connected_field', status: DataMartSchemaFieldStatus.CONNECTED },
    ]);

    expect(result.telemetry.totalMs).toBeGreaterThanOrEqual(0);
    expect(result.telemetry.steps).toHaveLength(2);
    expect(result.telemetry.steps.map(step => step.name).sort()).toEqual([
      'load_fqn',
      'load_metadata',
    ]);

    expect(logSpy).toHaveBeenCalledWith(
      'AiAssistantSqlContextPrefetch',
      expect.objectContaining({
        measured: expect.objectContaining({
          executionTimeMs: expect.any(Number),
          status: 'ok',
        }),
      })
    );

    logSpy.mockRestore();
  });

  const { GOOGLE_BIGQUERY, LEGACY_GOOGLE_BIGQUERY, SNOWFLAKE, AWS_ATHENA, AWS_REDSHIFT } =
    DataStorageType;
  const { TABLE, TABLE_PATTERN, SQL, CONNECTOR } = DataMartDefinitionType;

  it.each([
    [GOOGLE_BIGQUERY, TABLE_PATTERN, '`p`.ds.events_*', '`p.ds.events_*`'],
    [LEGACY_GOOGLE_BIGQUERY, TABLE_PATTERN, 'p.ds.events_', '`p.ds.events_*`'],
    [GOOGLE_BIGQUERY, TABLE, 'example.com:proj.ds.t', '`example.com:proj.ds.t`'],
    [GOOGLE_BIGQUERY, SQL, 'my--project.ds.view_1', '`my--project.ds.view_1`'],
    [LEGACY_GOOGLE_BIGQUERY, SQL, 'p.ds.view_1', '`p.ds.view_1`'],
    [GOOGLE_BIGQUERY, CONNECTOR, '`my-project`.ds.t', '`my-project.ds.t`'],
    [SNOWFLAKE, TABLE, 'DB.sch.tbl', 'DB."sch"."tbl"'],
    [SNOWFLAKE, SQL, 'DB."sch"."tbl"', 'DB."sch"."tbl"'],
    [AWS_ATHENA, TABLE, 'my-db.t', '"my-db"."t"'],
    [AWS_ATHENA, SQL, 'view_1', '"view_1"'],
    [AWS_REDSHIFT, TABLE, 'db.sch.tbl', 'db.sch.tbl'],
  ])(
    'gives valid SQL as the name of a %s Data Mart defined by %s: %s',
    async (type, definitionType, tableName, expected) => {
      const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
      const { service, dataMartService, tableNameRetrieverTool } = createService();
      dataMartService.actualizeSchemaIfExpired.mockResolvedValue({
        definitionType,
        storage: { type },
        schema: { fields: [] },
      });
      tableNameRetrieverTool.retrieveTableName.mockResolvedValue(tableName);

      const { result } = await service.prefetch({ projectId: 'p-1', dataMartId: 'dm-1' });
      logSpy.mockRestore();

      const name = result.fullyQualifiedTableName;
      expect(name).toBe(expected);
      const sql = `SELECT a FROM ${name}`;
      expect(restrictSqlToTable(sql, name, type)).toEqual({ ok: true, sql });
    }
  );

  it('gives names that the column samples do not quote again', () => {
    expect(escapeBigQueryIdentifier('`example.com:proj.ds.t`')).toBe('`example.com:proj.ds.t`');
    expect(escapeSnowflakeIdentifier('DB."sch"."tbl"')).toBe('DB."sch"."tbl"');
  });
});
