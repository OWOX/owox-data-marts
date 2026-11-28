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
  calculatedFieldLevelOf,
  calculatedFieldsOf,
  isCalculatedField,
} from '../calculated-fields/calculated-field.utils';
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

// The main Data Mart's formulas join the paths they read, so the scope must hold those fields.
function withMainFormulaReferences(
  scope: BlendableSchemaScope,
  mainSchemaFields: readonly DataMartSchemaField[]
): BlendableSchemaScope {
  const references = calculatedFieldsOf(mainSchemaFields).flatMap(field => {
    try {
      return liveFormulaReferences(field.calculated.formula).filter(ref => ref.path !== '');
    } catch {
      return [];
    }
  });
  // The path too: a reference to a missing field of an existing join must still find its source.
  return {
    columnNames: [
      ...scope.columnNames,
      ...references.map(ref => buildBlendedFieldUnifiedName(ref.path, ref.field)),
    ],
    aliasPaths: [...scope.aliasPaths, ...references.map(ref => ref.path)],
  };
}

@Injectable()
export class BlendableSchemaService {
  constructor(
    private readonly relationshipService: DataMartRelationshipService,
    private readonly dataMartService: DataMartService,
    private readonly accessDecisionService: AccessDecisionService,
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
    // A calculated field is handed out with its EFFECTIVE level, not the persisted one: the stored
    // level is a cache the actualization does not maintain, so a field saved as row-level can
    // aggregate by now through its own text or a dependency (`calculatedFieldLevelOf`). The
    // picker decides from this level what a report may sort by and aggregate, and the validator
    // re-derives the same answer on save — the two must not disagree. Copied, never stamped onto
    // the entity: this is a read, and a later save must not persist a derived value by accident.
    const nativeFields = rawSchemaFields
      .filter(f => !f.isHiddenForReporting)
      .map(f =>
        isCalculatedField(f)
          ? {
              ...f,
              calculated: { ...f.calculated, level: calculatedFieldLevelOf(f, rawSchemaFields) },
            }
          : f
      ) as DataMartSchema['fields'];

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

    const {
      result: blendedFields,
      availableSources,
      hiddenFieldNames: hiddenBlendedFieldNames,
    } = this.walk(graph, root, scope);

    await this.applyReportingAccess(availableSources, projectId, accessor);

    let issueSources = availableSources;
    let issueFields = blendedFields;
    if (options.includeDraftTargets === true) {
      // Only tells draft targets from published ones: its hidden names are the same as above.
      const published = this.walk({ ...graph, includeDraftTargets: false }, root, scope);
      const publishedPaths = new Set(published.availableSources.map(source => source.aliasPath));
      issueSources = availableSources.filter(source => publishedPaths.has(source.aliasPath));
      issueFields = published.result;
    }

    // Draft fields may be returned for relationship editing, but formulas remain report-safe: the
    // report builder cannot route through a draft target, so neither may this health verdict.
    const joinedReferenceIndex = buildJoinedReferenceIndex({
      availableSources: issueSources,
      blendedFields: issueFields,
    });

    // The formula-scoped walk above only feeds the issues; the client gets the first level.
    const rootLevel =
      lazy && rootLevelOnly
        ? await this.levelOf(graph, joinPathChildren(graph, root, '')!, projectId, accessor)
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
      calculatedFieldIssues: calculatedFieldsOf(rawSchemaFields).reduce<CalculatedFieldIssueDto[]>(
        (issues, field) => {
          const missing = [
            ...brokenReferencesOf(field, rawSchemaFields),
            ...brokenJoinedReferencesOf(field, joinedReferenceIndex),
          ];
          if (missing.length > 0) issues.push({ field: field.name, missing });
          return issues;
        },
        []
      ),
      // RAW again, and for the same reason turned inside out: every other list here has already
      // dropped these, which is what makes a report that still selects one look like a report on a
      // column the schema lost. It is not — someone hid it, and saying so is the difference
      // between "your analyst must restore the schema" and "your analyst can show it again".
      // Own columns plus joined ones, in two namespaces that cannot collide: an own column is a
      // dotted path (`metrics.cost`), a joined one is prefixed (`orders__internal_id`).
      hiddenFieldNames: [
        ...collectHiddenForReportingPaths(rawSchemaFields),
        ...(rootLevel?.hiddenFieldNames ?? hiddenBlendedFieldNames),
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

    return this.levelOf(graph, level, projectId, accessor);
  }

  private async levelOf(
    graph: JoinGraph,
    level: { chain: Hop[]; children: Hop[] },
    projectId: string,
    accessor: BlendableSchemaAccessor
  ): Promise<JoinPathLevelDto> {
    const dto = new JoinPathLevelDto();
    dto.availableSources = await this.lazySources(
      graph,
      level.children.map(hop => [...level.chain, hop]),
      projectId,
      accessor
    );
    dto.blendedFields = level.children.flatMap(hop => hop.fields);
    dto.hiddenFieldNames = level.children.flatMap(hop => hop.hiddenNames);
    return dto;
  }

  /** Joined sources and fields that contain `query`, shallow paths first. Works in both modes. */
  async searchJoinPaths(
    dataMartId: string,
    projectId: string,
    accessor: BlendableSchemaAccessor,
    options: { query: string; cursor?: string; limit?: number; includeDraftTargets?: boolean }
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
      const lastDot = source.aliasPath.lastIndexOf('.');
      const parentPath = lastDot === -1 ? '' : source.aliasPath.slice(0, lastDot);
      const parentAccessible =
        parentPath === '' ? true : (accessibleByAliasPath.get(parentPath) ?? false);
      const directOk = directAccess.get(source.dataMartId) ?? false;
      accessibleByAliasPath.set(source.aliasPath, parentAccessible && directOk);
    }
    for (const source of availableSources) {
      source.isAccessibleForReporting = accessibleByAliasPath.get(source.aliasPath) ?? false;
    }
  }

  private walk(graph: JoinGraph, root: HopState, scope: BlendableSchemaScope | undefined) {
    const out = {
      result: [] as BlendedFieldDto[],
      availableSources: [] as AvailableSourceDto[],
      hiddenFieldNames: [] as string[],
    };
    if (!scope) {
      this.collectBlendedFields(graph, root, out);
      return out;
    }
    const names = new Set(scope.columnNames);
    for (const { hop } of resolveScope(graph, root, scope)) {
      out.availableSources.push(hop.source);
      out.result.push(...hop.fields.filter(field => names.has(field.name)));
      out.hiddenFieldNames.push(...hop.hiddenNames.filter(name => names.has(name)));
    }
    return out;
  }

  private collectBlendedFields(
    graph: JoinGraph,
    state: HopState,
    out: {
      result: BlendedFieldDto[];
      availableSources: AvailableSourceDto[];
      /** Joined column names withheld from `result` because someone hid them — see `hiddenFieldNames`. */
      hiddenFieldNames: string[];
    }
  ): void {
    for (const rel of traversableRelationships(graph, state)) {
      const hop = buildHop(graph, state, rel);
      out.availableSources.push(hop.source);
      if (out.availableSources.length > this.joinPathLimit) throwTooManyJoinPathsError();
      out.hiddenFieldNames.push(...hop.hiddenNames);
      out.result.push(...hop.fields);
      this.collectBlendedFields(graph, hop.next, out);
    }
  }
}
