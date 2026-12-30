import { Injectable } from '@nestjs/common';
import {
  imageAddressesIn,
  limitMarkdownAddresses,
} from '../../common/markdown/helpers/limit-markdown-addresses';
import { AuthorizationContext } from '../../idp';
import { CreateInsightCommand } from '../dto/domain/create-insight.command';
import { CreateInsightWithAiCommand } from '../dto/domain/create-insight-with-ai.command';
import { DeleteInsightCommand } from '../dto/domain/delete-insight.command';
import { GetInsightCommand } from '../dto/domain/get-insight.command';
import { InsightDto } from '../dto/domain/insight.dto';
import { ListInsightsCommand } from '../dto/domain/list-insights.command';
import { UpdateInsightTitleCommand } from '../dto/domain/update-insight-title.command';
import { UpdateInsightCommand } from '../dto/domain/update-insight.command';
import { CreateInsightRequestApiDto } from '../dto/presentation/create-insight-request-api.dto';
import { InsightListItemResponseApiDto } from '../dto/presentation/insight-list-item-response-api.dto';
import { InsightResponseApiDto } from '../dto/presentation/insight-response-api.dto';
import { UpdateInsightRequestApiDto } from '../dto/presentation/update-insight-request-api.dto';
import { UpdateInsightTitleApiDto } from '../dto/presentation/update-insight-title-api.dto';
import { DataMartRun } from '../entities/data-mart-run.entity';
import { Insight } from '../entities/insight.entity';
import { DataMartMapper } from './data-mart.mapper';

@Injectable()
export class InsightMapper {
  constructor(private readonly dataMartMapper: DataMartMapper) {}

  toCreateDomainCommand(
    dataMartId: string,
    context: AuthorizationContext,
    dto: CreateInsightRequestApiDto
  ): CreateInsightCommand {
    return new CreateInsightCommand(
      dataMartId,
      context.projectId,
      context.userId,
      dto.title,
      dto.template
    );
  }

  toCreateWithAiDomainCommand(
    dataMartId: string,
    context: AuthorizationContext
  ): CreateInsightWithAiCommand {
    return new CreateInsightWithAiCommand(dataMartId, context.projectId, context.userId);
  }

  toDomainDto(entity: Insight, lastManualDataMartRun?: DataMartRun | null): InsightDto {
    const lastManualDataMartRunDto = lastManualDataMartRun
      ? this.dataMartMapper.toDataMartRunDto(lastManualDataMartRun)
      : null;
    return new InsightDto(
      entity.id,
      entity.title,
      entity.template ?? null,
      entity.output ?? null,
      entity.outputUpdatedAt ?? null,
      entity.createdById,
      entity.createdAt,
      entity.modifiedAt,
      lastManualDataMartRunDto
    );
  }

  toDomainDtoList(entities: Insight[]): InsightDto[] {
    return entities.map(entity => this.toDomainDto(entity, null));
  }

  async toResponse(dto: InsightDto, projectId: string): Promise<InsightResponseApiDto> {
    return {
      id: dto.id,
      title: dto.title,
      template: dto.template,
      output:
        dto.output &&
        limitMarkdownAddresses(dto.output, { images: imageAddressesIn(dto.template ?? '') }),
      outputUpdatedAt: dto.outputUpdatedAt,
      createdById: dto.createdById,
      createdAt: dto.createdAt,
      modifiedAt: dto.modifiedAt,
      lastManualDataMartRun: dto.lastManualDataMartRun
        ? await this.dataMartMapper.toRunResponse(dto.lastManualDataMartRun, projectId)
        : null,
    };
  }

  toListItemResponse(dto: InsightDto): InsightListItemResponseApiDto {
    return {
      id: dto.id,
      title: dto.title,
      outputUpdatedAt: dto.outputUpdatedAt,
      createdById: dto.createdById,
      createdAt: dto.createdAt,
      modifiedAt: dto.modifiedAt,
    };
  }

  toListItemResponseList(dtos: InsightDto[]): InsightListItemResponseApiDto[] {
    return dtos.map(dto => this.toListItemResponse(dto));
  }

  toGetCommand(
    insightId: string,
    dataMartId: string,
    context: AuthorizationContext
  ): GetInsightCommand {
    return new GetInsightCommand(insightId, dataMartId, context.projectId);
  }

  toListCommand(dataMartId: string, context: AuthorizationContext): ListInsightsCommand {
    return new ListInsightsCommand(dataMartId, context.projectId);
  }

  toUpdateCommand(
    insightId: string,
    dataMartId: string,
    context: AuthorizationContext,
    dto: UpdateInsightRequestApiDto
  ): UpdateInsightCommand {
    return new UpdateInsightCommand(
      insightId,
      dataMartId,
      context.projectId,
      dto.title,
      dto.template
    );
  }

  toDeleteCommand(
    insightId: string,
    dataMartId: string,
    context: AuthorizationContext
  ): DeleteInsightCommand {
    return new DeleteInsightCommand(insightId, dataMartId, context.projectId);
  }

  toUpdateTitleCommand(
    insightId: string,
    dataMartId: string,
    context: AuthorizationContext,
    dto: UpdateInsightTitleApiDto
  ): UpdateInsightTitleCommand {
    return new UpdateInsightTitleCommand(insightId, dataMartId, context.projectId, dto.title);
  }
}
