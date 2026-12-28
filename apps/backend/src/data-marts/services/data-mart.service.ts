import { Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOperator, In, Raw, Repository, SelectQueryBuilder } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { DataMartSchemaMergerFacade } from '../data-storage-types/facades/data-mart-schema-merger.facade';
import { DataMartSchemaProviderFacade } from '../data-storage-types/facades/data-mart-schema-provider.facade';
import { isConnectorDefinition } from '../dto/schemas/data-mart-table-definitions/data-mart-definition.guards';
import { DataMartDefinitionSchema } from '../dto/schemas/data-mart-table-definitions/data-mart-definition.schema';
import { SourceDataLastUpdated } from '../dto/schemas/source-data-last-updated.schema';
import { DataMart } from '../entities/data-mart.entity';
import { DataStorage } from '../entities/data-storage.entity';
import { DataMartDefinitionType } from '../enums/data-mart-definition-type.enum';
import { DataMartStatus } from '../enums/data-mart-status.enum';
import { OwnerFilter } from '../enums/owner-filter.enum';
import { RoleScope } from '../enums/role-scope.enum';
import { applyDataMartVisibilityFilter } from '../utils/apply-data-mart-visibility-filter';
import { DataMartSearchIndexInvalidationService } from './data-mart-search-index-invalidation.service';
import { DataMartSchemaInheritanceService } from './data-mart-schema-inheritance.service';

// The Data Marts list and the canvas sort ids only and restore the order here: MySQL fails with
// "Out of sort memory" when a sorted row carries a large JSON column.
function inPageOrder(pageIds: string[], dataMarts: DataMart[]): DataMart[] {
  const dataMartsById = new Map(dataMarts.map(dataMart => [dataMart.id, dataMart]));
  return pageIds.flatMap(id => {
    const dataMart = dataMartsById.get(id);
    return dataMart ? [dataMart] : [];
  });
}

@Injectable()
export class DataMartService {
  private readonly logger = new Logger(DataMartService.name);

  constructor(
    @InjectRepository(DataMart)
    private readonly dataMartRepository: Repository<DataMart>,
    private readonly dataMartSchemaProviderFacade: DataMartSchemaProviderFacade,
    private readonly dataMartSchemaMergerFacade: DataMartSchemaMergerFacade,
    @Optional()
    private readonly searchIndexInvalidation?: DataMartSearchIndexInvalidationService,
    @Optional()
    private readonly schemaInheritance?: DataMartSchemaInheritanceService
  ) {}

  create(data: Partial<DataMart>): DataMart {
    return this.dataMartRepository.create(data);
  }

  async getByIdAndProjectId(id: string, projectId: string): Promise<DataMart> {
    const entity = await this.dataMartRepository.findOne({
      where: { id, projectId },
      relations: [
        'connectorState',
        'storage',
        // Legacy: remove with LegacyStorageCredentialReader.
        'storage.credential',
        'businessOwners',
        'technicalOwners',
        'contexts',
        'contexts.context',
      ],
    });

    if (!entity) {
      throw new NotFoundException(`Data Mart with id ${id} and projectId ${projectId} not found`);
    }

    return entity;
  }

  async findById(id: string, withDeleted: boolean = false): Promise<DataMart | null> {
    return this.dataMartRepository.findOne({ where: { id }, withDeleted });
  }

  async findByIdsAndProjectId(ids: readonly string[], projectId: string): Promise<DataMart[]> {
    const uniqueIds = Array.from(new Set(ids));
    if (uniqueIds.length === 0) return [];
    return this.dataMartRepository.find({
      where: { id: In(uniqueIds), projectId },
      select: ['id'],
    });
  }

  async findByProjectIdForList(
    projectId: string,
    options?: {
      limit?: number;
      offset?: number;
      ownerFilter?: OwnerFilter;
      userId?: string;
      roles?: string[];
      roleScope?: RoleScope;
      status?: DataMartStatus;
      contextIds?: string[];
      storageId?: string;
    }
  ): Promise<{ items: DataMart[]; total: number }> {
    const DM_ALIAS = 'dm';
    const RAW_ID_COL = `${DM_ALIAS}_id`; // TypeORM raw alias for dm.id
    const RAW_DEFINITION_COL = 'dm_definition'; // explicit alias in addSelect below

    const qb = this.dataMartRepository
      .createQueryBuilder(DM_ALIAS)
      .where('dm.projectId = :projectId', { projectId })
      .andWhere('dm.deletedAt IS NULL');

    if (options?.status) {
      qb.andWhere('dm.status = :status', { status: options.status });
    }

    if (options?.storageId) {
      qb.andWhere('dm.storage = :storageId', { storageId: options.storageId });
    }

    if (options?.contextIds?.length) {
      qb.andWhere(
        'EXISTS (SELECT 1 FROM data_mart_contexts filteredContext WHERE filteredContext.data_mart_id = dm.id AND filteredContext.context_id IN (:...filterContextIds))',
        { filterContextIds: options.contextIds }
      );
    }
    this.applyNonAdminVisibilityGate(qb, projectId, options);

    if (options?.ownerFilter === OwnerFilter.HAS_OWNERS) {
      qb.andWhere(
        `(EXISTS (SELECT 1 FROM data_mart_technical_owners t WHERE t.data_mart_id = dm.id)
          OR EXISTS (SELECT 1 FROM data_mart_business_owners b WHERE b.data_mart_id = dm.id))`
      );
    } else if (options?.ownerFilter === OwnerFilter.NO_OWNERS) {
      qb.andWhere(
        `NOT EXISTS (SELECT 1 FROM data_mart_technical_owners t WHERE t.data_mart_id = dm.id)
         AND NOT EXISTS (SELECT 1 FROM data_mart_business_owners b WHERE b.data_mart_id = dm.id)`
      );
    }

    const [total, page] = await Promise.all([
      qb.clone().getCount(),
      qb
        .clone()
        .select('dm.id', 'id')
        .orderBy('dm.createdAt', 'DESC')
        .addOrderBy('dm.id', 'ASC')
        .limit(options?.limit)
        .offset(options?.offset || undefined)
        .getRawMany<{ id: string }>(),
    ]);
    const pageIds = page.map(({ id }) => id);
    // MySQL rejects `IN ()`.
    if (pageIds.length === 0) {
      return { items: [], total };
    }

    const { raw, entities } = await this.dataMartRepository
      .createQueryBuilder(DM_ALIAS)
      .leftJoin('dm.storage', 'storage')
      .leftJoinAndSelect('dm.businessOwners', 'businessOwners')
      .leftJoinAndSelect('dm.technicalOwners', 'technicalOwners')
      .leftJoinAndSelect('dm.contexts', 'dmContexts')
      .leftJoinAndSelect('dmContexts.context', 'dmContext')
      .select([
        'dm.id',
        'dm.title',
        'dm.status',
        'dm.description',
        'dm.icon',
        'dm.definitionType',
        'dm.createdById',
        'dm.createdAt',
        'dm.modifiedAt',
        'dm.availableForReporting',
        'dm.availableForMaintenance',
        'dm.dataLastUpdated',
        'storage.type',
        'storage.title',
        'businessOwners.userId',
        'technicalOwners.userId',
        'dmContexts.dataMartId',
        'dmContexts.contextId',
        'dmContext.id',
        'dmContext.name',
        'dmContext.icon',
      ])
      .addSelect(
        'CASE WHEN dm.definitionType = :connectorDefinitionType THEN dm.definition ELSE NULL END',
        RAW_DEFINITION_COL
      )
      .setParameter('connectorDefinitionType', DataMartDefinitionType.CONNECTOR)
      .where('dm.id IN (:...pageIds)', { pageIds })
      .getRawAndEntities();
    // raw has one row per JOIN combination (multiple rows per entity when owners/contexts exist),
    // so index-based matching is wrong. Build a map keyed by data mart ID instead.
    const rawDefinitionById = new Map<string, unknown>();
    for (const row of raw) {
      if (row[RAW_ID_COL] && row[RAW_DEFINITION_COL] && !rawDefinitionById.has(row[RAW_ID_COL])) {
        rawDefinitionById.set(row[RAW_ID_COL], row[RAW_DEFINITION_COL]);
      }
    }
    const items = entities.map(item => {
      const rawDefinition = rawDefinitionById.get(item.id);
      if (rawDefinition) {
        try {
          // value can be returned as a string or as an object
          const parsed =
            typeof rawDefinition === 'string' ? JSON.parse(rawDefinition) : rawDefinition;
          const result = DataMartDefinitionSchema.safeParse(parsed);
          if (result.success) {
            item.definition = result.data;
          } else {
            this.logger.error(
              `Invalid definition schema for DataMart ${item.id}: ${result.error.message}`
            );
            item.definition = undefined;
          }
        } catch (error) {
          this.logger.error(`Failed to parse definition for DataMart ${item.id}`, error);
          item.definition = undefined;
        }
      }
      return item;
    });
    return { items: inPageOrder(pageIds, items), total };
  }

  private applyNonAdminVisibilityGate(
    qb: SelectQueryBuilder<DataMart>,
    projectId: string,
    options?: { userId?: string; roles?: string[]; roleScope?: RoleScope }
  ): void {
    applyDataMartVisibilityFilter(qb, {
      dataMartAlias: 'dm',
      projectId,
      userId: options?.userId,
      roles: options?.roles,
      roleScope: options?.roleScope,
    });
  }

  private buildCanvasVisibleDataMartsQuery(
    projectId: string,
    storageId: string,
    options?: { userId?: string; roles?: string[]; roleScope?: RoleScope }
  ): SelectQueryBuilder<DataMart> {
    const qb = this.dataMartRepository
      .createQueryBuilder('dm')
      .where('dm.projectId = :projectId', { projectId })
      .andWhere('dm.storage = :storageId', { storageId })
      .andWhere('dm.deletedAt IS NULL');

    this.applyNonAdminVisibilityGate(qb, projectId, options);

    return qb;
  }

  async findByProjectIdAndStorageIdForCanvas(
    projectId: string,
    storageId: string,
    options?: {
      userId?: string;
      roles?: string[];
      roleScope?: RoleScope;
      limit?: number;
      offset?: number;
    }
  ): Promise<{ items: DataMart[]; total: number }> {
    const qb = this.buildCanvasVisibleDataMartsQuery(projectId, storageId, options);
    const [total, page] = await Promise.all([
      qb.clone().getCount(),
      qb
        .clone()
        .select('dm.id', 'id')
        .orderBy('dm.title', 'ASC')
        .addOrderBy('dm.id', 'ASC')
        .limit(options?.limit)
        .offset(options?.offset || undefined)
        .getRawMany<{ id: string }>(),
    ]);
    const pageIds = page.map(({ id }) => id);
    if (pageIds.length === 0) {
      return { items: [], total };
    }

    const dataMarts = await this.dataMartRepository
      .createQueryBuilder('dm')
      .select([
        'dm.id',
        'dm.title',
        'dm.status',
        'dm.description',
        'dm.icon',
        'dm.schema',
        'dm.dataLastUpdated',
      ])
      .where('dm.id IN (:...pageIds)', { pageIds })
      .getMany();

    return { items: inPageOrder(pageIds, dataMarts), total };
  }

  async findVisibleIdsByProjectIdAndStorageId(
    projectId: string,
    storageId: string,
    options?: { userId?: string; roles?: string[]; roleScope?: RoleScope }
  ): Promise<string[]> {
    const rows = await this.buildCanvasVisibleDataMartsQuery(projectId, storageId, options)
      .select('dm.id', 'id')
      .getRawMany<{ id: string }>();

    return rows.map(row => row.id);
  }

  /**
   * The given Data Marts the caller can see, by the same rule as the Data Marts list. The caller
   * is required: without a user the visibility gate is skipped and every Data Mart passes.
   */
  async findVisibleIdsByProjectIdAndIds(
    projectId: string,
    ids: readonly string[],
    options: { userId: string; roles: string[]; roleScope: RoleScope }
  ): Promise<string[]> {
    const uniqueIds = Array.from(new Set(ids));
    if (uniqueIds.length === 0) return [];

    const qb = this.dataMartRepository
      .createQueryBuilder('dm')
      .select('dm.id', 'id')
      .where('dm.projectId = :projectId', { projectId })
      .andWhere('dm.id IN (:...visibleCandidateIds)', { visibleCandidateIds: uniqueIds })
      .andWhere('dm.deletedAt IS NULL');
    this.applyNonAdminVisibilityGate(qb, projectId, options);

    const rows = await qb.getRawMany<{ id: string }>();
    return rows.map(row => row.id);
  }

  async findByProjectIdAndDefinitionType(
    projectId: string,
    definitionType: DataMartDefinitionType
  ): Promise<DataMart[]> {
    return this.dataMartRepository.find({ where: { projectId, definitionType } });
  }

  /** Non-deleted connector Data Marts of a storage, drafts included. */
  async findConnectorTargetsByStorage(
    projectId: string,
    storageId: string
  ): Promise<Pick<DataMart, 'id' | 'title' | 'definition'>[]> {
    return this.dataMartRepository.find({
      select: { id: true, title: true, definition: true },
      where: {
        projectId,
        storage: { id: storageId },
        definitionType: DataMartDefinitionType.CONNECTOR,
      },
      // A select does not stop the eager storage and its credential from loading for each row.
      loadEagerRelations: false,
    });
  }

  async findByStorage(storage: DataStorage): Promise<DataMart[]> {
    return this.dataMartRepository.find({ where: { storage: { id: storage.id } } });
  }

  /**
   * Loads several Data Marts with only what a source-metadata lookup needs: the definition and
   * the storage (plus its credential). Deliberately narrower than {@link getByIdAndProjectId},
   * which also drags in connector state, schema, owners and contexts — a sweep over a whole
   * canvas would hydrate all of that per Data Mart for fields it never reads.
   */
  async findByIdsAndProjectIdForSourceLookup(
    ids: string[],
    projectId: string
  ): Promise<DataMart[]> {
    if (ids.length === 0) {
      return [];
    }
    return this.dataMartRepository.find({
      where: { id: In(ids), projectId },
      // Legacy: remove with LegacyStorageCredentialReader.
      relations: ['storage', 'storage.credential'],
      select: {
        id: true,
        definitionType: true,
        definition: true,
        dataLastUpdated: true,
      },
    });
  }

  /**
   * Persists the last-known `Data Last Updated` snapshot. A targeted column update, not a full
   * entity save: the refresh may race with someone editing the Data Mart, and this write must
   * never clobber their definition or schema.
   *
   * Writers are unordered (manual check, report run, HTTP Data, MCP query) and a report run's
   * measure→write gap can span the whole run, so the write is guarded by `computedAt`: a
   * measurement older than the one already saved is dropped instead of moving the value
   * backwards. Read-compare-write rather than a SQL json_extract predicate to stay portable
   * across the SQLite/MySQL drivers; the remaining race window is milliseconds against the
   * minutes-wide gap this closes.
   */
  /** @returns true when the block was written; false when the guard kept a newer saved value. */
  async updateDataLastUpdated(
    id: string,
    projectId: string,
    block: SourceDataLastUpdated
  ): Promise<boolean> {
    const current = await this.dataMartRepository.findOne({
      where: { id, projectId },
      select: { id: true, dataLastUpdated: true },
    });
    if (!current) {
      return false;
    }
    const savedComputedAt = current.dataLastUpdated?.computedAt;
    if (savedComputedAt && new Date(savedComputedAt) >= new Date(block.computedAt)) {
      return false;
    }
    await this.dataMartRepository.update({ id, projectId }, { dataLastUpdated: block });
    return true;
  }

  async findIdsByStorage(storage: DataStorage, withDeleted = false): Promise<string[]> {
    return this.dataMartRepository
      .find({
        where: { storage: { id: storage.id } },
        select: ['id'],
        withDeleted,
      })
      .then(dms => dms.map(dm => dm.id));
  }

  async findDraftIdsByStorage(storage: DataStorage): Promise<string[]> {
    return this.dataMartRepository
      .find({
        where: { storage: { id: storage.id }, status: DataMartStatus.DRAFT },
        select: ['id'],
      })
      .then(dms => dms.map(dm => dm.id));
  }

  async softDeleteByIdAndProjectId(id: string, projectId: string): Promise<void> {
    await this.dataMartRepository.softDelete({ id, projectId });
  }

  async actualizeSchema(id: string, projectId: string): Promise<DataMart> {
    const dataMart = await this.getByIdAndProjectId(id, projectId);
    await this.actualizeSchemaInEntity(dataMart);
    return this.saveActualizedSchema(dataMart);
  }

  async actualizeSchemaIfExpired(
    id: string,
    projectId: string,
    expiresAfterMs: number
  ): Promise<DataMart> {
    const dataMart = await this.getByIdAndProjectId(id, projectId);
    if (!this.isSchemaExpired(dataMart, expiresAfterMs)) {
      return dataMart;
    }

    await this.actualizeSchemaInEntity(dataMart);
    return this.saveActualizedSchema(dataMart);
  }

  async actualizeSchemaInEntityIfExpired(
    dataMart: DataMart,
    expiresAfterMs: number
  ): Promise<DataMart> {
    if (!this.isSchemaExpired(dataMart, expiresAfterMs)) {
      return dataMart;
    }
    await this.actualizeSchemaInEntity(dataMart);
    return this.saveActualizedSchema(dataMart);
  }

  async actualizeSchemaInEntity(dataMart: DataMart): Promise<DataMart> {
    // Get the new schema from the provider
    const newSchema = await this.dataMartSchemaProviderFacade.getActualDataMartSchema(dataMart);

    // Merge the actual schema onto the schema as it stands NOW, not onto the copy the caller
    // loaded: actualization is a refresh, not a redefinition, and the provider call above is a
    // warehouse round trip that a Looker Studio getSchema reaches only after running the report
    // query. An analyst saving a formula during that gap would otherwise be merged against a
    // schema that predates it and written back out of existence. Same reasoning as
    // updateDataLastUpdated below; the read-to-save window is now two statements rather than the
    // whole request, but it is still a window.
    const persisted = await this.dataMartRepository.findOne({
      where: { id: dataMart.id },
      select: { id: true, schema: true },
    });

    dataMart.schema = await this.dataMartSchemaMergerFacade.mergeSchemas(
      dataMart.storage.type,
      persisted?.schema ?? dataMart.schema,
      newSchema
    );
    dataMart.schemaActualizedAt = new Date();

    // Fields that pass through from a Data Mart referenced in the SQL take its alias and
    // description. Best-effort: actualization runs on every report run and must not fail on it.
    if (this.schemaInheritance) {
      try {
        dataMart.schema = (
          await this.schemaInheritance.applyInheritance(dataMart, dataMart.schema)
        ).schema;
      } catch (error) {
        this.logger.warn(
          `Could not apply inherited field metadata to data mart ${dataMart.id}: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
    }

    return dataMart;
  }

  private isSchemaExpired(dataMart: DataMart, expiresAfterMs: number): boolean {
    if (!dataMart.schemaActualizedAt) {
      return true;
    }

    return Date.now() - dataMart.schemaActualizedAt.getTime() >= expiresAfterMs;
  }

  async save(dataMart: DataMart): Promise<DataMart> {
    return this.dataMartRepository.save(dataMart);
  }

  /**
   * Applies a path-shaped rewrite — an alias rename cascading into stored definitions — to a Data
   * Mart's `schema` and `blendedFieldsConfig`. A targeted two-column update, not a full entity save:
   * the rename edits SQL an analyst authored and must not clobber the rest of a loaded Data Mart.
   *
   * The row is re-read here under a write lock on MySQL, so the rewrite base is the latest committed
   * row rather than the transaction's REPEATABLE READ snapshot — without it every formula saved
   * since the request began is written back out of existence. SQLite serializes transactions
   * already.
   *
   * This NARROWS the lost-update window to the caller's transaction; it does not close it. A writer
   * committing after this read still loses, and closing that needs a version column.
   *
   * @returns true when the rewrite was persisted; false when it changed nothing or the row is gone.
   */
  async rewriteSchemaPaths(id: string, rewrite: (dataMart: DataMart) => boolean): Promise<boolean> {
    const query = this.dataMartRepository
      .createQueryBuilder('dm')
      .select(['dm.id', 'dm.schema', 'dm.blendedFieldsConfig'])
      .where('dm.id = :id', { id });
    if (
      ['mysql', 'mariadb'].includes(String(this.dataMartRepository.manager.connection.options.type))
    ) {
      query.setLock('pessimistic_write');
    }

    const current = await query.getOne();
    if (!current || !rewrite(current)) {
      return false;
    }

    await this.dataMartRepository.update(
      { id },
      // Cast for TypeORM's inference only, and it costs no safety: `current.schema` is already a
      // parsed `DataMartSchema` and is written back unchanged. Since the field schema became
      // `.passthrough()` (rolling-deploy safety — see createBaseFieldSchemaForType),
      // `QueryDeepPartialEntity` can no longer discriminate the five-member storage union: the
      // index signature passthrough adds makes every member structurally assignable to every
      // other, so it picks the wrong arm and rejects `type`.
      {
        schema: current.schema,
        blendedFieldsConfig: current.blendedFieldsConfig,
      } as QueryDeepPartialEntity<DataMart>
    );
    return true;
  }

  async saveActualizedSchema(dataMart: DataMart): Promise<DataMart> {
    const saved = await this.dataMartRepository.save(dataMart);
    await this.scheduleSchemaSearchInvalidation(saved);
    return saved;
  }

  private async scheduleSchemaSearchInvalidation(dataMart: DataMart): Promise<void> {
    try {
      await this.searchIndexInvalidation?.scheduleDataMartSchemaChanged(
        dataMart.id,
        dataMart.projectId
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Failed to schedule search index invalidation for data mart ${dataMart.id}: ${message}`
      );
    }
  }

  async updateConnectorSourceFields(dataMart: DataMart, fields: string[]): Promise<boolean> {
    const definitionAtRunStart = dataMart.definition;

    if (!definitionAtRunStart || !isConnectorDefinition(definitionAtRunStart)) {
      return false;
    }

    const latestDataMart = await this.dataMartRepository.findOne({
      where: { id: dataMart.id, projectId: dataMart.projectId },
    });
    const latestDefinition = latestDataMart?.definition;
    if (!latestDataMart || !latestDefinition || !isConnectorDefinition(latestDefinition)) {
      return false;
    }

    const sourceAtRunStart = definitionAtRunStart.connector.source;
    const latestSource = latestDefinition.connector.source;
    if (this.areStringArraysEqual(latestSource.fields, fields)) {
      return true;
    }
    if (
      sourceAtRunStart.name !== latestSource.name ||
      sourceAtRunStart.node !== latestSource.node ||
      JSON.stringify(sourceAtRunStart.configuration) !==
        JSON.stringify(latestSource.configuration) ||
      !this.areStringArraysEqual(sourceAtRunStart.fields, latestSource.fields)
    ) {
      return false;
    }

    const nextDefinition = {
      ...latestDefinition,
      connector: {
        ...latestDefinition.connector,
        source: {
          ...latestSource,
          fields,
        },
      },
    };

    const updateResult = await this.dataMartRepository.update(
      {
        id: dataMart.id,
        projectId: dataMart.projectId,
        modifiedAt: this.createModifiedAtUpdateCriterion(latestDataMart.modifiedAt),
      },
      { definition: nextDefinition }
    );
    return (updateResult.affected ?? 0) > 0;
  }

  private createModifiedAtUpdateCriterion(modifiedAt: Date): Date | FindOperator<Date> {
    if (this.dataMartRepository.manager.connection.options.type !== 'better-sqlite3') {
      return modifiedAt;
    }

    return Raw(
      alias =>
        `strftime('%Y-%m-%d %H:%M:%f', ${alias}) = strftime('%Y-%m-%d %H:%M:%f', :expectedModifiedAt)`,
      {
        expectedModifiedAt: modifiedAt.toISOString(),
      }
    );
  }

  private areStringArraysEqual(left: string[], right: string[]): boolean {
    return left.length === right.length && left.every((value, index) => value === right[index]);
  }
}
