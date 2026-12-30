import { Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
  AvailableSourceDto,
  BlendableSchemaDto,
  BlendedFieldDto,
  CalculatedFieldIssueDto,
  JoinPathLevelDto,
  JoinPathSearchDto,
  JoinPathSearchHitDto,
} from '../dto/domain/blendable-schema.dto';
import { DataMartRelationshipService } from './data-mart-relationship.service';
import { DataMartService } from './data-mart.service';
import { AccessDecisionService, Action, EntityType } from './access-decision';
import { DataMartSchema, DataMartSchemaField } from '../data-storage-types/data-mart-schema.type';
import {
  brokenJoinedReferencesOf,
  brokenReferencesOf,
  buildJoinedReferenceIndex,
  calculatedDependencyPlans,
  calculatedFieldsOf,
  isCalculatedField,
  type JoinedReferenceIndex,
  withEffectiveCalculatedFields,
} from '../calculated-fields/calculated-field.utils';
import {
  expandJoinedCalculatedField,
  type JoinedFormulaTree,
} from '../calculated-fields/joined-formula-expansion';
import {
  FORMULA_FUNCTION_DIALECT_RESOLVER,
  type FormulaFunctionDialect,
} from '../calculated-fields/formula-function-dialect';
import { TypeResolver } from '../../common/resolver/type-resolver';
import { DataStorageType } from '../data-storage-types/enums/data-storage-type.enum';
import {
  collectHiddenForReportingPaths,
  declaredPrimaryKeyFields,
  getMainUniqueCountKeyFields,
  withHiddenFieldsShown,
} from '../data-storage-types/data-mart-schema.utils';
import { BlendedFieldsConfig } from '../dto/schemas/blended-fields-config.schema';
import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';
import {
  JOIN_PATH_LIMIT,
  MAX_JOIN_PATHS,
  throwTooManyJoinPathsError,
} from '../errors/too-many-join-paths.error';
import { IdpProjectionsFacade } from '../../idp/facades/idp-projections.facade';
import {
  BlendableSchemaScope,
  buildHop,
  buildJoinGraph,
  Hop,
  HopState,
  JoinGraph,
  rootHopState,
  traversableRelationships,
} from './join-path-hop';
import { MAX_WILDCARD_COLUMNS } from '../errors/too-many-wildcard-columns.error';
import {
  collectWildcardColumns,
  countJoinPaths,
  joinPathChildren,
  JoinPathCursor,
  resolveScope,
  searchJoinPathPage,
} from './join-path-walk';
import { liveFormulaReferences } from '../calculated-fields/formula-live-reference';
import { buildBlendedFieldUnifiedName } from './blended-field-name';

export { flattenSchemaFields } from './join-path-hop';
export type { BlendableSchemaScope } from './join-path-hop';

export interface BlendableSchemaAccessor {
  userId: string;
  roles: string[];
}

export async function resolveBlendableSchemaAccessor(
  idpProjectionsFacade: IdpProjectionsFacade,
  projectId: string,
  userId: string
): Promise<BlendableSchemaAccessor> {
  const member = await idpProjectionsFacade.getProjectMemberOrThrow(projectId, userId);
  if (!member) {
    throw new BusinessViolationException(
      `User is no longer a member of this project; report cannot run on their behalf.`,
      { userId, projectId }
    );
  }
  return { userId, roles: [member.role] };
}

const DEFAULT_CONFIG: BlendedFieldsConfig = {
  sources: [],
};

const SEARCH_HOP_BUDGET = 20_000;
const SEARCH_DEFAULT_LIMIT = 100;
const SEARCH_MAX_LIMIT = 200;

function decodeJoinPathCursor(cursor: string): JoinPathCursor {
  try {
    const { depth, after, deeper } = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      typeof deeper === 'boolean' &&
      Number.isInteger(depth) &&
      depth >= 1 &&
      Array.isArray(after) &&
      after.length <= depth &&
      after.every(index => Number.isInteger(index) && index >= 0)
    ) {
      return { depth, after, deeper };
    }
  } catch {
    // Falls through to the error below.
  }
  throw new BusinessViolationException('Invalid join path search cursor', { cursor });
}

function liveJoinedReferences(formula: string) {
  try {
    return liveFormulaReferences(formula).filter(ref => ref.path !== '');
  } catch {
    return [];
  }
}

// The main Data Mart's formulas join the paths they read, so the scope must hold those fields.
function withMainFormulaReferences(
  scope: BlendableSchemaScope,
  mainSchemaFields: readonly DataMartSchemaField[]
): BlendableSchemaScope {
  const references = calculatedFieldsOf(mainSchemaFields).flatMap(field =>
    liveJoinedReferences(field.calculated.formula)
  );
  // The path too: a reference to a missing field of an existing join must still find its source.
  return {
    columnNames: [
      ...scope.columnNames,
      ...references.map(ref => buildBlendedFieldUnifiedName(ref.path, ref.field)),
    ],
    aliasPaths: [...scope.aliasPaths, ...references.map(ref => ref.path)],
  };
}

/** Each Data Mart of the graph by id, with its raw fields: hidden ones included. */
function rawFieldsByDataMart(graph: JoinGraph): Map<string, readonly DataMartSchemaField[]> {
  const fields = new Map<string, readonly DataMartSchemaField[]>();
  for (const relationships of graph.relationshipsBySource.values()) {
    for (const { targetDataMart } of relationships) {
      if (targetDataMart) fields.set(targetDataMart.id, targetDataMart.schema?.fields ?? []);
    }
  }
  return fields;
}

/** The scope plus every path its joined calculated fields read, at any depth, and its hops. */
function withJoinedFormulaReferences(
  graph: JoinGraph,
  root: HopState,
  scope: BlendableSchemaScope
): { scope: BlendableSchemaScope; hops: Hop[] } {
  const fieldsOf = rawFieldsByDataMart(graph);
  // With no calculated field in the graph there is nothing to pull, so no walk and no hops.
  if (![...fieldsOf.values()].some(fields => fields.some(isCalculatedField))) {
    return { scope, hops: [] };
  }
  const names = new Set(scope.columnNames);
  const paths = new Set(scope.aliasPaths);
  // Each new path is below a resolved one, so the depth of the tree bounds the loop.
  for (;;) {
    const scoped = { columnNames: [...names], aliasPaths: [...paths] };
    const hops = resolveScope(graph, root, scoped).map(({ hop }) => hop);
    const seen = names.size + paths.size;
    for (const hop of hops) {
      const fields = fieldsOf.get(hop.source.dataMartId) ?? [];
      const { aliasPath } = hop.source;
      for (const field of calculatedFieldsOf(fields)) {
        if (!names.has(buildBlendedFieldUnifiedName(aliasPath, field.name))) continue;
        const formulas = [
          field.calculated.formula,
          ...(calculatedDependencyPlans(field, fields) ?? []).map(plan => plan.formula),
        ];
        for (const ref of formulas.flatMap(liveJoinedReferences)) {
          const path = `${aliasPath}.${ref.path}`;
          names.add(buildBlendedFieldUnifiedName(path, ref.field));
          paths.add(path);
        }
      }
    }
    if (names.size + paths.size === seen) return { scope: scoped, hops };
  }
}

/** Sets `unavailableReason` on each joined calculated field that the tree cannot expand. */
function setUnavailableReasons(fields: readonly BlendedFieldDto[], tree: JoinedFormulaTree): void {
  // Reads only its own path: same verdict on each accessible path of that length (the size guard).
  const sameOnEveryPath = new Set<string>();
  for (const field of fields) {
    if (!field.calculated) continue;
    const key = `${field.sourceDataMartId}\0${field.originalFieldName}\0${field.aliasPath.length}`;
    const accessible = tree.index.get(field.aliasPath)?.isAccessible === true;
    if (accessible && sameOnEveryPath.has(key)) continue;
    const expansion = expandJoinedCalculatedField(field.aliasPath, field.originalFieldName, tree);
    if (expansion.kind === 'unavailable') {
      field.unavailableReason = expansion.reason;
    } else if (
      expansion.kind === 'column' ||
      (expansion.expanded.readsPaths.length === 1 &&
        expansion.expanded.readsPaths[0] === field.aliasPath)
    ) {
      sameOnEveryPath.add(key);
    }
  }
}

/** The hidden names of a join. Those that its Data Mart hides are only for members who can use it. */
function visibleHiddenNames({ source, hiddenNames, joinHiddenNames }: Hop): string[] {
  return source.isAccessibleForReporting ? hiddenNames : joinHiddenNames;
}

/**
 * The report form shows the columns that a report already has, so a source that the member cannot
 * use keeps its title and field names. A text or a key column stays only when its owner is the main
 * Data Mart or one that the member can use. `hops` holds every join above each of its joins.
 */
function omitInaccessibleDetails(hops: readonly Hop[]): void {
  const access = new Map(
    hops.map(({ source }) => [source.aliasPath, source.isAccessibleForReporting])
  );
  const canUseParentOf = (path: string) =>
    parentPathOf(path) === '' || access.get(parentPathOf(path)) === true;
  for (const { source, fields, hasMainJoinDescription } of hops) {
    if (source.isAccessibleForReporting) continue;
    source.description = undefined;
    source.uniqueCountKeyFields = [];
    if (!hasMainJoinDescription && !canUseParentOf(source.aliasPath)) {
      source.joinDescription = undefined;
    }
    // These columns are named on the parent of the join that multiplies.
    if (!canUseParentOf(source.mainGrainMultipliedAt ?? '')) source.mainGrainKeyFields = [];
    for (const field of fields) field.description = '';
  }
}

function parentPathOf(path: string): string {
  return path.slice(0, Math.max(path.lastIndexOf('.'), 0));
}

@Injectable()
export class BlendableSchemaService {
  constructor(
    private readonly relationshipService: DataMartRelationshipService,
    private readonly dataMartService: DataMartService,
    private readonly accessDecisionService: AccessDecisionService,
    @Inject(FORMULA_FUNCTION_DIALECT_RESOLVER)
    private readonly formulaDialects: TypeResolver<DataStorageType, FormulaFunctionDialect>,
    @Optional() @Inject(JOIN_PATH_LIMIT) private readonly joinPathLimit: number = MAX_JOIN_PATHS
  ) {}

  async computeBlendableSchema(
    dataMartId: string,
    projectId: string,
    accessor: BlendableSchemaAccessor,
    options: {
      includeDraftTargets?: boolean;
      /**
       * The main Data Mart's fields as they are ABOUT to be saved, when that differs from the
       * persisted schema. Only the join-grain verdicts read it: a save that sets the primary key
       * the previous advice asked for is judged against that key, not against the stored schema
       * still missing it.
       */
      unsavedMainSchemaFields?: DataMartSchema['fields'];
      /**
       * Top-level hidden-for-reporting columns of the main Data Mart to treat as shown — the ones
       * an HTTP Data read named (`ReportLikeReadPlan.shownHiddenFields`). A nested path shows
       * nothing (`withHiddenFieldsShown`), and joined Data Marts are not affected.
       */
      showHiddenFields?: readonly string[];
      /** Above the join path limit, the schema holds only these paths and their ancestors. */
      scope?: BlendableSchemaScope;
      /** Apply `scope` at or below the join path limit too. */
      scopeInFullMode?: boolean;
      /** Above the join path limit, with no scope: the main Data Mart's first level, not an error. */
      lazyRootLevel?: boolean;
      /** Above the join path limit, the scope also gets every column `columns=**` reads, up to the cap. */
      wildcardColumns?: boolean;
      /** For an API answer to the member: see `omitInaccessibleDetails`. */
      omitInaccessibleDetails?: boolean;
    } = {}
  ): Promise<BlendableSchemaDto> {
    const { dataMart, graph, root } = await this.loadJoinGraph(
      dataMartId,
      projectId,
      options.includeDraftTargets === true,
      options.unsavedMainSchemaFields
    );
    const rawSchemaFields = withHiddenFieldsShown(
      dataMart.schema?.fields ?? [],
      options.showHiddenFields ?? []
    ) as DataMartSchema['fields'];
    // Handed out with the EFFECTIVE level and rollup functions, as copies: a read must never stamp
    // a derived value onto the entity, or a later save would persist it.
    const nativeFields = withEffectiveCalculatedFields(
      rawSchemaFields,
      dataMart.storage.type
    ).filter(f => !f.isHiddenForReporting) as DataMartSchema['fields'];

    let scope: BlendableSchemaScope | undefined;
    const rootLevelOnly = !options.scope && options.lazyRootLevel === true;
    // Saved formulas for `calculatedFieldIssues`, unsaved ones for the checks of a schema save.
    const mainFormulaFields = [...rawSchemaFields, ...(options.unsavedMainSchemaFields ?? [])];
    const lazy = countJoinPaths(graph, root, this.joinPathLimit) > this.joinPathLimit;
    if (lazy) {
      if (!options.scope && !rootLevelOnly) throwTooManyJoinPathsError();
      scope = options.scope ?? { columnNames: [], aliasPaths: [] };
      if (options.wildcardColumns) {
        const isAccessible = await this.directAccessOf(graph, projectId, accessor);
        scope = {
          ...scope,
          columnNames: [
            ...scope.columnNames,
            ...collectWildcardColumns(graph, root, isAccessible, MAX_WILDCARD_COLUMNS),
          ],
        };
      }
      scope = withMainFormulaReferences(scope, mainFormulaFields);
    } else if (options.scope && options.scopeInFullMode) {
      scope = withMainFormulaReferences(options.scope, mainFormulaFields);
    }
    if (scope) scope = withJoinedFormulaReferences(graph, root, scope).scope;

    const hops = this.walk(graph, root, scope);
    const blendedFields = hops.flatMap(hop => hop.fields);
    const availableSources = hops.map(hop => hop.source);

    await this.applyReportingAccess(availableSources, projectId, accessor);
    if (options.omitInaccessibleDetails) omitInaccessibleDetails(hops);

    let issueSources = availableSources;
    let issueFields = blendedFields;
    if (options.includeDraftTargets === true) {
      // Only tells draft targets from published ones: its hidden names are the same as above.
      const published = this.walk({ ...graph, includeDraftTargets: false }, root, scope);
      const publishedPaths = new Set(published.map(hop => hop.source.aliasPath));
      issueSources = availableSources.filter(source => publishedPaths.has(source.aliasPath));
      issueFields = published.flatMap(hop => hop.fields);
    }

    // Draft fields may be returned for relationship editing, but formulas remain report-safe: the
    // report builder cannot route through a draft target, so neither may this health verdict.
    const issueIndexOf = () =>
      buildJoinedReferenceIndex({ availableSources: issueSources, blendedFields: issueFields });
    let joinedReferenceIndex = issueIndexOf();
    // From the published walk for the same reason: a draft target never makes a field available.
    if (blendedFields.some(field => field.calculated)) {
      const tree = await this.formulaTreeOf(graph, issueSources, joinedReferenceIndex);
      setUnavailableReasons(blendedFields, tree);
      if (issueFields !== blendedFields) setUnavailableReasons(issueFields, tree);
      // The tree's index has no reasons yet, and the issues must read them.
      joinedReferenceIndex = issueIndexOf();
    }
    const ownCalculated = calculatedFieldsOf(rawSchemaFields);
    // Resolved only when there is a formula to check, as the report path does.
    const dialect = ownCalculated.length
      ? await this.formulaDialects.resolve(graph.storageType)
      : undefined;

    // The formula-scoped walk above only feeds the issues; the client gets the first level.
    const rootLevel =
      lazy && rootLevelOnly
        ? await this.levelOf(
            graph,
            root,
            joinPathChildren(graph, root, '')!,
            projectId,
            accessor,
            options.omitInaccessibleDetails
          )
        : undefined;

    const schema: BlendableSchemaDto = {
      nativeFields,
      nativeDescription: dataMart.description ?? undefined,
      blendedFields: rootLevel?.blendedFields ?? blendedFields,
      availableSources: rootLevel?.availableSources ?? availableSources,
      // From the RAW schema, not `nativeFields`: a key column hidden for reporting is stripped from
      // that list but is still counted, so deriving it there reports "no key" for a key that works.
      mainUniqueCountKeyFields: getMainUniqueCountKeyFields(rawSchemaFields).map(f => f.name),
      // Same reason, same RAW input: `brokenReferencesOf` deliberately keeps a hidden field as a
      // valid formula target (hidden takes a column off the reporting menu, it does not
      // remove it from the source), so resolving against `nativeFields` would misreport every
      // metric that references one as broken. Mirrors `output-controls-validator.service.ts`'s own
      // composition-time check exactly (same function, same input shape); only entries that
      // actually have a missing reference are included.
      // A joined reference goes stale the same ways an own one does — the join deleted, its alias
      // renamed out from under the formula, the field gone or hidden — and it fails the same way:
      // nothing resolves the path, so the metric renders `main.<field>`. Both halves ride one
      // channel because the picker asks one question ("is this metric usable?").
      calculatedFieldIssues: ownCalculated.reduce<CalculatedFieldIssueDto[]>((issues, field) => {
        const missing = [
          ...brokenReferencesOf(field, rawSchemaFields),
          ...brokenJoinedReferencesOf(field, joinedReferenceIndex, rawSchemaFields, dialect!),
        ];
        if (missing.length > 0) issues.push({ field: field.name, missing });
        return issues;
      }, []),
      // RAW again, and for the same reason turned inside out: every other list here has already
      // dropped these, which is what makes a report that still selects one look like a report on a
      // column the schema lost. It is not — someone hid it, and saying so is the difference
      // between "your analyst must restore the schema" and "your analyst can show it again".
      // Own columns plus joined ones, in two namespaces that cannot collide: an own column is a
      // dotted path (`metrics.cost`), a joined one is prefixed (`orders__internal_id`).
      hiddenFieldNames: [
        ...collectHiddenForReportingPaths(rawSchemaFields),
        ...(rootLevel?.hiddenFieldNames ?? hops.flatMap(visibleHiddenNames)),
      ],
    };
    if (lazy) schema.joinPathMode = 'lazy';
    else if (options.lazyRootLevel) schema.joinPathMode = 'full';
    return schema;
  }

  /** The joined sources one level below `path`; `''` is the main Data Mart. Works in both modes. */
  async getJoinPathChildren(
    dataMartId: string,
    projectId: string,
    accessor: BlendableSchemaAccessor,
    options: {
      path: string;
      includeDraftTargets?: boolean;
      /** A path through a join the caller may not report on answers like an unknown path. */
      omitInaccessible?: boolean;
      /** For an API answer to the member: see `omitInaccessibleDetails`. */
      omitInaccessibleDetails?: boolean;
    }
  ): Promise<JoinPathLevelDto> {
    const { graph, root } = await this.loadJoinGraph(
      dataMartId,
      projectId,
      options.includeDraftTargets === true
    );
    const level = joinPathChildren(graph, root, options.path);
    if (!level) throw new NotFoundException('Join path not found');
    if (options.omitInaccessible) {
      const chain = level.chain.map(hop => hop.source);
      await this.applyReportingAccess(chain, projectId, accessor);
      if (chain.some(source => !source.isAccessibleForReporting)) {
        throw new NotFoundException('Join path not found');
      }
    }

    return this.levelOf(graph, root, level, projectId, accessor, options.omitInaccessibleDetails);
  }

  private async levelOf(
    graph: JoinGraph,
    root: HopState,
    level: { chain: Hop[]; children: Hop[] },
    projectId: string,
    accessor: BlendableSchemaAccessor,
    omitDetails = false
  ): Promise<JoinPathLevelDto> {
    const dto = new JoinPathLevelDto();
    dto.availableSources = await this.lazySources(
      graph,
      level.children.map(hop => [...level.chain, hop]),
      projectId,
      accessor
    );
    dto.blendedFields = level.children.flatMap(hop => hop.fields);
    dto.hiddenFieldNames = level.children.flatMap(visibleHiddenNames);
    if (omitDetails) omitInaccessibleDetails([...level.chain, ...level.children]);
    await this.setLazyUnavailableReasons(
      graph,
      root,
      dto.blendedFields,
      [...level.chain, ...level.children].map(hop => hop.source),
      projectId,
      accessor
    );
    return dto;
  }

  /** Joined sources and fields that contain `query`, shallow paths first. Works in both modes. */
  async searchJoinPaths(
    dataMartId: string,
    projectId: string,
    accessor: BlendableSchemaAccessor,
    options: {
      query: string;
      cursor?: string;
      limit?: number;
      includeDraftTargets?: boolean;
      /** For an API answer to the member: see `omitInaccessibleDetails`. */
      omitInaccessibleDetails?: boolean;
    }
  ): Promise<JoinPathSearchDto> {
    const query = options.query.trim();
    if (query.length < 2) {
      throw new BusinessViolationException('A join path search needs at least 2 characters', {
        query: options.query,
      });
    }
    const cursor =
      options.cursor === undefined
        ? { depth: 1, after: [], deeper: false }
        : decodeJoinPathCursor(options.cursor);
    const requested = Number.isFinite(options.limit) ? options.limit! : SEARCH_DEFAULT_LIMIT;
    const limit = Math.min(Math.max(requested, 1), SEARCH_MAX_LIMIT);

    const { graph, root } = await this.loadJoinGraph(
      dataMartId,
      projectId,
      options.includeDraftTargets === true
    );
    const page = searchJoinPathPage(graph, root, query, cursor, limit, SEARCH_HOP_BUDGET);
    const sources = await this.lazySources(
      graph,
      page.matches.map(match => match.chain),
      projectId,
      accessor
    );
    if (options.omitInaccessibleDetails) {
      omitInaccessibleDetails(page.matches.flatMap(match => match.chain));
    }

    await this.setLazyUnavailableReasons(
      graph,
      root,
      page.matches.flatMap(match => match.fields),
      page.matches.flatMap(match => match.chain.map(hop => hop.source)),
      projectId,
      accessor
    );

    const dto = new JoinPathSearchDto();
    dto.hits = page.matches.map((match, i) => {
      const hit = new JoinPathSearchHitDto();
      hit.source = sources[i];
      hit.fields = match.fields;
      return hit;
    });
    dto.nextCursor = page.next && Buffer.from(JSON.stringify(page.next)).toString('base64url');
    return dto;
  }

  /** The tree that joined formulas expand against, from an access-applied schema of `dataMartId`. */
  async joinedFormulaTree(
    dataMartId: string,
    projectId: string,
    schema: Pick<BlendableSchemaDto, 'availableSources' | 'blendedFields'>
  ): Promise<JoinedFormulaTree> {
    const { graph } = await this.loadJoinGraph(dataMartId, projectId, false);
    return this.formulaTreeOf(graph, schema.availableSources, buildJoinedReferenceIndex(schema));
  }

  private async formulaTreeOf(
    graph: JoinGraph,
    availableSources: readonly AvailableSourceDto[],
    index: JoinedReferenceIndex
  ): Promise<JoinedFormulaTree> {
    const fieldsOf = rawFieldsByDataMart(graph);
    const dialect = await this.formulaDialects.resolve(graph.storageType);
    return {
      index,
      rawFieldsByPath: new Map(
        availableSources.map(source => [source.aliasPath, fieldsOf.get(source.dataMartId) ?? []])
      ),
      isAggregateFunction: name => dialect.isAggregateFunction(name),
      storageType: graph.storageType,
    };
  }

  /** A level or a search page lacks the paths below it, so the tree comes from a published walk of them. */
  private async setLazyUnavailableReasons(
    graph: JoinGraph,
    root: HopState,
    fields: readonly BlendedFieldDto[],
    /** Sources whose access the caller has already applied. */
    known: readonly AvailableSourceDto[],
    projectId: string,
    accessor: BlendableSchemaAccessor
  ): Promise<void> {
    const calculated = fields.filter(field => field.calculated);
    if (calculated.length === 0) return;
    const { hops } = withJoinedFormulaReferences({ ...graph, includeDraftTargets: false }, root, {
      columnNames: calculated.map(field => field.name),
      aliasPaths: [],
    });
    const availableSources = hops.map(hop => hop.source);
    const access = new Map(
      known.map(source => [source.aliasPath, source.isAccessibleForReporting])
    );
    if (availableSources.every(source => access.get(source.aliasPath) !== undefined)) {
      for (const source of availableSources) {
        source.isAccessibleForReporting = access.get(source.aliasPath)!;
      }
    } else {
      await this.applyReportingAccess(availableSources, projectId, accessor);
    }
    const index = buildJoinedReferenceIndex({
      availableSources,
      blendedFields: hops.flatMap(hop => hop.fields),
    });
    setUnavailableReasons(calculated, await this.formulaTreeOf(graph, availableSources, index));
  }

  private async loadJoinGraph(
    dataMartId: string,
    projectId: string,
    includeDraftTargets: boolean,
    unsavedMainSchemaFields?: DataMartSchema['fields']
  ) {
    const dataMart = await this.dataMartService.getByIdAndProjectId(dataMartId, projectId);
    const relationships = await this.relationshipService.findByStorageId(
      dataMart.storage.id,
      projectId
    );
    const graph = buildJoinGraph(
      relationships,
      dataMart.blendedFieldsConfig ?? DEFAULT_CONFIG,
      dataMart.storage.type,
      includeDraftTargets
    );
    const mainPrimaryKey = declaredPrimaryKeyFields(
      unsavedMainSchemaFields ?? dataMart.schema?.fields ?? []
    );
    return { dataMart, graph, root: rootHopState(dataMartId, mainPrimaryKey) };
  }

  /** The last source of each chain; its ancestors give `applyReportingAccess` the parent rule. */
  private async lazySources(
    graph: JoinGraph,
    chains: readonly (readonly Hop[])[],
    projectId: string,
    accessor: BlendableSchemaAccessor
  ): Promise<AvailableSourceDto[]> {
    await this.applyReportingAccess(
      chains.flatMap(chain => chain.map(hop => hop.source)),
      projectId,
      accessor
    );
    return chains.map(chain => {
      const { source, next } = chain[chain.length - 1];
      source.hasChildren = traversableRelationships(graph, next).length > 0;
      return source;
    });
  }

  /** One access decision for every target of the graph; the walk applies the parent rule. */
  private async directAccessOf(
    graph: JoinGraph,
    projectId: string,
    accessor: BlendableSchemaAccessor
  ): Promise<(dataMartId: string) => boolean> {
    const ids = new Set<string>();
    for (const relationships of graph.relationshipsBySource.values()) {
      for (const rel of relationships) if (rel.targetDataMart) ids.add(rel.targetDataMart.id);
    }
    const access = await this.accessDecisionService.canAccessMany(
      accessor.userId,
      accessor.roles,
      EntityType.DATA_MART,
      [...ids],
      Action.USE,
      projectId
    );
    return dataMartId => access.get(dataMartId) ?? false;
  }

  private async applyReportingAccess(
    availableSources: AvailableSourceDto[],
    projectId: string,
    accessor: BlendableSchemaAccessor
  ): Promise<void> {
    if (availableSources.length === 0) return;

    const targetDataMartIds = Array.from(new Set(availableSources.map(s => s.dataMartId)));
    const directAccess = await this.accessDecisionService.canAccessMany(
      accessor.userId,
      accessor.roles,
      EntityType.DATA_MART,
      targetDataMartIds,
      Action.USE,
      projectId
    );

    const accessibleByAliasPath = new Map<string, boolean>();
    const sortedByDepth = [...availableSources].sort((a, b) => a.depth - b.depth);
    for (const source of sortedByDepth) {
      const parentPath = parentPathOf(source.aliasPath);
      const parentAccessible =
        parentPath === '' ? true : (accessibleByAliasPath.get(parentPath) ?? false);
      const directOk = directAccess.get(source.dataMartId) ?? false;
      accessibleByAliasPath.set(source.aliasPath, parentAccessible && directOk);
    }
    for (const source of availableSources) {
      source.isAccessibleForReporting = accessibleByAliasPath.get(source.aliasPath) ?? false;
    }
  }

  private walk(graph: JoinGraph, root: HopState, scope: BlendableSchemaScope | undefined): Hop[] {
    if (!scope) {
      const hops: Hop[] = [];
      this.collectBlendedFields(graph, root, hops);
      return hops;
    }
    const names = new Set(scope.columnNames);
    const isNamed = (name: string) => names.has(name);
    return resolveScope(graph, root, scope).map(({ hop }) => ({
      ...hop,
      fields: hop.fields.filter(field => isNamed(field.name)),
      hiddenNames: hop.hiddenNames.filter(isNamed),
      joinHiddenNames: hop.joinHiddenNames.filter(isNamed),
    }));
  }

  private collectBlendedFields(graph: JoinGraph, state: HopState, hops: Hop[]): void {
    for (const rel of traversableRelationships(graph, state)) {
      const hop = buildHop(graph, state, rel);
      hops.push(hop);
      if (hops.length > this.joinPathLimit) throwTooManyJoinPathsError();
      this.collectBlendedFields(graph, hop.next, hops);
    }
  }
}
