import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { Test, TestingModule } from '@nestjs/testing';
import { RelationshipMapper } from './relationship.mapper';
import { AuthorizationContext } from '../../idp';
import { DataMartRelationship } from '../entities/data-mart-relationship.entity';
import { DataMart } from '../entities/data-mart.entity';
import { DataStorage } from '../entities/data-storage.entity';
import { CreateRelationshipRequestApiDto } from '../dto/presentation/create-relationship-request-api.dto';
import { UpdateRelationshipRequestApiDto } from '../dto/presentation/update-relationship-request-api.dto';
import { DataMartSchemaFieldStatus } from '../data-storage-types/enums/data-mart-schema-field-status.enum';

const mockContext: AuthorizationContext = {
  userId: 'user-123',
  projectId: 'project-456',
};

const mockSourceDataMart = {
  id: 'source-dm-1',
  title: 'Source Mart',
} as DataMart;
const mockTargetDataMart = {
  id: 'target-dm-2',
  title: 'Target Mart',
} as DataMart;
const mockDataStorage = { id: 'storage-1' } as DataStorage;

const mockEntity: DataMartRelationship = {
  id: 'rel-1',
  dataStorage: mockDataStorage,
  sourceDataMart: mockSourceDataMart,
  targetDataMart: mockTargetDataMart,
  targetAlias: 'orders',
  joinConditions: [{ sourceFieldName: 'user_id', targetFieldName: 'user_id' }],
  projectId: 'project-456',
  createdById: 'user-123',
  createdAt: new Date('2024-01-01T00:00:00.000Z'),
  modifiedAt: new Date('2024-01-02T00:00:00.000Z'),
};

describe('RelationshipMapper', () => {
  let mapper: RelationshipMapper;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [RelationshipMapper],
    }).compile();

    mapper = module.get<RelationshipMapper>(RelationshipMapper);
  });

  describe('toCreateCommand', () => {
    it('should map API DTO to CreateRelationshipCommand', () => {
      const dto: CreateRelationshipRequestApiDto = {
        targetDataMartId: 'target-dm-2',
        targetAlias: 'orders',
        joinConditions: [{ sourceFieldName: 'user_id', targetFieldName: 'user_id' }],
        description: 'Each user has orders they placed',
      };

      const command = mapper.toCreateCommand('source-dm-1', mockContext, dto);

      expect(command.sourceDataMartId).toBe('source-dm-1');
      expect(command.targetDataMartId).toBe('target-dm-2');
      expect(command.targetAlias).toBe('orders');
      expect(command.userId).toBe('user-123');
      expect(command.projectId).toBe('project-456');
      expect(command.joinConditions).toEqual([
        { sourceFieldName: 'user_id', targetFieldName: 'user_id' },
      ]);
      expect(command.description).toBe('Each user has orders they placed');
    });
  });

  describe('toUpdateCommand', () => {
    it('should map API DTO to UpdateRelationshipCommand with all optional fields', () => {
      const dto: UpdateRelationshipRequestApiDto = {
        targetAlias: 'new_alias',
        joinConditions: [{ sourceFieldName: 'id', targetFieldName: 'id' }],
        description: 'Each user has orders they placed',
      };

      const command = mapper.toUpdateCommand('rel-1', 'source-dm-1', mockContext, dto);

      expect(command.relationshipId).toBe('rel-1');
      expect(command.sourceDataMartId).toBe('source-dm-1');
      expect(command.userId).toBe('user-123');
      expect(command.projectId).toBe('project-456');
      expect(command.targetAlias).toBe('new_alias');
      expect(command.joinConditions).toEqual([{ sourceFieldName: 'id', targetFieldName: 'id' }]);
      expect(command.description).toBe('Each user has orders they placed');
    });

    it('should produce undefined for optional fields when not provided', () => {
      const dto: UpdateRelationshipRequestApiDto = {};

      const command = mapper.toUpdateCommand('rel-1', 'source-dm-1', mockContext, dto);

      expect(command.targetAlias).toBeUndefined();
      expect(command.joinConditions).toBeUndefined();
      expect(command.description).toBeUndefined();
    });

    it('should pass null description through so the update can clear it', () => {
      const dto: UpdateRelationshipRequestApiDto = { description: null };

      const command = mapper.toUpdateCommand('rel-1', 'source-dm-1', mockContext, dto);

      expect(command.description).toBeNull();
    });
  });

  describe('toDomainDto', () => {
    const fullAccess = new Map<string, boolean>([
      ['source-dm-1', true],
      ['target-dm-2', true],
    ]);

    it('should map entity to RelationshipDto', () => {
      const dto = mapper.toDomainDto(mockEntity, null, fullAccess);

      expect(dto.id).toBe('rel-1');
      expect(dto.dataStorageId).toBe('storage-1');
      expect(dto.sourceDataMart.id).toBe('source-dm-1');
      expect(dto.sourceDataMart.title).toBe('Source Mart');
      expect(dto.targetDataMart.id).toBe('target-dm-2');
      expect(dto.targetDataMart.title).toBe('Target Mart');
      expect(dto.targetAlias).toBe('orders');
      expect(dto.joinConditions).toEqual([
        { sourceFieldName: 'user_id', targetFieldName: 'user_id' },
      ]);
      expect(dto.createdById).toBe('user-123');
      expect(dto.createdAt).toEqual(new Date('2024-01-01T00:00:00.000Z'));
      expect(dto.modifiedAt).toEqual(new Date('2024-01-02T00:00:00.000Z'));
      expect(dto.createdByUser).toBeNull();
      expect(dto.description).toBeUndefined();
    });

    it('should carry the relationship description when set', () => {
      const entity = { ...mockEntity, description: 'Each user has orders they placed' };

      const dto = mapper.toDomainDto(entity, null, fullAccess);

      expect(dto.description).toBe('Each user has orders they placed');
    });

    it('falls back to userHasAccess=false when access map lacks the data mart id', () => {
      const dto = mapper.toDomainDto(mockEntity, null, new Map());

      expect(dto.sourceDataMart.userHasAccess).toBe(false);
      expect(dto.targetDataMart.userHasAccess).toBe(false);
    });

    it('reads userHasAccess from the access map per data mart id', () => {
      const accessByDataMartId = new Map<string, boolean>([
        ['source-dm-1', true],
        ['target-dm-2', false],
      ]);

      const dto = mapper.toDomainDto(mockEntity, null, accessByDataMartId);

      expect(dto.sourceDataMart.userHasAccess).toBe(true);
      expect(dto.targetDataMart.userHasAccess).toBe(false);
    });

    it('omits the texts of a data mart that the user cannot see', () => {
      const described: DataMartRelationship = {
        ...mockEntity,
        description: 'Each user has orders they placed',
        sourceDataMart: { ...mockSourceDataMart, description: 'Source text' } as DataMart,
        targetDataMart: { ...mockTargetDataMart, description: 'Target text' } as DataMart,
      };
      const textsFor = (sourceAccess: boolean, targetAccess: boolean) => {
        const dto = mapper.toDomainDto(
          described,
          null,
          new Map([
            ['source-dm-1', sourceAccess],
            ['target-dm-2', targetAccess],
          ])
        );
        return [dto.sourceDataMart.description, dto.targetDataMart.description, dto.description];
      };

      expect(textsFor(true, true)).toEqual([
        'Source text',
        'Target text',
        'Each user has orders they placed',
      ]);
      expect(textsFor(true, false)).toEqual([
        'Source text',
        undefined,
        'Each user has orders they placed',
      ]);
      // The relationship belongs to its source Data Mart, so its text goes with it.
      expect(textsFor(false, true)).toEqual([undefined, 'Target text', undefined]);
    });

    it('sets targetDataMart.hasPrimaryKey=true when the schema has a primary key field', () => {
      const entityWithPk: DataMartRelationship = {
        ...mockEntity,
        targetDataMart: {
          ...mockTargetDataMart,
          schema: {
            fields: [
              { name: 'id', type: 'INTEGER', isPrimaryKey: true },
              { name: 'channel', type: 'STRING', isPrimaryKey: false },
            ],
          },
        } as DataMart,
      };

      const dto = mapper.toDomainDto(entityWithPk, null, fullAccess);

      expect(dto.targetDataMart.hasPrimaryKey).toBe(true);
    });

    it('sets hasPrimaryKey=true when the only primary key is hidden for reporting (still a dedup/join key)', () => {
      const entityHiddenPk: DataMartRelationship = {
        ...mockEntity,
        targetDataMart: {
          ...mockTargetDataMart,
          schema: {
            fields: [
              { name: 'id', type: 'INTEGER', isPrimaryKey: true, isHiddenForReporting: true },
              { name: 'channel', type: 'STRING', isPrimaryKey: false },
            ],
          },
        } as DataMart,
      };

      const dto = mapper.toDomainDto(entityHiddenPk, null, fullAccess);

      expect(dto.targetDataMart.hasPrimaryKey).toBe(true);
    });

    it('sets hasPrimaryKey=false when the only primary key is DISCONNECTED', () => {
      const entityDisconnectedPk: DataMartRelationship = {
        ...mockEntity,
        targetDataMart: {
          ...mockTargetDataMart,
          schema: {
            fields: [
              {
                name: 'id',
                type: 'INTEGER',
                isPrimaryKey: true,
                status: DataMartSchemaFieldStatus.DISCONNECTED,
              },
            ],
          },
        } as DataMart,
      };

      const dto = mapper.toDomainDto(entityDisconnectedPk, null, fullAccess);

      expect(dto.targetDataMart.hasPrimaryKey).toBe(false);
    });

    it('sets targetDataMart.hasPrimaryKey=false when the schema has no primary key field', () => {
      const entityNoPk: DataMartRelationship = {
        ...mockEntity,
        targetDataMart: {
          ...mockTargetDataMart,
          schema: {
            fields: [{ name: 'channel', type: 'STRING', isPrimaryKey: false }],
          },
        } as DataMart,
      };

      const dto = mapper.toDomainDto(entityNoPk, null, fullAccess);

      expect(dto.targetDataMart.hasPrimaryKey).toBe(false);
    });

    it('sets targetDataMart.hasPrimaryKey=false when the schema is missing', () => {
      const entityNoSchema: DataMartRelationship = {
        ...mockEntity,
        targetDataMart: { ...mockTargetDataMart, schema: undefined } as DataMart,
      };

      const dto = mapper.toDomainDto(entityNoSchema, null, fullAccess);

      expect(dto.targetDataMart.hasPrimaryKey).toBe(false);
    });
  });

  describe('toDomainDtoList', () => {
    const fullAccess = new Map<string, boolean>([
      ['source-dm-1', true],
      ['target-dm-2', true],
    ]);

    it('should map array of entities to array of RelationshipDto', () => {
      const secondEntity: DataMartRelationship = {
        ...mockEntity,
        id: 'rel-2',
        targetAlias: 'sessions',
      };

      const dtos = mapper.toDomainDtoList([mockEntity, secondEntity], undefined, fullAccess);

      expect(dtos).toHaveLength(2);
      expect(dtos[0].id).toBe('rel-1');
      expect(dtos[1].id).toBe('rel-2');
      expect(dtos[1].targetAlias).toBe('sessions');
    });

    it('propagates the access map into every mapped DTO', () => {
      const secondEntity: DataMartRelationship = {
        ...mockEntity,
        id: 'rel-2',
        targetAlias: 'sessions',
      };
      const accessByDataMartId = new Map<string, boolean>([
        ['source-dm-1', true],
        ['target-dm-2', false],
      ]);

      const dtos = mapper.toDomainDtoList(
        [mockEntity, secondEntity],
        undefined,
        accessByDataMartId
      );

      expect(dtos[0].sourceDataMart.userHasAccess).toBe(true);
      expect(dtos[0].targetDataMart.userHasAccess).toBe(false);
      expect(dtos[1].sourceDataMart.userHasAccess).toBe(true);
      expect(dtos[1].targetDataMart.userHasAccess).toBe(false);
    });

    it('should return empty array for empty input', () => {
      const dtos = mapper.toDomainDtoList([], undefined, new Map());
      expect(dtos).toHaveLength(0);
    });
  });

  describe('toResponse', () => {
    it('should map RelationshipDto to RelationshipResponseApiDto', () => {
      const dto = mapper.toDomainDto(
        mockEntity,
        null,
        new Map([
          ['source-dm-1', true],
          ['target-dm-2', true],
        ])
      );
      const response = mapper.toResponse(dto);

      expect(response.id).toBe(dto.id);
      expect(response.dataStorageId).toBe(dto.dataStorageId);
      expect(response.sourceDataMart).toEqual(dto.sourceDataMart);
      expect(response.targetDataMart).toEqual(dto.targetDataMart);
      expect(response.targetAlias).toBe(dto.targetAlias);
      expect(response.joinConditions).toEqual(dto.joinConditions);
    });

    it('propagates targetDataMart.hasPrimaryKey through to the API response', () => {
      const entityWithPk: DataMartRelationship = {
        ...mockEntity,
        targetDataMart: {
          ...mockTargetDataMart,
          schema: { fields: [{ name: 'id', type: 'INTEGER', isPrimaryKey: true }] },
        } as DataMart,
      };
      const dto = mapper.toDomainDto(
        entityWithPk,
        null,
        new Map([
          ['source-dm-1', true],
          ['target-dm-2', true],
        ])
      );

      const response = mapper.toResponse(dto);

      expect(response.targetDataMart.hasPrimaryKey).toBe(true);
    });
  });

  describe('toResponseList', () => {
    it('maps an array of RelationshipDto to an array of API DTOs', () => {
      const dtos = mapper.toDomainDtoList(
        [mockEntity, { ...mockEntity, id: 'rel-2', targetAlias: 'sessions' }],
        undefined,
        new Map([
          ['source-dm-1', true],
          ['target-dm-2', true],
        ])
      );

      const responses = mapper.toResponseList(dtos);

      expect(responses).toHaveLength(2);
      expect(responses[0].id).toBe('rel-1');
      expect(responses[1].targetAlias).toBe('sessions');
    });

    it('returns empty array for empty input', () => {
      expect(mapper.toResponseList([])).toHaveLength(0);
    });
  });
});

describe('CreateRelationshipRequestApiDto validation', () => {
  it('should pass validation when joinConditions is an empty array (draft state)', async () => {
    const dto = plainToInstance(CreateRelationshipRequestApiDto, {
      targetDataMartId: 'target-dm-1',
      targetAlias: 'orders',
      joinConditions: [],
    });

    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
  });

  it('should pass validation when joinConditions has items', async () => {
    const dto = plainToInstance(CreateRelationshipRequestApiDto, {
      targetDataMartId: 'target-dm-1',
      targetAlias: 'orders',
      joinConditions: [{ sourceFieldName: 'id', targetFieldName: 'id' }],
    });

    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
  });

  it('accepts an omitted description and a string description', async () => {
    const base = {
      targetDataMartId: 'target-dm-1',
      targetAlias: 'orders',
      joinConditions: [],
    };

    expect(await validate(plainToInstance(CreateRelationshipRequestApiDto, base))).toHaveLength(0);
    expect(
      await validate(
        plainToInstance(CreateRelationshipRequestApiDto, { ...base, description: 'Buyers' })
      )
    ).toHaveLength(0);
  });

  it('rejects an explicit null description — create has no "clear" semantics to opt into', async () => {
    const dto = plainToInstance(CreateRelationshipRequestApiDto, {
      targetDataMartId: 'target-dm-1',
      targetAlias: 'orders',
      joinConditions: [],
      description: null,
    });

    const errors = await validate(dto);
    expect(errors.find(e => e.property === 'description')).toBeDefined();
  });
});

describe('UpdateRelationshipRequestApiDto validation', () => {
  // An empty array is a supported DRAFT state on create, so forbidding it here meant a draft
  // could be created but never returned to. Saving is permissive; a relationship with no
  // conditions is refused where it is USED (BlendCteBuilder.buildTree), which is the only place
  // that can explain what to fix.
  it('accepts an empty joinConditions array — the same draft state create allows', async () => {
    const dto = plainToInstance(UpdateRelationshipRequestApiDto, {
      joinConditions: [],
    });

    const errors = await validate(dto);
    expect(errors.find(e => e.property === 'joinConditions')).toBeUndefined();
  });

  it('should pass validation when joinConditions has at least one item', async () => {
    const dto = plainToInstance(UpdateRelationshipRequestApiDto, {
      joinConditions: [{ sourceFieldName: 'id', targetFieldName: 'id' }],
    });

    const errors = await validate(dto);
    const joinConditionsError = errors.find(e => e.property === 'joinConditions');
    expect(joinConditionsError).toBeUndefined();
  });

  it('should pass validation when joinConditions is omitted (optional field)', async () => {
    const dto = plainToInstance(UpdateRelationshipRequestApiDto, {
      targetAlias: 'new_alias',
    });

    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
  });

  // Pins the null-clear contract: @IsOptional() skips validation for null, which is exactly
  // what the update DTO relies on — losing that would break the UI's "clear description" PATCH.
  it('accepts description as a string, as null (clear), and omitted', async () => {
    for (const payload of [{ description: 'Buyers' }, { description: null }, {}]) {
      const errors = await validate(plainToInstance(UpdateRelationshipRequestApiDto, payload));
      expect(errors).toHaveLength(0);
    }
  });

  it('rejects a non-string description', async () => {
    const dto = plainToInstance(UpdateRelationshipRequestApiDto, { description: 42 });

    const errors = await validate(dto);
    expect(errors.find(e => e.property === 'description')).toBeDefined();
  });
});
