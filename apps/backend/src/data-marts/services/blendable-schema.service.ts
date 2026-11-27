import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  AvailableSourceDto,
  BlendableSchemaDto,
  BlendedFieldDto,
  CalculatedFieldIssueDto,
} from '../dto/domain/blendable-schema.dto';
import { DataMartRelationshipService } from './data-mart-relationship.service';
import { DataMartService } from './data-mart.service';
import { AccessDecisionService, Action, EntityType } from './access-decision';
import { DataMartSchema } from '../data-storage-types/data-mart-schema.type';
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
  buildHop,
  buildJoinGraph,
  HopState,
  JoinGraph,
  rootHopState,
  traversableRelationships,
} from './join-path-hop';
import { countJoinPaths } from './join-path-walk';

export { flattenSchemaFields } from './join-path-hop';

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
    } = {}
  ): Promise<BlendableSchemaDto> {
    const dataMart = await this.dataMartService.getByIdAndProjectId(dataMartId, projectId);
    const rawSchemaFields = withHiddenFieldsShown(
      dataMart.schema?.fields ?? [],
      options.showHiddenFields ?? []
    ) as DataMartSchema['fields'];
    const mainPrimaryKey = declaredPrimaryKeyFields(
      options.unsavedMainSchemaFields ?? rawSchemaFields
    );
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

    const config: BlendedFieldsConfig = dataMart.blendedFieldsConfig ?? DEFAULT_CONFIG;

    const allStorageRelationships = await this.relationshipService.findByStorageId(
      dataMart.storage.id,
      projectId
    );
    const graph = buildJoinGraph(
      allStorageRelationships,
      config,
      dataMart.storage.type,
      options.includeDraftTargets === true
    );
    const root = rootHopState(dataMartId, mainPrimaryKey);
    if (countJoinPaths(graph, root, this.joinPathLimit) > this.joinPathLimit) {
      throwTooManyJoinPathsError();
    }

    const blendedFields: BlendedFieldDto[] = [];
    const availableSources: AvailableSourceDto[] = [];
    const hiddenBlendedFieldNames: string[] = [];

    this.collectBlendedFields(graph, root, {
      result: blendedFields,
      availableSources,
      hiddenFieldNames: hiddenBlendedFieldNames,
    });

    await this.applyReportingAccess(availableSources, projectId, accessor);

    let issueSources = availableSources;
    let issueFields = blendedFields;
    if (options.includeDraftTargets === true) {
      const publishedSources: AvailableSourceDto[] = [];
      const publishedFields: BlendedFieldDto[] = [];
      this.collectBlendedFields({ ...graph, includeDraftTargets: false }, root, {
        result: publishedFields,
        availableSources: publishedSources,
        // Discarded: this pass exists only to tell draft targets from published ones, and the
        // names it would collect are the same ones the pass above already has.
        hiddenFieldNames: [],
      });
      const publishedPaths = new Set(publishedSources.map(source => source.aliasPath));
      issueSources = availableSources.filter(source => publishedPaths.has(source.aliasPath));
      issueFields = publishedFields;
    }

    // Draft fields may be returned for relationship editing, but formulas remain report-safe: the
    // report builder cannot route through a draft target, so neither may this health verdict.
    const joinedReferenceIndex = buildJoinedReferenceIndex({
      availableSources: issueSources,
      blendedFields: issueFields,
    });

    return {
      nativeFields,
      nativeDescription: dataMart.description ?? undefined,
      blendedFields,
      availableSources,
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
        ...hiddenBlendedFieldNames,
      ],
    };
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
