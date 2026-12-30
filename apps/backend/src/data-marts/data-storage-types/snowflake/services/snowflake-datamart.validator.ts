import { Injectable, Logger } from '@nestjs/common';
import { DataStorageType } from '../../enums/data-storage-type.enum';
import { DataMartDefinition } from '../../../dto/schemas/data-mart-table-definitions/data-mart-definition';
import {
  DataMartValidator,
  ValidationResult,
  DataMartValidationCode,
} from '../../interfaces/data-mart-validator.interface';
import { SnowflakeApiAdapter } from '../adapters/snowflake-api.adapter';
import { SnowflakeApiAdapterFactory } from '../adapters/snowflake-api-adapter.factory';
import { isSnowflakeCredentials } from '../../data-storage-credentials.guards';
import { isSnowflakeConfig } from '../../data-storage-config.guards';
import { DataStorageConfig } from '../../data-storage-config.type';
import { DataStorageCredentials } from '../../data-storage-credentials.type';
import { SnowflakeQueryBuilder } from './snowflake-query.builder';
import {
  isConnectorDefinition,
  isTableDefinition,
  isViewDefinition,
} from '../../../dto/schemas/data-mart-table-definitions/data-mart-definition.guards';
import { isValidSnowflakeFullyQualifiedName } from '../utils/snowflake-validation.utils';
import { DATA_MART_ERROR_MESSAGES } from '../../../errors/data-mart-error-messages';

@Injectable()
export class SnowflakeDataMartValidator implements DataMartValidator {
  private readonly logger = new Logger(SnowflakeDataMartValidator.name);
  readonly type = DataStorageType.SNOWFLAKE;

  constructor(
    private readonly adapterFactory: SnowflakeApiAdapterFactory,
    private readonly snowflakeQueryBuilder: SnowflakeQueryBuilder
  ) {}

  async validate(
    definition: DataMartDefinition,
    config: DataStorageConfig,
    credentials: DataStorageCredentials
  ): Promise<ValidationResult> {
    const identifierValidation = this.validateIdentifiers(definition);
    if (!identifierValidation.valid) {
      return identifierValidation;
    }

    if (isConnectorDefinition(definition)) {
      return ValidationResult.success();
    }

    if (!isSnowflakeCredentials(credentials)) {
      return ValidationResult.failure('Invalid credentials');
    }
    if (!isSnowflakeConfig(config)) {
      return ValidationResult.failure('Invalid config');
    }
    let adapter: SnowflakeApiAdapter | undefined;
    try {
      adapter = this.adapterFactory.create(credentials, config);
      const query = this.snowflakeQueryBuilder.buildQuery(definition);
      const explain = await adapter.executeDryRunQuery(query);
      const explainSummary = {
        partitionsTotal: explain?.GlobalStats?.partitionsTotal,
        partitionsAssigned: explain?.GlobalStats?.partitionsAssigned,
        bytesAssigned: explain?.GlobalStats?.bytesAssigned,
      };
      this.logger.debug(`Data mart validation successful: ${JSON.stringify(explainSummary)}`);
      return ValidationResult.success();
    } catch (error) {
      this.logger.warn('Dry run failed', error);
      return ValidationResult.failure(error instanceof Error ? error.message : String(error));
    } finally {
      await adapter
        ?.destroy()
        .catch(error => this.logger.warn('Failed to close the Snowflake connection', error));
    }
  }

  private validateIdentifiers(definition: DataMartDefinition): ValidationResult {
    let identifierToValidate: string | undefined;

    if (isTableDefinition(definition) || isViewDefinition(definition)) {
      identifierToValidate = definition.fullyQualifiedName;
    } else if (isConnectorDefinition(definition)) {
      identifierToValidate = definition.connector.storage.fullyQualifiedName;
    }

    if (identifierToValidate && !isValidSnowflakeFullyQualifiedName(identifierToValidate)) {
      return ValidationResult.authoredFailure(
        DataMartValidationCode.INVALID_IDENTIFIER_FORMAT,
        DATA_MART_ERROR_MESSAGES.SNOWFLAKE_IDENTIFIER_INVALID
      );
    }

    return ValidationResult.success();
  }
}
