import { DataMartService } from './data-mart.service';
import { DataStorageType } from '../data-storage-types/enums/data-storage-type.enum';
import { DataMart } from '../entities/data-mart.entity';
import {
  DataSource,
  EntitySchema,
  SelectQueryBuilder,
  type Logger,
  type Repository,
} from 'typeorm';
import { ConnectorState } from '../entities/connector-state.entity';
import { Context } from '../entities/context.entity';
import { DataMartBusinessOwner } from '../entities/data-mart-business-owner.entity';
import { DataMartContext } from '../entities/data-mart-context.entity';
import { DataMartRelationship } from '../entities/data-mart-relationship.entity';
import { DataMartTechnicalOwner } from '../entities/data-mart-technical-owner.entity';
import { DataStorageCredential } from '../entities/data-storage-credential.entity';
import { DataStorage } from '../entities/data-storage.entity';
import { MemberRoleContext } from '../entities/member-role-context.entity';
import { StorageContext } from '../entities/storage-context.entity';
import { StorageOwner } from '../entities/storage-owner.entity';
import { OwnerFilter } from '../enums/owner-filter.enum';
import { DataMartStatus } from '../enums/data-mart-status.enum';
import { RoleScope } from '../enums/role-scope.enum';
import { DataMartIcon } from '../enums/data-mart-icon.enum';
import { DataMartDefinitionType } from '../enums/data-mart-definition-type.enum';

function makeDataMart(overrides: Partial<DataMart> = {}): DataMart {
  return {
    id: 'dm-1',
    projectId: 'proj-1',
    storage: { type: DataStorageType.GOOGLE_BIGQUERY },
    schema: null,
    schemaActualizedAt: undefined,
    ...overrides,
  } as unknown as DataMart;
}

describe('DataMartService schema actualization', () => {
  let repository: {
    findOne: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
    manager: { connection: { options: { type: string } } };
  };
  let schemaProvider: { getActualDataMartSchema: jest.Mock };
  let schemaMerger: { mergeSchemas: jest.Mock };
  let searchIndexInvalidation: { scheduleDataMartSchemaChanged: jest.Mock };
  let service: DataMartService;

  beforeEach(() => {
    repository = {
      findOne: jest.fn(),
      save: jest.fn(async (dataMart: DataMart) => dataMart),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      manager: { connection: { options: { type: 'mysql' } } },
    };
    schemaProvider = {
      getActualDataMartSchema: jest.fn().mockResolvedValue({ fields: [{ name: 'amount' }] }),
    };
    schemaMerger = {
      mergeSchemas: jest.fn().mockResolvedValue({ fields: [{ name: 'amount' }] }),
    };
    searchIndexInvalidation = {
      scheduleDataMartSchemaChanged: jest.fn().mockResolvedValue(undefined),
    };
    service = new DataMartService(
      repository as any,
      schemaProvider as any,
      schemaMerger as any,
      searchIndexInvalidation as any
    );
  });

  it('schedules search invalidation after saving an actualized schema', async () => {
    const dataMart = makeDataMart();
    repository.findOne.mockResolvedValue(dataMart);

    await service.actualizeSchema('dm-1', 'proj-1');

    expect(schemaProvider.getActualDataMartSchema).toHaveBeenCalledWith(dataMart);
    expect(schemaMerger.mergeSchemas).toHaveBeenCalledWith(DataStorageType.GOOGLE_BIGQUERY, null, {
      fields: [{ name: 'amount' }],
    });
    expect(repository.save).toHaveBeenCalledWith(dataMart);
    expect(searchIndexInvalidation.scheduleDataMartSchemaChanged).toHaveBeenCalledWith(
      'dm-1',
      'proj-1'
    );
  });

  /**
   * The interleaving this forces (H6): the analyst's schema save commits WHILE the warehouse
   * round trip is in flight. Actualization is a refresh, not a redefinition, so the merge base
   * has to be the row as it stands after that round trip — merging onto the copy the caller
   * loaded before it writes the analyst's new formula back out of existence.
   */
  it('merges onto the schema as it stands after the warehouse round trip', async () => {
    const dataMart = makeDataMart({ schema: { fields: [{ name: 'amount' }] } as never });
    const schemaTheAnalystJustSaved = {
      fields: [{ name: 'amount' }, { name: 'margin', calculated: { formula: 'x' } }],
    };
    repository.findOne.mockResolvedValue(dataMart);
    schemaProvider.getActualDataMartSchema.mockImplementation(async () => {
      repository.findOne.mockResolvedValue({ ...dataMart, schema: schemaTheAnalystJustSaved });
      return { fields: [{ name: 'amount' }] };
    });

    await service.actualizeSchema('dm-1', 'proj-1');

    expect(schemaMerger.mergeSchemas).toHaveBeenCalledWith(
      DataStorageType.GOOGLE_BIGQUERY,
      schemaTheAnalystJustSaved,
      { fields: [{ name: 'amount' }] }
    );
  });

  it('does not save or invalidate when schema is still fresh', async () => {
    const dataMart = makeDataMart({ schemaActualizedAt: new Date() });
    repository.findOne.mockResolvedValue(dataMart);

    await service.actualizeSchemaIfExpired('dm-1', 'proj-1', 60_000);

    expect(schemaProvider.getActualDataMartSchema).not.toHaveBeenCalled();
    expect(repository.save).not.toHaveBeenCalled();
    expect(searchIndexInvalidation.scheduleDataMartSchemaChanged).not.toHaveBeenCalled();
  });

  it('does not fail schema actualization when search invalidation fails', async () => {
    const dataMart = makeDataMart();
    repository.findOne.mockResolvedValue(dataMart);
    searchIndexInvalidation.scheduleDataMartSchemaChanged.mockRejectedValue(
      new Error('queue down')
    );
    const warnSpy = jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);

    await expect(service.actualizeSchema('dm-1', 'proj-1')).resolves.toBe(dataMart);

    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('queue down'));
    warnSpy.mockRestore();
  });

  it('saves the actualized schema with the metadata a referenced Data Mart passes down', async () => {
    const dataMart = makeDataMart();
    repository.findOne.mockResolvedValue(dataMart);
    const inherited = { fields: [{ name: 'amount', alias: 'Amount', inheritedFrom: {} }] };
    const schemaInheritance = {
      applyInheritance: jest.fn().mockResolvedValue({ schema: inherited, changed: true }),
    };
    service = new DataMartService(
      repository as any,
      schemaProvider as any,
      schemaMerger as any,
      searchIndexInvalidation as any,
      schemaInheritance as any
    );

    await service.actualizeSchema('dm-1', 'proj-1');

    expect(schemaInheritance.applyInheritance).toHaveBeenCalledWith(dataMart, {
      fields: [{ name: 'amount' }],
    });
    expect(repository.save).toHaveBeenCalledWith(expect.objectContaining({ schema: inherited }));
  });

  it('still actualizes the schema when inherited metadata cannot be loaded', async () => {
    const dataMart = makeDataMart();
    repository.findOne.mockResolvedValue(dataMart);
    const schemaInheritance = {
      applyInheritance: jest.fn().mockRejectedValue(new Error('database is down')),
    };
    service = new DataMartService(
      repository as any,
      schemaProvider as any,
      schemaMerger as any,
      searchIndexInvalidation as any,
      schemaInheritance as any
    );
    const warnSpy = jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);

    await expect(service.actualizeSchema('dm-1', 'proj-1')).resolves.toBe(dataMart);

    expect(repository.save).toHaveBeenCalledWith(
      expect.objectContaining({ schema: { fields: [{ name: 'amount' }] } })
    );
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('database is down'));
    warnSpy.mockRestore();
  });

  it('matches SQLite timestamps stored without milliseconds during the conditional update', async () => {
    const entitySchema = new EntitySchema<{ id: string; modifiedAt: Date; value: string }>({
      name: 'ConditionalUpdateTest',
      tableName: 'conditional_update_test',
      columns: {
        id: { type: String, primary: true },
        modifiedAt: { type: Date },
        value: { type: String },
      },
    });
    const dataSource = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [entitySchema],
      synchronize: true,
    });

    await dataSource.initialize();
    try {
      await dataSource.query(
        "INSERT INTO conditional_update_test (id, modifiedAt, value) VALUES ('dm-1', '2026-07-14 10:00:00', 'old')"
      );
      const sqliteRepository = dataSource.getRepository(entitySchema);
      const sqliteService = new DataMartService(
        sqliteRepository as any,
        schemaProvider as any,
        schemaMerger as any
      );
      const modifiedAtCriterion = sqliteService['createModifiedAtUpdateCriterion'](
        new Date('2026-07-14T10:00:00.000Z')
      );

      const result = await sqliteRepository.update(
        { id: 'dm-1', modifiedAt: modifiedAtCriterion },
        { value: 'updated' }
      );

      expect(result.affected).toBe(1);
      await expect(sqliteRepository.findOneByOrFail({ id: 'dm-1' })).resolves.toMatchObject({
        value: 'updated',
      });
    } finally {
      await dataSource.destroy();
    }
  });

  it('updates fields without rewriting connector configuration', async () => {
    const sourceAtRunStart = {
      name: 'GoogleSheets',
      node: 'sheet',
      fields: ['old_field'],
      configuration: [
        {
          _id: 'config-1',
          ImportAllColumns: true,
        },
      ],
    };
    const modifiedAt = new Date('2026-07-14T10:00:00.000Z');
    const dataMart = makeDataMart({
      modifiedAt,
      definition: {
        connector: {
          source: sourceAtRunStart,
          storage: { fullyQualifiedName: 'dataset.table' },
        },
      },
    });
    const latestModifiedAt = new Date('2026-07-14T10:01:00.000Z');
    repository.findOne.mockResolvedValue({ ...dataMart, modifiedAt: latestModifiedAt });

    const updated = await service.updateConnectorSourceFields(dataMart, ['new_field']);

    expect(updated).toBe(true);
    expect(repository.update).toHaveBeenCalledWith(
      { id: 'dm-1', projectId: 'proj-1', modifiedAt: latestModifiedAt },
      {
        definition: {
          connector: {
            source: { ...sourceAtRunStart, fields: ['new_field'] },
            storage: { fullyQualifiedName: 'dataset.table' },
          },
        },
      }
    );

    repository.findOne.mockResolvedValue({
      ...dataMart,
      definition: {
        connector: {
          source: { ...sourceAtRunStart, fields: ['user_edit'] },
          storage: { fullyQualifiedName: 'dataset.table' },
        },
      },
    });
    await expect(service.updateConnectorSourceFields(dataMart, ['new_field'])).resolves.toBe(false);
    expect(repository.update).toHaveBeenCalledTimes(1);
  });
});

function createSqlRecorder(): { logger: Logger; queries: string[] } {
  const queries: string[] = [];
  const logger: Logger = {
    logQuery: query => {
      queries.push(query);
    },
    logQueryError: () => {},
    logQuerySlow: () => {},
    logSchemaBuild: () => {},
    logMigration: () => {},
    log: () => {},
  };
  return { logger, queries };
}

function expectOnlyIdQueriesSorted(queries: string[]): void {
  const sorted = queries.filter(query => query.includes('ORDER BY'));
  expect(sorted.length).toBeGreaterThan(0);
  for (const query of sorted) {
    expect(query).toMatch(/^SELECT "dm"\."id" AS "id" FROM/);
  }
}

describe('DataMartService list filtering', () => {
  const connectorDefinition = {
    connector: {
      source: { name: 'Source', configuration: [{}], node: 'node', fields: ['id'] },
      storage: { fullyQualifiedName: 'dataset.table' },
    },
  };

  let dataSource: DataSource;
  let queries: string[];
  let service: DataMartService;
  let storage: DataStorage;

  beforeEach(async () => {
    const recorder = createSqlRecorder();
    queries = recorder.queries;
    dataSource = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [
        DataMart,
        DataStorage,
        DataStorageCredential,
        DataMartContext,
        DataMartBusinessOwner,
        DataMartTechnicalOwner,
        DataMartRelationship,
        ConnectorState,
        Context,
        StorageOwner,
        StorageContext,
        MemberRoleContext,
      ],
      synchronize: true,
      logging: true,
      logger: recorder.logger,
    });
    await dataSource.initialize();
    service = new DataMartService(
      dataSource.getRepository(DataMart),
      null as never,
      null as never,
      null as never
    );
    storage = await seedStorage('storage-1');
  });

  afterEach(async () => {
    await dataSource.destroy();
  });

  function seedStorage(id: string): Promise<DataStorage> {
    return dataSource.getRepository(DataStorage).save({
      id,
      type: DataStorageType.GOOGLE_BIGQUERY,
      title: 'Warehouse',
      projectId: 'project-1',
    });
  }

  async function seedMart(
    id: string,
    day: number,
    overrides: Record<string, unknown> = {}
  ): Promise<void> {
    await dataSource.getRepository(DataMart).save({
      id,
      title: id,
      projectId: 'project-1',
      createdById: 'user-1',
      status: DataMartStatus.PUBLISHED,
      availableForReporting: false,
      availableForMaintenance: false,
      createdAt: new Date(Date.UTC(2026, 0, day)),
      storage,
      ...overrides,
    });
  }

  async function seedOwner(
    entity: typeof DataMartBusinessOwner | typeof DataMartTechnicalOwner,
    dataMartId: string,
    userId: string
  ): Promise<void> {
    await dataSource.getRepository(entity).insert({ dataMartId, userId });
  }

  async function seedContext(dataMartId: string, contextId: string): Promise<void> {
    await dataSource.getRepository(Context).save({
      id: contextId,
      name: contextId,
      icon: DataMartIcon.PURCHASES,
      projectId: 'project-1',
    });
    await dataSource.getRepository(DataMartContext).insert({ dataMartId, contextId });
  }

  const list = async (options: Parameters<DataMartService['findByProjectIdForList']>[1]) => {
    const { items, total } = await service.findByProjectIdForList('project-1', {
      roles: ['admin'],
      ...options,
    });
    return { items, ids: items.map(item => item.id), total };
  };

  it('applies the status filter before the page limit', async () => {
    await seedMart('draft', 3, { status: DataMartStatus.DRAFT });
    await seedMart('published-new', 2);
    await seedMart('published-old', 1);

    const { ids, total } = await list({ status: DataMartStatus.PUBLISHED, limit: 1 });

    expect(ids).toEqual(['published-new']);
    expect(total).toBe(2);
  });

  it('returns every column the list renders', async () => {
    const dataLastUpdated = {
      dataLastUpdatedAt: '2026-07-25T08:30:00.000Z',
      computedAt: '2026-07-25T09:00:00.000Z',
      coverage: 'complete',
      sources: [],
    };
    await seedMart('mart', 1, {
      title: 'Orders',
      description: 'All orders',
      icon: DataMartIcon.PURCHASES,
      dataLastUpdated,
      createdById: 'author-1',
      modifiedAt: new Date(Date.UTC(2026, 1, 1)),
      definitionType: DataMartDefinitionType.SQL,
      availableForReporting: false,
      availableForMaintenance: false,
    });
    await seedContext('mart', 'sales');

    const {
      items: [item],
    } = await list({});

    expect(item).toMatchObject({
      title: 'Orders',
      status: DataMartStatus.PUBLISHED,
      description: 'All orders',
      icon: DataMartIcon.PURCHASES,
      dataLastUpdated,
      createdById: 'author-1',
      createdAt: new Date(Date.UTC(2026, 0, 1)),
      modifiedAt: new Date(Date.UTC(2026, 1, 1)),
      definitionType: DataMartDefinitionType.SQL,
      availableForReporting: false,
      availableForMaintenance: false,
      storage: { type: DataStorageType.GOOGLE_BIGQUERY, title: 'Warehouse' },
      contexts: [{ context: { name: 'sales', icon: DataMartIcon.PURCHASES } }],
    });
  });

  it('leaves out a Data Mart deleted while the page loads', async () => {
    await seedMart('mart-3', 3);
    await seedMart('mart-2', 2);
    await seedMart('mart-1', 1);
    const load = SelectQueryBuilder.prototype.getRawAndEntities;
    const spy = jest
      .spyOn(SelectQueryBuilder.prototype, 'getRawAndEntities')
      .mockImplementationOnce(async function (this: SelectQueryBuilder<DataMart>) {
        spy.mockRestore();
        await dataSource.getRepository(DataMart).softDelete('mart-2');
        return load.call(this);
      });

    const { ids } = await list({ limit: 3 });

    expect(ids).toEqual(['mart-3', 'mart-1']);
  });

  it('keeps the order and one row per Data Mart across pages', async () => {
    await seedMart('mart-c', 2);
    await seedMart('mart-b', 1);
    await seedMart('mart-a', 1);
    for (const userId of ['user-1', 'user-2']) {
      await seedOwner(DataMartBusinessOwner, 'mart-c', userId);
      await seedOwner(DataMartTechnicalOwner, 'mart-c', userId);
    }
    await seedContext('mart-c', 'context-1');
    await seedContext('mart-c', 'context-2');

    const first = await list({ limit: 2, offset: 0 });
    const second = await list({ limit: 2, offset: 2 });

    expect(first.ids).toEqual(['mart-c', 'mart-a']);
    expect(second.ids).toEqual(['mart-b']);
    expect([first.total, second.total]).toEqual([3, 3]);
    expect(first.items[0].businessOwnerIds.sort()).toEqual(['user-1', 'user-2']);
    expect(first.items[0].technicalOwnerIds.sort()).toEqual(['user-1', 'user-2']);
    expect(first.items[0].contextIds.sort()).toEqual(['context-1', 'context-2']);
  });

  it('returns the connector definition only for connector Data Marts', async () => {
    await seedMart('connector', 2, {
      definitionType: DataMartDefinitionType.CONNECTOR,
      definition: connectorDefinition,
    });
    await seedMart('sql', 1, {
      definitionType: DataMartDefinitionType.SQL,
      definition: { sqlQuery: 'SELECT 1' },
    });

    const { items } = await list({});

    expect(items[0].definition).toEqual(connectorDefinition);
    expect(items[1].definition).toBeUndefined();
  });

  it('reads no rows for an empty page', async () => {
    await seedMart('mart-1', 2);
    await seedMart('mart-2', 1);
    queries.length = 0;

    const { items, total } = await list({ limit: 2, offset: 10 });

    expect(items).toEqual([]);
    expect(total).toBe(2);
    expect(queries).toHaveLength(2);
    expect(queries.filter(query => query.includes(' IN ('))).toEqual([]);
  });

  it('never sorts wide columns', async () => {
    await seedMart('mart-1', 1);
    queries.length = 0;

    await list({ limit: 2 });

    expectOnlyIdQueriesSorted(queries);
  });

  it('shows a viewer only the Data Marts they can see', async () => {
    await seedMart('owned', 5);
    await seedMart('shared', 4, { availableForReporting: true });
    await seedMart('unshared', 3);
    await seedMart('other-project', 2, { projectId: 'project-2', availableForReporting: true });
    await seedMart('deleted', 1, { availableForReporting: true });
    await seedOwner(DataMartTechnicalOwner, 'owned', 'viewer-1');
    await seedOwner(DataMartTechnicalOwner, 'deleted', 'viewer-1');
    await seedOwner(DataMartTechnicalOwner, 'other-project', 'viewer-1');
    await seedContext('shared', 'context-1');
    await dataSource
      .getRepository(MemberRoleContext)
      .insert({ userId: 'viewer-1', projectId: 'project-1', contextId: 'context-1' });
    await dataSource.getRepository(DataMart).softDelete('deleted');

    const { ids, total } = await list({
      userId: 'viewer-1',
      roles: ['viewer'],
      roleScope: RoleScope.SELECTED_CONTEXTS,
    });

    expect(ids).toEqual(['owned', 'shared']);
    expect(total).toBe(2);
  });

  it.each([
    ['storageId', { storageId: 'storage-2' }, ['other-storage']],
    ['contextIds', { contextIds: ['context-1'] }, ['in-context']],
    ['HAS_OWNERS', { ownerFilter: OwnerFilter.HAS_OWNERS }, ['business', 'technical']],
    ['NO_OWNERS', { ownerFilter: OwnerFilter.NO_OWNERS }, ['other-storage', 'in-context']],
  ])('applies the %s filter', async (_name, options, expected) => {
    await seedMart('other-storage', 4, { storage: await seedStorage('storage-2') });
    await seedMart('in-context', 3);
    await seedMart('business', 2);
    await seedMart('technical', 1);
    await seedContext('in-context', 'context-1');
    await seedOwner(DataMartBusinessOwner, 'business', 'user-1');
    await seedOwner(DataMartTechnicalOwner, 'technical', 'user-1');

    const { ids, total } = await list(options);

    expect(ids).toEqual(expected);
    expect(total).toBe(expected.length);
  });
});

const canvasDataMartSchema = new EntitySchema<DataMart>({
  name: 'CanvasDataMart',
  tableName: 'data_mart',
  columns: {
    id: { type: String, primary: true },
    title: { type: String },
    projectId: { type: String },
    storage: { name: 'storageId', type: String },
    schema: { type: 'simple-json', nullable: true },
    definitionType: { type: String, nullable: true },
    dataQualityConfig: { type: 'simple-json', nullable: true },
    status: { type: String },
    description: { type: String, nullable: true },
    icon: { type: String, nullable: true },
    availableForReporting: { type: Boolean, default: false },
    availableForMaintenance: { type: Boolean, default: false },
    dataLastUpdated: { type: 'simple-json', nullable: true },
    deletedAt: { type: Date, nullable: true, deleteDate: true },
  },
});

describe('DataMartService canvas visibility queries', () => {
  let dataSource: DataSource;
  let repository: Repository<DataMart>;
  let service: DataMartService;
  let queries: string[];

  beforeEach(async () => {
    const recorder = createSqlRecorder();
    queries = recorder.queries;
    dataSource = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [canvasDataMartSchema],
      synchronize: true,
      logger: recorder.logger,
      logging: true,
    });
    await dataSource.initialize();
    repository = dataSource.getRepository<DataMart>('CanvasDataMart');
    service = new DataMartService(repository, null as never, null as never, null as never);

    await createCanvasVisibilityTables(dataSource);
    await seedCanvasDataMarts(repository, dataSource);
  });

  afterEach(async () => {
    await dataSource.destroy();
  });

  it('applies project, storage, soft-delete, ownership, sharing, context, count, and ordering', async () => {
    const result = await service.findByProjectIdAndStorageIdForCanvas('project-1', 'storage-1', {
      userId: 'viewer-1',
      roles: ['viewer'],
      roleScope: RoleScope.SELECTED_CONTEXTS,
      limit: 1,
      offset: 1,
    });

    expect(result.total).toBe(2);
    expect(result.items.map(item => item.id)).toEqual(['shared-context']);
  });

  it('loads the persisted dataLastUpdated so canvas badges are not blank on open', async () => {
    await repository.update('shared-context', { description: 'Beta description' });

    const result = await service.findByProjectIdAndStorageIdForCanvas('project-1', 'storage-1', {
      roles: ['admin'],
    });

    // The canvas projection is explicit; an unlisted column loads as undefined and every badge
    // silently reads "Unknown" no matter how many snapshots are persisted.
    const beta = result.items.find(item => item.id === 'shared-context');
    expect(beta).toMatchObject({
      title: 'Beta',
      status: DataMartStatus.PUBLISHED,
      description: 'Beta description',
      schema: { fields: [{ name: 'shared-context-field' }] },
    });
    expect(beta?.dataLastUpdated).toMatchObject({
      dataLastUpdatedAt: '2026-07-25T08:30:00.000Z',
      coverage: 'complete',
    });
  });

  it('loads the picked icon so canvas cards do not fall back to the default one', async () => {
    const result = await service.findByProjectIdAndStorageIdForCanvas('project-1', 'storage-1', {
      roles: ['admin'],
    });

    expect(result.items.find(item => item.id === 'shared-context')?.icon).toBe(
      DataMartIcon.PURCHASES
    );
    expect(result.items.find(item => item.id === 'owned')?.icon).toBeNull();
  });

  it('gives editors maintenance visibility while admins bypass the ownership/share gate', async () => {
    const editor = await service.findByProjectIdAndStorageIdForCanvas('project-1', 'storage-1', {
      userId: 'editor-1',
      roles: ['editor'],
      roleScope: RoleScope.SELECTED_CONTEXTS,
    });
    const admin = await service.findByProjectIdAndStorageIdForCanvas('project-1', 'storage-1', {
      userId: 'admin-1',
      roles: ['admin'],
      roleScope: RoleScope.ENTIRE_PROJECT,
    });

    expect(editor.items.map(item => item.id)).toEqual([
      'owned',
      'shared-context',
      'maintenance-context',
    ]);
    expect(admin.items.map(item => item.id)).toEqual([
      'owned',
      'shared-context',
      'maintenance-context',
      'shared-other-context',
    ]);
  });

  it('uses the same scoped visibility gate when selecting edge endpoint IDs', async () => {
    const ids = await service.findVisibleIdsByProjectIdAndStorageId('project-1', 'storage-1', {
      userId: 'viewer-1',
      roles: ['viewer'],
      roleScope: RoleScope.SELECTED_CONTEXTS,
    });

    expect(new Set(ids)).toEqual(new Set(['owned', 'shared-context']));
  });

  it('keeps only the given Data Marts the caller can see, across storages', async () => {
    const viewer = await service.findVisibleIdsByProjectIdAndIds(
      'project-1',
      ['owned', 'shared-context', 'maintenance-context', 'shared-other-context', 'owned'],
      { userId: 'viewer-1', roles: ['viewer'], roleScope: RoleScope.SELECTED_CONTEXTS }
    );
    const admin = await service.findVisibleIdsByProjectIdAndIds(
      'project-1',
      ['shared-other-context', 'other-storage', 'deleted', 'other-project', 'missing'],
      { userId: 'admin-1', roles: ['admin'], roleScope: RoleScope.ENTIRE_PROJECT }
    );

    expect(new Set(viewer)).toEqual(new Set(['owned', 'shared-context']));
    expect(new Set(admin)).toEqual(new Set(['shared-other-context', 'other-storage']));
    await expect(
      service.findVisibleIdsByProjectIdAndIds('project-1', [], {
        userId: 'viewer-1',
        roles: ['viewer'],
        roleScope: RoleScope.SELECTED_CONTEXTS,
      })
    ).resolves.toEqual([]);
  });

  const canvasPage = (storageId: string, options: { limit?: number; offset?: number }) =>
    service.findByProjectIdAndStorageIdForCanvas('project-1', storageId, {
      roles: ['admin'],
      ...options,
    });

  it('never sorts wide columns', async () => {
    queries.length = 0;

    await canvasPage('storage-1', { limit: 2 });

    expectOnlyIdQueriesSorted(queries);
  });

  it('reads no rows for an empty page', async () => {
    queries.length = 0;

    const { items, total } = await canvasPage('storage-1', { offset: 10, limit: 2 });

    expect(items).toEqual([]);
    expect(total).toBe(4);
    expect(queries).toHaveLength(2);
    expect(queries.filter(query => query.includes(' IN ('))).toEqual([]);
  });

  it('orders equal titles by id across pages', async () => {
    const storage = 'storage-same-title' as unknown as DataMart['storage'];
    await repository.insert([
      canvasRow('same-title-b', 'Same', { storage }),
      canvasRow('same-title-a', 'Same', { storage }),
    ]);

    const first = await canvasPage('storage-same-title', { limit: 1, offset: 0 });
    const second = await canvasPage('storage-same-title', { limit: 1, offset: 1 });

    expect([...first.items, ...second.items].map(item => item.id)).toEqual([
      'same-title-a',
      'same-title-b',
    ]);
  });
});

describe('DataMartService data last updated persistence', () => {
  const block = (computedAt: string) => ({
    dataLastUpdatedAt: '2026-07-30T08:00:00.000Z',
    computedAt,
    coverage: 'complete' as const,
    sources: [],
  });

  const createService = () => {
    const repository = {
      findOne: jest.fn(),
      update: jest.fn().mockResolvedValue(undefined),
    };
    const service = new DataMartService(repository as never, {} as never, {} as never, {} as never);
    return { service, repository };
  };

  it('writes when no snapshot is saved yet', async () => {
    const { service, repository } = createService();
    repository.findOne.mockResolvedValue({ id: 'dm-1', dataLastUpdated: null });
    const fresh = block('2026-07-31T10:00:00.000Z');

    await expect(service.updateDataLastUpdated('dm-1', 'proj-1', fresh)).resolves.toBe(true);

    expect(repository.update).toHaveBeenCalledWith(
      { id: 'dm-1', projectId: 'proj-1' },
      { dataLastUpdated: fresh }
    );
  });

  it('writes when the measurement is newer than the saved one', async () => {
    const { service, repository } = createService();
    repository.findOne.mockResolvedValue({
      id: 'dm-1',
      dataLastUpdated: block('2026-07-31T09:00:00.000Z'),
    });
    const fresh = block('2026-07-31T10:00:00.000Z');

    await service.updateDataLastUpdated('dm-1', 'proj-1', fresh);

    expect(repository.update).toHaveBeenCalledWith(
      { id: 'dm-1', projectId: 'proj-1' },
      { dataLastUpdated: fresh }
    );
  });

  it('drops a measurement older than the saved one — the value never moves backwards', async () => {
    // Writers are unordered (manual check, report run, HTTP Data, MCP) and a report run's
    // measure→write gap can span the whole run, so a stale measurement can arrive last.
    const { service, repository } = createService();
    repository.findOne.mockResolvedValue({
      id: 'dm-1',
      dataLastUpdated: block('2026-07-31T10:00:00.000Z'),
    });

    await expect(
      service.updateDataLastUpdated('dm-1', 'proj-1', block('2026-07-31T09:00:00.000Z'))
    ).resolves.toBe(false);

    expect(repository.update).not.toHaveBeenCalled();
  });

  it('skips silently when the data mart does not belong to the project', async () => {
    const { service, repository } = createService();
    repository.findOne.mockResolvedValue(null);

    await expect(
      service.updateDataLastUpdated('dm-1', 'other-project', block('2026-07-31T10:00:00.000Z'))
    ).resolves.toBe(false);

    expect(repository.update).not.toHaveBeenCalled();
  });
});

describe('DataMartService schema path rewrite', () => {
  const createService = (driver = 'mysql') => {
    const queryBuilder = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      setLock: jest.fn().mockReturnThis(),
      getOne: jest.fn(),
    };
    const repository = {
      createQueryBuilder: jest.fn().mockReturnValue(queryBuilder),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      save: jest.fn(),
      manager: { connection: { options: { type: driver } } },
    };
    const service = new DataMartService(repository as never, {} as never, {} as never, {} as never);
    return { service, repository, queryBuilder };
  };

  const row = () => ({
    id: 'dm-1',
    schema: { fields: [{ name: 'roi', calculated: { formula: 'old' } }] },
    blendedFieldsConfig: { sources: [{ path: 'old-alias' }] },
  });

  it('writes only the two columns the rewrite owns, and never a whole entity', async () => {
    const { service, repository, queryBuilder } = createService();
    queryBuilder.getOne.mockResolvedValue(row());

    await expect(
      service.rewriteSchemaPaths('dm-1', dataMart => {
        (
          dataMart.schema as never as { fields: Array<{ calculated: { formula: string } }> }
        ).fields[0].calculated.formula = 'new';
        return true;
      })
    ).resolves.toBe(true);

    expect(repository.save).not.toHaveBeenCalled();
    expect(repository.update).toHaveBeenCalledWith(
      { id: 'dm-1' },
      {
        schema: { fields: [{ name: 'roi', calculated: { formula: 'new' } }] },
        blendedFieldsConfig: { sources: [{ path: 'old-alias' }] },
      }
    );
  });

  // The read has to see the latest committed row, not the transaction's REPEATABLE READ snapshot.
  it('takes a write lock on MySQL and leaves SQLite alone', async () => {
    const onMysql = createService('mysql');
    onMysql.queryBuilder.getOne.mockResolvedValue(row());
    await onMysql.service.rewriteSchemaPaths('dm-1', () => true);
    expect(onMysql.queryBuilder.setLock).toHaveBeenCalledWith('pessimistic_write');

    const onSqlite = createService('better-sqlite3');
    onSqlite.queryBuilder.getOne.mockResolvedValue(row());
    await onSqlite.service.rewriteSchemaPaths('dm-1', () => true);
    expect(onSqlite.queryBuilder.setLock).not.toHaveBeenCalled();
  });

  it('issues no write when the rewrite changed nothing', async () => {
    const { service, repository, queryBuilder } = createService();
    queryBuilder.getOne.mockResolvedValue(row());

    await expect(service.rewriteSchemaPaths('dm-1', () => false)).resolves.toBe(false);

    expect(repository.update).not.toHaveBeenCalled();
  });

  it('skips silently when the row is gone', async () => {
    const { service, repository, queryBuilder } = createService();
    queryBuilder.getOne.mockResolvedValue(null);
    const rewrite = jest.fn();

    await expect(service.rewriteSchemaPaths('dm-1', rewrite)).resolves.toBe(false);

    expect(rewrite).not.toHaveBeenCalled();
    expect(repository.update).not.toHaveBeenCalled();
  });

  // Against a real driver rather than a mocked query builder: the json round trip, the soft-delete
  // filter and the column list are the parts that decide whether the write is actually targeted.
  it('leaves a column it does not own as another writer left it', async () => {
    const entitySchema = new EntitySchema<{
      id: string;
      schema: { fields: Array<{ name: string; calculated: { formula: string } }> } | null;
      blendedFieldsConfig: { sources: Array<{ path: string }> } | null;
      definition: { sqlQuery: string } | null;
      deletedAt: Date | null;
    }>({
      name: 'SchemaRewriteTest',
      tableName: 'schema_rewrite_test',
      columns: {
        id: { type: String, primary: true },
        schema: { type: 'json', nullable: true },
        blendedFieldsConfig: { type: 'json', nullable: true },
        definition: { type: 'json', nullable: true },
        deletedAt: { type: Date, nullable: true, deleteDate: true },
      },
    });
    const dataSource = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [entitySchema],
      synchronize: true,
    });

    await dataSource.initialize();
    try {
      const sqliteRepository = dataSource.getRepository(entitySchema);
      await sqliteRepository.save({
        id: 'dm-1',
        schema: { fields: [{ name: 'roi', calculated: { formula: 'SUM(old_alias.amount)' } }] },
        blendedFieldsConfig: { sources: [{ path: 'old-alias' }] },
        definition: { sqlQuery: 'SELECT 1' },
        deletedAt: null,
      });
      const service = new DataMartService(
        sqliteRepository as never,
        {} as never,
        {} as never,
        {} as never
      );
      // Someone edits the Data Mart's definition while the rename is in flight.
      await sqliteRepository.update({ id: 'dm-1' }, { definition: { sqlQuery: 'SELECT 2' } });

      await expect(
        service.rewriteSchemaPaths('dm-1', dataMart => {
          const schema = dataMart.schema as unknown as {
            fields: Array<{ calculated: { formula: string } }>;
          };
          schema.fields[0].calculated.formula = 'SUM(new_alias.amount)';
          (
            dataMart.blendedFieldsConfig as unknown as { sources: Array<{ path: string }> }
          ).sources[0].path = 'new-alias';
          return true;
        })
      ).resolves.toBe(true);

      await expect(sqliteRepository.findOneByOrFail({ id: 'dm-1' })).resolves.toMatchObject({
        schema: { fields: [{ name: 'roi', calculated: { formula: 'SUM(new_alias.amount)' } }] },
        blendedFieldsConfig: { sources: [{ path: 'new-alias' }] },
        definition: { sqlQuery: 'SELECT 2' },
      });
    } finally {
      await dataSource.destroy();
    }
  });

  it('does not rewrite a soft-deleted Data Mart', async () => {
    const entitySchema = new EntitySchema<{
      id: string;
      schema: { fields: Array<{ name: string }> } | null;
      blendedFieldsConfig: null;
      deletedAt: Date | null;
    }>({
      name: 'SchemaRewriteDeletedTest',
      tableName: 'schema_rewrite_deleted_test',
      columns: {
        id: { type: String, primary: true },
        schema: { type: 'json', nullable: true },
        blendedFieldsConfig: { type: 'json', nullable: true },
        deletedAt: { type: Date, nullable: true, deleteDate: true },
      },
    });
    const dataSource = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [entitySchema],
      synchronize: true,
    });

    await dataSource.initialize();
    try {
      const sqliteRepository = dataSource.getRepository(entitySchema);
      await sqliteRepository.save({
        id: 'dm-1',
        schema: { fields: [{ name: 'roi' }] },
        blendedFieldsConfig: null,
        deletedAt: null,
      });
      await sqliteRepository.softDelete({ id: 'dm-1' });
      const service = new DataMartService(
        sqliteRepository as never,
        {} as never,
        {} as never,
        {} as never
      );
      const rewrite = jest.fn().mockReturnValue(true);

      await expect(service.rewriteSchemaPaths('dm-1', rewrite)).resolves.toBe(false);

      expect(rewrite).not.toHaveBeenCalled();
    } finally {
      await dataSource.destroy();
    }
  });
});

async function createCanvasVisibilityTables(dataSource: DataSource): Promise<void> {
  await dataSource.query(
    'CREATE TABLE data_mart_technical_owners (data_mart_id varchar, user_id varchar)'
  );
  await dataSource.query(
    'CREATE TABLE data_mart_business_owners (data_mart_id varchar, user_id varchar)'
  );
  await dataSource.query(
    'CREATE TABLE data_mart_contexts (data_mart_id varchar, context_id varchar)'
  );
  await dataSource.query(
    'CREATE TABLE member_role_contexts (user_id varchar, project_id varchar, context_id varchar)'
  );
  await dataSource.query('CREATE TABLE context (id varchar PRIMARY KEY, deletedAt datetime)');
}

async function seedCanvasDataMarts(
  repository: Repository<DataMart>,
  dataSource: DataSource
): Promise<void> {
  const rows = [
    canvasRow('owned', 'Alpha'),
    canvasRow('shared-context', 'Beta', {
      availableForReporting: true,
      icon: DataMartIcon.PURCHASES,
      dataLastUpdated: {
        dataLastUpdatedAt: '2026-07-25T08:30:00.000Z',
        computedAt: '2026-07-28T00:00:00.000Z',
        coverage: 'complete',
        sources: [],
      } as unknown as DataMart['dataLastUpdated'],
    }),
    canvasRow('maintenance-context', 'Delta', { availableForMaintenance: true }),
    canvasRow('shared-other-context', 'Gamma', { availableForReporting: true }),
    canvasRow('deleted', 'Deleted', { availableForReporting: true, deletedAt: new Date() }),
    canvasRow('other-storage', 'Other storage', {
      storage: 'storage-2' as unknown as DataMart['storage'],
      availableForReporting: true,
    }),
    canvasRow('other-project', 'Other project', {
      projectId: 'project-2',
      availableForReporting: true,
    }),
  ];
  await repository.insert(rows);

  await dataSource.query(
    "INSERT INTO data_mart_technical_owners (data_mart_id, user_id) VALUES ('owned', 'viewer-1'), ('owned', 'editor-1')"
  );
  await dataSource.query(
    "INSERT INTO context (id, deletedAt) VALUES ('context-1', NULL), ('context-2', NULL)"
  );
  await dataSource.query(
    "INSERT INTO member_role_contexts (user_id, project_id, context_id) VALUES ('viewer-1', 'project-1', 'context-1'), ('editor-1', 'project-1', 'context-1')"
  );
  await dataSource.query(
    "INSERT INTO data_mart_contexts (data_mart_id, context_id) VALUES ('shared-context', 'context-1'), ('maintenance-context', 'context-1'), ('shared-other-context', 'context-2')"
  );
}

function canvasRow(id: string, title: string, overrides: Partial<DataMart> = {}): DataMart {
  return {
    id,
    title,
    projectId: 'project-1',
    storage: 'storage-1' as unknown as DataMart['storage'],
    schema: { fields: [{ name: `${id}-field` }] },
    status: DataMartStatus.PUBLISHED,
    description: null,
    availableForReporting: false,
    availableForMaintenance: false,
    deletedAt: null,
    ...overrides,
  } as unknown as DataMart;
}

describe('DataMartService connector targets by storage', () => {
  it('reads only the id, title and definition of connector Data Marts of the storage, without eager relations', async () => {
    const rows = [{ id: 'dm-2', title: 'Plan', definition: null }];
    const repository = { find: jest.fn().mockResolvedValue(rows) };
    const service = new DataMartService(repository as any, {} as any, {} as any, {} as any);

    await expect(service.findConnectorTargetsByStorage('proj-1', 'storage-1')).resolves.toBe(rows);

    expect(repository.find).toHaveBeenCalledWith({
      select: { id: true, title: true, definition: true },
      where: {
        projectId: 'proj-1',
        storage: { id: 'storage-1' },
        definitionType: DataMartDefinitionType.CONNECTOR,
      },
      loadEagerRelations: false,
    });
  });
});
