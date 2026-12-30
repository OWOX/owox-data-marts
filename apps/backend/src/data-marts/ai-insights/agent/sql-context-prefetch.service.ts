import { Injectable, Logger } from '@nestjs/common';
import { PrefetchedSqlContext, GetMetadataOutput, PrefetchSqlResult } from '../ai-insights-types';
import { filterConnectedSchema } from '../utils/narrow-datamart-metadata';
import { DataStorageType, isBigQuery } from '../../data-storage-types/enums/data-storage-type.enum';
import { escapeAthenaIdentifier } from '../../data-storage-types/athena/utils/athena-identifier.utils';
import { escapeSnowflakeIdentifier } from '../../data-storage-types/snowflake/utils/snowflake-identifier.utils';
import { DataMart } from '../../entities/data-mart.entity';
import { DataMartDefinitionType } from '../../enums/data-mart-definition-type.enum';
import { DataMartService } from '../../services/data-mart.service';
import { TableNameRetrieverTool } from '../tools/table-name-retriever.tool';
import {
  MeasuredExecutionSuccessResult,
  measureExecutionTime,
  toMeasuredExecutionBaseResult,
} from '../../../common/utils/measure-execution-time';
import { AI_INSIGHTS_SCHEMA_EXPIRES_AFTER_MS } from '../ai-insights.constants';

export interface SqlContextPrefetchInput {
  projectId: string;
  dataMartId: string;
}

@Injectable()
export class AiAssistantSqlContextPrefetchService {
  private readonly logger = new Logger(AiAssistantSqlContextPrefetchService.name);

  constructor(
    private readonly dataMartService: DataMartService,
    private readonly tableNameRetrieverTool: TableNameRetrieverTool
  ) {}

  async prefetch(input: SqlContextPrefetchInput): Promise<PrefetchedSqlContext> {
    const measured: MeasuredExecutionSuccessResult<PrefetchSqlResult> = await measureExecutionTime(
      () => this.runPrefetch(input),
      {
        onMeasured: measuredExecution => {
          this.logger.log('AiAssistantSqlContextPrefetch', {
            measured: toMeasuredExecutionBaseResult(measuredExecution),
          });
        },
      }
    );

    return {
      result: measured.result,
      telemetry: {
        totalMs: measured.executionTimeMs,
        steps: [{ name: 'load_metadata' }, { name: 'load_fqn' }],
      },
    };
  }

  private async runPrefetch(input: SqlContextPrefetchInput): Promise<PrefetchSqlResult> {
    const dataMartPromise = this.dataMartService.actualizeSchemaIfExpired(
      input.dataMartId,
      input.projectId,
      AI_INSIGHTS_SCHEMA_EXPIRES_AFTER_MS
    );
    const fqnPromise = this.tableNameRetrieverTool.retrieveTableName(
      input.dataMartId,
      input.projectId
    );

    const [dataMart, tableName] = await Promise.all([dataMartPromise, fqnPromise]);

    return {
      metadata: this.toMetadata(dataMart),
      fullyQualifiedTableName: this.toSqlTableName(tableName, dataMart),
    };
  }

  /** Prompts tell the model to copy the name as it is, so the name must be valid SQL. */
  private toSqlTableName(tableName: string, { definitionType, storage }: DataMart): string {
    if (storage.type === DataStorageType.SNOWFLAKE) return escapeSnowflakeIdentifier(tableName);
    if (storage.type === DataStorageType.AWS_ATHENA) return escapeAthenaIdentifier(tableName);
    if (!isBigQuery(storage.type)) return tableName;
    const name = tableName.replaceAll('`', '');
    const isPattern = definitionType === DataMartDefinitionType.TABLE_PATTERN;
    return isPattern ? `\`${name.replaceAll('*', '')}*\`` : `\`${name}\``;
  }

  private toMetadata(dataMart: DataMart): GetMetadataOutput {
    return {
      title: dataMart.title,
      description: dataMart.description,
      storageType: dataMart.storage.type,
      schema: filterConnectedSchema(dataMart.schema!),
    };
  }
}
