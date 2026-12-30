// A pass-through, so a case can count expansions: SWC exports cannot be spied on.
jest.mock('../calculated-fields/joined-formula-expansion', () => {
  const actual = jest.requireActual<typeof import('../calculated-fields/joined-formula-expansion')>(
    '../calculated-fields/joined-formula-expansion'
  );
  return { ...actual, expandJoinedCalculatedField: jest.fn(actual.expandJoinedCalculatedField) };
});

import { NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import {
  BlendableSchemaAccessor,
  BlendableSchemaScope,
  BlendableSchemaService,
  flattenSchemaFields,
  resolveBlendableSchemaAccessor,
} from './blendable-schema.service';
import { DataMartRelationshipService } from './data-mart-relationship.service';
import { DataMartService } from './data-mart.service';
import { AccessDecisionService } from './access-decision';
import { DataMart } from '../entities/data-mart.entity';
import { DataMartRelationship } from '../entities/data-mart-relationship.entity';
import { BlendedFieldsConfig } from '../dto/schemas/blended-fields-config.schema';
import { DataMartStatus } from '../enums/data-mart-status.enum';
import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';
import { IdpProjectionsFacade } from '../../idp/facades/idp-projections.facade';
import {
  buildBlendedFieldUnifiedName,
  buildJoinedUniqueCountColumnName,
} from './blended-field-name';
import { buildBlendedFieldIndex } from './blended-field-index';
import { collectHiddenForReportingPaths } from '../data-storage-types/data-mart-schema.utils';
import { DataMartSchema } from '../data-storage-types/data-mart-schema.type';
import { DataStorageType } from '../data-storage-types/enums/data-storage-type.enum';
import { DataMartSchemaFieldStatus } from '../data-storage-types/enums/data-mart-schema-field-status.enum';
import {
  AvailableSourceDto,
  BlendableSchemaDto,
  BlendedFieldDto,
  JoinPathSearchHitDto,
} from '../dto/domain/blendable-schema.dto';
import { JOIN_PATH_LIMIT, MAX_JOIN_PATHS } from '../errors/too-many-join-paths.error';
import { buildJoinGraph, rootHopState } from './join-path-hop';
import { countJoinPaths } from './join-path-walk';
import { makeCompleteGraph } from './__fixtures__/join-graph-fixtures';
import { implicitAllBlendedColumnNames } from './http-data/http-data-column-sets.util';
import type { EffectiveCalculatedConfig } from '../calculated-fields/calculated-field.utils';
import {
  createFormulaFunctionDialectRegistry,
  FORMULA_FUNCTION_DIALECT_RESOLVER,
} from '../calculated-fields/formula-function-dialect';
import { expandJoinedCalculatedField } from '../calculated-fields/joined-formula-expansion';

const defaultAccessor: BlendableSchemaAccessor = { userId: 'user-1', roles: ['admin'] };

function makeDataMart(overrides: Partial<DataMart> = {}): DataMart {
  return {
    id: 'dm-1',
    title: 'Data Mart 1',
    schema: undefined,
    projectId: 'project-1',
    createdById: 'user-1',
    status: DataMartStatus.PUBLISHED,
    createdAt: new Date(),
    modifiedAt: new Date(),
    storage: {
      id: 'storage-1',
      type: DataStorageType.GOOGLE_BIGQUERY,
    } as unknown as DataMart['storage'],
    ...overrides,
  } as DataMart;
}

function makeRelationship(overrides: Partial<DataMartRelationship> = {}): DataMartRelationship {
  return {
    id: 'rel-1',
    targetAlias: 'customers',
    // Non-empty joinConditions by default so fixtures exercise the "configured"
    // relationship path. Tests that want an unconfigured relationship should
    // override this explicitly to `[]`.
    joinConditions: [{ sourceFieldName: 'customer_id', targetFieldName: 'id' }],
    projectId: 'project-1',
    createdById: 'user-1',
    createdAt: new Date(),
    modifiedAt: new Date(),
    sourceDataMart: makeDataMart({ id: 'dm-1' }),
    targetDataMart: makeDataMart({ id: 'dm-2', title: 'Data Mart 2' }),
    dataStorage: {} as unknown as DataMartRelationship['dataStorage'],
    ...overrides,
  } as DataMartRelationship;
}

function makeSchema(
  fields: Array<{
    name: string;
    type: string;
    status?: DataMartSchemaFieldStatus;
    isHiddenForReporting?: boolean;
    calculated?: { formula: string; level: string };
  }>
) {
  return {
    type: 'bigquery-data-mart-schema',
    fields,
  } as unknown as DataMart['schema'];
}

describe('BlendableSchemaService', () => {
  let service: BlendableSchemaService;
  let relationshipService: jest.Mocked<DataMartRelationshipService>;
  let dataMartService: jest.Mocked<DataMartService>;
  let accessDecisionService: jest.Mocked<AccessDecisionService>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BlendableSchemaService,
        {
          provide: DataMartRelationshipService,
          useValue: {
            findByStorageId: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: DataMartService,
          useValue: {
            getByIdAndProjectId: jest.fn(),
          },
        },
        {
          provide: AccessDecisionService,
          useValue: {
            canAccessMany: jest.fn(async (_uid, _roles, _type, ids: string[]) => {
              return new Map(ids.map(id => [id, true]));
            }),
          },
        },
        {
          provide: FORMULA_FUNCTION_DIALECT_RESOLVER,
          useFactory: createFormulaFunctionDialectRegistry,
        },
      ],
    }).compile();

    service = module.get<BlendableSchemaService>(BlendableSchemaService);
    relationshipService = module.get(DataMartRelationshipService);
    dataMartService = module.get(DataMartService);
    accessDecisionService = module.get(AccessDecisionService);
  });

  const serviceWithLimit = async (limit: number) => {
    const module = await Test.createTestingModule({
      providers: [
        BlendableSchemaService,
        { provide: DataMartRelationshipService, useValue: relationshipService },
        { provide: DataMartService, useValue: dataMartService },
        { provide: AccessDecisionService, useValue: accessDecisionService },
        {
          provide: FORMULA_FUNCTION_DIALECT_RESOLVER,
          useFactory: createFormulaFunctionDialectRegistry,
        },
        { provide: JOIN_PATH_LIMIT, useValue: limit },
      ],
    }).compile();
    return module.get(BlendableSchemaService);
  };

  describe('computeBlendableSchema', () => {
    it('should return native fields and empty blendedFields when no relationships exist', async () => {
      const nativeSchemaFields = [{ name: 'id', type: 'STRING' }];
      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({
          id: 'dm-1',
          schema: makeSchema(nativeSchemaFields),
        })
      );
      relationshipService.findByStorageId.mockResolvedValue([]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      expect(result.nativeFields).toEqual(nativeSchemaFields);
      expect(result.blendedFields).toEqual([]);
    });

    it('computes a schema with no formula when the storage has no formula dialect', async () => {
      const resolve = jest.fn().mockRejectedValue(new Error('no dialect'));
      const noDialect = new BlendableSchemaService(
        relationshipService,
        dataMartService,
        accessDecisionService,
        { resolve } as never
      );
      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({ id: 'dm-1', schema: makeSchema([{ name: 'id', type: 'STRING' }]) })
      );

      const result = await noDialect.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      expect(result.calculatedFieldIssues).toEqual([]);
      expect(resolve).not.toHaveBeenCalled();
    });

    // The persisted level is a cache the actualization does not maintain: a field saved as
    // row-level can aggregate by now through its own text. The picker decides from this level what
    // a report may sort by, and the validator re-derives it on save — the schema must hand out the
    // derived one, and must not write it back onto the entity on the way.
    it('hands out a calculated field with its effective level, not the persisted one', async () => {
      const schema = makeSchema([
        { name: 'revenue', type: 'INTEGER' },
        {
          name: 'total_revenue',
          type: 'INTEGER',
          calculated: { formula: 'SUM({{ref field="revenue"}})', level: 'column' },
        },
      ]);
      dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-1', schema }));
      relationshipService.findByStorageId.mockResolvedValue([]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      const handedOut = result.nativeFields[1] as { calculated?: { level?: string } };
      expect(handedOut.calculated?.level).toBe('metric');
      const stored = schema.fields[1] as { calculated?: { level?: string } };
      expect(stored.calculated?.level).toBe('column');
    });

    it('hands out rollup functions of a calculated metric and leaves a hidden field out', async () => {
      const schema = makeSchema([
        { name: 'a', type: 'INTEGER' },
        { name: 'b', type: 'INTEGER' },
        {
          name: 'total_a',
          type: 'INTEGER',
          calculated: { formula: 'SUM({{ref field="a"}})', level: 'metric' },
        },
        {
          name: 'ratio',
          type: 'FLOAT',
          calculated: {
            formula: 'SUM({{ref field="a"}}) / SUM({{ref field="b"}})',
            level: 'metric',
          },
        },
        {
          name: 'secret',
          type: 'INTEGER',
          isHiddenForReporting: true,
          calculated: { formula: 'SUM({{ref field="a"}})', level: 'metric' },
        },
      ]);
      dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-1', schema }));
      relationshipService.findByStorageId.mockResolvedValue([]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      const rollups = Object.fromEntries(
        result.nativeFields.map(f => [
          f.name,
          (f.calculated as EffectiveCalculatedConfig | undefined)?.rollupAggregations,
        ])
      );
      expect(rollups).toEqual({ a: undefined, b: undefined, total_a: ['SUM'], ratio: [] });
      expect(
        (schema.fields[2].calculated as EffectiveCalculatedConfig).rollupAggregations
      ).toBeUndefined();
    });

    // Athena truncates `INTEGER / INTEGER` per group, so the group values no longer add up.
    it('reads the storage type for a division', async () => {
      const rollupOn = async (type: DataStorageType) => {
        const schema = makeSchema([
          { name: 'a', type: 'INTEGER' },
          {
            name: 'scaled',
            type: 'FLOAT',
            calculated: { formula: 'SUM({{ref field="a"}}) / 100', level: 'metric' },
          },
        ]);
        const storage = { id: 'storage-1', type } as unknown as DataMart['storage'];
        dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ schema, storage }));
        relationshipService.findByStorageId.mockResolvedValue([]);

        const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);
        return (result.nativeFields[1].calculated as EffectiveCalculatedConfig).rollupAggregations;
      };

      expect(await rollupOn(DataStorageType.GOOGLE_BIGQUERY)).toEqual(['SUM']);
      expect(await rollupOn(DataStorageType.AWS_ATHENA)).toEqual([]);
    });

    it('should return empty arrays when schema is undefined and no relationships exist', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ schema: undefined }));
      relationshipService.findByStorageId.mockResolvedValue([]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      expect(result.nativeFields).toEqual([]);
      expect(result.blendedFields).toEqual([]);
    });

    it('should skip relationships with no join conditions and their downstream children', async () => {
      // Scenario: A→B (no joinConditions, "not configured") → C (fully configured).
      // The unconfigured edge produces no valid SQL, so B, its fields, and any
      // descendants reached only via B must be excluded from the blendable schema.
      dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-a' }));

      const unconfigured = makeRelationship({
        id: 'rel-unconfigured',
        targetAlias: 'b',
        joinConditions: [],
        sourceDataMart: makeDataMart({ id: 'dm-a' }),
        targetDataMart: makeDataMart({
          id: 'dm-b',
          schema: makeSchema([{ name: 'field_b', type: 'STRING' }]),
        }),
      });

      relationshipService.findByStorageId.mockResolvedValue([unconfigured]);

      const result = await service.computeBlendableSchema('dm-a', 'project-1', defaultAccessor);

      expect(result.availableSources).toEqual([]);
      expect(result.blendedFields).toEqual([]);
    });

    it('should skip relationships targeting a DRAFT data mart and their downstream children', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-a' }));

      const relAtoB = makeRelationship({
        id: 'rel-ab',
        targetAlias: 'b',
        sourceDataMart: makeDataMart({ id: 'dm-a' }),
        targetDataMart: makeDataMart({
          id: 'dm-b',
          status: DataMartStatus.DRAFT,
          schema: makeSchema([{ name: 'b_field', type: 'STRING' }]),
        }),
      });
      const relBtoC = makeRelationship({
        id: 'rel-bc',
        targetAlias: 'c',
        sourceDataMart: makeDataMart({ id: 'dm-b' }),
        targetDataMart: makeDataMart({
          id: 'dm-c',
          schema: makeSchema([{ name: 'c_field', type: 'INTEGER' }]),
        }),
      });

      relationshipService.findByStorageId.mockResolvedValue([relAtoB, relBtoC]);

      const result = await service.computeBlendableSchema('dm-a', 'project-1', defaultAccessor);

      expect(result.availableSources).toEqual([]);
      expect(result.blendedFields).toEqual([]);
    });

    it('includes configured draft targets for relationship editing', async () => {
      const draftDataMart = makeDataMart({
        id: 'dm-b',
        status: DataMartStatus.DRAFT,
        schema: makeSchema([{ name: 'b_field', type: 'STRING' }]),
      });
      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({
          id: 'dm-a',
          blendedFieldsConfig: {
            sources: [
              {
                path: 'b',
                alias: 'Draft output',
                description: 'Draft join description',
              },
            ],
          },
        })
      );
      relationshipService.findByStorageId.mockResolvedValue([
        makeRelationship({
          id: 'rel-ab',
          targetAlias: 'b',
          sourceDataMart: makeDataMart({ id: 'dm-a' }),
          targetDataMart: draftDataMart,
        }),
        makeRelationship({
          id: 'rel-bc',
          targetAlias: 'c',
          sourceDataMart: draftDataMart,
          targetDataMart: makeDataMart({
            id: 'dm-c',
            schema: makeSchema([{ name: 'c_field', type: 'INTEGER' }]),
          }),
        }),
      ]);

      const result = await service.computeBlendableSchema('dm-a', 'project-1', defaultAccessor, {
        includeDraftTargets: true,
      });

      expect(result.availableSources).toEqual([
        expect.objectContaining({
          aliasPath: 'b',
          defaultAlias: 'Draft output',
          joinDescription: 'Draft join description',
          fieldCount: 1,
          depth: 1,
        }),
        expect.objectContaining({
          aliasPath: 'b.c',
          fieldCount: 1,
          depth: 2,
        }),
      ]);
      expect(result.blendedFields).toEqual([
        expect.objectContaining({ aliasPath: 'b', originalFieldName: 'b_field' }),
        expect.objectContaining({ aliasPath: 'b.c', originalFieldName: 'c_field' }),
      ]);
    });

    it('includes disconnected target fields only for relationship editing', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-a' }));
      relationshipService.findByStorageId.mockResolvedValue([
        makeRelationship({
          sourceDataMart: makeDataMart({ id: 'dm-a' }),
          targetDataMart: makeDataMart({
            id: 'dm-b',
            schema: makeSchema([
              {
                name: 'connected_field',
                type: 'STRING',
                status: DataMartSchemaFieldStatus.CONNECTED,
              },
              {
                name: 'disconnected_field',
                type: 'INTEGER',
                status: DataMartSchemaFieldStatus.DISCONNECTED,
              },
            ]),
          }),
        }),
      ]);

      const reportSchema = await service.computeBlendableSchema(
        'dm-a',
        'project-1',
        defaultAccessor
      );
      const editingSchema = await service.computeBlendableSchema(
        'dm-a',
        'project-1',
        defaultAccessor,
        { includeDraftTargets: true }
      );

      expect(reportSchema.blendedFields.map(field => field.originalFieldName)).toEqual([
        'connected_field',
      ]);
      expect(reportSchema.availableSources[0].fieldCount).toBe(1);
      expect(editingSchema.blendedFields.map(field => field.originalFieldName)).toEqual([
        'connected_field',
        'disconnected_field',
      ]);
      expect(editingSchema.availableSources[0].fieldCount).toBe(2);
    });

    it('keeps disconnected joined references broken for relationship editing', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({
          id: 'dm-a',
          schema: {
            type: 'bigquery-data-mart-schema',
            fields: [
              {
                name: 'roi',
                type: 'FLOAT',
                calculated: {
                  formula: 'SUM({{ref path="b" field="gone"}})',
                  level: 'metric',
                },
              },
            ],
          } as unknown as DataMart['schema'],
        })
      );
      relationshipService.findByStorageId.mockResolvedValue([
        makeRelationship({
          targetAlias: 'b',
          sourceDataMart: makeDataMart({ id: 'dm-a' }),
          targetDataMart: makeDataMart({
            id: 'dm-b',
            schema: makeSchema([
              {
                name: 'gone',
                type: 'FLOAT',
                status: DataMartSchemaFieldStatus.DISCONNECTED,
              },
            ]),
          }),
        }),
      ]);

      const result = await service.computeBlendableSchema('dm-a', 'project-1', defaultAccessor, {
        includeDraftTargets: true,
      });

      expect(result.calculatedFieldIssues).toEqual([{ field: 'roi', missing: ['b.gone'] }]);
    });

    it('keeps calculated-field issues report-safe when draft targets are included', async () => {
      const draftDataMart = makeDataMart({
        id: 'dm-b',
        status: DataMartStatus.DRAFT,
        schema: makeSchema([{ name: 'b_field', type: 'STRING' }]),
      });
      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({
          id: 'dm-a',
          schema: {
            type: 'bigquery-data-mart-schema',
            fields: [
              {
                name: 'mixed_total',
                type: 'FLOAT',
                calculated: {
                  formula:
                    'SUM({{ref path="b" field="b_field"}}) + SUM({{ref path="b.c" field="c_field"}}) + SUM({{ref path="d" field="d_field"}})',
                  level: 'metric',
                },
              },
            ],
          } as unknown as DataMart['schema'],
        })
      );
      relationshipService.findByStorageId.mockResolvedValue([
        makeRelationship({
          id: 'rel-ab',
          targetAlias: 'b',
          sourceDataMart: makeDataMart({ id: 'dm-a' }),
          targetDataMart: draftDataMart,
        }),
        makeRelationship({
          id: 'rel-bc',
          targetAlias: 'c',
          sourceDataMart: draftDataMart,
          targetDataMart: makeDataMart({
            id: 'dm-c',
            schema: makeSchema([{ name: 'c_field', type: 'INTEGER' }]),
          }),
        }),
        makeRelationship({
          id: 'rel-ad',
          targetAlias: 'd',
          sourceDataMart: makeDataMart({ id: 'dm-a' }),
          targetDataMart: makeDataMart({
            id: 'dm-d',
            schema: makeSchema([{ name: 'd_field', type: 'FLOAT' }]),
          }),
        }),
      ]);

      const result = await service.computeBlendableSchema('dm-a', 'project-1', defaultAccessor, {
        includeDraftTargets: true,
      });

      expect(
        result.blendedFields.map(({ aliasPath, originalFieldName }) => ({
          aliasPath,
          originalFieldName,
        }))
      ).toEqual([
        { aliasPath: 'b', originalFieldName: 'b_field' },
        { aliasPath: 'b.c', originalFieldName: 'c_field' },
        { aliasPath: 'd', originalFieldName: 'd_field' },
      ]);
      expect(result.calculatedFieldIssues).toEqual([
        { field: 'mixed_total', missing: ['b.b_field', 'b.c.c_field'] },
      ]);
    });

    it('still exposes a draft root data mart, only filters draft relationship targets', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({
          id: 'dm-root',
          status: DataMartStatus.DRAFT,
          schema: makeSchema([{ name: 'native_field', type: 'STRING' }]),
        })
      );

      const relationship = makeRelationship({
        id: 'rel-1',
        targetAlias: 'target',
        sourceDataMart: makeDataMart({ id: 'dm-root' }),
        targetDataMart: makeDataMart({
          id: 'dm-target',
          schema: makeSchema([{ name: 'target_field', type: 'STRING' }]),
        }),
      });
      relationshipService.findByStorageId.mockResolvedValue([relationship]);

      const result = await service.computeBlendableSchema('dm-root', 'project-1', defaultAccessor);

      expect(result.nativeFields).toHaveLength(1);
      expect(result.blendedFields).toHaveLength(1);
      expect(result.blendedFields[0].originalFieldName).toBe('target_field');
    });

    it('should dynamically compute blended fields from target schema (AUTO_BLEND_ALL default)', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({ id: 'dm-1', blendedFieldsConfig: undefined })
      );

      const relationship = makeRelationship({
        id: 'rel-1',
        targetAlias: 'customers',
        targetDataMart: makeDataMart({
          id: 'dm-2',
          title: 'Customers DM',
          schema: makeSchema([
            { name: 'customer_name', type: 'STRING' },
            { name: 'customer_age', type: 'INTEGER' },
          ]),
        }),
      });

      relationshipService.findByStorageId.mockResolvedValue([relationship]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      expect(result.blendedFields).toHaveLength(2);

      const nameField = result.blendedFields[0];
      expect(nameField.name).toBe('customers__customer_name');
      expect(nameField.aliasPath).toBe('customers');
      expect(nameField.outputPrefix).toBe('Customers DM');
      expect(nameField.sourceRelationshipId).toBe('rel-1');
      expect(nameField.sourceDataMartId).toBe('dm-2');
      expect(nameField.sourceDataMartTitle).toBe('Customers DM');
      expect(nameField.targetAlias).toBe('customers');
      expect(nameField.originalFieldName).toBe('customer_name');
      expect(nameField.type).toBe('STRING');
      expect(nameField.isHidden).toBe(false);
      expect(nameField.aggregateFunction).toBe('STRING_AGG');
      expect(nameField.transitiveDepth).toBe(1);

      const ageField = result.blendedFields[1];
      expect(ageField.name).toBe('customers__customer_age');
      expect(ageField.type).toBe('INTEGER');
      // Numeric default: SUM, not STRING_AGG
      expect(ageField.aggregateFunction).toBe('SUM');
    });

    it('should hash nested struct field names so they do not collide with flat fields', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({ id: 'dm-1', blendedFieldsConfig: undefined })
      );

      const relationship = makeRelationship({
        id: 'rel-1',
        targetAlias: 'customers',
        targetDataMart: makeDataMart({
          id: 'dm-2',
          title: 'Customers DM',
          schema: {
            type: 'bigquery-data-mart-schema',
            fields: [
              { name: 'campaign_id', type: 'STRING' },
              {
                name: 'campaign',
                type: 'RECORD',
                fields: [{ name: 'id', type: 'STRING' }],
              },
            ],
          } as unknown as DataMart['schema'],
        }),
      });

      relationshipService.findByStorageId.mockResolvedValue([relationship]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      const flat = result.blendedFields.find(f => f.originalFieldName === 'campaign_id');
      const nested = result.blendedFields.find(f => f.originalFieldName === 'campaign.id');

      expect(flat).toBeDefined();
      expect(nested).toBeDefined();
      expect(flat!.name).toBe('customers__campaign_id');
      expect(nested!.name).toBe(buildBlendedFieldUnifiedName('customers', 'campaign.id'));
      expect(nested!.name).toBe('customers__campaign_id__b996a659');
      expect(nested!.name).not.toBe(flat!.name);
      expect(nested!.originalFieldName).toBe('campaign.id');
      expect(nested!.aliasPath).toBe('customers');
    });

    it('exposes a repeated record beneath a nullable record as its dotted parent only', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({ id: 'dm-1', blendedFieldsConfig: undefined })
      );

      relationshipService.findByStorageId.mockResolvedValue([
        makeRelationship({
          targetDataMart: makeDataMart({
            id: 'dm-2',
            schema: {
              type: 'bigquery-data-mart-schema',
              fields: [
                {
                  name: 'order',
                  type: 'RECORD',
                  mode: 'NULLABLE',
                  fields: [
                    {
                      name: 'items',
                      type: 'RECORD',
                      mode: 'REPEATED',
                      fields: [{ name: 'sku', type: 'STRING', mode: 'NULLABLE' }],
                    },
                  ],
                },
              ],
            } as unknown as DataMart['schema'],
          }),
        }),
      ]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      expect(result.blendedFields).toEqual([
        expect.objectContaining({
          originalFieldName: 'order.items',
          sourceFieldType: 'ARRAY<RECORD>',
        }),
      ]);
    });

    it('ignores stored aggregation overrides for array fields', async () => {
      const config: BlendedFieldsConfig = {
        sources: [
          {
            path: 'customers',
            alias: 'Customers',
            fields: {
              tags: {
                alias: 'Customer tags',
                isHidden: true,
                aggregateFunction: 'COUNT_DISTINCT',
                postJoinAggregations: ['SUM'],
              },
            },
          },
        ],
      };
      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({ id: 'dm-1', blendedFieldsConfig: config })
      );
      relationshipService.findByStorageId.mockResolvedValue([
        makeRelationship({
          targetDataMart: makeDataMart({
            id: 'dm-2',
            schema: makeSchema([{ name: 'tags', type: 'ARRAY<STRING>' }]),
          }),
        }),
      ]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      expect(result.blendedFields).toEqual([
        expect.objectContaining({
          originalFieldName: 'tags',
          sourceFieldType: 'ARRAY<STRING>',
          type: 'STRING',
          aggregateFunction: 'STRING_AGG',
          postJoinAggregations: [],
          alias: 'Customer tags',
          isHidden: true,
        }),
      ]);
    });

    it.each([
      'INTEGER',
      'INT',
      'INT64',
      'SMALLINT',
      'BIGINT',
      'TINYINT',
      'FLOAT',
      'FLOAT64',
      'DOUBLE',
      'DOUBLE PRECISION',
      'REAL',
      'NUMERIC',
      'BIGNUMERIC',
      'DECIMAL',
      'NUMBER',
    ])('should default aggregateFunction to SUM for numeric type %s', async numericType => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({ id: 'dm-1', blendedFieldsConfig: undefined })
      );

      const relationship = makeRelationship({
        id: 'rel-1',
        targetAlias: 't',
        targetDataMart: makeDataMart({
          id: 'dm-2',
          title: 'Target',
          schema: makeSchema([{ name: 'val', type: numericType }]),
        }),
      });

      relationshipService.findByStorageId.mockResolvedValue([relationship]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);
      const field = result.blendedFields.find(f => f.originalFieldName === 'val')!;
      expect(field.aggregateFunction).toBe('SUM');
    });

    it.each([
      'DATE',
      'TIME',
      'DATETIME',
      'TIMESTAMP',
      'TIMESTAMP_LTZ',
      'TIMESTAMP_NTZ',
      'TIMESTAMP_TZ',
      'TIMESTAMPTZ',
    ])('should default aggregateFunction to MAX for date/time type %s', async dateTimeType => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({ id: 'dm-1', blendedFieldsConfig: undefined })
      );

      const relationship = makeRelationship({
        id: 'rel-1',
        targetAlias: 't',
        targetDataMart: makeDataMart({
          id: 'dm-2',
          title: 'Target',
          schema: makeSchema([{ name: 'val', type: dateTimeType }]),
        }),
      });

      relationshipService.findByStorageId.mockResolvedValue([relationship]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);
      const field = result.blendedFields.find(f => f.originalFieldName === 'val')!;
      expect(field.aggregateFunction).toBe('MAX');
    });

    it.each(['STRING', 'BOOLEAN', 'JSON', 'VARCHAR'])(
      'should default aggregateFunction to STRING_AGG for non-numeric, non-date/time type %s',
      async nonNumericType => {
        dataMartService.getByIdAndProjectId.mockResolvedValue(
          makeDataMart({ id: 'dm-1', blendedFieldsConfig: undefined })
        );

        const relationship = makeRelationship({
          id: 'rel-1',
          targetAlias: 't',
          targetDataMart: makeDataMart({
            id: 'dm-2',
            title: 'Target',
            schema: makeSchema([{ name: 'val', type: nonNumericType }]),
          }),
        });

        relationshipService.findByStorageId.mockResolvedValue([relationship]);

        const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);
        const field = result.blendedFields.find(f => f.originalFieldName === 'val')!;
        expect(field.aggregateFunction).toBe('STRING_AGG');
      }
    );

    it('should apply overrides from blendedFieldsConfig sources', async () => {
      const config: BlendedFieldsConfig = {
        sources: [
          {
            path: 'orders',
            alias: 'ord',
            fields: {
              revenue: { aggregateFunction: 'SUM' },
              internal_id: { isHidden: true },
            },
          },
        ],
      };

      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({ id: 'dm-1', blendedFieldsConfig: config })
      );

      const relationship = makeRelationship({
        id: 'rel-1',
        targetAlias: 'orders',
        targetDataMart: makeDataMart({
          id: 'dm-2',
          title: 'Orders',
          schema: makeSchema([
            { name: 'revenue', type: 'FLOAT' },
            { name: 'internal_id', type: 'STRING' },
            { name: 'status', type: 'STRING' },
          ]),
        }),
      });

      relationshipService.findByStorageId.mockResolvedValue([relationship]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      expect(result.blendedFields).toHaveLength(3);

      const revenueField = result.blendedFields.find(f => f.originalFieldName === 'revenue')!;
      expect(revenueField.name).toBe('orders__revenue');
      expect(revenueField.outputPrefix).toBe('ord');
      expect(revenueField.aggregateFunction).toBe('SUM');
      expect(revenueField.isHidden).toBe(false);

      const hiddenField = result.blendedFields.find(f => f.originalFieldName === 'internal_id')!;
      expect(hiddenField.isHidden).toBe(true);

      const statusField = result.blendedFields.find(f => f.originalFieldName === 'status')!;
      expect(statusField.aggregateFunction).toBe('STRING_AGG');
      expect(statusField.isHidden).toBe(false);
    });

    it('should apply alias overrides from blendedFieldsConfig sources', async () => {
      const config: BlendedFieldsConfig = {
        sources: [
          {
            path: 'orders',
            alias: 'ord',
            fields: {
              revenue: { alias: 'Total Revenue' },
              status: { alias: 'Order Status', aggregateFunction: 'MAX' },
            },
          },
        ],
      };

      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({ id: 'dm-1', blendedFieldsConfig: config })
      );

      const relationship = makeRelationship({
        id: 'rel-1',
        targetAlias: 'orders',
        targetDataMart: makeDataMart({
          id: 'dm-2',
          title: 'Orders',
          schema: makeSchema([
            { name: 'revenue', type: 'FLOAT' },
            { name: 'status', type: 'STRING' },
            { name: 'no_override', type: 'STRING' },
          ]),
        }),
      });

      relationshipService.findByStorageId.mockResolvedValue([relationship]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      const revenueField = result.blendedFields.find(f => f.originalFieldName === 'revenue')!;
      expect(revenueField.alias).toBe('Total Revenue');

      const statusField = result.blendedFields.find(f => f.originalFieldName === 'status')!;
      expect(statusField.alias).toBe('Order Status');
      expect(statusField.aggregateFunction).toBe('MAX');

      const noOverrideField = result.blendedFields.find(
        f => f.originalFieldName === 'no_override'
      )!;
      expect(noOverrideField.alias).toBe('');
    });

    it('resolves postJoinAggregations across all three override states', async () => {
      const config: BlendedFieldsConfig = {
        sources: [
          {
            path: 'orders',
            alias: 'ord',
            fields: {
              // explicit subset override
              revenue: { aggregateFunction: 'SUM', postJoinAggregations: ['MIN', 'MAX'] },
              // explicit empty array = analyst cleared all (none allowed), distinct from unset
              notes: { postJoinAggregations: [] },
            },
          },
        ],
      };

      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({ id: 'dm-1', blendedFieldsConfig: config })
      );

      const relationship = makeRelationship({
        id: 'rel-1',
        targetAlias: 'orders',
        targetDataMart: makeDataMart({
          id: 'dm-2',
          title: 'Orders',
          schema: makeSchema([
            { name: 'revenue', type: 'FLOAT' },
            { name: 'status', type: 'STRING' },
            { name: 'notes', type: 'STRING' },
          ]),
        }),
      });

      relationshipService.findByStorageId.mockResolvedValue([relationship]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      // explicit subset → kept verbatim
      const revenueField = result.blendedFields.find(f => f.originalFieldName === 'revenue')!;
      expect(revenueField.postJoinAggregations).toEqual(['MIN', 'MAX']);

      // no override → type-derived governance default (STRING)
      const statusField = result.blendedFields.find(f => f.originalFieldName === 'status')!;
      expect(statusField.postJoinAggregations).toEqual([
        'COUNT',
        'COUNT_DISTINCT',
        'STRING_AGG',
        'ANY_VALUE',
      ]);

      // explicit empty array → none allowed (NOT the default)
      const notesField = result.blendedFields.find(f => f.originalFieldName === 'notes')!;
      expect(notesField.postJoinAggregations).toEqual([]);
    });

    it('types a COUNT_DISTINCT-dedup blended field as integer and offers arithmetic aggregations by default (#6733)', async () => {
      // Kolya's funnel: a STRING hitId deduplicated with COUNT_DISTINCT yields a per-join-key
      // INTEGER count. Its post-join available aggregations must therefore follow the INTEGER
      // (dedup-output) type, not the raw STRING — so SUM/AVG/MIN/MAX are offered (SUM the default)
      // and the report can correctly sum the per-session counts.
      const config: BlendedFieldsConfig = {
        sources: [
          {
            path: 'events',
            alias: 'ev',
            fields: { hitId: { aggregateFunction: 'COUNT_DISTINCT' } },
          },
        ],
      };

      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({ id: 'dm-1', blendedFieldsConfig: config })
      );

      const relationship = makeRelationship({
        id: 'rel-1',
        targetAlias: 'events',
        targetDataMart: makeDataMart({
          id: 'dm-2',
          title: 'Events',
          schema: makeSchema([{ name: 'hitId', type: 'STRING' }]),
        }),
      });

      relationshipService.findByStorageId.mockResolvedValue([relationship]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);
      const hitField = result.blendedFields.find(f => f.originalFieldName === 'hitId')!;

      // effective (dedup-output) type is the storage integer type, not the raw STRING
      expect(hitField.type).toBe('INTEGER');
      // the RAW source type is carried alongside so the web can recompute effective types
      // for type-preserving dedups (#6733 C1)
      expect(hitField.sourceFieldType).toBe('STRING');
      // integer governance defaults → arithmetic funcs available, SUM first (default-active)
      expect(hitField.postJoinAggregations).toEqual(['SUM', 'AVG', 'MIN', 'MAX']);
    });

    it('types a NUMERIC field deduped with AVG as the storage float type, carrying the raw numeric sourceFieldType (#6733)', async () => {
      // AVG widens its effective type to the storage's float type even when the raw column is
      // already numeric (e.g. FLOAT deduped AVG must still resolve through getFloatType, not
      // pass the raw type through unchanged like SUM/MIN/MAX/ANY_VALUE do).
      const config: BlendedFieldsConfig = {
        sources: [
          {
            path: 'orders',
            alias: 'ord',
            fields: { amount: { aggregateFunction: 'AVG' } },
          },
        ],
      };

      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({ id: 'dm-1', blendedFieldsConfig: config })
      );

      const relationship = makeRelationship({
        id: 'rel-1',
        targetAlias: 'orders',
        targetDataMart: makeDataMart({
          id: 'dm-2',
          title: 'Orders',
          schema: makeSchema([{ name: 'amount', type: 'FLOAT' }]),
        }),
      });

      relationshipService.findByStorageId.mockResolvedValue([relationship]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);
      const amountField = result.blendedFields.find(f => f.originalFieldName === 'amount')!;

      // effective (dedup-output) type is the storage FLOAT type
      expect(amountField.type).toBe('FLOAT');
      // the RAW source type is carried alongside, unchanged
      expect(amountField.sourceFieldType).toBe('FLOAT');
    });

    it('types a NUMERIC field deduped with STRING_AGG as the storage string type, carrying the raw numeric sourceFieldType (#6733)', async () => {
      // STRING_AGG on a NUMERIC field (an analyst override) recategorizes the effective type to
      // the storage's string type — a case getStringType must resolve, and one where the RAW
      // sourceFieldType (NUMERIC) diverges sharply from the effective type (STRING).
      const config: BlendedFieldsConfig = {
        sources: [
          {
            path: 'orders',
            alias: 'ord',
            fields: { code: { aggregateFunction: 'STRING_AGG' } },
          },
        ],
      };

      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({ id: 'dm-1', blendedFieldsConfig: config })
      );

      const relationship = makeRelationship({
        id: 'rel-1',
        targetAlias: 'orders',
        targetDataMart: makeDataMart({
          id: 'dm-2',
          title: 'Orders',
          schema: makeSchema([{ name: 'code', type: 'NUMERIC' }]),
        }),
      });

      relationshipService.findByStorageId.mockResolvedValue([relationship]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);
      const codeField = result.blendedFields.find(f => f.originalFieldName === 'code')!;

      // effective (dedup-output) type is the storage STRING type
      expect(codeField.type).toBe('STRING');
      // the RAW source type is carried alongside, unchanged
      expect(codeField.sourceFieldType).toBe('NUMERIC');
    });

    it('throws a clear error when a relationship targets a soft-deleted data mart', async () => {
      // Scenario: A→B exists, but B has been soft-deleted. TypeORM eager join leaves
      // rel.targetDataMart undefined. We should fail loud with a message that names
      // the broken relationship so the user can act on it.
      dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-a' }));

      const orphanRel = {
        id: 'rel-broken',
        targetAlias: 'b',
        sourceDataMart: makeDataMart({ id: 'dm-a' }),
        targetDataMart: undefined,
        joinConditions: [{ sourceFieldName: 'a_id', targetFieldName: 'b_id' }],
      } as unknown as DataMartRelationship;
      relationshipService.findByStorageId.mockResolvedValue([orphanRel]);

      await expect(
        service.computeBlendableSchema('dm-a', 'project-1', defaultAccessor)
      ).rejects.toThrow(/relationship.+rel-broken.+deleted/i);
    });

    it('should resolve transitive relationships (A→B→C) with depth=2', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-a' }));

      const relAtoB = makeRelationship({
        id: 'rel-ab',
        targetAlias: 'b_alias',
        sourceDataMart: makeDataMart({ id: 'dm-a' }),
        targetDataMart: makeDataMart({
          id: 'dm-b',
          title: 'DM B',
          schema: makeSchema([{ name: 'b_field', type: 'STRING' }]),
        }),
      });

      const relBtoC = makeRelationship({
        id: 'rel-bc',
        targetAlias: 'c_alias',
        sourceDataMart: makeDataMart({ id: 'dm-b' }),
        targetDataMart: makeDataMart({
          id: 'dm-c',
          title: 'DM C',
          schema: makeSchema([{ name: 'order_id', type: 'INTEGER' }]),
        }),
      });

      relationshipService.findByStorageId.mockResolvedValue([relAtoB, relBtoC]);

      const result = await service.computeBlendableSchema('dm-a', 'project-1', defaultAccessor);

      expect(result.blendedFields).toHaveLength(2);

      const bField = result.blendedFields[0];
      expect(bField.name).toBe('b_alias__b_field');
      expect(bField.aliasPath).toBe('b_alias');
      expect(bField.transitiveDepth).toBe(1);

      const cField = result.blendedFields[1];
      expect(cField.name).toBe('b_alias_c_alias__order_id');
      expect(cField.aliasPath).toBe('b_alias.c_alias');
      expect(cField.outputPrefix).toBe('DM C');
      expect(cField.transitiveDepth).toBe(2);
    });

    it('stops branch traversal when a target DM is already on the current path', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-a' }));

      const relAtoB = makeRelationship({
        id: 'rel-ab',
        targetAlias: 'b_alias',
        sourceDataMart: makeDataMart({ id: 'dm-a' }),
        targetDataMart: makeDataMart({ id: 'dm-b', title: 'DM B' }),
      });

      const relBtoA = makeRelationship({
        id: 'rel-ba',
        targetAlias: 'a_alias',
        sourceDataMart: makeDataMart({ id: 'dm-b' }),
        targetDataMart: makeDataMart({ id: 'dm-a', title: 'DM A' }),
      });

      relationshipService.findByStorageId.mockResolvedValue([relAtoB, relBtoA]);

      const result = await service.computeBlendableSchema('dm-a', 'project-1', defaultAccessor);

      const aliasPathsFound = result.availableSources.map(s => s.aliasPath);
      expect(aliasPathsFound).toContain('b_alias');
      expect(aliasPathsFound.some(p => p.startsWith('b_alias.a_alias'))).toBe(false);
      expect(result.blendedFields).toEqual([]);
    });

    it('direct 2-node cycle: only target B fields appear, no back-path fields', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({
          id: 'dm-a',
          schema: makeSchema([{ name: 'native_a', type: 'STRING' }]),
        })
      );

      const relAtoB = makeRelationship({
        id: 'rel-ab',
        targetAlias: 'b',
        sourceDataMart: makeDataMart({ id: 'dm-a' }),
        targetDataMart: makeDataMart({
          id: 'dm-b',
          title: 'DM B',
          schema: makeSchema([{ name: 'b_field', type: 'STRING' }]),
        }),
      });

      const relBtoA = makeRelationship({
        id: 'rel-ba',
        targetAlias: 'a_back',
        sourceDataMart: makeDataMart({ id: 'dm-b' }),
        targetDataMart: makeDataMart({
          id: 'dm-a',
          schema: makeSchema([{ name: 'native_a', type: 'STRING' }]),
        }),
      });

      relationshipService.findByStorageId.mockResolvedValue([relAtoB, relBtoA]);

      const result = await service.computeBlendableSchema('dm-a', 'project-1', defaultAccessor);

      expect(result.availableSources).toHaveLength(1);
      expect(result.availableSources[0].aliasPath).toBe('b');
      expect(result.availableSources.some(s => s.aliasPath.startsWith('b.a_back'))).toBe(false);
      expect(result.blendedFields).toHaveLength(1);
      expect(result.blendedFields[0].name).toBe('b__b_field');
    });

    // Every data mart joins every other one: n marts give sum((n-1)!/(n-1-k)!) paths from the root.
    const completeGraph = (size: number) => {
      const ids = Array.from({ length: size }, (_, i) => `dm-${i}`);
      return ids.flatMap(source =>
        ids
          .filter(target => target !== source)
          .map(target =>
            makeRelationship({
              id: `${source}-${target}`,
              targetAlias: target.replace('-', '_'),
              sourceDataMart: makeDataMart({ id: source }),
              targetDataMart: makeDataMart({
                id: target,
                schema: makeSchema([{ name: 'id', type: 'STRING' }]),
              }),
            })
          )
      );
    };

    it('keeps a dense graph below the join path limit (7 data marts, 1,956 paths)', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-0' }));
      relationshipService.findByStorageId.mockResolvedValue(completeGraph(7));

      const result = await service.computeBlendableSchema('dm-0', 'project-1', defaultAccessor);

      expect(result.availableSources).toHaveLength(1956);
    });

    it('rejects a graph above the join path limit (8 data marts, 13,699 paths)', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-0' }));
      relationshipService.findByStorageId.mockResolvedValue(completeGraph(8));

      await expect(
        service.computeBlendableSchema('dm-0', 'project-1', defaultAccessor)
      ).rejects.toMatchObject({ code: 'TOO_MANY_JOIN_PATHS' });
    });

    describe('join path mode', () => {
      const chain = (...ids: string[]) =>
        ids.slice(1).map((target, i) =>
          makeRelationship({
            id: `rel-${ids[i]}-${target}`,
            targetAlias: target.replace('dm-', ''),
            sourceDataMart: makeDataMart({ id: ids[i] }),
            targetDataMart: makeDataMart({
              id: target,
              schema: makeSchema([{ name: 'id', type: 'STRING' }]),
            }),
          })
        );

      const fixtures: Record<string, () => DataMartRelationship[]> = {
        'draft target': () => {
          const [ab, bc] = chain('dm-a', 'dm-b', 'dm-c');
          ab.targetDataMart.status = DataMartStatus.DRAFT;
          return [ab, bc];
        },
        'unconfigured join': () => {
          const [ab, bc] = chain('dm-a', 'dm-b', 'dm-c');
          ab.joinConditions = [];
          return [ab, bc];
        },
        cycle: () => chain('dm-a', 'dm-b', 'dm-c', 'dm-a'),
      };

      it.each(
        Object.keys(fixtures).flatMap(name => [
          [name, false],
          [name, true],
        ])
      )(
        'countJoinPaths agrees with the full walk (%s, includeDraftTargets %s)',
        async (name, includeDraftTargets) => {
          const relationships = fixtures[name as string]();
          dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-a' }));
          relationshipService.findByStorageId.mockResolvedValue(relationships);

          const result = await service.computeBlendableSchema(
            'dm-a',
            'project-1',
            defaultAccessor,
            { includeDraftTargets: includeDraftTargets as boolean }
          );
          const graph = buildJoinGraph(
            relationships,
            { sources: [] },
            DataStorageType.GOOGLE_BIGQUERY,
            includeDraftTargets as boolean
          );

          expect(countJoinPaths(graph, rootHopState('dm-a', []), MAX_JOIN_PATHS)).toBe(
            result.availableSources.length
          );
        }
      );

      it('throws TOO_MANY_JOIN_PATHS early on a huge graph', async () => {
        const { dataMarts, relationships } = makeCompleteGraph(12, 3);
        dataMartService.getByIdAndProjectId.mockResolvedValue(dataMarts[0]);
        relationshipService.findByStorageId.mockResolvedValue(relationships);
        const walk = jest.spyOn(service as never, 'collectBlendedFields');

        const started = Date.now();
        await expect(
          service.computeBlendableSchema('dm-0', 'project-1', defaultAccessor)
        ).rejects.toMatchObject({ code: 'TOO_MANY_JOIN_PATHS' });
        expect(Date.now() - started).toBeLessThan(2000);
        expect(walk).not.toHaveBeenCalled();
      });

      it('uses the injected limit', async () => {
        dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-a' }));
        relationshipService.findByStorageId.mockResolvedValue(
          chain('dm-a', 'dm-b', 'dm-c', 'dm-d')
        );

        await expect(
          (await serviceWithLimit(2)).computeBlendableSchema('dm-a', 'project-1', defaultAccessor)
        ).rejects.toMatchObject({ code: 'TOO_MANY_JOIN_PATHS' });
        const result = await (
          await serviceWithLimit(3)
        ).computeBlendableSchema('dm-a', 'project-1', defaultAccessor);
        expect(result.availableSources).toHaveLength(3);
      });

      describe('scoped schema', () => {
        interface ScopedFixture {
          main: DataMart;
          relationships: DataMartRelationship[];
          options?: {
            includeDraftTargets?: boolean;
            unsavedMainSchemaFields?: DataMartSchema['fields'];
            showHiddenFields?: string[];
          };
          inaccessible?: string[];
          /** Joined names that the main Data Mart's formulas read: lazy mode adds them to the scope. */
          formulaNames?: string[];
        }

        const mart = (id: string, fields: object[] = [], overrides: Partial<DataMart> = {}) =>
          makeDataMart({
            id,
            title: id,
            schema: makeSchema([{ name: 'id', type: 'STRING' }, ...fields] as never),
            ...overrides,
          });
        const join = (source: DataMart, targetAlias: string, target: DataMart) =>
          makeRelationship({
            id: `rel-${source.id}-${targetAlias}`,
            targetAlias,
            joinConditions: [{ sourceFieldName: 'id', targetFieldName: 'id' }],
            sourceDataMart: source,
            targetDataMart: target,
          });
        const metric = (name: string, formula: string) => ({
          name,
          type: 'FLOAT',
          calculated: { formula, level: 'metric' },
        });
        const joinChain = (...marts: Array<[string, DataMart]>) =>
          marts.slice(1).map(([alias, target], i) => join(marts[i][1], alias, target));

        const draftFixture = (includeDraftTargets: boolean): ScopedFixture => {
          const main = mart('dm-main', [
            metric(
              'roi',
              'SUM({{ref path="orders.items" field="qty"}}) / SUM({{ref path="users" field="age"}})'
            ),
          ]);
          const orders = mart('dm-orders', [], { status: DataMartStatus.DRAFT });
          return {
            main,
            relationships: [
              ...joinChain(
                ['', main],
                ['orders', orders],
                ['items', mart('dm-items', [{ name: 'qty', type: 'INTEGER' }])]
              ),
              join(main, 'users', mart('dm-users', [{ name: 'age', type: 'INTEGER' }])),
            ],
            options: { includeDraftTargets },
            formulaNames: ['orders_items__qty', 'users__age'],
          };
        };

        const scopedFixtures: Record<string, () => ScopedFixture> = {
          'alias collision': () => {
            const main = mart('dm-main');
            const left = mart('dm-left');
            const right = mart('dm-right');
            const onlyX = { schema: makeSchema([{ name: 'x', type: 'STRING' }]) };
            return {
              main,
              relationships: [
                join(main, 'a_', left),
                join(left, 'b', mart('dm-left-b', [], onlyX)),
                join(main, 'a', right),
                join(right, '_b', mart('dm-right-b', [], onlyX)),
              ],
            };
          },
          'alias collision inside an alias': () => {
            const main = mart('dm-main');
            return {
              main,
              relationships: [
                join(main, 'a__b', mart('dm-left', [{ name: 'x', type: 'STRING' }])),
                join(main, 'a', mart('dm-right', [{ name: 'b__x', type: 'STRING' }])),
              ],
            };
          },
          'nested field': () => {
            const main = mart('dm-main');
            return {
              main,
              relationships: joinChain(
                ['', main],
                ['orders', mart('dm-orders')],
                [
                  'items',
                  mart('dm-items', [
                    { name: 'meta', type: 'RECORD', fields: [{ name: 'channel', type: 'STRING' }] },
                  ]),
                ]
              ),
            };
          },
          'excluded source': () => {
            const main = mart('dm-main', [], {
              blendedFieldsConfig: {
                sources: [{ path: 'orders', alias: 'Orders', isExcluded: true }],
              },
            });
            return {
              main,
              relationships: joinChain(
                ['', main],
                ['orders', mart('dm-orders', [{ name: 'amount', type: 'FLOAT' }])],
                ['items', mart('dm-items', [{ name: 'qty', type: 'INTEGER' }])]
              ),
            };
          },
          'field hidden in the target schema': () => {
            const main = mart('dm-main', [
              { name: 'own_secret', type: 'STRING', isHiddenForReporting: true },
            ]);
            return {
              main,
              relationships: joinChain(
                ['', main],
                [
                  'orders',
                  mart('dm-orders', [
                    { name: 'amount', type: 'FLOAT' },
                    { name: 'secret', type: 'STRING', isHiddenForReporting: true },
                  ]),
                ]
              ),
            };
          },
          'field hidden in Join Settings': () => {
            const main = mart('dm-main', [], {
              blendedFieldsConfig: {
                sources: [
                  { path: 'orders.items', alias: 'Items', fields: { qty: { isHidden: true } } },
                ],
              } as never,
            });
            return {
              main,
              relationships: joinChain(
                ['', main],
                ['orders', mart('dm-orders')],
                [
                  'items',
                  mart('dm-items', [
                    { name: 'qty', type: 'INTEGER' },
                    { name: 'sku', type: 'STRING' },
                  ]),
                ]
              ),
            };
          },
          'draft target, drafts included': () => draftFixture(true),
          'draft target, drafts excluded': () => draftFixture(false),
          'inaccessible middle Data Mart': () => {
            const main = mart('dm-main', [
              metric('roi', 'SUM({{ref path="orders.items" field="qty"}})'),
            ]);
            return {
              main,
              relationships: [
                ...joinChain(
                  ['', main],
                  ['orders', mart('dm-orders')],
                  ['items', mart('dm-items', [{ name: 'qty', type: 'INTEGER' }])]
                ),
                join(main, 'users', mart('dm-users')),
              ],
              inaccessible: ['dm-orders'],
              formulaNames: ['orders_items__qty'],
            };
          },
          'formula on a depth-3 joined field': () => {
            const main = mart('dm-main', [
              metric(
                'roi',
                'SUM({{ref path="orders.items.lines" field="qty"}}) + SUM({{ref path="orders.gone" field="x"}})'
              ),
            ]);
            return {
              main,
              relationships: [
                ...joinChain(
                  ['', main],
                  ['orders', mart('dm-orders')],
                  ['items', mart('dm-items')],
                  ['lines', mart('dm-lines', [{ name: 'qty', type: 'INTEGER' }])]
                ),
                join(main, 'users', mart('dm-users')),
              ],
              formulaNames: ['orders_items_lines__qty', 'orders_gone__x'],
            };
          },
          'unsaved formula with a new reference': () => {
            const main = mart('dm-main');
            return {
              main,
              relationships: [
                ...joinChain(
                  ['', main],
                  ['orders', mart('dm-orders')],
                  ['items', mart('dm-items', [{ name: 'qty', type: 'INTEGER' }])]
                ),
                join(main, 'users', mart('dm-users')),
              ],
              options: {
                unsavedMainSchemaFields: [
                  { name: 'id', type: 'STRING' },
                  metric('aov', 'SUM({{ref path="orders.items" field="qty"}})'),
                ] as never,
              },
              formulaNames: ['orders_items__qty'],
            };
          },
        };

        const EMPTY_SCOPE: BlendableSchemaScope = { columnNames: [], aliasPaths: [] };

        const computeBoth = async (
          fixture: ScopedFixture,
          scope: BlendableSchemaScope,
          wildcardColumns?: boolean
        ) => {
          dataMartService.getByIdAndProjectId.mockResolvedValue(fixture.main);
          relationshipService.findByStorageId.mockResolvedValue(fixture.relationships);
          accessDecisionService.canAccessMany.mockImplementation(
            async (_userId, _roles, _type, ids) =>
              new Map(ids.map(id => [id, !fixture.inaccessible?.includes(id)] as const))
          );
          const compute = async (target: BlendableSchemaService) =>
            target.computeBlendableSchema('dm-main', 'project-1', defaultAccessor, {
              ...fixture.options,
              scope,
              wildcardColumns,
            });
          return { full: await compute(service), lazy: await compute(await serviceWithLimit(0)) };
        };

        const sqlPrefix = (path: string) => path.replace(/\./g, '_');

        // From the full result, not from the resolver: the paths the scope hits and their ancestors.
        const resolvedPathsOf = (full: BlendableSchemaDto, scope: BlendableSchemaScope) => {
          const names = new Set(scope.columnNames);
          const paths = full.availableSources.map(source => source.aliasPath);
          const hits = paths.filter(
            path =>
              scope.aliasPaths.includes(path) ||
              names.has(buildJoinedUniqueCountColumnName(path)) ||
              full.blendedFields.some(f => f.aliasPath === path && names.has(f.name)) ||
              full.hiddenFieldNames.some(
                name => names.has(name) && name.startsWith(`${sqlPrefix(path)}__`)
              )
          );
          return new Set(
            paths.filter(path => hits.some(hit => hit === path || hit.startsWith(`${path}.`)))
          );
        };

        const scopesOf = (full: BlendableSchemaDto): BlendableSchemaScope[] => {
          const names = [
            ...new Set([
              ...full.blendedFields.map(field => field.name),
              ...full.hiddenFieldNames,
              ...full.availableSources.map(s => buildJoinedUniqueCountColumnName(s.aliasPath)),
            ]),
          ];
          return [
            { columnNames: names, aliasPaths: [] },
            ...names.map(name => ({ columnNames: [name], aliasPaths: [] })),
            ...full.availableSources.map(s => ({ columnNames: [], aliasPaths: [s.aliasPath] })),
          ];
        };

        it.each(Object.keys(scopedFixtures))(
          'matches the full walk on the referenced paths (%s)',
          async name => {
            const fixture = scopedFixtures[name]();
            const { full } = await computeBoth(fixture, EMPTY_SCOPE);
            const ownHidden = collectHiddenForReportingPaths(fixture.main.schema?.fields ?? []);

            for (const scope of scopesOf(full)) {
              const { lazy } = await computeBoth(fixture, scope);
              const expected = {
                ...scope,
                columnNames: [...scope.columnNames, ...(fixture.formulaNames ?? [])],
              };
              const names = new Set(expected.columnNames);
              const paths = resolvedPathsOf(full, expected);

              expect(full.joinPathMode).toBeUndefined();
              expect(lazy.joinPathMode).toBe('lazy');
              expect(lazy.availableSources).toEqual(
                full.availableSources.filter(source => paths.has(source.aliasPath))
              );
              expect(lazy.blendedFields).toEqual(
                full.blendedFields.filter(field => names.has(field.name))
              );
              expect(lazy.hiddenFieldNames).toEqual(
                full.hiddenFieldNames.filter(n => ownHidden.includes(n) || names.has(n))
              );
              expect(lazy.nativeFields).toEqual(full.nativeFields);
              expect(lazy.nativeDescription).toEqual(full.nativeDescription);
              expect(lazy.mainUniqueCountKeyFields).toEqual(full.mainUniqueCountKeyFields);
              expect(lazy.calculatedFieldIssues).toEqual(full.calculatedFieldIssues);
            }
          }
        );

        const errorOf = (run: () => unknown): BusinessViolationException => {
          try {
            run();
          } catch (error) {
            return error as BusinessViolationException;
          }
          throw new Error('expected an error');
        };

        const collisions = ['alias collision', 'alias collision inside an alias'];

        it.each(collisions)(
          'refuses a referenced ambiguous name with the error of the full walk (%s)',
          async name => {
            const { full, lazy } = await computeBoth(scopedFixtures[name](), {
              columnNames: ['a__b__x'],
              aliasPaths: [],
            });

            const expected = errorOf(() => buildBlendedFieldIndex(full));
            const actual = errorOf(() => buildBlendedFieldIndex(lazy));
            expect(actual.message).toMatch(/^Ambiguous blended column name "a__b__x"/);
            expect(actual.message).toBe(expected.message);
            expect(actual.errorDetails).toEqual(expected.errorDetails);
          }
        );

        it.each(collisions)(
          'does not refuse an ambiguous name that the scope does not reference (%s)',
          async name => {
            const { lazy } = await computeBoth(scopedFixtures[name](), {
              columnNames: ['a__id'],
              aliasPaths: [],
            });

            expect(() => buildBlendedFieldIndex(lazy)).not.toThrow();
          }
        );

        it('marks the descendants of an inaccessible Data Mart inaccessible', async () => {
          const { lazy } = await computeBoth(scopedFixtures['inaccessible middle Data Mart'](), {
            columnNames: ['orders_items__id', 'users__id'],
            aliasPaths: [],
          });

          expect(lazy.availableSources.map(s => [s.aliasPath, s.isAccessibleForReporting])).toEqual(
            [
              ['orders', false],
              ['orders.items', false],
              ['users', true],
            ]
          );
        });

        it('adds the joined fields that the main formulas read', async () => {
          const { lazy } = await computeBoth(
            scopedFixtures['formula on a depth-3 joined field'](),
            EMPTY_SCOPE
          );

          expect(lazy.availableSources.map(s => s.aliasPath)).toEqual([
            'orders',
            'orders.items',
            'orders.items.lines',
          ]);
          expect(lazy.blendedFields.map(f => f.name)).toEqual(['orders_items_lines__qty']);
          expect(lazy.calculatedFieldIssues).toEqual([
            { field: 'roi', missing: ['orders.gone.x'] },
          ]);
        });

        it('reads the formulas of the unsaved schema', async () => {
          const { lazy } = await computeBoth(
            scopedFixtures['unsaved formula with a new reference'](),
            EMPTY_SCOPE
          );

          expect(lazy.availableSources.map(s => s.aliasPath)).toEqual(['orders', 'orders.items']);
          expect(lazy.blendedFields.map(f => f.name)).toEqual(['orders_items__qty']);
        });

        it('reads the saved formulas too when an unsaved schema is given', async () => {
          const main = mart('dm-main', [
            metric('roi', 'SUM({{ref path="orders" field="amount"}})'),
          ]);
          const fixture: ScopedFixture = {
            main,
            relationships: [
              join(main, 'orders', mart('dm-orders', [{ name: 'amount', type: 'FLOAT' }])),
              join(main, 'users', mart('dm-users', [{ name: 'age', type: 'INTEGER' }])),
            ],
            options: {
              unsavedMainSchemaFields: [
                { name: 'id', type: 'STRING' },
                metric('aov', 'SUM({{ref path="users" field="age"}})'),
              ] as never,
            },
          };

          const { full, lazy } = await computeBoth(fixture, EMPTY_SCOPE);

          expect(lazy.calculatedFieldIssues).toEqual(full.calculatedFieldIssues);
          expect(lazy.availableSources.map(s => s.aliasPath)).toEqual(['orders', 'users']);
        });

        it.each(Object.keys(scopedFixtures))(
          'reads the ** set of the full walk with wildcardColumns (%s)',
          async name => {
            const fixture = scopedFixtures[name]();
            const { full, lazy } = await computeBoth(fixture, EMPTY_SCOPE, true);

            expect(lazy.joinPathMode).toBe('lazy');
            expect(implicitAllBlendedColumnNames(lazy)).toEqual(
              implicitAllBlendedColumnNames(full)
            );
            expect(full).toStrictEqual((await computeBoth(fixture, EMPTY_SCOPE)).full);
          }
        );

        it('keeps a filter on a hidden joined field with wildcardColumns', async () => {
          const scope = { columnNames: ['orders_items__qty'], aliasPaths: [] };
          const { full, lazy } = await computeBoth(
            scopedFixtures['field hidden in Join Settings'](),
            scope,
            true
          );
          const qtyOf = (schema: BlendableSchemaDto) =>
            schema.blendedFields.find(field => field.name === 'orders_items__qty');

          expect(qtyOf(lazy)).toMatchObject({ isHidden: true });
          expect(qtyOf(lazy)).toEqual(qtyOf(full));
          expect(implicitAllBlendedColumnNames(lazy)).toEqual([
            'orders__id',
            'orders_items__id',
            'orders_items__sku',
          ]);
        });

        it('shows a named hidden own column in both modes, also with wildcardColumns', async () => {
          const fixture = {
            ...scopedFixtures['field hidden in the target schema'](),
            options: { showHiddenFields: ['own_secret'] },
          };
          const { full, lazy } = await computeBoth(
            fixture,
            { columnNames: ['own_secret'], aliasPaths: [] },
            true
          );

          expect(lazy.nativeFields.map(field => field.name)).toEqual(['id', 'own_secret']);
          expect(lazy.nativeFields).toEqual(full.nativeFields);
          expect(full.hiddenFieldNames).toEqual(['orders__secret']);
          expect(lazy.hiddenFieldNames).not.toContain('own_secret');
          expect(implicitAllBlendedColumnNames(lazy)).toEqual(implicitAllBlendedColumnNames(full));
        });

        it('resolves a joined Unique Count name to its source', async () => {
          const { lazy } = await computeBoth(scopedFixtures['nested field'](), {
            columnNames: ['orders_items__unique_count'],
            aliasPaths: [],
          });

          expect(lazy.availableSources.map(s => s.aliasPath)).toEqual(['orders', 'orders.items']);
          expect(lazy.blendedFields).toEqual([]);
        });

        it('ignores the scope at or below the join path limit', async () => {
          const fixture = scopedFixtures['nested field']();
          dataMartService.getByIdAndProjectId.mockResolvedValue(fixture.main);
          relationshipService.findByStorageId.mockResolvedValue(fixture.relationships);

          const scoped = await service.computeBlendableSchema(
            'dm-main',
            'project-1',
            defaultAccessor,
            { scope: { columnNames: ['orders__id'], aliasPaths: [] } }
          );
          const unscoped = await service.computeBlendableSchema(
            'dm-main',
            'project-1',
            defaultAccessor
          );

          expect(scoped).toStrictEqual(unscoped);
          expect('joinPathMode' in scoped).toBe(false);
        });

        it('applies the scope at or below the join path limit with scopeInFullMode', async () => {
          const main = mart('dm-main');
          const fixture: ScopedFixture = {
            main,
            relationships: [
              ...joinChain(
                ['', main],
                ['orders', mart('dm-orders', [{ name: 'amount', type: 'FLOAT' }])],
                ['items', mart('dm-items', [{ name: 'qty', type: 'INTEGER' }])]
              ),
              join(main, 'users', mart('dm-users', [{ name: 'age', type: 'INTEGER' }])),
              join(main, 'shops', mart('dm-shops')),
            ],
          };
          const scope = { columnNames: ['orders_items__qty', 'users__age'], aliasPaths: [] };
          const { full } = await computeBoth(fixture, EMPTY_SCOPE);

          const scoped = await service.computeBlendableSchema(
            'dm-main',
            'project-1',
            defaultAccessor,
            { scope, scopeInFullMode: true }
          );

          expect(scoped.availableSources.map(s => s.aliasPath)).toEqual([
            'orders',
            'orders.items',
            'users',
          ]);
          expect(scoped.availableSources).toEqual(
            full.availableSources.filter(s => s.aliasPath !== 'shops')
          );
          expect(scoped.blendedFields).toEqual(
            full.blendedFields.filter(f => scope.columnNames.includes(f.name))
          );
          expect('joinPathMode' in scoped).toBe(false);
        });

        it('resolves a deep name on a huge graph', async () => {
          const { dataMarts, relationships } = makeCompleteGraph(12, 3);
          dataMartService.getByIdAndProjectId.mockResolvedValue(dataMarts[0]);
          relationshipService.findByStorageId.mockResolvedValue(relationships);

          const started = Date.now();
          const result = await service.computeBlendableSchema(
            'dm-0',
            'project-1',
            defaultAccessor,
            { scope: { columnNames: ['m1_m2_m3__f1'], aliasPaths: [] } }
          );

          expect(Date.now() - started).toBeLessThan(2000);
          expect(result.joinPathMode).toBe('lazy');
          expect(result.availableSources.map(s => s.aliasPath)).toEqual([
            'm1',
            'm1.m2',
            'm1.m2.m3',
          ]);
          expect(result.blendedFields.map(f => f.name)).toEqual(['m1_m2_m3__f1']);
        });
      });

      describe('lazy operations', () => {
        const parentOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf('.'), 0));
        const sqlPrefix = (path: string) => path.replace(/\./g, '_');

        const useCompleteGraph = (
          n: number,
          fieldsPerMart: number,
          inaccessible: string[] = []
        ) => {
          const graph = makeCompleteGraph(n, fieldsPerMart);
          dataMartService.getByIdAndProjectId.mockResolvedValue(graph.dataMarts[0]);
          relationshipService.findByStorageId.mockResolvedValue(graph.relationships);
          accessDecisionService.canAccessMany.mockImplementation(
            async (_userId, _roles, _type, ids) =>
              new Map(ids.map(id => [id, !inaccessible.includes(id)] as const))
          );
          return graph;
        };

        it('children of every path match the full schema', async () => {
          const { dataMarts } = useCompleteGraph(4, 2, ['dm-2']);
          (dataMarts[3].schema as { fields: object[] }).fields.push({
            name: 'secret',
            type: 'STRING',
            isHiddenForReporting: true,
          });
          dataMarts[0].blendedFieldsConfig = {
            sources: [{ path: 'm1.m2', alias: 'Second', fields: { f1: { isHidden: true } } }],
          } as never;
          const full = await service.computeBlendableSchema('dm-0', 'project-1', defaultAccessor);
          const lazy = await serviceWithLimit(0);

          for (const path of ['', ...full.availableSources.map(s => s.aliasPath)]) {
            const children = full.availableSources.filter(s => parentOf(s.aliasPath) === path);
            const childPaths = children.map(s => s.aliasPath);

            const level = await lazy.getJoinPathChildren('dm-0', 'project-1', defaultAccessor, {
              path,
            });

            expect(level.availableSources).toEqual(
              children.map(s => ({
                ...s,
                hasChildren: full.availableSources.some(d => parentOf(d.aliasPath) === s.aliasPath),
              }))
            );
            expect(level.blendedFields).toEqual(
              full.blendedFields.filter(f => childPaths.includes(f.aliasPath))
            );
            expect(level.hiddenFieldNames).toEqual(
              full.hiddenFieldNames.filter(name =>
                childPaths.some(p => name.startsWith(`${sqlPrefix(p)}__`))
              )
            );
          }
          expect(full.hiddenFieldNames).toContain('m1_m2__f1');
          expect(full.hiddenFieldNames).toContain('m1_m3__secret');
          expect(full.availableSources.some(s => !s.isAccessibleForReporting)).toBe(true);
        });

        it('root level is depth 1', async () => {
          useCompleteGraph(8, 2);
          const walk = jest.spyOn(service as never, 'collectBlendedFields');

          const level = await service.getJoinPathChildren('dm-0', 'project-1', defaultAccessor, {
            path: '',
          });

          expect(level.availableSources).toHaveLength(7);
          expect(level.availableSources.every(s => s.depth === 1 && s.hasChildren)).toBe(true);
          expect(level.blendedFields).toHaveLength(14);
          expect(walk).not.toHaveBeenCalled();
        });

        it('unknown path is 404', async () => {
          useCompleteGraph(3, 1);
          const children = (path: string) =>
            service.getJoinPathChildren('dm-0', 'project-1', defaultAccessor, { path });

          await expect(children('m1.zz')).rejects.toThrow(NotFoundException);
          await expect(children('zz')).rejects.toThrow('Join path not found');
        });

        it('answers a path through an inaccessible join like an unknown path only when asked', async () => {
          useCompleteGraph(3, 1, ['dm-1']);
          const children = (path: string, omitInaccessible?: boolean) =>
            service.getJoinPathChildren('dm-0', 'project-1', defaultAccessor, {
              path,
              omitInaccessible,
            });
          const unknown = new NotFoundException('Join path not found');

          await expect(children('m1', true)).rejects.toThrow(unknown);
          await expect(children('m1.m2', true)).rejects.toThrow(unknown);
          await expect(children('m2.m1', true)).rejects.toThrow(unknown);
          await expect(children('m2', true)).resolves.toBeDefined();
          const level = await children('m1');
          expect(level.availableSources.map(s => s.aliasPath)).toEqual(['m1.m2']);
          expect(level.availableSources[0].isAccessibleForReporting).toBe(false);
        });

        it('search uses the default limit for a NaN limit', async () => {
          useCompleteGraph(6, 2, ['dm-2']);
          const lazy = await serviceWithLimit(0);

          const page = await lazy.searchJoinPaths('dm-0', 'project-1', defaultAccessor, {
            query: 'f1',
            limit: NaN,
          });

          expect(page.hits).toHaveLength(100);
        });

        it('returns the root level without a scope when lazyRootLevel is set', async () => {
          useCompleteGraph(6, 2, ['dm-2']);
          const lazy = await serviceWithLimit(0);

          const result = await lazy.computeBlendableSchema('dm-0', 'project-1', defaultAccessor, {
            lazyRootLevel: true,
          });
          const level = await lazy.getJoinPathChildren('dm-0', 'project-1', defaultAccessor, {
            path: '',
          });

          expect(result.joinPathMode).toBe('lazy');
          expect(result.availableSources).toEqual(level.availableSources);
          expect(result.blendedFields).toEqual(level.blendedFields);
          expect(result.availableSources.every(s => s.depth === 1)).toBe(true);
        });

        it('keeps the formula issues and hidden names of the root level', async () => {
          const { dataMarts } = useCompleteGraph(6, 2);
          const mainFields = (dataMarts[0].schema as { fields: object[] }).fields;
          mainFields.push(
            { name: 'own_secret', type: 'STRING', isHiddenForReporting: true },
            {
              name: 'roi',
              type: 'FLOAT',
              calculated: { formula: 'SUM({{ref path="m1.m2.m3" field="f1"}})', level: 'metric' },
            }
          );
          (dataMarts[1].schema as { fields: object[] }).fields.push({
            name: 'secret',
            type: 'STRING',
            isHiddenForReporting: true,
          });
          const lazy = await serviceWithLimit(0);

          const result = await lazy.computeBlendableSchema('dm-0', 'project-1', defaultAccessor, {
            lazyRootLevel: true,
          });

          expect(result.availableSources.every(s => s.depth === 1)).toBe(true);
          expect(result.calculatedFieldIssues).toEqual([]);
          expect(result.hiddenFieldNames).toEqual(
            expect.arrayContaining(['own_secret', 'm1__secret'])
          );
          expect(result.hiddenFieldNames.every(name => !name.startsWith('m1_m2'))).toBe(true);
        });

        it('marks the full result when lazyRootLevel is set on a small graph', async () => {
          useCompleteGraph(3, 2, ['dm-2']);

          const result = await service.computeBlendableSchema(
            'dm-0',
            'project-1',
            defaultAccessor,
            { lazyRootLevel: true }
          );

          expect(result.joinPathMode).toBe('full');
        });

        it('search pages cover every match once', async () => {
          useCompleteGraph(6, 2, ['dm-2']);
          const full = await service.computeBlendableSchema('dm-0', 'project-1', defaultAccessor);
          const lazy = await serviceWithLimit(0);

          const hits: JoinPathSearchHitDto[] = [];
          let cursor: string | undefined;
          do {
            const page = await lazy.searchJoinPaths('dm-0', 'project-1', defaultAccessor, {
              query: 'f1',
              cursor,
              limit: 5,
            });
            expect(page.hits.length).toBeLessThanOrEqual(5);
            hits.push(...page.hits);
            cursor = page.nextCursor ?? undefined;
          } while (cursor);

          const shallowFirst = [...full.availableSources].sort((a, b) => a.depth - b.depth);
          expect(hits.map(hit => hit.source)).toEqual(
            shallowFirst.map(s => ({ ...s, hasChildren: s.depth < 5 }))
          );
          expect(hits.map(hit => hit.fields)).toEqual(
            shallowFirst.map(s =>
              full.blendedFields.filter(
                f => f.aliasPath === s.aliasPath && f.originalFieldName === 'f1'
              )
            )
          );
        });

        it('search stays inside its budget', async () => {
          useCompleteGraph(12, 3);
          const walk = jest.spyOn(service as never, 'collectBlendedFields');

          for (const query of ['m5', 'zz']) {
            const started = Date.now();
            const page = await service.searchJoinPaths('dm-0', 'project-1', defaultAccessor, {
              query,
            });

            expect(Date.now() - started).toBeLessThan(2000);
            expect(page.nextCursor).not.toBeNull();
          }
          expect(walk).not.toHaveBeenCalled();
        });

        it('search rejects a bad cursor and a 1-character query', async () => {
          useCompleteGraph(3, 1);
          const search = (options: { query: string; cursor?: string }) =>
            service.searchJoinPaths('dm-0', 'project-1', defaultAccessor, options);
          const encode = (value: unknown) =>
            Buffer.from(JSON.stringify(value)).toString('base64url');

          for (const cursor of [
            'not a cursor',
            encode(null),
            encode({ depth: 1, after: [] }),
            encode({ depth: 0, after: [], deeper: false }),
            encode({ depth: 1, after: [-1], deeper: false }),
            encode({ depth: 1, after: [0, 0], deeper: false }),
          ]) {
            await expect(search({ query: 'f0', cursor })).rejects.toThrow(
              BusinessViolationException
            );
          }
          await expect(search({ query: ' f ' })).rejects.toThrow(BusinessViolationException);
        });
      });
    });

    it('transitive 3-node cycle: B and B.C appear, back-edge B.C.a_back does not', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-a' }));

      const relAtoB = makeRelationship({
        id: 'rel-ab',
        targetAlias: 'b',
        sourceDataMart: makeDataMart({ id: 'dm-a' }),
        targetDataMart: makeDataMart({ id: 'dm-b', schema: makeSchema([]) }),
      });

      const relBtoC = makeRelationship({
        id: 'rel-bc',
        targetAlias: 'c',
        sourceDataMart: makeDataMart({ id: 'dm-b' }),
        targetDataMart: makeDataMart({
          id: 'dm-c',
          schema: makeSchema([{ name: 'c_field', type: 'INTEGER' }]),
        }),
      });

      const relCtoA = makeRelationship({
        id: 'rel-ca',
        targetAlias: 'a_back',
        sourceDataMart: makeDataMart({ id: 'dm-c' }),
        targetDataMart: makeDataMart({ id: 'dm-a' }),
      });

      relationshipService.findByStorageId.mockResolvedValue([relAtoB, relBtoC, relCtoA]);

      const result = await service.computeBlendableSchema('dm-a', 'project-1', defaultAccessor);

      const aliasPathsFound = result.availableSources.map(s => s.aliasPath);
      expect(aliasPathsFound).toContain('b');
      expect(aliasPathsFound).toContain('b.c');
      expect(aliasPathsFound.some(p => p.startsWith('b.c.a_back'))).toBe(false);
      expect(result.blendedFields).toHaveLength(1);
      expect(result.blendedFields[0].name).toBe('b_c__c_field');
    });

    it('deep chain of 15 nodes without cycles traverses all levels', async () => {
      const chainLength = 15;
      const dms = Array.from({ length: chainLength }, (_, i) =>
        makeDataMart({
          id: `dm-${i}`,
          title: `DM ${i}`,
          schema: makeSchema([{ name: `f_${i}`, type: 'STRING' }]),
        })
      );

      dataMartService.getByIdAndProjectId.mockResolvedValue(dms[0]);

      const rels = Array.from({ length: chainLength - 1 }, (_, i) =>
        makeRelationship({
          id: `rel-${i}`,
          targetAlias: `alias_${i + 1}`,
          sourceDataMart: dms[i],
          targetDataMart: dms[i + 1],
        })
      );

      relationshipService.findByStorageId.mockResolvedValue(rels);

      const result = await service.computeBlendableSchema('dm-0', 'project-1', defaultAccessor);

      expect(result.availableSources).toHaveLength(chainLength - 1);
      const lastSource = result.availableSources[chainLength - 2];
      expect(lastSource.depth).toBe(chainLength - 1);
      expect(result.blendedFields).toHaveLength(chainLength - 1);
    });

    it('should support diamond pattern — same DM via two different paths', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-root' }));

      const sharedDm = makeDataMart({
        id: 'dm-shared',
        title: 'Shared DM',
        schema: makeSchema([{ name: 'shared_field', type: 'STRING' }]),
      });

      const dmLeft = makeDataMart({ id: 'dm-left', title: 'Left DM' });
      const dmRight = makeDataMart({ id: 'dm-right', title: 'Right DM' });

      const relRootToLeft = makeRelationship({
        id: 'rel-root-left',
        targetAlias: 'left',
        sourceDataMart: makeDataMart({ id: 'dm-root' }),
        targetDataMart: dmLeft,
      });

      const relRootToRight = makeRelationship({
        id: 'rel-root-right',
        targetAlias: 'right',
        sourceDataMart: makeDataMart({ id: 'dm-root' }),
        targetDataMart: dmRight,
      });

      const relLeftToShared = makeRelationship({
        id: 'rel-left-shared',
        targetAlias: 'shared',
        sourceDataMart: dmLeft,
        targetDataMart: sharedDm,
      });

      const relRightToShared = makeRelationship({
        id: 'rel-right-shared',
        targetAlias: 'shared',
        sourceDataMart: dmRight,
        targetDataMart: sharedDm,
      });

      relationshipService.findByStorageId.mockResolvedValue([
        relRootToLeft,
        relRootToRight,
        relLeftToShared,
        relRightToShared,
      ]);

      const result = await service.computeBlendableSchema('dm-root', 'project-1', defaultAccessor);

      // Should have fields from both paths: left.shared and right.shared
      const leftSharedFields = result.blendedFields.filter(f => f.aliasPath === 'left.shared');
      const rightSharedFields = result.blendedFields.filter(f => f.aliasPath === 'right.shared');

      expect(leftSharedFields).toHaveLength(1);
      expect(rightSharedFields).toHaveLength(1);
      expect(leftSharedFields[0].name).toBe('left_shared__shared_field');
      expect(rightSharedFields[0].name).toBe('right_shared__shared_field');
    });

    it('should silently ignore orphaned sources that do not match any relationship path', async () => {
      const config: BlendedFieldsConfig = {
        sources: [
          { path: 'nonexistent_path', alias: 'ghost' },
          { path: 'orders', alias: 'ord' },
        ],
      };

      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({ id: 'dm-1', blendedFieldsConfig: config })
      );

      const relationship = makeRelationship({
        id: 'rel-1',
        targetAlias: 'orders',
        targetDataMart: makeDataMart({
          id: 'dm-2',
          title: 'Orders',
          schema: makeSchema([{ name: 'revenue', type: 'FLOAT' }]),
        }),
      });

      relationshipService.findByStorageId.mockResolvedValue([relationship]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      // Should not throw — orphaned 'nonexistent_path' is silently ignored
      expect(result.blendedFields).toHaveLength(1);
      expect(result.blendedFields[0].name).toBe('orders__revenue');
    });

    it('names the main Data Mart fields it hid, so a report selecting one can be told which fact it hit', async () => {
      // `nativeFields` drops them, which makes a stored report on one look exactly like a report
      // on a column the schema lost. It is not the same thing and does not have the same fix.
      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({
          id: 'dm-1',
          schema: makeSchema([
            { name: 'clicks', type: 'INTEGER' },
            { name: 'internal_id', type: 'STRING', isHiddenForReporting: true },
            {
              name: 'gone',
              type: 'STRING',
              status: DataMartSchemaFieldStatus.DISCONNECTED,
              isHiddenForReporting: true,
            },
          ]),
        })
      );
      relationshipService.findByStorageId.mockResolvedValue([]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      // The disconnected one is left out on purpose: it really is gone, and that is the more
      // useful thing to say about it.
      expect(result.hiddenFieldNames).toEqual(['internal_id']);
      expect(result.nativeFields.map(f => f.name)).toEqual(['clicks']);
    });

    it('shows the hidden main fields a read asks for, and only those', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({
          id: 'dm-1',
          schema: makeSchema([
            { name: 'clicks', type: 'INTEGER' },
            { name: 'internal_id', type: 'STRING', isHiddenForReporting: true },
            { name: 'secret', type: 'STRING', isHiddenForReporting: true },
          ]),
        })
      );
      relationshipService.findByStorageId.mockResolvedValue([]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor, {
        showHiddenFields: ['internal_id'],
      });

      expect(result.nativeFields.map(f => f.name)).toEqual(['clicks', 'internal_id']);
      expect(result.hiddenFieldNames).toEqual(['secret']);
    });

    it('names a joined field hidden on its own Data Mart, by the name a report would have stored', async () => {
      // It never becomes a BlendedFieldDto — the filter below drops it — so without this list the
      // run path sees a name nothing resolves and calls the column lost.
      dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-1' }));
      relationshipService.findByStorageId.mockResolvedValue([
        makeRelationship({
          id: 'rel-1',
          targetAlias: 'customers',
          targetDataMart: makeDataMart({
            id: 'dm-2',
            title: 'Customers',
            schema: makeSchema([
              { name: 'customer_name', type: 'STRING' },
              { name: 'internal_id', type: 'STRING', isHiddenForReporting: true },
            ]),
          }),
        }),
      ]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      expect(result.hiddenFieldNames).toEqual(['customers__internal_id']);
      expect(result.blendedFields.map(f => f.name)).toEqual(['customers__customer_name']);
    });

    it('names a field hidden per join, which stays in blendedFields with isHidden', async () => {
      // The other joined switch: the DTO is built and flagged, and a report may still carry the
      // name. Both routes end at the same dead end, so both belong in one list.
      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({
          id: 'dm-1',
          blendedFieldsConfig: {
            sources: [
              {
                path: 'customers',
                fields: { customer_name: { isHidden: true } },
              },
            ],
          } as unknown as DataMart['blendedFieldsConfig'],
        })
      );
      relationshipService.findByStorageId.mockResolvedValue([
        makeRelationship({
          id: 'rel-1',
          targetAlias: 'customers',
          targetDataMart: makeDataMart({
            id: 'dm-2',
            title: 'Customers',
            schema: makeSchema([{ name: 'customer_name', type: 'STRING' }]),
          }),
        }),
      ]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      expect(result.hiddenFieldNames).toEqual(['customers__customer_name']);
      expect(result.blendedFields[0]).toMatchObject({
        name: 'customers__customer_name',
        isHidden: true,
      });
    });

    it('uses the hashed unified name for a hidden NESTED joined field', async () => {
      // A nested name is not the dotted path: it is hashed, and a report stored it hashed. Built
      // by the same builder as the fields beside it, which is what keeps the two matching.
      dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-1' }));
      relationshipService.findByStorageId.mockResolvedValue([
        makeRelationship({
          id: 'rel-1',
          targetAlias: 'customers',
          targetDataMart: makeDataMart({
            id: 'dm-2',
            title: 'Customers',
            schema: {
              type: 'bigquery-data-mart-schema',
              fields: [
                {
                  name: 'campaign',
                  type: 'RECORD',
                  status: DataMartSchemaFieldStatus.CONNECTED,
                  isHiddenForReporting: true,
                  fields: [
                    { name: 'id', type: 'STRING', status: DataMartSchemaFieldStatus.CONNECTED },
                  ],
                },
              ],
            } as unknown as DataMart['schema'],
          }),
        }),
      ]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      expect(result.hiddenFieldNames).toEqual([
        buildBlendedFieldUnifiedName('customers', 'campaign.id'),
      ]);
      expect(result.blendedFields).toEqual([]);
    });

    it('should filter out isHiddenForReporting fields from target schema', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-1' }));

      const relationship = makeRelationship({
        id: 'rel-1',
        targetAlias: 'target',
        targetDataMart: makeDataMart({
          id: 'dm-2',
          title: 'Target',
          schema: makeSchema([
            { name: 'visible', type: 'STRING' },
            { name: 'hidden', type: 'STRING', isHiddenForReporting: true },
          ]),
        }),
      });

      relationshipService.findByStorageId.mockResolvedValue([relationship]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      expect(result.blendedFields).toHaveLength(1);
      expect(result.blendedFields[0].originalFieldName).toBe('visible');
    });

    // A calculated field of the JOINED Data Mart is a formula, with no warehouse column behind
    // it. It stays in the payload — a client that only saw it vanish could not explain why — and
    // the flag is what lets the formula validator and the report column picker refuse it by name
    // instead of calling it unknown.
    it('marks a joined Data Mart’s own calculated field with isCalculated', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-1' }));
      relationshipService.findByStorageId.mockResolvedValue([
        makeRelationship({
          id: 'rel-1',
          targetAlias: 'orders',
          targetDataMart: makeDataMart({
            id: 'dm-2',
            title: 'Orders',
            schema: makeSchema([
              { name: 'amount', type: 'FLOAT' },
              {
                name: 'margin',
                type: 'FLOAT',
                calculated: { formula: '{{ref field="amount"}}', level: 'metric' },
              },
            ] as never),
          }),
        }),
      ]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      expect(result.blendedFields.map(f => [f.originalFieldName, f.isCalculated])).toEqual([
        ['amount', false],
        ['margin', true],
      ]);
    });

    describe('uniqueCountAvailability', () => {
      // Wires a single joined source with the given RAW target schema fields and returns the
      // corresponding availableSources[0], the way the picker reads it.
      async function computeJoinedAvailableSource(
        fields: Array<Record<string, unknown>>
      ): Promise<AvailableSourceDto> {
        dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-1' }));
        const relationship = makeRelationship({
          id: 'rel-1',
          targetAlias: 'target',
          targetDataMart: makeDataMart({
            id: 'dm-2',
            title: 'Target',
            schema: { type: 'bigquery-data-mart-schema', fields } as unknown as DataMart['schema'],
          }),
        });
        relationshipService.findByStorageId.mockResolvedValue([relationship]);

        const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);
        return result.availableSources[0];
      }

      it.each([
        [[{ name: 'id', type: 'INTEGER', isPrimaryKey: true }], 'available'],
        [[{ name: 'id', type: 'INTEGER' }], 'no-primary-key'],
        [
          [{ name: 'id', type: 'INTEGER', isPrimaryKey: true, isHiddenForReporting: true }],
          'available',
        ],
      ])('classifies %j as %s', async (fields, expected) => {
        const availableSource = await computeJoinedAvailableSource(fields);
        expect(availableSource.uniqueCountAvailability).toBe(expected);
      });

      // The trap: `targetSchemaFields` inside the service is already filtered by
      // isHiddenForReporting for the reporting menu. Classifying from that filtered list would
      // wrongly report no-primary-key for a target whose key merely happens to be hidden — the
      // classifier must be fed the RAW schema, not the locally-filtered one.
      it('reports available for a hidden primary key even when other fields are visible', async () => {
        const availableSource = await computeJoinedAvailableSource([
          { name: 'visible', type: 'STRING' },
          { name: 'id', type: 'INTEGER', isPrimaryKey: true, isHiddenForReporting: true },
        ]);

        expect(availableSource.uniqueCountAvailability).toBe('available');
        // The hidden PK is still excluded from the reporting-menu field/blended-field list.
        expect(availableSource.fieldCount).toBe(1);
      });

      it('reports disconnected-primary-key when the declared key is DISCONNECTED', async () => {
        const availableSource = await computeJoinedAvailableSource([
          { name: 'id', type: 'INTEGER', isPrimaryKey: true, status: 'DISCONNECTED' },
        ]);
        expect(availableSource.uniqueCountAvailability).toBe('disconnected-primary-key');
      });

      it('reports nested-primary-key when the declared key lives inside a nested container', async () => {
        const availableSource = await computeJoinedAvailableSource([
          {
            name: 'meta',
            type: 'RECORD',
            fields: [{ name: 'inner_id', type: 'INTEGER', isPrimaryKey: true }],
          },
        ]);
        expect(availableSource.uniqueCountAvailability).toBe('nested-primary-key');
      });
    });

    // What the picker's tooltip names as the columns being counted. The SAME columns the sleeve
    // counts by, so the explanation can never describe a key the query does not use.
    describe('uniqueCountKeyFields', () => {
      async function computeJoinedAvailableSource(
        fields: Array<Record<string, unknown>>
      ): Promise<AvailableSourceDto> {
        dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-1' }));
        relationshipService.findByStorageId.mockResolvedValue([
          makeRelationship({
            id: 'rel-1',
            targetAlias: 'target',
            targetDataMart: makeDataMart({
              id: 'dm-2',
              title: 'Target',
              schema: {
                type: 'bigquery-data-mart-schema',
                fields,
              } as unknown as DataMart['schema'],
            }),
          }),
        ]);
        const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);
        return result.availableSources[0];
      }

      it('lists every component of a multi-column key, in schema order', async () => {
        const source = await computeJoinedAvailableSource([
          { name: 'date', type: 'DATE', isPrimaryKey: true },
          { name: 'revenue', type: 'FLOAT' },
          { name: 'campaign', type: 'STRING', isPrimaryKey: true },
        ]);

        expect(source.uniqueCountKeyFields).toEqual(['date', 'campaign']);
      });

      // A hidden key still keys the join, so the tooltip names it — the metric IS counted by it.
      it('includes a key hidden from reporting', async () => {
        const source = await computeJoinedAvailableSource([
          { name: 'visible', type: 'STRING' },
          { name: 'id', type: 'INTEGER', isPrimaryKey: true, isHiddenForReporting: true },
        ]);

        expect(source.uniqueCountKeyFields).toEqual(['id']);
      });

      it.each([
        ['no key at all', [{ name: 'id', type: 'INTEGER' }]],
        [
          'a disconnected key',
          [{ name: 'id', type: 'INTEGER', isPrimaryKey: true, status: 'DISCONNECTED' }],
        ],
        [
          'a nested key',
          [
            {
              name: 'meta',
              type: 'RECORD',
              fields: [{ name: 'inner_id', type: 'INTEGER', isPrimaryKey: true }],
            },
          ],
        ],
      ])('is empty for %s — there is nothing the metric would count', async (_case, fields) => {
        const source = await computeJoinedAvailableSource(fields);

        expect(source.uniqueCountKeyFields).toEqual([]);
      });
    });

    // Whether a source's rows are multiplied when attached to the MAIN Data Mart, i.e. whether
    // every hop from the main mart down to it is keyed by its parent's primary key. See
    // `hopGrain`/`worseGrain` in `blendable-schema.service.ts` for the rule this asserts.
    describe('mainGrainMultiplication', () => {
      function pkSchemaFields(
        pkFields: string[],
        opts: { hidden?: string[] } = {}
      ): Array<Record<string, unknown>> {
        if (pkFields.length === 0) return [{ name: 'unrelated', type: 'STRING' }];
        return pkFields.map(name => ({
          name,
          type: 'STRING',
          isPrimaryKey: true,
          ...(opts.hidden?.includes(name) ? { isHiddenForReporting: true } : {}),
        }));
      }

      function joinedRelationship(
        alias: string,
        joinConditions: Array<{ sourceFieldName: string; targetFieldName: string }>,
        targetSchemaFields: Array<Record<string, unknown>> = [{ name: 'field', type: 'STRING' }],
        opts: { sourceDataMartId?: string; targetId?: string } = {}
      ): DataMartRelationship {
        return makeRelationship({
          id: `rel-${alias}`,
          targetAlias: alias,
          joinConditions,
          sourceDataMart: makeDataMart({ id: opts.sourceDataMartId ?? 'dm-1' }),
          targetDataMart: makeDataMart({
            id: opts.targetId ?? `dm-${alias}`,
            title: alias,
            schema: makeSchema(targetSchemaFields as Parameters<typeof makeSchema>[0]),
          }),
        });
      }

      async function computeAvailableSources(
        mainPkFields: string[],
        relationships: DataMartRelationship[],
        opts: { hidden?: string[] } = {}
      ) {
        dataMartService.getByIdAndProjectId.mockResolvedValue(
          makeDataMart({
            id: 'dm-1',
            schema: makeSchema(
              pkSchemaFields(mainPkFields, opts) as Parameters<typeof makeSchema>[0]
            ),
          })
        );
        relationshipService.findByStorageId.mockResolvedValue(relationships);
        return service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);
      }

      it('reports no multiplication when the join key covers the main primary key', async () => {
        const result = await computeAvailableSources(
          ['customer_id'],
          [
            joinedRelationship('orders', [
              { sourceFieldName: 'customer_id', targetFieldName: 'customer_id' },
            ]),
          ]
        );
        const orders = result.availableSources.find(s => s.aliasPath === 'orders')!;
        expect(orders.mainGrainMultiplication).toBe('none');
        expect(orders.mainGrainKeyFields).toEqual([]);
      });

      it('reports multiplication when the join key does not cover the main primary key', async () => {
        const result = await computeAvailableSources(
          ['order_id'],
          [
            joinedRelationship('costs', [
              { sourceFieldName: 'traffic_source', targetFieldName: 'traffic_source' },
            ]),
          ]
        );
        const costs = result.availableSources.find(s => s.aliasPath === 'costs')!;
        expect(costs.mainGrainMultiplication).toBe('multiplies');
        expect(costs.mainGrainKeyFields).toEqual(['traffic_source']);
        expect(costs.mainGrainMultipliedAt).toBe('costs');
      });

      it('reports unknown when the main Data Mart declares no primary key', async () => {
        const result = await computeAvailableSources(
          [],
          [
            joinedRelationship('costs', [
              { sourceFieldName: 'traffic_source', targetFieldName: 'traffic_source' },
            ]),
          ]
        );
        const costs = result.availableSources.find(s => s.aliasPath === 'costs')!;
        expect(costs.mainGrainMultiplication).toBe('unknown');
        expect(costs.mainGrainUnprovenAt).toBe('');
      });

      // A composite key is covered only when EVERY component is in the join key.
      it('reports multiplication when the join key covers only part of a composite primary key', async () => {
        const result = await computeAvailableSources(
          ['order_id', 'line_no'],
          [
            joinedRelationship('items', [
              { sourceFieldName: 'order_id', targetFieldName: 'order_id' },
            ]),
          ]
        );
        const items = result.availableSources.find(s => s.aliasPath === 'items')!;
        expect(items.mainGrainMultiplication).toBe('multiplies');
      });

      it('inherits a parent hop that multiplies, even when its own hop is clean', async () => {
        // main --(traffic_source, multiplies)--> costs --(costs PK)--> campaigns
        const result = await computeAvailableSources(
          ['order_id'],
          [
            joinedRelationship(
              'costs',
              [{ sourceFieldName: 'traffic_source', targetFieldName: 'traffic_source' }],
              [{ name: 'campaign_id', type: 'STRING', isPrimaryKey: true }]
            ),
            joinedRelationship(
              'campaigns',
              [{ sourceFieldName: 'campaign_id', targetFieldName: 'campaign_id' }],
              [{ name: 'field', type: 'STRING' }],
              { sourceDataMartId: 'dm-costs' }
            ),
          ]
        );
        const campaigns = result.availableSources.find(s => s.aliasPath === 'costs.campaigns')!;
        expect(campaigns.mainGrainMultiplication).toBe('multiplies');
        // The inherited verdict carries the `costs` hop's key, so it must also carry whose key it
        // is — otherwise a message reads it as Campaigns' own and names the wrong relationship.
        expect(campaigns.mainGrainKeyFields).toEqual(['traffic_source']);
        expect(campaigns.mainGrainMultipliedAt).toBe('costs');
      });

      // 'unknown' upstream must not soften a proven 'multiplies' downstream, or a mart with no PK
      // anywhere would quietly downgrade every verdict under it.
      it('keeps multiplies when a hop below an unknown parent proves it on its own', async () => {
        const result = await computeAvailableSources(
          [],
          [
            joinedRelationship(
              'costs',
              [{ sourceFieldName: 'traffic_source', targetFieldName: 'traffic_source' }],
              [{ name: 'click_id', type: 'STRING', isPrimaryKey: true }]
            ),
            joinedRelationship(
              'clicks',
              [{ sourceFieldName: 'ad_id', targetFieldName: 'ad_id' }],
              [{ name: 'field', type: 'STRING' }],
              { sourceDataMartId: 'dm-costs' }
            ),
          ]
        );
        const clicks = result.availableSources.find(s => s.aliasPath === 'costs.clicks')!;
        expect(clicks.mainGrainMultiplication).toBe('multiplies');
        // Proven on its OWN hop, so this one is not inherited.
        expect(clicks.mainGrainMultipliedAt).toBe('costs.clicks');
      });

      // The other half of the same rule: a clean hop below an 'unknown' parent must not clear it,
      // or a Data Mart with no primary key would read as proven one-to-one past its first join.
      it('keeps unknown when a hop below an unknown parent is clean on its own', async () => {
        const result = await computeAvailableSources(
          [],
          [
            joinedRelationship(
              'costs',
              [{ sourceFieldName: 'traffic_source', targetFieldName: 'traffic_source' }],
              [{ name: 'campaign_id', type: 'STRING', isPrimaryKey: true }]
            ),
            joinedRelationship(
              'campaigns',
              [{ sourceFieldName: 'campaign_id', targetFieldName: 'campaign_id' }],
              [{ name: 'field', type: 'STRING' }],
              { sourceDataMartId: 'dm-costs' }
            ),
          ]
        );
        const campaigns = result.availableSources.find(s => s.aliasPath === 'costs.campaigns')!;
        expect(campaigns.mainGrainMultiplication).toBe('unknown');
        expect(campaigns.mainGrainUnprovenAt).toBe('');
      });

      // A nested key is still a declared key: the Data Mart HAS one, so "no Primary Key" would send
      // the analyst to set what is already set. No join key can name a nested column, so the key
      // is simply not covered.
      it('reads a declared nested primary key as a key the join does not cover', async () => {
        dataMartService.getByIdAndProjectId.mockResolvedValue(
          makeDataMart({
            id: 'dm-1',
            schema: makeSchema([
              {
                name: 'meta',
                type: 'RECORD',
                fields: [{ name: 'order_id', type: 'STRING', isPrimaryKey: true }],
              },
              { name: 'traffic_source', type: 'STRING' },
            ] as unknown as Parameters<typeof makeSchema>[0]),
          })
        );
        relationshipService.findByStorageId.mockResolvedValue([
          joinedRelationship('costs', [
            { sourceFieldName: 'traffic_source', targetFieldName: 'traffic_source' },
          ]),
        ]);
        const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);
        const costs = result.availableSources.find(s => s.aliasPath === 'costs')!;
        expect(costs.mainGrainMultiplication).toBe('multiplies');
      });

      // The save path validates a schema that is not stored yet — typically the one that just set
      // the primary key the previous advice asked for.
      it('judges the main Data Mart by the unsaved schema when one is given', async () => {
        dataMartService.getByIdAndProjectId.mockResolvedValue(
          makeDataMart({
            id: 'dm-1',
            schema: makeSchema(pkSchemaFields([]) as Parameters<typeof makeSchema>[0]),
          })
        );
        relationshipService.findByStorageId.mockResolvedValue([
          joinedRelationship('orders', [
            { sourceFieldName: 'customer_id', targetFieldName: 'customer_id' },
          ]),
        ]);
        const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor, {
          unsavedMainSchemaFields: pkSchemaFields(['customer_id']) as never,
        });
        const orders = result.availableSources.find(s => s.aliasPath === 'orders')!;
        expect(orders.mainGrainMultiplication).toBe('none');
      });

      // Hidden takes a column off the reporting menu; it does not stop it keying a join. Same rule
      // `uniqueCountKeyFields` already follows.
      it('counts a primary-key component hidden from reporting', async () => {
        const result = await computeAvailableSources(
          ['customer_id'],
          [
            joinedRelationship('orders', [
              { sourceFieldName: 'customer_id', targetFieldName: 'customer_id' },
            ]),
          ],
          { hidden: ['customer_id'] }
        );
        const orders = result.availableSources.find(s => s.aliasPath === 'orders')!;
        expect(orders.mainGrainMultiplication).toBe('none');
      });
    });

    // The target side of each hop: a joined Data Mart is attached collapsed to one row per key, so
    // a COUNT over it matches the joined rows only when the key is unique on the TARGET too.
    describe('mainGrainCollapse', () => {
      const customersToOrders = (targetFields: Array<Record<string, unknown>>) =>
        makeRelationship({
          id: 'rel-orders',
          targetAlias: 'orders',
          joinConditions: [{ sourceFieldName: 'customer_id', targetFieldName: 'customer_id' }],
          sourceDataMart: makeDataMart({ id: 'dm-1' }),
          targetDataMart: makeDataMart({
            id: 'dm-orders',
            title: 'Orders',
            schema: makeSchema(targetFields as Parameters<typeof makeSchema>[0]),
          }),
        });

      async function ordersSource(targetFields: Array<Record<string, unknown>>) {
        dataMartService.getByIdAndProjectId.mockResolvedValue(
          makeDataMart({
            id: 'dm-1',
            schema: makeSchema([
              { name: 'customer_id', type: 'STRING', isPrimaryKey: true },
            ] as Parameters<typeof makeSchema>[0]),
          })
        );
        relationshipService.findByStorageId.mockResolvedValue([customersToOrders(targetFields)]);
        const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);
        return result.availableSources.find(s => s.aliasPath === 'orders')!;
      }

      it('reports a collapse when several target rows can share the key', async () => {
        const orders = await ordersSource([
          { name: 'order_id', type: 'STRING', isPrimaryKey: true },
          { name: 'customer_id', type: 'STRING' },
        ]);
        expect(orders.mainGrainMultiplication).toBe('none');
        expect(orders.mainGrainCollapse).toBe('collapses');
        expect(orders.mainGrainCollapsedAt).toBe('orders');
      });

      it('reports a collapse when the target declares no primary key', async () => {
        const orders = await ordersSource([{ name: 'customer_id', type: 'STRING' }]);
        expect(orders.mainGrainCollapse).toBe('collapses');
      });

      it('reports none when the key covers the target primary key', async () => {
        const orders = await ordersSource([
          { name: 'customer_id', type: 'STRING', isPrimaryKey: true },
        ]);
        expect(orders.mainGrainCollapse).toBe('none');
        expect(orders.mainGrainCollapsedAt).toBeUndefined();
      });

      it('inherits the collapse of the hop closest to the main Data Mart', async () => {
        dataMartService.getByIdAndProjectId.mockResolvedValue(
          makeDataMart({
            id: 'dm-1',
            schema: makeSchema([
              { name: 'customer_id', type: 'STRING', isPrimaryKey: true },
            ] as Parameters<typeof makeSchema>[0]),
          })
        );
        relationshipService.findByStorageId.mockResolvedValue([
          customersToOrders([
            { name: 'order_id', type: 'STRING', isPrimaryKey: true },
            { name: 'customer_id', type: 'STRING' },
          ]),
          makeRelationship({
            id: 'rel-payments',
            targetAlias: 'payments',
            joinConditions: [{ sourceFieldName: 'order_id', targetFieldName: 'order_id' }],
            sourceDataMart: makeDataMart({ id: 'dm-orders' }),
            targetDataMart: makeDataMart({
              id: 'dm-payments',
              schema: makeSchema([
                { name: 'order_id', type: 'STRING', isPrimaryKey: true },
              ] as Parameters<typeof makeSchema>[0]),
            }),
          }),
        ]);
        const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);
        const payments = result.availableSources.find(s => s.aliasPath === 'orders.payments')!;
        expect(payments.mainGrainCollapse).toBe('collapses');
        expect(payments.mainGrainCollapsedAt).toBe('orders');
      });
    });

    // The MAIN mart's key cannot be read off `nativeFields`, which this service strips of hidden
    // fields — so it is published separately, computed from the raw schema.
    describe('mainUniqueCountKeyFields', () => {
      async function computeMainKey(fields: Array<Record<string, unknown>>): Promise<string[]> {
        dataMartService.getByIdAndProjectId.mockResolvedValue(
          makeDataMart({
            id: 'dm-1',
            schema: {
              type: 'bigquery-data-mart-schema',
              fields,
            } as unknown as DataMart['schema'],
          })
        );
        relationshipService.findByStorageId.mockResolvedValue([]);
        const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);
        return result.mainUniqueCountKeyFields;
      }

      it('counts a key hidden for reporting, which nativeFields no longer carries', async () => {
        const fields = [
          { name: 'id', type: 'INTEGER', isPrimaryKey: true, isHiddenForReporting: true },
          { name: 'name', type: 'STRING' },
        ];

        await expect(computeMainKey(fields)).resolves.toEqual(['id']);
      });

      it('keeps every component of a composite key, hidden ones included, in schema order', async () => {
        const fields = [
          { name: 'order_id', type: 'STRING', isPrimaryKey: true },
          { name: 'line_no', type: 'INTEGER', isPrimaryKey: true, isHiddenForReporting: true },
        ];

        await expect(computeMainKey(fields)).resolves.toEqual(['order_id', 'line_no']);
      });

      // Counting by the rest of a composite key merges rows the key keeps distinct.
      it('withholds the whole key when one component is disconnected', async () => {
        const fields = [
          { name: 'order_id', type: 'STRING', isPrimaryKey: true, status: 'DISCONNECTED' },
          { name: 'line_no', type: 'INTEGER', isPrimaryKey: true },
        ];

        await expect(computeMainKey(fields)).resolves.toEqual([]);
      });
    });

    // Same reason as `mainUniqueCountKeyFields` above: resolved against the RAW schema, not
    // `nativeFields`, because a formula may legally reference a field hidden for reporting.
    describe('calculatedFieldIssues', () => {
      async function computeIssues(fields: Array<Record<string, unknown>>) {
        dataMartService.getByIdAndProjectId.mockResolvedValue(
          makeDataMart({
            id: 'dm-1',
            schema: {
              type: 'bigquery-data-mart-schema',
              fields,
            } as unknown as DataMart['schema'],
          })
        );
        relationshipService.findByStorageId.mockResolvedValue([]);
        const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);
        return result.calculatedFieldIssues;
      }

      it('reports a calculated field whose formula references a field the schema no longer has', async () => {
        const fields = [
          { name: 'clicks', type: 'INTEGER' },
          {
            name: 'ctr',
            type: 'FLOAT',
            calculated: {
              formula: '{{ref field="clicks"}} / {{ref field="deleted_field"}}',
              level: 'metric',
            },
          },
        ];

        await expect(computeIssues(fields)).resolves.toEqual([
          { field: 'ctr', missing: ['deleted_field'] },
        ]);
      });

      it('omits a calculated field whose references all resolve', async () => {
        const fields = [
          { name: 'clicks', type: 'INTEGER' },
          {
            name: 'ctr',
            type: 'FLOAT',
            calculated: { formula: '{{ref field="clicks"}}', level: 'metric' },
          },
        ];

        await expect(computeIssues(fields)).resolves.toEqual([]);
      });

      // The case this field exists to get right: `nativeFields` has already stripped a
      // reporting-hidden field, but the raw schema this resolves against still has it, so it
      // must NOT read as missing.
      it('does not flag a reference to a field hidden for reporting as missing', async () => {
        const fields = [
          { name: 'clicks', type: 'INTEGER', isHiddenForReporting: true },
          {
            name: 'ctr',
            type: 'FLOAT',
            calculated: { formula: '{{ref field="clicks"}}', level: 'metric' },
          },
        ];

        await expect(computeIssues(fields)).resolves.toEqual([]);
      });

      // Both halves ride ONE `missing` array on one hard-blocking channel, so the comment rule has
      // to be the same on both: a commented-out reference is not SQL, and greying the metric out
      // for one would apply the rule at random from the analyst's side.
      it('does not flag an own reference that is commented out', async () => {
        const fields = [
          { name: 'clicks', type: 'INTEGER' },
          {
            name: 'ctr',
            type: 'FLOAT',
            calculated: {
              formula: 'SUM({{ref field="clicks"}})\n-- was {{ref field="deleted_field"}}\n',
              level: 'metric',
            },
          },
        ];

        await expect(computeIssues(fields)).resolves.toEqual([]);
      });

      it('reports every calculated field that has an issue, not just the first', async () => {
        const fields = [
          {
            name: 'ctr',
            type: 'FLOAT',
            calculated: { formula: '{{ref field="missing_a"}}', level: 'metric' },
          },
          {
            name: 'cpc',
            type: 'FLOAT',
            calculated: { formula: '{{ref field="missing_b"}}', level: 'metric' },
          },
        ];

        await expect(computeIssues(fields)).resolves.toEqual([
          { field: 'ctr', missing: ['missing_a'] },
          { field: 'cpc', missing: ['missing_b'] },
        ]);
      });

      // A joined reference goes stale in ways an own reference cannot: the join is deleted, or its
      // alias is renamed somewhere this Data Mart's cascade never reaches.
      describe('joined references', () => {
        async function computeJoinedIssues(
          formula: string,
          opts: {
            alias?: string;
            field?: string;
            hidden?: boolean;
            excluded?: boolean;
            calculated?: boolean;
            inaccessible?: boolean;
            ownFields?: Array<Record<string, unknown>>;
          } = {}
        ) {
          if (opts.inaccessible) {
            accessDecisionService.canAccessMany.mockResolvedValue(new Map([['dm-2', false]]));
          }
          dataMartService.getByIdAndProjectId.mockResolvedValue(
            makeDataMart({
              id: 'dm-1',
              blendedFieldsConfig: opts.excluded
                ? { sources: [{ path: opts.alias ?? 'orders', isExcluded: true }] }
                : undefined,
              schema: {
                type: 'bigquery-data-mart-schema',
                fields: [
                  { name: 'cost', type: 'FLOAT' },
                  { name: 'roi', type: 'FLOAT', calculated: { formula, level: 'metric' } },
                  ...(opts.ownFields ?? []),
                ],
              } as unknown as DataMart['schema'],
            })
          );
          relationshipService.findByStorageId.mockResolvedValue([
            makeRelationship({
              id: 'rel-orders',
              targetAlias: opts.alias ?? 'orders',
              targetDataMart: makeDataMart({
                id: 'dm-2',
                title: 'Orders',
                schema: makeSchema([
                  {
                    name: opts.field ?? 'amount',
                    type: 'FLOAT',
                    ...(opts.hidden ? { isHiddenForReporting: true } : {}),
                    ...(opts.calculated
                      ? { calculated: { formula: 'SUM({{ref field="gross"}})', level: 'metric' } }
                      : {}),
                  },
                  { name: 'gross', type: 'FLOAT' },
                ] as never),
              }),
            }),
          ]);
          const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);
          return result.calculatedFieldIssues;
        }

        const JOINED = 'SUM({{ref path="orders" field="amount"}})';

        it('omits a metric whose joined reference resolves', async () => {
          await expect(computeJoinedIssues(JOINED)).resolves.toEqual([]);
        });

        it('reports a joined reference whose alias names no source any more', async () => {
          await expect(computeJoinedIssues(JOINED, { alias: 'renamed_orders' })).resolves.toEqual([
            { field: 'roi', missing: ['orders.amount'] },
          ]);
        });

        // The grandparent case the rename cascade deliberately does not repair: the formula is left
        // pointing at a path that no longer resolves, and this is where the analyst learns that.
        it('reports a nested path whose renamed grandparent segment is stale', async () => {
          await expect(
            computeJoinedIssues('SUM({{ref path="orders.items" field="qty"}})')
          ).resolves.toEqual([{ field: 'roi', missing: ['orders.items.qty'] }]);
        });

        it('reports a joined field gone from the source', async () => {
          await expect(computeJoinedIssues(JOINED, { field: 'total' })).resolves.toEqual([
            { field: 'roi', missing: ['orders.amount'] },
          ]);
        });

        it('reports a joined field hidden from reporting', async () => {
          await expect(computeJoinedIssues(JOINED, { hidden: true })).resolves.toEqual([
            { field: 'roi', missing: ['orders.amount'] },
          ]);
        });

        // Exclusion is curation, not breakage: the join is still built (`buildRelationshipChains`
        // ignores `isIncluded`), the formula still renders, and calling it broken would grey out a
        // metric that works — while an ordinary stored column reference to the same source runs.
        it('does NOT report a source merely excluded from reporting', async () => {
          await expect(computeJoinedIssues(JOINED, { excluded: true })).resolves.toEqual([]);
        });

        it('does not report a joined reference to a calculated field that the report can use', async () => {
          await expect(
            computeJoinedIssues('{{ref path="orders" field="amount"}} * 2', { calculated: true })
          ).resolves.toEqual([]);
        });

        // The report this metric would feed cannot be built for this user at all, so the picker
        // must grey it out rather than offer a metric whose every run 400s on access.
        it('reports a joined reference to a source this user cannot read', async () => {
          await expect(computeJoinedIssues(JOINED, { inaccessible: true })).resolves.toEqual([
            { field: 'roi', missing: ['orders.amount'] },
          ]);
        });

        it('reports a metric whose own dependency reads a source this user cannot read', async () => {
          const roiPct = {
            name: 'roi_pct',
            type: 'FLOAT',
            calculated: { formula: '{{ref field="roi"}} * 100', level: 'metric' },
          };

          await expect(
            computeJoinedIssues(JOINED, { inaccessible: true, ownFields: [roiPct] })
          ).resolves.toEqual([
            { field: 'roi', missing: ['orders.amount'] },
            { field: 'roi_pct', missing: ['orders.amount'] },
          ]);
        });

        it('does not report a joined reference that is commented out', async () => {
          await expect(
            computeJoinedIssues(
              'SUM({{ref field="cost"}})\n-- {{ref path="gone" field="amount"}}\n'
            )
          ).resolves.toEqual([]);
        });

        it('reports the own and joined halves of one formula together', async () => {
          await expect(
            computeJoinedIssues(
              '{{ref field="deleted_field"}} * SUM({{ref path="gone" field="amount"}})'
            )
          ).resolves.toEqual([{ field: 'roi', missing: ['deleted_field', 'gone.amount'] }]);
        });
      });
    });

    it('should expose nativeDescription and availableSources[i].description for the reporting UI', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({
          id: 'dm-1',
          description: 'Root data mart description',
        })
      );

      const relationship = makeRelationship({
        id: 'rel-1',
        targetAlias: 'orders',
        targetDataMart: makeDataMart({
          id: 'dm-2',
          title: 'Orders',
          description: 'Linked orders data mart',
          schema: makeSchema([{ name: 'revenue', type: 'FLOAT' }]),
        }),
      });

      relationshipService.findByStorageId.mockResolvedValue([relationship]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      expect(result.nativeDescription).toBe('Root data mart description');
      expect(result.availableSources).toHaveLength(1);
      expect(result.availableSources[0].description).toBe('Linked orders data mart');
    });

    it('should return undefined descriptions when data marts have no description set', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-1' }));

      const relationship = makeRelationship({
        id: 'rel-1',
        targetAlias: 'orders',
        targetDataMart: makeDataMart({
          id: 'dm-2',
          title: 'Orders',
          schema: makeSchema([{ name: 'revenue', type: 'FLOAT' }]),
        }),
      });

      relationshipService.findByStorageId.mockResolvedValue([relationship]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      expect(result.nativeDescription).toBeUndefined();
      expect(result.availableSources[0].description).toBeUndefined();
    });

    // The effective join description resolves like `alias`: the per-node override wins, the
    // relationship-level description is the inherited default — so the SAME relationship reached
    // through different join paths can explain each path's own business context.
    it('resolves joinDescription per node: override wins, relationship description is inherited', async () => {
      const config: BlendedFieldsConfig = {
        sources: [
          {
            path: 'orders.items',
            alias: 'Items',
            description: 'Line items of orders placed by this customer',
          },
        ],
      };
      dataMartService.getByIdAndProjectId.mockResolvedValue(
        makeDataMart({ id: 'dm-1', blendedFieldsConfig: config })
      );

      const itemsDm = makeDataMart({
        id: 'dm-3',
        title: 'Items',
        schema: makeSchema([{ name: 'sku', type: 'STRING' }]),
      });
      const ordersDm = makeDataMart({
        id: 'dm-2',
        title: 'Orders',
        schema: makeSchema([{ name: 'revenue', type: 'FLOAT' }]),
      });
      relationshipService.findByStorageId.mockResolvedValue([
        makeRelationship({
          id: 'rel-1',
          targetAlias: 'orders',
          description: 'Orders placed by this customer',
          targetDataMart: ordersDm,
        }),
        makeRelationship({
          id: 'rel-2',
          targetAlias: 'items',
          description: 'Items belonging to an order',
          sourceDataMart: ordersDm,
          targetDataMart: itemsDm,
        }),
      ]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      const byPath = new Map(result.availableSources.map(s => [s.aliasPath, s]));
      // No override on the direct join → the relationship-level description is inherited.
      expect(byPath.get('orders')?.joinDescription).toBe('Orders placed by this customer');
      // The transitive node's override wins over its relationship's description.
      expect(byPath.get('orders.items')?.joinDescription).toBe(
        'Line items of orders placed by this customer'
      );
    });

    it('leaves joinDescription undefined when neither an override nor a relationship description is set', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-1' }));
      relationshipService.findByStorageId.mockResolvedValue([
        makeRelationship({
          id: 'rel-1',
          targetAlias: 'orders',
          targetDataMart: makeDataMart({
            id: 'dm-2',
            title: 'Orders',
            schema: makeSchema([{ name: 'revenue', type: 'FLOAT' }]),
          }),
        }),
      ]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      expect(result.availableSources[0].joinDescription).toBeUndefined();
    });

    it('should return blended fields from multiple relationships to the same target DM with different aliases', async () => {
      dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-1' }));

      const targetSchema = makeSchema([
        { name: 'revenue', type: 'FLOAT' },
        { name: 'country', type: 'STRING' },
      ]);
      const targetDm = makeDataMart({
        id: 'dm-2',
        title: 'Orders DM',
        schema: targetSchema,
      });

      const rel1 = makeRelationship({
        id: 'rel-1',
        targetAlias: 'orders',
        targetDataMart: targetDm,
      });

      const rel2 = makeRelationship({
        id: 'rel-2',
        targetAlias: 'orders_v2',
        targetDataMart: targetDm,
      });

      relationshipService.findByStorageId.mockResolvedValue([rel1, rel2]);

      const result = await service.computeBlendableSchema('dm-1', 'project-1', defaultAccessor);

      // Both aliases should produce fields independently
      expect(result.blendedFields).toHaveLength(4);
      expect(result.blendedFields[0].name).toBe('orders__revenue');
      expect(result.blendedFields[1].name).toBe('orders__country');
      expect(result.blendedFields[2].name).toBe('orders_v2__revenue');
      expect(result.blendedFields[3].name).toBe('orders_v2__country');
    });

    describe('reporting access cascade', () => {
      // Tree: A → B, A → D, B → C. USE access denied on dm-b only.
      // Expected: b=false (direct deny), b.c=false (cascade), d=true (sibling unaffected).
      let result: Awaited<ReturnType<typeof service.computeBlendableSchema>>;

      beforeEach(async () => {
        dataMartService.getByIdAndProjectId.mockResolvedValue(makeDataMart({ id: 'dm-a' }));

        const relAtoB = makeRelationship({
          id: 'rel-ab',
          targetAlias: 'b',
          sourceDataMart: makeDataMart({ id: 'dm-a' }),
          targetDataMart: makeDataMart({
            id: 'dm-b',
            schema: makeSchema([{ name: 'b_field', type: 'STRING' }]),
          }),
        });
        const relBtoC = makeRelationship({
          id: 'rel-bc',
          targetAlias: 'c',
          sourceDataMart: makeDataMart({ id: 'dm-b' }),
          targetDataMart: makeDataMart({
            id: 'dm-c',
            schema: makeSchema([{ name: 'c_field', type: 'STRING' }]),
          }),
        });
        const relAtoD = makeRelationship({
          id: 'rel-ad',
          targetAlias: 'd',
          sourceDataMart: makeDataMart({ id: 'dm-a' }),
          targetDataMart: makeDataMart({
            id: 'dm-d',
            schema: makeSchema([{ name: 'd_field', type: 'STRING' }]),
          }),
        });
        relationshipService.findByStorageId.mockResolvedValue([relAtoB, relBtoC, relAtoD]);

        const accessDecisionService = (
          service as unknown as {
            accessDecisionService: jest.Mocked<{ canAccessMany: jest.Mock }>;
          }
        ).accessDecisionService;
        accessDecisionService.canAccessMany.mockImplementationOnce(
          async (_uid, _roles, _type, ids: string[]) => {
            const denied = new Set(['dm-b']);
            return new Map(ids.map(id => [id, !denied.has(id)]));
          }
        );

        result = await service.computeBlendableSchema('dm-a', 'project-1', defaultAccessor);
      });

      function flag(aliasPath: string): boolean | undefined {
        return result.availableSources.find(s => s.aliasPath === aliasPath)
          ?.isAccessibleForReporting;
      }

      it('denies the directly-inaccessible ancestor', () => {
        expect(flag('b')).toBe(false);
      });

      it('cascades denial onto the descendant subtree', () => {
        expect(flag('b.c')).toBe(false);
      });

      it('leaves a sibling branch with its own access untouched', () => {
        expect(flag('d')).toBe(true);
      });
    });
  });

  describe('details of a joined Data Mart that the member cannot use', () => {
    // main → open → closed → below, and main → closed2; the member cannot use closed and closed2.
    const useTree = async (limit: number, blendedFieldsConfig?: object) => {
      const mart = (id: string, name = id) =>
        makeDataMart({
          id,
          title: `Title of ${name}`,
          description: `Text of ${name}`,
          schema: makeSchema([
            { name: 'id', type: 'STRING', isPrimaryKey: true, description: `Text of ${name}.id` },
            { name: 'parent', type: 'STRING' },
            { name: 'secret', type: 'STRING', isHiddenForReporting: true },
          ] as never),
        });
      const main = { ...mart('main'), blendedFieldsConfig } as DataMart;
      const join = (source: string, target: string) =>
        makeRelationship({
          id: `${source}-${target}`,
          targetAlias: target,
          description: `Join of ${source} and ${target}`,
          // Not the primary key of the source, so the join multiplies its rows.
          joinConditions: [{ sourceFieldName: 'parent', targetFieldName: 'id' }],
          sourceDataMart: mart(source),
          targetDataMart: mart(target),
        });
      dataMartService.getByIdAndProjectId.mockResolvedValue(main);
      relationshipService.findByStorageId.mockResolvedValue([
        join('main', 'open'),
        join('open', 'closed'),
        join('closed', 'below'),
        join('main', 'closed2'),
      ]);
      accessDecisionService.canAccessMany.mockImplementation(
        async (_userId, _roles, _type, ids) =>
          new Map(ids.map(id => [id, !id.startsWith('closed')] as const))
      );
      const module = await Test.createTestingModule({
        providers: [
          BlendableSchemaService,
          { provide: DataMartRelationshipService, useValue: relationshipService },
          { provide: DataMartService, useValue: dataMartService },
          { provide: AccessDecisionService, useValue: accessDecisionService },
          { provide: JOIN_PATH_LIMIT, useValue: limit },
          {
            provide: FORMULA_FUNCTION_DIALECT_RESOLVER,
            useFactory: createFormulaFunctionDialectRegistry,
          },
        ],
      }).compile();
      return module.get(BlendableSchemaService);
    };
    const details = { omitInaccessibleDetails: true };
    const compute = (tree: BlendableSchemaService, options: object = details) =>
      tree.computeBlendableSchema('main', 'project-1', defaultAccessor, options);
    const textsOf = (sources: AvailableSourceDto[]) =>
      Object.fromEntries(sources.map(s => [s.aliasPath, [s.description, s.joinDescription]]));

    it('omits the texts of its owner and keeps the texts of a Data Mart that the member can use', async () => {
      const schema = await compute(await useTree(MAX_JOIN_PATHS));

      expect(textsOf(schema.availableSources)).toEqual({
        open: ['Text of open', 'Join of main and open'],
        'open.closed': [undefined, 'Join of open and closed'],
        'open.closed.below': [undefined, undefined],
        closed2: [undefined, 'Join of main and closed2'],
      });
      expect(
        schema.blendedFields.filter(f => f.description).map(f => [f.name, f.description])
      ).toEqual([['open__id', 'Text of open.id']]);
      expect(schema.blendedFields.map(f => f.name)).toContain('open_closed__id');
    });

    it('keeps the join text that the main Data Mart has', async () => {
      const tree = await useTree(MAX_JOIN_PATHS, {
        sources: [
          { path: 'open.closed.below', alias: 'Below', description: 'Text of the main one' },
        ],
      });

      const schema = await compute(tree);

      expect(textsOf(schema.availableSources)['open.closed.below']).toEqual([
        undefined,
        'Text of the main one',
      ]);
    });

    it('omits its key columns and keeps those of a Data Mart that the member can use', async () => {
      const schema = await compute(await useTree(MAX_JOIN_PATHS));

      expect(
        schema.availableSources.map(s => [
          s.aliasPath,
          s.uniqueCountKeyFields,
          s.mainGrainKeyFields,
        ])
      ).toEqual([
        ['open', ['id'], ['parent']],
        ['open.closed', [], ['parent']],
        ['open.closed.below', [], ['parent']],
        ['closed2', [], ['parent']],
      ]);
    });

    it('keeps every detail for a reader that does not ask to omit them', async () => {
      const schema = await compute(await useTree(MAX_JOIN_PATHS), {});

      expect(textsOf(schema.availableSources)['open.closed.below']).toEqual([
        'Text of below',
        'Join of closed and below',
      ]);
      expect(schema.availableSources.every(s => s.uniqueCountKeyFields.length === 1)).toBe(true);
    });

    it('omits the names that it hides for every reader, and keeps those of Join Settings', async () => {
      const tree = await useTree(MAX_JOIN_PATHS, {
        sources: [{ path: 'closed2', alias: 'Closed', fields: { parent: { isHidden: true } } }],
      });

      for (const options of [details, {}]) {
        const { hiddenFieldNames } = await compute(tree, options);
        expect(hiddenFieldNames).toEqual(['secret', 'open__secret', 'closed2__parent']);
      }
    });

    it.each([0, MAX_JOIN_PATHS])('does so in each operation (join path limit %d)', async limit => {
      const tree = await useTree(limit);
      const answers = [
        await compute(tree, { ...details, lazyRootLevel: true }),
        await compute(tree, {
          ...details,
          scope: { columnNames: ['open_closed__id'], aliasPaths: ['closed2', 'open.closed.below'] },
          scopeInFullMode: true,
        }),
        ...(await Promise.all(
          ['', 'open', 'open.closed'].map(path =>
            tree.getJoinPathChildren('main', 'project-1', defaultAccessor, { ...details, path })
          )
        )),
        await tree.searchJoinPaths('main', 'project-1', defaultAccessor, {
          ...details,
          query: 'closed',
        }),
      ];

      for (const answer of answers) {
        expect(JSON.stringify(answer)).not.toMatch(
          /Text of (closed|below)|Join of closed|closed2?__secret|below__secret/
        );
      }
      expect(JSON.stringify(answers)).toContain('Title of closed2');
    });
  });

  describe('joined calculated fields', () => {
    const mart = (id: string, fields: object[], overrides: Partial<DataMart> = {}) =>
      makeDataMart({
        id,
        title: id,
        schema: makeSchema([{ name: 'id', type: 'STRING' }, ...fields] as never),
        ...overrides,
      });
    const join = (alias: string, source: DataMart, target: DataMart) =>
      makeRelationship({
        id: `rel-${alias}`,
        targetAlias: alias,
        joinConditions: [{ sourceFieldName: 'id', targetFieldName: 'id' }],
        sourceDataMart: source,
        targetDataMart: target,
      });
    const calculated = (name: string, formula: string, level = 'metric') => ({
      name,
      type: 'INTEGER',
      calculated: { formula, level },
    });

    // main → users → orgs; `users.org_count` reads `users.orgs`.
    const useTree = (
      options: { inaccessible?: string[]; draftOrgs?: boolean; mainFields?: object[] } = {}
    ) => {
      const main = mart('dm-main', options.mainFields ?? []);
      const users = mart('dm-users', [
        { name: 'amount', type: 'INTEGER' },
        calculated('double_amount', '{{ref field="amount"}} * 2', 'column'),
        calculated('total', 'SUM({{ref field="amount"}})'),
        calculated('org_count', 'COUNT({{ref path="orgs" field="id"}})'),
        {
          ...calculated('secret_total', 'SUM({{ref field="amount"}})'),
          isHiddenForReporting: true,
        },
      ]);
      const orgs = mart('dm-orgs', [], options.draftOrgs ? { status: DataMartStatus.DRAFT } : {});
      dataMartService.getByIdAndProjectId.mockResolvedValue(main);
      relationshipService.findByStorageId.mockResolvedValue([
        join('users', main, users),
        join('orgs', users, orgs),
      ]);
      accessDecisionService.canAccessMany.mockImplementation(
        async (_userId, _roles, _type, ids) =>
          new Map(ids.map(id => [id, !options.inaccessible?.includes(id)] as const))
      );
    };
    const usersFields = (fields: BlendedFieldDto[]) =>
      Object.fromEntries(
        fields.filter(f => f.aliasPath === 'users').map(f => [f.originalFieldName, f])
      );
    const INACCESSIBLE_ORGS =
      '`users.org_count` reads `users.orgs`, a joined Data Mart that you cannot use in reports.';

    it('publishes the level of each joined calculated field and leaves a hidden one out', async () => {
      useTree();

      const result = await service.computeBlendableSchema('dm-main', 'project-1', defaultAccessor);
      const users = usersFields(result.blendedFields);

      expect(Object.keys(users)).toEqual(['id', 'amount', 'double_amount', 'total', 'org_count']);
      expect(users.amount.calculated).toBeUndefined();
      expect(users.double_amount).toMatchObject({
        isCalculated: true,
        calculated: { level: 'column' },
        type: 'INTEGER',
        aggregateFunction: 'SUM',
        postJoinAggregations: users.amount.postJoinAggregations,
      });
      expect(users.total).toMatchObject({
        isCalculated: true,
        calculated: { level: 'metric', rollupAggregations: [] },
        type: 'INTEGER',
        postJoinAggregations: [],
      });
      expect(users.org_count.calculated).toEqual({ level: 'metric', rollupAggregations: [] });
      expect(
        result.blendedFields.filter(f => f.unavailableReason !== undefined).map(f => f.name)
      ).toEqual([]);
    });

    it('gives a reason to a metric that reads a joined Data Mart the user cannot use', async () => {
      useTree({ inaccessible: ['dm-orgs'] });

      const result = await service.computeBlendableSchema('dm-main', 'project-1', defaultAccessor);
      const users = usersFields(result.blendedFields);

      expect(users.org_count.unavailableReason).toBe(INACCESSIBLE_ORGS);
      expect(users.total.unavailableReason).toBeUndefined();
      expect(users.double_amount.unavailableReason).toBeUndefined();
    });

    it('gives the same reason on the lazy root, a join path level and a join path search', async () => {
      useTree({ inaccessible: ['dm-orgs'] });
      const lazy = await serviceWithLimit(0);

      const root = await lazy.computeBlendableSchema('dm-main', 'project-1', defaultAccessor, {
        lazyRootLevel: true,
      });
      const level = await lazy.getJoinPathChildren('dm-main', 'project-1', defaultAccessor, {
        path: '',
      });
      const search = await lazy.searchJoinPaths('dm-main', 'project-1', defaultAccessor, {
        query: 'org_count',
      });

      expect(root.joinPathMode).toBe('lazy');
      expect(usersFields(root.blendedFields).org_count.unavailableReason).toBe(INACCESSIBLE_ORGS);
      expect(usersFields(level.blendedFields).org_count.unavailableReason).toBe(INACCESSIBLE_ORGS);
      expect(search.hits.map(hit => hit.fields.map(f => f.unavailableReason))).toEqual([
        [INACCESSIBLE_ORGS],
      ]);
      expect(usersFields(level.blendedFields).total.unavailableReason).toBeUndefined();
    });

    it('does not let a draft target make a joined calculated field available', async () => {
      useTree({ draftOrgs: true });
      const DRAFT_ORGS =
        '`users.org_count` reads `users.orgs`, a join path that this report cannot use.';

      const result = await service.computeBlendableSchema('dm-main', 'project-1', defaultAccessor, {
        includeDraftTargets: true,
      });
      const level = await service.getJoinPathChildren('dm-main', 'project-1', defaultAccessor, {
        path: '',
        includeDraftTargets: true,
      });

      expect(result.availableSources.map(s => s.aliasPath)).toEqual(['users', 'users.orgs']);
      expect(usersFields(result.blendedFields).org_count.unavailableReason).toBe(DRAFT_ORGS);
      expect(usersFields(level.blendedFields).org_count.unavailableReason).toBe(DRAFT_ORGS);
    });

    describe('calculatedFieldIssues', () => {
      const MAIN_FORMULAS = [
        calculated('rows', 'SUM({{ref path="users" field="double_amount"}})'),
        calculated('reach', '{{ref path="users" field="total"}} * 2'),
        calculated('orgs_seen', '{{ref path="users" field="org_count"}} + 1'),
      ];

      it('reports a formula that reads an unavailable joined calculated field', async () => {
        useTree({ inaccessible: ['dm-orgs'], mainFields: MAIN_FORMULAS });

        const result = await service.computeBlendableSchema(
          'dm-main',
          'project-1',
          defaultAccessor
        );

        expect(result.calculatedFieldIssues).toEqual([
          { field: 'orgs_seen', missing: ['users.org_count'] },
        ]);
      });

      // `total` is a metric of Users, so the save-time rule refuses an aggregation over it.
      it('reports a formula that reads a joined field where its level does not allow', async () => {
        useTree({
          mainFields: [calculated('summed', 'SUM({{ref path="users" field="total"}})')],
        });

        const result = await service.computeBlendableSchema(
          'dm-main',
          'project-1',
          defaultAccessor
        );

        expect(result.calculatedFieldIssues).toEqual([
          { field: 'summed', missing: ['users.total'] },
        ]);
      });

      it('reports it when a draft target is returned too', async () => {
        useTree({ draftOrgs: true, mainFields: MAIN_FORMULAS });

        const result = await service.computeBlendableSchema(
          'dm-main',
          'project-1',
          defaultAccessor,
          { includeDraftTargets: true }
        );

        expect(result.calculatedFieldIssues).toEqual([
          { field: 'orgs_seen', missing: ['users.org_count'] },
        ]);
      });
    });

    it('pulls the join path that a scoped joined formula reads into a lazy schema', async () => {
      useTree();
      const lazy = await serviceWithLimit(0);

      const result = await lazy.computeBlendableSchema('dm-main', 'project-1', defaultAccessor, {
        scope: { columnNames: ['users__org_count'], aliasPaths: [] },
      });

      expect(result.joinPathMode).toBe('lazy');
      expect(result.availableSources.map(s => s.aliasPath)).toEqual(['users', 'users.orgs']);
      expect(usersFields(result.blendedFields).org_count.unavailableReason).toBeUndefined();
    });

    it('expands a field that reads only its own Data Mart once per Data Mart, and a field that reads a join per path', async () => {
      const main = mart('dm-main', []);
      const users = mart('dm-users', [
        { name: 'amount', type: 'INTEGER' },
        calculated('double_amount', '{{ref field="amount"}} * 2', 'column'),
        calculated('total', 'SUM({{ref field="amount"}})'),
        calculated('org_count', 'COUNT({{ref path="orgs" field="id"}})'),
      ]);
      dataMartService.getByIdAndProjectId.mockResolvedValue(main);
      relationshipService.findByStorageId.mockResolvedValue([
        join('users', main, users),
        join('staff', main, users),
        join('orgs', users, mart('dm-orgs', [])),
      ]);
      accessDecisionService.canAccessMany.mockImplementation(
        async (_userId, _roles, _type, ids) => new Map(ids.map(id => [id, id !== 'dm-orgs']))
      );
      const expand = jest.mocked(expandJoinedCalculatedField);
      expand.mockClear();

      const result = await service.computeBlendableSchema('dm-main', 'project-1', defaultAccessor);

      expect(expand.mock.calls.map(([path, field]) => `${path}.${field}`)).toEqual([
        'users.double_amount',
        'users.total',
        'users.org_count',
        'staff.org_count',
      ]);
      expect(
        result.blendedFields.filter(f => f.calculated).map(f => [f.name, f.unavailableReason])
      ).toEqual([
        ['users__double_amount', undefined],
        ['users__total', undefined],
        ['users__org_count', INACCESSIBLE_ORGS],
        ['staff__double_amount', undefined],
        ['staff__total', undefined],
        [
          'staff__org_count',
          '`staff.org_count` reads `staff.orgs`, a joined Data Mart that you cannot use in reports.',
        ],
      ]);
    });

    // users.reach inlines orgs.member_total, which reads orgs.members: a second pass finds that path.
    it('pulls the paths that an inlined joined metric reads into a lazy schema', async () => {
      const main = mart('dm-main', []);
      const users = mart('dm-users', [
        calculated('reach', '{{ref path="orgs" field="member_total"}} * 2'),
      ]);
      const orgs = mart('dm-orgs', [
        calculated('member_total', 'COUNT({{ref path="members" field="id"}})'),
      ]);
      dataMartService.getByIdAndProjectId.mockResolvedValue(main);
      relationshipService.findByStorageId.mockResolvedValue([
        join('users', main, users),
        join('orgs', users, orgs),
        join('members', orgs, mart('dm-members', [])),
      ]);
      const lazy = await serviceWithLimit(0);

      const result = await lazy.computeBlendableSchema('dm-main', 'project-1', defaultAccessor, {
        scope: { columnNames: ['users__reach'], aliasPaths: [] },
      });

      expect(result.availableSources.map(s => s.aliasPath)).toEqual([
        'users',
        'users.orgs',
        'users.orgs.members',
      ]);
      expect(usersFields(result.blendedFields).reach.unavailableReason).toBeUndefined();
    });

    it('joinedFormulaTree gives each join path its raw fields and its access', async () => {
      useTree({ inaccessible: ['dm-orgs'] });
      const schema = await service.computeBlendableSchema('dm-main', 'project-1', defaultAccessor);

      const tree = await service.joinedFormulaTree('dm-main', 'project-1', schema);

      expect(tree.rawFieldsByPath.get('users')?.map(f => f.name)).toContain('secret_total');
      expect(tree.index.get('users')?.isAccessible).toBe(true);
      expect(tree.index.get('users.orgs')?.isAccessible).toBe(false);
      expect(tree.isAggregateFunction('SUM')).toBe(true);
      expect(tree.isAggregateFunction('UPPER')).toBe(false);
      expect(tree.storageType).toBe(DataStorageType.GOOGLE_BIGQUERY);
    });
  });
});

describe('resolveBlendableSchemaAccessor', () => {
  function makeFacade(getProjectMemberOrThrowImpl: jest.Mock): IdpProjectionsFacade {
    return {
      getProjectMemberOrThrow: getProjectMemberOrThrowImpl,
    } as unknown as IdpProjectionsFacade;
  }

  it('returns the resolved role when the user is still a project member', async () => {
    const facade = makeFacade(jest.fn().mockResolvedValue({ userId: 'user-1', role: 'editor' }));

    const accessor = await resolveBlendableSchemaAccessor(facade, 'project-1', 'user-1');

    expect(accessor).toEqual({ userId: 'user-1', roles: ['editor'] });
  });

  it('throws BusinessViolationException when the user is no longer a project member', async () => {
    const facade = makeFacade(jest.fn().mockResolvedValue(undefined));

    await expect(
      resolveBlendableSchemaAccessor(facade, 'project-1', 'removed-user')
    ).rejects.toBeInstanceOf(BusinessViolationException);
  });

  it('includes userId and projectId in the exception details', async () => {
    const facade = makeFacade(jest.fn().mockResolvedValue(undefined));

    try {
      await resolveBlendableSchemaAccessor(facade, 'project-1', 'removed-user');
      fail('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(BusinessViolationException);
      expect((err as BusinessViolationException).errorDetails).toMatchObject({
        userId: 'removed-user',
        projectId: 'project-1',
      });
    }
  });
});

describe('flattenSchemaFields', () => {
  it('keeps a repeated scalar parent with its ARRAY comparison type', () => {
    expect(
      flattenSchemaFields([{ name: 'tags', type: 'STRING', mode: 'REPEATED' }] as never)
    ).toEqual([expect.objectContaining({ name: 'tags', type: 'ARRAY<STRING>' })]);
  });

  it('keeps a repeated record parent but does not expose its descendants', () => {
    expect(
      flattenSchemaFields([
        {
          name: 'items',
          type: 'RECORD',
          mode: 'REPEATED',
          fields: [{ name: 'sku', type: 'STRING', mode: 'NULLABLE' }],
        },
      ] as never)
    ).toEqual([expect.objectContaining({ name: 'items', type: 'ARRAY<RECORD>' })]);
  });

  it('keeps a typed array parent but does not expose its descendants', () => {
    expect(
      flattenSchemaFields([
        {
          name: 'items',
          type: 'ARRAY<STRUCT<sku STRING>>',
          fields: [{ name: 'sku', type: 'STRING' }],
        },
      ] as never)
    ).toEqual([expect.objectContaining({ name: 'items', type: 'ARRAY<STRUCT<sku STRING>>' })]);
  });

  it('keeps a nullable record scalar child', () => {
    expect(
      flattenSchemaFields([
        {
          name: 'address',
          type: 'RECORD',
          mode: 'NULLABLE',
          fields: [{ name: 'city', type: 'STRING', mode: 'NULLABLE' }],
        },
      ] as never)
    ).toEqual([expect.objectContaining({ name: 'address.city', type: 'STRING' })]);
  });

  it('flattenSchemaFields keeps a calculated field', () => {
    const flat = flattenSchemaFields([
      {
        name: 'ctr',
        type: 'FLOAT',
        status: DataMartSchemaFieldStatus.DISCONNECTED,
        calculated: { formula: 'SUM({{ref field="clicks"}})', level: 'metric' },
      },
    ] as never);
    expect(flat.map(f => f.name)).toEqual(['ctr']);
  });

  it('still drops a plain DISCONNECTED field', () => {
    const flat = flattenSchemaFields([
      { name: 'gone', type: 'STRING', status: DataMartSchemaFieldStatus.DISCONNECTED },
    ] as never);
    expect(flat).toEqual([]);
  });

  it('includes a nested DISCONNECTED field when requested', () => {
    const fields = [
      {
        name: 'record',
        type: 'RECORD',
        status: DataMartSchemaFieldStatus.CONNECTED,
        fields: [
          {
            name: 'gone',
            type: 'STRING',
            status: DataMartSchemaFieldStatus.DISCONNECTED,
          },
        ],
      },
    ] as never;

    expect(flattenSchemaFields(fields)).toEqual([]);
    expect(flattenSchemaFields(fields, '', true).map(field => field.name)).toEqual(['record.gone']);
  });
});
