import { Injectable, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Transactional } from 'typeorm-transactional';
import { deepEqual } from '../../common/utils/deep-equal.util';
import { DataMartMapper } from '../mappers/data-mart.mapper';
import { DataMartDto } from '../dto/domain/data-mart.dto';
import { DataMartService } from '../services/data-mart.service';
import { ReportDataCacheService } from '../services/report-data-cache.service';
import { UpdateBlendedFieldsConfigCommand } from '../dto/domain/update-blended-fields-config.command';
import {
  BlendedFieldsConfig,
  BlendedFieldsConfigSchema,
} from '../dto/schemas/blended-fields-config.schema';
import { AccessDecisionService, EntityType, Action } from '../services/access-decision';
import { BlendableSchemaService } from '../services/blendable-schema.service';
import { buildBlendedFieldUnifiedName } from '../services/blended-field-name';
import { isUsableOverride } from '../services/join-path-hop';
import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';

@Injectable()
export class UpdateBlendedFieldsConfigService {
  constructor(
    private readonly dataMartService: DataMartService,
    private readonly reportDataCacheService: ReportDataCacheService,
    private readonly mapper: DataMartMapper,
    private readonly accessDecisionService: AccessDecisionService,
    private readonly blendableSchemaService: BlendableSchemaService
  ) {}

  @Transactional()
  async run(command: UpdateBlendedFieldsConfigCommand): Promise<DataMartDto> {
    if (!command.userId) {
      throw new UnauthorizedException('Authenticated user is required');
    }

    const dataMart = await this.dataMartService.getByIdAndProjectId(command.id, command.projectId);

    const canEdit = await this.accessDecisionService.canAccess(
      command.userId,
      command.roles,
      EntityType.DATA_MART,
      command.id,
      Action.EDIT,
      command.projectId
    );
    if (!canEdit) {
      throw new ForbiddenException('You do not have permission to edit this DataMart');
    }

    const nextConfig =
      command.blendedFieldsConfig && BlendedFieldsConfigSchema.parse(command.blendedFieldsConfig);
    const changed = !deepEqual(dataMart.blendedFieldsConfig ?? null, nextConfig ?? null);

    if (changed) {
      if (nextConfig) await this.assertBooleanOnlyFunctions(command, dataMart, nextConfig);
      dataMart.blendedFieldsConfig = nextConfig;
      await this.dataMartService.save(dataMart);
      await this.reportDataCacheService.invalidateByDataMartId(dataMart.id);
    }

    return this.mapper.toDomainDto(dataMart);
  }

  /** Any True and All True read a truth value; on another type the report would use the default. */
  private async assertBooleanOnlyFunctions(
    command: UpdateBlendedFieldsConfigCommand,
    dataMart: { blendedFieldsConfig?: BlendedFieldsConfig | null },
    config: BlendedFieldsConfig
  ): Promise<void> {
    const storedFunction = (path: string, name: string) =>
      dataMart.blendedFieldsConfig?.sources.find(s => s.path === path)?.fields?.[name]
        ?.aggregateFunction;
    // A setting saved before stays: the field's type can change after the save.
    const asked = config.sources.flatMap(source =>
      Object.entries(source.fields ?? {})
        .filter(
          ([name, { aggregateFunction: fn }]) =>
            (fn === 'BOOL_OR' || fn === 'BOOL_AND') && fn !== storedFunction(source.path, name)
        )
        .map(([name, { aggregateFunction }]) => ({ path: source.path, name, aggregateFunction }))
    );
    if (asked.length === 0) return;

    const { blendedFields } = await this.blendableSchemaService.computeBlendableSchema(
      command.id,
      command.projectId,
      { userId: command.userId, roles: command.roles },
      {
        includeDraftTargets: true,
        scope: {
          columnNames: asked.map(a => buildBlendedFieldUnifiedName(a.path, a.name)),
          aliasPaths: [],
        },
        scopeInFullMode: true,
      }
    );
    for (const { path, name, aggregateFunction } of asked) {
      const type = blendedFields.find(
        f => f.aliasPath === path && f.originalFieldName === name
      )?.sourceFieldType;
      if (type === undefined || isUsableOverride(aggregateFunction, type)) continue;
      throw new BusinessViolationException(
        `\`${path}.${name}\` is ${type}. Any True (BOOL_OR) and All True (BOOL_AND) work only on ` +
          'a BOOLEAN field. Choose another Dedup for this field.',
        { aliasPath: path, field: name, type, aggregateFunction },
        'BLENDED_FIELD_FUNCTION_TYPE_INVALID'
      );
    }
  }
}
