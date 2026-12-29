import { Injectable } from '@nestjs/common';
import { SqlRunExecutor } from '../../interfaces/sql-run-executor.interface';
import { DataStorageType } from '../../enums/data-storage-type.enum';
import { DataStorageCredentials } from '../../data-storage-credentials.type';
import { DataStorageConfig } from '../../data-storage-config.type';
import { isSnowflakeCredentials } from '../../data-storage-credentials.guards';
import { isSnowflakeConfig } from '../../data-storage-config.guards';
import { SnowflakeApiAdapterFactory } from '../adapters/snowflake-api-adapter.factory';
import { SqlRunBatch } from '../../../dto/domain/sql-run-batch.dto';
import { DataMartDefinition } from '../../../dto/schemas/data-mart-table-definitions/data-mart-definition';
import { SnowflakeQueryBuilder } from './snowflake-query.builder';

/** Streams the whole result within one `execute()` call, so every batch's `nextBatchId` is null. */
@Injectable()
export class SnowflakeSqlRunExecutor implements SqlRunExecutor {
  readonly type = DataStorageType.SNOWFLAKE;

  constructor(
    private readonly adapterFactory: SnowflakeApiAdapterFactory,
    private readonly queryBuilder: SnowflakeQueryBuilder
  ) {}

  async *execute<Row = Record<string, unknown>>(
    credentials: DataStorageCredentials,
    config: DataStorageConfig,
    definition: DataMartDefinition,
    sql: string | undefined,
    options?: { maxRowsPerBatch?: number }
  ): AsyncIterable<SqlRunBatch<Row>> {
    if (!isSnowflakeCredentials(credentials)) {
      throw new Error('Snowflake storage credentials expected');
    }
    if (!isSnowflakeConfig(config)) {
      throw new Error('Snowflake storage config expected');
    }

    const adapter = this.adapterFactory.create(credentials, config);
    if (!sql) {
      sql = this.queryBuilder.buildQuery(definition);
    }

    try {
      const { streamRows, metadata } = await adapter.executeQuery(
        sql,
        false,
        undefined,
        undefined,
        true
      );
      const columns = metadata?.columns?.map(column => column.name).filter(Boolean) ?? null;
      const maxRowsPerBatch = options?.maxRowsPerBatch || 1000;
      let batch: Row[] = [];
      for await (const row of streamRows()) {
        batch.push(row as Row);
        if (batch.length === maxRowsPerBatch) {
          yield new SqlRunBatch<Row>(batch, null, columns);
          batch = [];
        }
      }
      yield new SqlRunBatch<Row>(batch, null, columns); // the last page can be partial or empty
    } finally {
      await adapter.destroy();
    }
  }
}
