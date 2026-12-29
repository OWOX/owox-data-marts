import { Injectable } from '@nestjs/common';
import { AuthorizationContext } from '../../idp';
import { DataMartRelationship } from '../entities/data-mart-relationship.entity';
import { CreateRelationshipCommand } from '../dto/domain/create-relationship.command';
import { UpdateRelationshipCommand } from '../dto/domain/update-relationship.command';
import { DeleteRelationshipCommand } from '../dto/domain/delete-relationship.command';
import { ListRelationshipsByStorageCommand } from '../dto/domain/list-relationships-by-storage.command';
import { GetRelationshipGraphCommand } from '../dto/domain/get-relationship-graph.command';
import { RelationshipDto } from '../dto/domain/relationship.dto';
import { RelationshipGraphDto } from '../dto/domain/relationship-graph.dto';
import {
  CreateRelationshipRequestApiDto,
  JoinConditionApiDto,
} from '../dto/presentation/create-relationship-request-api.dto';
import { UpdateRelationshipRequestApiDto } from '../dto/presentation/update-relationship-request-api.dto';
import { RelationshipResponseApiDto } from '../dto/presentation/relationship-response-api.dto';
import { RelationshipGraphResponseApiDto } from '../dto/presentation/relationship-graph-response-api.dto';
import { JoinCondition, JoinConditionsSchema } from '../dto/schemas/join-condition.schema';
import { UserProjectionDto } from '../../idp/dto/domain/user-projection.dto';
import { UserProjectionsListDto } from '../../idp/dto/domain/user-projections-list.dto';
import { DataMartRelationshipGraphEdgeDto } from '../dto/domain/data-mart-relationship-graph-edge.dto';
import type { DataMartRelationshipGraphEdgeRow } from '../repositories/data-mart-relationship.repository';
import { DataMart } from '../entities/data-mart.entity';
import { hasUsablePrimaryKey } from '../data-storage-types/data-mart-schema.utils';

@Injectable()
export class RelationshipMapper {
  toCreateCommand(
    dataMartId: string,
    context: AuthorizationContext,
    dto: CreateRelationshipRequestApiDto
  ): CreateRelationshipCommand {
    return new CreateRelationshipCommand(
      dataMartId,
      dto.targetDataMartId,
      dto.targetAlias,
      dto.joinConditions.map(c => this.toJoinCondition(c)),
      context.projectId,
      context.userId,
      context.roles ?? [],
      dto.description
    );
  }

  toUpdateCommand(
    relationshipId: string,
    dataMartId: string,
    context: AuthorizationContext,
    dto: UpdateRelationshipRequestApiDto
  ): UpdateRelationshipCommand {
    return new UpdateRelationshipCommand(
      relationshipId,
      dataMartId,
      context.projectId,
      context.userId,
      context.roles ?? [],
      dto.targetAlias,
      dto.joinConditions?.map(c => this.toJoinCondition(c)),
      dto.description
    );
  }

  toDeleteCommand(
    relationshipId: string,
    dataMartId: string,
    context: AuthorizationContext
  ): DeleteRelationshipCommand {
    return new DeleteRelationshipCommand(
      relationshipId,
      dataMartId,
      context.projectId,
      context.userId,
      context.roles ?? []
    );
  }

  toListByStorageCommand(
    storageId: string,
    context: AuthorizationContext
  ): ListRelationshipsByStorageCommand {
    return new ListRelationshipsByStorageCommand(
      storageId,
      context.projectId,
      context.userId,
      context.roles ?? []
    );
  }

  toGetRelationshipGraphCommand(
    rootDataMartId: string,
    context: AuthorizationContext,
    lazy: boolean,
    path: string
  ): GetRelationshipGraphCommand {
    return new GetRelationshipGraphCommand(
      rootDataMartId,
      context.projectId,
      context.userId,
      context.roles ?? [],
      false,
      lazy,
      path
    );
  }

  toDomainDto(
    entity: DataMartRelationship,
    createdByUser: UserProjectionDto | null,
    accessByDataMartId: ReadonlyMap<string, boolean>
  ): RelationshipDto {
    const sourceAccess = accessByDataMartId.get(entity.sourceDataMart.id) ?? false;
    const targetAccess = accessByDataMartId.get(entity.targetDataMart.id) ?? false;
    return {
      id: entity.id,
      dataStorageId: entity.dataStorage.id,
      sourceDataMart: {
        id: entity.sourceDataMart.id,
        title: entity.sourceDataMart.title,
        description: sourceAccess ? entity.sourceDataMart.description : undefined,
        status: entity.sourceDataMart.status,
        userHasAccess: sourceAccess,
        hasPrimaryKey: this.hasPrimaryKey(entity.sourceDataMart),
      },
      targetDataMart: {
        id: entity.targetDataMart.id,
        title: entity.targetDataMart.title,
        description: targetAccess ? entity.targetDataMart.description : undefined,
        status: entity.targetDataMart.status,
        userHasAccess: targetAccess,
        hasPrimaryKey: this.hasPrimaryKey(entity.targetDataMart),
      },
      targetAlias: entity.targetAlias,
      joinConditions: entity.joinConditions,
      // The text of a relationship belongs to its source Data Mart.
      description: sourceAccess ? (entity.description ?? undefined) : undefined,
      createdById: entity.createdById,
      createdAt: entity.createdAt,
      modifiedAt: entity.modifiedAt,
      createdByUser,
    };
  }

  toDomainDtoList(
    entities: DataMartRelationship[],
    userProjectionsList: UserProjectionsListDto | undefined,
    accessByDataMartId: ReadonlyMap<string, boolean>
  ): RelationshipDto[] {
    return entities.map(entity =>
      this.toDomainDto(
        entity,
        entity.createdById ? (userProjectionsList?.getByUserId(entity.createdById) ?? null) : null,
        accessByDataMartId
      )
    );
  }

  toResponse(dto: RelationshipDto): RelationshipResponseApiDto {
    return { ...dto, createdByUser: dto.createdByUser ?? null };
  }

  toResponseList(dtos: RelationshipDto[]): RelationshipResponseApiDto[] {
    return dtos.map(dto => this.toResponse(dto));
  }

  toGraphResponse(dto: RelationshipGraphDto): RelationshipGraphResponseApiDto {
    return {
      rootDataMartId: dto.rootDataMartId,
      nodes: dto.nodes.map(node => ({
        relationship: this.toResponse(node.relationship),
        aliasPath: node.aliasPath,
        depth: node.depth,
        isCycleStub: node.isCycleStub,
        isBlocked: node.isBlocked,
        hasChildren: node.hasChildren,
      })),
      joinPathMode: dto.joinPathMode,
    };
  }

  toGraphEdgeDto(row: DataMartRelationshipGraphEdgeRow): DataMartRelationshipGraphEdgeDto {
    return new DataMartRelationshipGraphEdgeDto(
      row.id,
      row.sourceDataMartId,
      row.targetDataMartId,
      this.parseJoinConditions(row.joinConditions)
    );
  }

  private hasPrimaryKey(dataMart: DataMart): boolean {
    // A hidden-for-reporting PK is still a valid dedup/join key, so it counts; only a
    // DISCONNECTED PK (column gone from the source) does not. See `hasUsablePrimaryKey`.
    return hasUsablePrimaryKey(dataMart.schema?.fields ?? []);
  }

  private toJoinCondition(dto: JoinConditionApiDto): JoinCondition {
    return {
      sourceFieldName: dto.sourceFieldName,
      targetFieldName: dto.targetFieldName,
    };
  }

  private parseJoinConditions(value: unknown): JoinCondition[] {
    const raw = typeof value === 'string' ? JSON.parse(value) : value;
    return JoinConditionsSchema.parse(raw);
  }
}
