import { Inject, Injectable, Logger } from '@nestjs/common';
import { BlendableSchemaAccessor, BlendableSchemaService } from './blendable-schema.service';
import { BlendedFieldNameStyle, formatBlendedFieldDisplayName } from './blended-field-display-name';
import { DataMartRelationshipService } from './data-mart-relationship.service';
import {
  DataMartTableReferenceService,
  type TableReferenceMemo,
} from './data-mart-table-reference.service';
import { OutputControlsValidatorService } from './output-controls-validator.service';
import { BlendedQueryBuilderFacade } from '../data-storage-types/facades/blended-query-builder.facade';
import {
  ReportLike,
  shownHiddenFieldsOf,
  usesSuffixedJoinedFieldNames,
} from '../dto/domain/report-like-read-plan';
import { AggregationRule } from '../dto/schemas/aggregation-config.schema';
import { tryAliasPathToCteName } from '../dto/schemas/filter-config.schema';
import { SortRule } from '../dto/schemas/sort-config.schema';
import { ReportAggregateFunction } from '../dto/schemas/aggregate-function.schema';
import { withoutCountBesideSleevedCountDistinct } from '../dto/schemas/field-aggregation-governance';
import { hasMainUniqueCount, joinedUniqueCountSources } from '../dto/schemas/unique-count-sources';
import { UNIQUE_COUNT_LABEL } from '../dto/schemas/aggregation-labels';
import {
  BlendedColumnTypes,
  JoinedUniqueCountSource,
  ResolvedRelationshipChain,
} from '../data-storage-types/interfaces/blended-query-builder.interface';
import { isQueryBuildResult } from '../data-storage-types/interfaces/data-mart-query-builder.interface';
import { chainCteNameOf } from '../data-storage-types/blending/metric-sleeve.planner';
import { ReportDataHeader } from '../dto/domain/report-data-header.dto';
import {
  AvailableSourceDto,
  BlendableSchemaDto,
  BlendedFieldDto,
} from '../dto/domain/blendable-schema.dto';
import { DataStorageType } from '../data-storage-types/enums/data-storage-type.enum';
import { StorageFieldType } from '../dto/domain/storage-field-type';
import { computeEffectiveType } from '../data-storage-types/field-aggregation';
import { BlendingDecision } from '../dto/domain/blending-decision.dto';
import { DataMart } from '../entities/data-mart.entity';
import { DataMartRelationship } from '../entities/data-mart-relationship.entity';
import {
  collectPrimaryKeyRowIdentity,
  collectSchemaFieldPaths,
  collectSchemaFieldPathTypes,
  getMainUniqueCountKeyFields,
} from '../data-storage-types/data-mart-schema.utils';
import { PublicOriginService } from '../../common/config/public-origin.service';
import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';
import { buildDataMartUrl } from '../../common/helpers/data-mart-url.helper';
import { UserProjectionsFetcherService } from './user-projections-fetcher.service';
import { throwDisconnectedReportColumnsError } from '../errors/disconnected-report-columns.error';
import { InvalidQueryColumnsException } from '../errors/invalid-query-columns.exception';
import { buildBlendedFieldIndex } from './blended-field-index';
import { buildJoinedUniqueCountColumnName } from './blended-field-name';
import { collectKnownOutputColumns, withoutUnknownSortColumns } from './known-output-columns.util';
import {
  calculatedDependencyPlans,
  calculatedFieldLevelOf,
  calculatedFieldsOf,
  calculatedRollupAggregationsOf,
  columnFilterWithoutCalculatedFields,
  type CalculatedSchemaField,
} from '../calculated-fields/calculated-field.utils';
import {
  expandJoinedCalculatedField,
  expandOwnFormula,
  type ExpandedFormula,
} from '../calculated-fields/joined-formula-expansion';
import { partitionCalculatedPlans } from '../calculated-fields/calculated-plan-grain';
import { filtersAndRestrictionOf } from './having-group-by.util';
import { joinedMetricNamesOf } from '../calculated-fields/filter-clause-routing';
import { collectReportScope, filtersNameColumnOutsideMain } from './report-scope.util';
import {
  buildFormulaOwnerPlan,
  type FormulaOwnerAnalysis,
} from '../calculated-fields/formula-owner-plan';
import type { FormulaReference } from '../calculated-fields/formula-reference';
import {
  hasLiveJoinedReference,
  liveFormulaReferences,
} from '../calculated-fields/formula-live-reference';
import {
  FORMULA_FUNCTION_DIALECT_RESOLVER,
  FormulaFunctionDialect,
} from '../calculated-fields/formula-function-dialect';
import { TypeResolver } from '../../common/resolver/type-resolver';
import { CalculatedFieldPlan } from '../data-storage-types/utils/sql-clause-renderer';

/** The join paths that joined formulas read, and what each path's raw CTE computes and projects. */
interface JoinedFormulaReads {
  aliasPaths: ReadonlySet<string>;
  byPath: ReadonlyMap<string, Pick<ResolvedRelationshipChain, 'calculatedColumns' | 'rawColumns'>>;
}

/** What the joined calculated fields a report reads add to its query. */
interface JoinedFormulas {
  /** The plan of each joined metric the report names, by its blended name. */
  metricPlans: ReadonlyMap<string, CalculatedFieldPlan>;
  /** An own plan with its joined metrics and joined-reading dependencies inlined, or unchanged. */
  withJoinedReads: (plan: CalculatedFieldPlan) => CalculatedFieldPlan;
  reads: JoinedFormulaReads;
}

const NO_JOINED_FORMULAS: JoinedFormulas = {
  metricPlans: new Map(),
  withJoinedReads: plan => plan,
  reads: { aliasPaths: new Set(), byPath: new Map() },
};

export interface BlendingDecisionOptions {
  /** Resolve report headers from stored schemas without composing SQL or refreshing SQL views. */
  headersOnly?: boolean;
  /**
   * Drop a stored sort rule whose column the current schema no longer offers, instead of letting
   * the validator refuse the whole report over it. Passed ONLY by the paths that execute a STORED
   * report — a scheduled or manual run, the Looker Studio cache fill, the report stream — where no
   * editor is open to fix the rule. Every other caller (a save dry run, an ad-hoc MCP or HTTP
   * query, the Generated SQL preview, the output-schema describe) leaves it off and gets the
   * validator's disconnected error, so the caller learns about the drift.
   */
  degradeStaleSort?: boolean;
  /** See `OutputControlsValidatorService.validateForReport`; set by the ad-hoc HTTP Data read. */
  rejectUnavailableUniqueCountSources?: boolean;
}

@Injectable()
export class BlendedReportDataService {
  private readonly logger = new Logger(BlendedReportDataService.name);

  constructor(
    private readonly relationshipService: DataMartRelationshipService,
    private readonly blendableSchemaService: BlendableSchemaService,
    private readonly blendedQueryBuilderFacade: BlendedQueryBuilderFacade,
    private readonly tableReferenceService: DataMartTableReferenceService,
    private readonly publicOriginService: PublicOriginService,
    private readonly outputControlsValidator: OutputControlsValidatorService,
    private readonly userProjectionsFetcher: UserProjectionsFetcherService,
    @Inject(FORMULA_FUNCTION_DIALECT_RESOLVER)
    private readonly formulaDialects: TypeResolver<DataStorageType, FormulaFunctionDialect>
  ) {}

  /**
   * The joined calculated metrics a filter can name, for the routers that see only A's schema. The
   * schema is loaded only when a filter names a column A does not have, with the options the
   * decision uses, so a caller can hand it on and the read loads it once.
   */
  async joinedMetricNamesFor(
    report: ReportLike,
    accessor: BlendableSchemaAccessor
  ): Promise<{ names: Set<string>; blendableSchema?: BlendableSchemaDto }> {
    const { dataMart } = report;
    const blendableSchema = filtersNameColumnOutsideMain(report)
      ? await this.blendableSchemaService.computeBlendableSchema(
          dataMart.id,
          dataMart.projectId,
          accessor,
          { showHiddenFields: shownHiddenFieldsOf(report), scope: collectReportScope(report) }
        )
      : undefined;
    return {
      names: joinedMetricNamesOf(blendableSchema, dataMart.schema?.fields ?? []),
      blendableSchema,
    };
  }

  async resolveBlendingDecision(
    report: ReportLike,
    accessor: BlendableSchemaAccessor,
    // Reuse an already-resolved schema (totals path) instead of recomputing it here and in the validator.
    precomputedBlendableSchema?: BlendableSchemaDto,
    // Shared across the several compositions one save-time dry run makes, so a SQL-defined Data
    // Mart's view is refreshed once per operation rather than once per composed query.
    tableReferences?: TableReferenceMemo,
    options?: BlendingDecisionOptions
  ): Promise<BlendingDecision> {
    const { columnConfig, dataMart } = report;
    const showHiddenFields = shownHiddenFieldsOf(report);
    // Travels on EVERY decision, blended or not: the reader gates the `Unique Count` header on the
    // same non-empty key the SQL gates the column on, so a key dropped since save takes both (F4).
    const primaryKeyColumns = getMainUniqueCountKeyFields(dataMart.schema?.fields ?? []).map(
      f => f.name
    );
    // A joined Unique Count references its source by alias path, not by column, so it never shows
    // up in `referencedColumns` — it has to be carried separately all the way to the chain builder.
    const uniqueCountAliasPaths = new Set(joinedUniqueCountSources(report.uniqueCountConfig));

    // The stored sort reaches the validator untouched unless the caller asked for degradation. The
    // validator's own answer to a sort column the schema no longer offers is the disconnected
    // error, and that IS the right answer wherever someone can act on it: a save dry run, an
    // ad-hoc MCP or HTTP query, the Generated SQL preview, the output-schema describe. Only the
    // paths that execute a STORED report (a scheduled or manual run, the Looker Studio cache fill,
    // the report stream) pass the flag — no editor is open there to fix the rule, and ORDER BY
    // changes the order of the rows, never their values (under a LIMIT, which is kept, the rows
    // that make the cut may differ — see `withoutUnknownSortColumns`); the same reasoning the
    // stale Unique Count sort below is dropped by. An aggregation or date bucket on such a column
    // still fails below, loudly, because it WOULD change the values. Pruned ahead of the validator
    // and against the very set it reads; the schema this costs is one every report with a sort
    // resolves below anyway.
    const degradeStaleSort = options?.degradeStaleSort === true;
    let blendableSchema = precomputedBlendableSchema;
    const scope = collectReportScope(report);
    const loadBlendableSchema = async (): Promise<BlendableSchemaDto> =>
      (blendableSchema ??= await this.blendableSchemaService.computeBlendableSchema(
        dataMart.id,
        dataMart.projectId,
        accessor,
        { showHiddenFields, scope }
      ));
    // One schema for the validator and for every step below that reads one.
    if (columnConfig != null || scope.columnNames.length > 0 || scope.aliasPaths.length > 0) {
      await loadBlendableSchema();
    }
    let sortConfig = report.sortConfig ?? null;
    // `sort` travels only on a degraded decision, so a reader can tell "apply this in place of
    // the stored rules" from "the stored rules stand" — an empty pruned list is a real answer.
    const withDegradedSort = <T extends BlendingDecision>(decision: T): T =>
      degradeStaleSort ? { ...decision, sort: sortConfig } : decision;
    if (degradeStaleSort && sortConfig && sortConfig.length > 0) {
      blendableSchema = await loadBlendableSchema();
      const hasActualizedSchema =
        blendableSchema.nativeFields.length > 0 || blendableSchema.blendedFields.length > 0;
      if (hasActualizedSchema) {
        const { kept, dropped } = withoutUnknownSortColumns(
          sortConfig,
          collectKnownOutputColumns(blendableSchema)
        );
        if (dropped.length > 0) {
          sortConfig = kept;
          this.logger.warn(
            `Data Mart ${dataMart.id}: dropped the sort on ${dropped.map(c => `"${c}"`).join(', ')} — ` +
              'the column is missing from the current output schema'
          );
        }
      }
    }

    // Single chokepoint for every caller — the run paths, the Generated SQL preview, MCP and HTTP
    // queries, the output-schema describe — so schema drift since save is caught once, here. A
    // degrading run hands it the pruned sort; everyone else's stale sort reaches it as stored and
    // comes back as the disconnected error.
    await this.outputControlsValidator.validateForReport({
      storageType: dataMart.storage.type,
      dataMartId: dataMart.id,
      projectId: dataMart.projectId,
      columnConfig: columnConfig ?? null,
      filterConfig: report.filterConfig ?? null,
      sortConfig,
      limitConfig: report.limitConfig ?? null,
      aggregationConfig: report.aggregationConfig ?? null,
      dateTruncConfig: report.dateTruncConfig ?? null,
      uniqueCountConfig: report.uniqueCountConfig ?? null,
      accessor,
      dataMartSchemaFields: dataMart.schema?.fields,
      precomputedBlendableSchema: blendableSchema,
      showHiddenFields,
      rejectUnavailableUniqueCountSources: options?.rejectUnavailableUniqueCountSources,
      havingGroupBy: 'havingGroupBy' in report ? report.havingGroupBy : undefined,
    });

    const postJoinFilterColumns: string[] = [];
    const preJoinFilterColumns: string[] = [];
    for (const rule of report.filterConfig ?? []) {
      if (rule.placement === 'pre-join') {
        preJoinFilterColumns.push(rule.column);
      } else {
        postJoinFilterColumns.push(rule.column);
      }
    }
    const sortColumns = (sortConfig ?? []).map(s => s.column);
    const hasPreJoinFilters = preJoinFilterColumns.length > 0;
    // Set by Totals and by a havingGroupBy read; a persisted `Report` never carries one.
    // Any filter loaded the schema above, so a filter on a joined metric is routed to HAVING.
    const { filters: routedFilters, groupRestriction } = filtersAndRestrictionOf(
      report,
      dataMart.schema?.fields ?? [],
      joinedMetricNamesOf(blendableSchema, dataMart.schema?.fields ?? [])
    );
    const restrictionColumns = [
      ...(groupRestriction?.dimensions ?? []),
      ...(groupRestriction?.having ?? []).map(rule => rule.column),
    ];

    if (columnConfig === null || columnConfig === undefined) {
      // Without an explicit column config the native projection is "all native
      // columns". A blended SQL build needs an explicit column list, so any
      // blended reference (post-join filter / sort / pre-join slice / joined
      // Unique Count) while columnConfig is null is malformed — reject early
      // instead of falling through to a native query that can't resolve it.
      if (
        postJoinFilterColumns.length === 0 &&
        sortColumns.length === 0 &&
        restrictionColumns.length === 0 &&
        !hasPreJoinFilters &&
        uniqueCountAliasPaths.size === 0
      ) {
        return withDegradedSort({ needsBlending: false, primaryKeyColumns });
      }

      blendableSchema = await loadBlendableSchema();
      const blendedFieldsByName = new Map(blendableSchema.blendedFields.map(f => [f.name, f]));
      const blendedRefs = [...postJoinFilterColumns, ...sortColumns, ...restrictionColumns].filter(
        c => blendedFieldsByName.has(c)
      );
      if (blendedRefs.length === 0 && !hasPreJoinFilters && uniqueCountAliasPaths.size === 0) {
        return withDegradedSort({ needsBlending: false, primaryKeyColumns });
      }

      throw new BusinessViolationException(
        'Cannot build report SQL: blended output controls require an explicit column selection',
        {
          blendedFilterOrSortColumns: blendedRefs,
          preJoinColumns: preJoinFilterColumns,
          uniqueCountSources: [...uniqueCountAliasPaths],
        }
      );
    }

    blendableSchema = await loadBlendableSchema();

    const fieldIndex = buildBlendedFieldIndex(blendableSchema);
    const preJoinAliasPaths = new Set<string>(
      preJoinFilterColumns
        .map(column => fieldIndex.get(column)?.aliasPath)
        .filter((p): p is string => p != null)
    );

    const blendedFieldsByName = new Map(blendableSchema.blendedFields.map(f => [f.name, f]));

    // A calculated field renders through the builder's `calculatedFields` channel — its stored
    // formula, substituted and qualified against `main` — never as a plain projected column. Built
    // exactly as `ReportSqlComposerService.compose` builds it on the flat path, and its name is
    // stripped out of every column list below by the helper that binds the two together.
    const schemaFields = dataMart.schema?.fields ?? [];
    const selectedCalculated = calculatedFieldsOf(schemaFields).filter(f =>
      columnConfig.includes(f.name)
    );
    // A predicate on a Calculated Field compares its FORMULA, so the plan must
    // reach the builder even when the report does not SELECT the field — `selectedCalculated` is
    // selection-only by design, and it is what the PROJECTION is built from. The restriction's
    // HAVING counts: on the Totals path the report's metric filters travel there, not in
    // `filterConfig`.
    const predicateColumns = new Set([
      ...postJoinFilterColumns,
      ...preJoinFilterColumns,
      ...(groupRestriction?.having ?? []).map(rule => rule.column),
    ]);
    const filteredCalculated = calculatedFieldsOf(schemaFields).filter(f =>
      predicateColumns.has(f.name)
    );
    // The dialect is resolved only for a report that actually names a metric: a seventh
    // DataStorageType added without a dialect entry must break formulas, not every report on that
    // storage.
    const formulaDialect =
      selectedCalculated.length > 0 || filteredCalculated.length > 0
        ? await this.formulaDialects.resolve(dataMart.storage.type)
        : undefined;
    const planOf = (
      f: CalculatedSchemaField,
      dialect: FormulaFunctionDialect,
      selected: boolean
    ): CalculatedFieldPlan => ({
      outputName: f.name,
      type: String(f.type),
      formula: f.calculated.formula,
      level: calculatedFieldLevelOf(f, schemaFields),
      // The output schema reads only the plans of selected fields.
      ...(selected && {
        rollupAggregations: calculatedRollupAggregationsOf(f, schemaFields, dataMart.storage.type),
      }),
      // The formulas this one reads, carried so the renderer can substitute them. The joined
      // expansion below inlines each one that reads joined data, so the access check sees it.
      dependencies: calculatedDependencyPlans(f, schemaFields),
      alias: f.alias?.trim() || undefined,
      description: f.description?.trim() || undefined,
      // Which Data Mart each aggregate call reads. Always analysed, not only when a
      // joined path is present: absent means "not analysed" to the blended builder, which then
      // refuses a joined formula outright — and that is also the right reading of a formula
      // persisted before validation existed and no longer parseable, so the parse failure
      // degrades to it instead of leaving a blending decision as a 500.
      formulaOwnership: this.analyseFormulaOwnership(f.calculated.formula, dialect),
    });
    const plansFor = (
      fields: readonly CalculatedSchemaField[],
      selected: boolean
    ): CalculatedFieldPlan[] =>
      formulaDialect
        ? partitionCalculatedPlans(
            fields.map(f => planOf(f, formulaDialect, selected)),
            report.aggregationConfig ?? undefined
          ).all
        : [];
    const ownCalculatedFields = plansFor(selectedCalculated, true);
    const ownFilterMetrics = plansFor(filteredCalculated, false);
    // The restriction's own columns count as read: Totals and a `havingGroupBy` read carry keys
    // there that `columnConfig` lacks, so a joined formula named only by a restriction is planned
    // as a selected one is.
    const joined = await this.composeJoinedFormulas(
      dataMart,
      blendableSchema,
      [
        ...columnConfig,
        ...preJoinFilterColumns,
        ...postJoinFilterColumns,
        ...sortColumns,
        ...restrictionColumns,
      ],
      [...ownCalculatedFields, ...ownFilterMetrics],
      usesSuffixedJoinedFieldNames(report) ? 'suffix' : 'prefix'
    );
    // After the joined refusal: a field that is both unavailable and hidden gets its reason.
    this.assertNoOrphanedColumnReferences(
      dataMart,
      columnConfig,
      blendedFieldsByName,
      blendableSchema.hiddenFieldNames
    );
    const joinedMetricPlansOf = (columns: Iterable<string>): CalculatedFieldPlan[] =>
      [...new Set(columns)].flatMap(column => joined.metricPlans.get(column) ?? []);
    const calculatedFields = [
      ...ownCalculatedFields.map(joined.withJoinedReads),
      ...joinedMetricPlansOf(columnConfig),
    ];
    // The restriction sleeves are planned from this list, so it holds every plan the restriction
    // names, selected or not.
    const calculatedFilterMetrics = [
      ...ownFilterMetrics.map(joined.withJoinedReads),
      ...joinedMetricPlansOf(predicateColumns),
    ];
    const havingMetrics = [
      ...(groupRestriction?.calculatedHavingMetrics ?? []).map(joined.withJoinedReads),
      ...joinedMetricPlansOf((groupRestriction?.having ?? []).map(rule => rule.column)),
    ];
    const restriction = groupRestriction && {
      ...groupRestriction,
      calculatedHavingMetrics: havingMetrics.length > 0 ? havingMetrics : undefined,
    };
    // Non-null: the helper only returns `undefined` for an undefined `columnFilter`, and the
    // null/undefined `columnConfig` branch above has already returned.
    const nonMetricColumns = columnFilterWithoutCalculatedFields(columnConfig, calculatedFields)!;

    const referencedColumns = new Set<string>(
      [
        ...nonMetricColumns,
        ...postJoinFilterColumns,
        ...sortColumns,
        // Totals and a `havingGroupBy` read keep restriction keys outside `columnConfig`. The
        // emitted SQL still references them, so they must count as referenced here too:
        // otherwise a JOINED restriction dimension never reaches `buildRelationshipChains`, its
        // qualifier falls back to `main."<alias>"` (unrecognized name), its source is never
        // access-checked, and a report whose ONLY blended reference was that dimension is routed
        // to the flat builder altogether.
        ...restrictionColumns,
        // A joined reference inside a formula (`{{ref path="orders" field="amount"}}`) names its
        // source by alias path and its field by the source's ORIGINAL name, so it appears in no
        // column list at all. Every consequence of this set follows from it being here: the
        // source is access-checked, the report routes to the blended builder instead of the flat
        // one, and the chain projects the column the metric sleeve reads. A filtered metric
        // renders in HAVING, so its formula counts as a selected one's does.
        ...this.formulaJoinedFieldNames(
          [...calculatedFields, ...calculatedFilterMetrics],
          blendableSchema.blendedFields
        ),
        // A joined metric renders from its plan; its own table has no column of that name.
      ].filter(column => !joined.metricPlans.has(column))
    );
    const hasBlendedColumns =
      Array.from(referencedColumns).some(col => blendedFieldsByName.has(col)) ||
      joined.reads.aliasPaths.size > 0;
    const blendedDataHeaders = this.buildBlendedDataHeaders(
      nonMetricColumns,
      blendedFieldsByName,
      dataMart.storage.type,
      usesSuffixedJoinedFieldNames(report) ? 'suffix' : 'prefix'
    );

    if (!hasBlendedColumns && !hasPreJoinFilters && uniqueCountAliasPaths.size === 0) {
      return withDegradedSort({
        needsBlending: false,
        columnFilter: columnConfig,
        blendedDataHeaders,
        primaryKeyColumns,
        // Carried rather than dropped: they are already built above, and a caller that only names
        // the report's columns would otherwise parse every formula a second time. Callers that
        // execute overwrite this from `compose()` on this path anyway — safe because non-empty
        // plans mean a calculated field is selected, which makes `hasOutputControls` true.
        calculatedFields: calculatedFields.length > 0 ? calculatedFields : undefined,
      });
    }

    await this.assertAllRequestedSourcesAccessible(
      blendableSchema.blendedFields,
      blendableSchema.availableSources,
      referencedColumns,
      preJoinAliasPaths,
      uniqueCountAliasPaths,
      joined.reads.aliasPaths,
      accessor
    );

    // The output-schema tool needs the same selected headers and access checks as a report run,
    // but resolving table references below can CREATE OR REPLACE VIEW for a SQL Data Mart that
    // keeps its technical view.
    // AvailableSourceDto already carries the source's current Unique Count key, so no warehouse
    // reference or SQL build is needed to name even a joined Unique Count column.
    if (options?.headersOnly) {
      const normalizedAggregations = this.withoutJoinedCountBesideCountDistinct(
        report.aggregationConfig ?? [],
        new Set(blendableSchema.blendedFields.map(f => f.name))
      );
      return {
        needsBlending: true,
        columnFilter: nonMetricColumns,
        blendedDataHeaders,
        calculatedFields: calculatedFields.length > 0 ? calculatedFields : undefined,
        uniqueCountSources: this.resolveUniqueCountSources(
          uniqueCountAliasPaths,
          [],
          blendableSchema.availableSources,
          usesSuffixedJoinedFieldNames(report) ? 'suffix' : 'prefix',
          true
        ),
        aggregations: normalizedAggregations,
        primaryKeyColumns,
      };
    }

    const mainTableReference = await this.tableReferenceService.resolveTableName(
      dataMart.id,
      dataMart.projectId,
      tableReferences,
      { inlineSqlReferences: true }
    );

    const publicOrigin = this.publicOriginService.getPublicOrigin();
    const mainDataMartUrl = buildDataMartUrl(
      publicOrigin,
      dataMart.projectId,
      dataMart.id,
      '/data-setup'
    );

    const allRelationships = await this.relationshipService.findBySourceDataMartId(dataMart.id);
    const chains = await this.buildRelationshipChains(
      nonMetricColumns,
      referencedColumns,
      blendableSchema.blendedFields,
      blendableSchema.availableSources,
      allRelationships,
      dataMart.projectId,
      publicOrigin,
      preJoinAliasPaths,
      uniqueCountAliasPaths,
      joined.reads,
      tableReferences
    );

    const uniqueCountSources = this.resolveUniqueCountSources(
      uniqueCountAliasPaths,
      chains,
      blendableSchema.availableSources,
      usesSuffixedJoinedFieldNames(report) ? 'suffix' : 'prefix'
    );

    const liveChains = this.withoutChainsOnlyADroppedUniqueCountNeeded(
      chains,
      uniqueCountSources,
      blendableSchema.blendedFields,
      referencedColumns,
      preJoinAliasPaths,
      joined.reads.aliasPaths
    );

    // `uniqueCountSources` is resolved from the CURRENT schema while `uniqueCountConfig` comes from
    // the STORED report, so a source that lost its key or its reporting inclusion is dropped just
    // above. A stored sort on its metric would still render `ORDER BY "<source>__unique_count"`
    // against a SELECT that no longer has it — a warehouse error on every scheduled run, which
    // never opens the editor that prunes the rule. Drop those rules alongside the metric, the same
    // way the main path does (see ReportSqlComposerService.compose).
    const stalePaths = [...uniqueCountAliasPaths].filter(
      path => !uniqueCountSources.some(source => source.aliasPath === path)
    );
    const sortBeforeUniqueCountPrune = sortConfig;
    if (stalePaths.length > 0) {
      sortConfig = this.withoutStaleUniqueCountSorts(
        sortConfig ?? [],
        stalePaths,
        dataMart,
        blendedFieldsByName
      );
    }
    // A column silently leaving a nightly export shifts every formula to its right, and nothing
    // else in this path says a word about it.
    if (stalePaths.length > 0) {
      this.logger.warn(
        `Data Mart ${dataMart.id}: dropped the Unique Count column of ${stalePaths.join(', ')} — ` +
          'the source is gone, excluded from reporting, or has no usable primary key' +
          (sortConfig?.length === sortBeforeUniqueCountPrune?.length
            ? ''
            : ', and its sort rule with it')
      );
    }

    const normalizedAggregations = this.withoutJoinedCountBesideCountDistinct(
      report.aggregationConfig ?? [],
      new Set(blendableSchema.blendedFields.map(f => f.name))
    );
    if (normalizedAggregations) {
      this.logger.warn(
        `Data Mart ${dataMart.id}: dropped a joined COUNT that would duplicate its COUNT_DISTINCT ` +
          `column (${report.aggregationConfig?.length ?? 0} → ${normalizedAggregations.length} aggregations)`
      );
    }
    const blendedResult = await this.blendedQueryBuilderFacade.buildBlendedQuery(
      dataMart.storage.type,
      {
        mainTableReference,
        mainDataMartTitle: dataMart.title,
        mainDataMartUrl,
        chains: liveChains,
        columns: nonMetricColumns,
        calculatedFields: calculatedFields.length > 0 ? calculatedFields : undefined,
        calculatedFilterMetrics:
          calculatedFilterMetrics.length > 0 ? calculatedFilterMetrics : undefined,
        // The clause each predicate belongs in is decided here, from the rule and the field's
        // level, and carried on the rule — the builder reads it and never re-derives it.
        filters: routedFilters.length > 0 ? routedFilters : undefined,
        sort: sortConfig ?? undefined,
        limit: report.limitConfig ?? undefined,
        aggregations: normalizedAggregations ?? report.aggregationConfig ?? undefined,
        dateTruncs: report.dateTruncConfig ?? undefined,
        uniqueCount: hasMainUniqueCount(report.uniqueCountConfig),
        primaryKeyColumns,
        uniqueCountSources,
        columnTypes: this.buildBlendedColumnTypes(blendableSchema),
        fieldIndex,
        groupRestriction: restriction,
        distinct: 'distinct' in report ? report.distinct : undefined,
      }
    );
    const blendedSql = isQueryBuildResult(blendedResult) ? blendedResult.sql : blendedResult;
    const params = isQueryBuildResult(blendedResult) ? blendedResult.params : undefined;

    // On this path the SQL above is what executes, so `sort` (when degrading) records the rules it
    // actually rendered — after the Unique Count prune too — rather than steering a reader.
    return withDegradedSort({
      needsBlending: true,
      blendedSql,
      params,
      columnFilter: nonMetricColumns,
      calculatedFields: calculatedFields.length > 0 ? calculatedFields : undefined,
      blendedDataHeaders,
      chains: liveChains,
      aggregations: normalizedAggregations,
      primaryKeyColumns,
      // The SAME array the builder rendered sleeves from — the reader's headers must not be a
      // second, independently-derived list, or a source dropped here still gets a header.
      uniqueCountSources,
    });
  }

  /**
   * The blended column names a selected or filtered metric's formula reads from a joined Data Mart.
   *
   * A `{{ref}}` tag carries the STRUCTURAL identity, while every column list downstream speaks the
   * unified `<path>__<field>` name, so the two are matched on `(aliasPath, originalFieldName)` and
   * never as strings. HIDDEN fields are matched too — being hidden must not become a way past the
   * access check.
   *
   * Only LIVE references count: one inside a SQL comment must neither pull a source into the access
   * check nor route a report to the blended builder. A reference resolving to nothing is silent
   * here; the composition-time validator reports it as a broken metric.
   */
  private formulaJoinedFieldNames(
    calculatedFields: readonly CalculatedFieldPlan[],
    blendedFields: BlendedFieldDto[]
  ): string[] {
    if (calculatedFields.length === 0) return [];
    const nameByIdentity = new Map(
      blendedFields.map(f => [`${f.aliasPath}\u241F${f.originalFieldName}`, f.name])
    );
    const names: string[] = [];
    for (const metric of calculatedFields) {
      for (const ref of this.liveReferencesOrNone(metric.formula)) {
        if (ref.path === '') continue;
        const name = nameByIdentity.get(`${ref.path}\u241F${ref.field}`);
        if (name !== undefined) names.push(name);
      }
    }
    return names;
  }

  /**
   * A formula persisted before save-time validation existed can be unparseable, and a blending
   * decision is not where that is reported: the composition-time validator names the metric
   * (`brokenReferencesOf`) as a 400. Both readers of a stored formula here therefore degrade the
   * same way rather than throwing `FormulaReferenceSyntaxError` out as a 500 \u2014 an unanalysable
   * formula names no joined source, and "not analysed" is already the state the blended builder
   * refuses a joined formula on.
   */
  private liveReferencesOrNone(formula: string): FormulaReference[] {
    try {
      return liveFormulaReferences(formula);
    } catch {
      return [];
    }
  }

  private analyseFormulaOwnership(
    formula: string,
    dialect: FormulaFunctionDialect
  ): FormulaOwnerAnalysis | undefined {
    try {
      return buildFormulaOwnerPlan(formula, name => dialect.isAggregateFunction(name));
    } catch {
      return undefined;
    }
  }

  /**
   * Resolves each configured joined source to the chain and key its `COUNT(DISTINCT …)` needs.
   *
   * A source is dropped when its chain could not be built, its alias path no longer exists, it is
   * excluded from reporting, or its primary key is gone — the sleeve has nothing it may count in
   * any of those cases. Whatever survives is what BOTH the SQL and the result headers are built
   * from, so every one of those predicates has to live here rather than downstream.
   */
  private resolveUniqueCountSources(
    uniqueCountAliasPaths: ReadonlySet<string>,
    chains: ResolvedRelationshipChain[],
    availableSources: AvailableSourceDto[],
    nameStyle: BlendedFieldNameStyle,
    headersOnly = false
  ): JoinedUniqueCountSource[] {
    const chainByCteName = new Map(chains.map(c => [c.cteName, c]));
    const sourceByAliasPath = new Map(availableSources.map(s => [s.aliasPath, s]));

    return [...uniqueCountAliasPaths]
      .map(aliasPath => {
        const cteName = tryAliasPathToCteName(aliasPath);
        const chain = cteName === undefined ? undefined : chainByCteName.get(cteName);
        const source = sourceByAliasPath.get(aliasPath);
        const pkColumns = headersOnly
          ? (source?.uniqueCountKeyFields ?? [])
          : (chain?.targetPrimaryKeyFields ?? []);
        if (
          (!headersOnly && !chain) ||
          !source ||
          source.isIncluded === false ||
          pkColumns.length === 0 ||
          cteName === undefined
        ) {
          return undefined;
        }
        return {
          aliasPath,
          cteName,
          pkColumns,
          // The SQL identifier comes from the alias path; the free-form display prefix stays out
          // of SQL and rides along as the header's display alias.
          outputLabel: buildJoinedUniqueCountColumnName(aliasPath),
          // The metric is a joined field like any other, so its header follows the same
          // per-destination convention every other joined column's does.
          displayLabel: formatBlendedFieldDisplayName(
            {
              name: UNIQUE_COUNT_LABEL,
              // A blank Output Alias would render the bare `Unique Count` — the main Data Mart's
              // own header. Same fallback the picker's row uses.
              outputPrefix: source.defaultAlias.trim() || source.title,
            },
            nameStyle
          ),
        };
      })
      .filter((s): s is JoinedUniqueCountSource => s !== undefined);
  }

  /**
   * Drops the chains that exist ONLY to serve a joined Unique Count `resolveUniqueCountSources`
   * then dropped. `uniqueCountConfig` seeds the chain set by alias path, so such a source still had
   * its CTE built and LEFT JOINed — a paid warehouse scan feeding a column nobody reads.
   *
   * Narrow, and it must stay that way: `buildRelationshipChains` is NOT filtered by `isIncluded`,
   * and that is load-bearing — an excluded source's fields stay selectable, and `ORDER BY
   * orders__amount` on one resolves precisely BECAUSE the join is built unconditionally. So this
   * recomputes the chain set as if `uniqueCountConfig` had never seeded it, then adds back the
   * surviving sources and their ancestors. A chain goes only when nothing else wanted it.
   */
  private withoutChainsOnlyADroppedUniqueCountNeeded(
    chains: ResolvedRelationshipChain[],
    uniqueCountSources: JoinedUniqueCountSource[],
    blendedFields: BlendedFieldDto[],
    referencedColumns: ReadonlySet<string>,
    preJoinAliasPaths: ReadonlySet<string>,
    formulaAliasPaths: ReadonlySet<string>
  ): ResolvedRelationshipChain[] {
    // Mirrors buildRelationshipChains' own `requestedBlendedFields` — the two must not drift.
    const stillNeeded = this.collectNeededAliasPaths(
      blendedFields.filter(f => referencedColumns.has(f.name)),
      new Set([
        ...preJoinAliasPaths,
        ...formulaAliasPaths,
        ...uniqueCountSources.map(s => s.aliasPath),
      ])
    );
    const keptCteNames = new Set(
      [...stillNeeded]
        .map(tryAliasPathToCteName)
        .filter((name): name is string => name !== undefined)
    );
    const kept = chains.filter(chain => keptCteNames.has(chain.cteName));
    return kept.length === chains.length ? chains : kept;
  }

  /**
   * Drops the sort rules that point at a joined Unique Count the SELECT no longer emits.
   *
   * A real field may legitimately own the metric's `<aliasPath>__unique_count` name — then the rule
   * sorts by that field and must survive the source being dropped. A HIDDEN blended field does not
   * count as an owner: it is not projected, the picker's own repair excludes it, and disagreeing
   * here means a scheduled run keeps sorting by it while opening the editor deletes the rule.
   */
  private withoutStaleUniqueCountSorts(
    sortConfig: SortRule[],
    stalePaths: string[],
    dataMart: DataMart,
    blendedFieldsByName: ReadonlyMap<string, BlendedFieldDto>
  ): SortRule[] {
    const nativeNames = new Set(collectSchemaFieldPaths(dataMart.schema?.fields ?? []));
    const staleColumns = new Set(
      stalePaths.map(buildJoinedUniqueCountColumnName).filter(name => {
        if (nativeNames.has(name)) return false;
        const owner = blendedFieldsByName.get(name);
        return owner === undefined || owner.isHidden === true;
      })
    );
    if (staleColumns.size === 0) return sortConfig;
    return sortConfig.filter(rule => !staleColumns.has(rule.column));
  }

  /**
   * A saved COUNT beside a joined COUNT_DISTINCT is dropped rather than rejected: the two are
   * computed at different grains and can invert, but the report was valid when it was saved.
   * Returns undefined when nothing changed, so callers keep their own list.
   */
  private withoutJoinedCountBesideCountDistinct(
    aggregations: AggregationRule[],
    joinedColumns: ReadonlySet<string>
  ): AggregationRule[] | undefined {
    const functionsByJoinedColumn = new Map<string, ReportAggregateFunction[]>();
    for (const rule of aggregations) {
      if (!joinedColumns.has(rule.column)) continue;
      functionsByJoinedColumn.set(rule.column, [
        ...(functionsByJoinedColumn.get(rule.column) ?? []),
        rule.function,
      ]);
    }

    const dropped = new Set<string>();
    for (const [column, functions] of functionsByJoinedColumn) {
      const kept = new Set(withoutCountBesideSleevedCountDistinct(functions));
      for (const fn of functions) {
        if (!kept.has(fn)) dropped.add(`${column}\u0000${fn}`);
      }
    }
    if (dropped.size === 0) return undefined;
    return aggregations.filter(rule => !dropped.has(`${rule.column}\u0000${rule.function}`));
  }

  private buildBlendedColumnTypes(blendableSchema: BlendableSchemaDto): BlendedColumnTypes {
    const postJoin = new Map<string, string>();
    for (const nf of collectSchemaFieldPathTypes(blendableSchema.nativeFields)) {
      postJoin.set(nf.name, nf.type);
    }
    for (const bf of blendableSchema.blendedFields) postJoin.set(bf.name, bf.type);
    return { postJoin };
  }

  /**
   * `nameStyle` is the destination's joined-field naming convention. The resulting alias IS the
   * string the destination renders — the Google Sheets writer both writes it into row 1 and
   * persists it into `OWOX_COLUMNS`, so the two must come from here rather than being recomposed
   * downstream.
   */
  private buildBlendedDataHeaders(
    columnConfig: string[],
    blendedFieldsByName: Map<string, BlendedFieldDto>,
    storageType: DataStorageType,
    nameStyle: BlendedFieldNameStyle
  ): ReportDataHeader[] {
    const headers: ReportDataHeader[] = [];
    for (const col of columnConfig) {
      const blendedField = blendedFieldsByName.get(col);
      if (blendedField) {
        const effectiveType = computeEffectiveType(
          blendedField.type as StorageFieldType,
          blendedField.aggregateFunction,
          storageType
        );
        headers.push(
          new ReportDataHeader(
            blendedField.name,
            formatBlendedFieldDisplayName(blendedField, nameStyle),
            blendedField.description || undefined,
            effectiveType,
            blendedField.aggregateFunction
          )
        );
      }
    }
    return headers;
  }

  /**
   * The minimal set of chains needed to satisfy the requested columns.
   *
   * Each `cteName` is derived from the full `aliasPath`, which is what guarantees uniqueness when
   * two relationships in the tree share a `targetAlias` — allowed under the
   * `(sourceDataMart, targetAlias)` constraint.
   *
   * A field at depth ≥ 2 pulls in ALL its ancestors, or the SQL cannot form a valid join chain:
   * C would join directly to main, using conditions that reference B's fields.
   */
  private async buildRelationshipChains(
    columnConfig: string[],
    referencedColumns: ReadonlySet<string>,
    blendedFields: BlendedFieldDto[],
    availableSources: AvailableSourceDto[],
    directRelationships: DataMartRelationship[],
    projectId: string,
    publicOrigin: string,
    preJoinAliasPaths: ReadonlySet<string>,
    uniqueCountAliasPaths: ReadonlySet<string>,
    formulaReads: JoinedFormulaReads,
    tableReferences?: TableReferenceMemo
  ): Promise<ResolvedRelationshipChain[]> {
    const requestedBlendedFields = blendedFields.filter(f => referencedColumns.has(f.name));

    if (
      requestedBlendedFields.length === 0 &&
      preJoinAliasPaths.size === 0 &&
      uniqueCountAliasPaths.size === 0 &&
      formulaReads.aliasPaths.size === 0
    ) {
      return [];
    }

    // Requesting a field at aliasPath "b.c" requires resolving "b" as well so the join
    // chain is contiguous; otherwise C would try to join directly to main using B's keys.
    const neededPaths = this.collectNeededAliasPaths(
      requestedBlendedFields,
      new Set([...preJoinAliasPaths, ...uniqueCountAliasPaths, ...formulaReads.aliasPaths])
    );

    const sourceByPath = new Map(availableSources.map(s => [s.aliasPath, s]));
    const neededSources: AvailableSourceDto[] = [];
    for (const path of neededPaths) {
      const src = sourceByPath.get(path);
      if (src) neededSources.push(src);
    }

    const directRelMap = new Map(directRelationships.map(r => [r.id, r]));
    const relationshipsById = new Map(directRelMap);
    const missingIds = Array.from(
      new Set(neededSources.map(src => src.relationshipId).filter(id => !relationshipsById.has(id)))
    );
    if (missingIds.length > 0) {
      const fetched = await this.relationshipService.findByIds(missingIds);
      for (const rel of fetched) {
        relationshipsById.set(rel.id, rel);
      }
    }

    // Bucket by `aliasPath`, not `sourceRelationshipId` — one relationship can be the leaf of several paths when its parent is reachable via different aliases.
    const fieldsByAliasPath = new Map<string, BlendedFieldDto[]>();
    for (const field of requestedBlendedFields) {
      const bucket = fieldsByAliasPath.get(field.aliasPath) ?? [];
      bucket.push(field);
      fieldsByAliasPath.set(field.aliasPath, bucket);
    }

    const sortedSources = [...neededSources].sort((a, b) => a.depth - b.depth);

    const columnConfigSet = new Set(columnConfig);
    const chains: ResolvedRelationshipChain[] = [];
    for (const src of sortedSources) {
      const rel = relationshipsById.get(src.relationshipId);
      if (!rel) continue;

      const segments = src.aliasPath.split('.');
      const cteName = chainCteNameOf(src.aliasPath);
      const parentAlias = segments.length === 1 ? 'main' : segments.slice(0, -1).join('_');

      // A join target keeps its view: inline, its SQL would reach Run History readers who cannot
      // see that Data Mart, and could bind to the generated CTE names.
      const targetTableReference = await this.tableReferenceService.resolveTableName(
        rel.targetDataMart.id,
        projectId,
        tableReferences
      );
      const targetDataMartUrl = buildDataMartUrl(
        publicOrigin,
        projectId,
        rel.targetDataMart.id,
        '/data-setup'
      );

      const chainBlendedFields = (fieldsByAliasPath.get(src.aliasPath) ?? []).map(f => ({
        targetFieldName: f.originalFieldName,
        outputAlias: f.name,
        // Hide fields referenced only by filterConfig — they flow through CTEs so
        // WHERE can reference them, but must not appear in the final SELECT.
        isHidden: f.isHidden || !columnConfigSet.has(f.name),
        aggregateFunction: f.aggregateFunction,
        targetFieldType: f.sourceFieldType ?? f.type,
      }));

      chains.push({
        relationship: rel,
        targetTableReference,
        parentAlias,
        cteName,
        blendedFields: chainBlendedFields,
        targetDataMartTitle: rel.targetDataMart.title,
        targetDataMartUrl,
        targetPrimaryKeyFields: collectPrimaryKeyRowIdentity(
          rel.targetDataMart.schema?.fields ?? []
        ),
        ...formulaReads.byPath.get(src.aliasPath),
      });
    }

    this.assertNoChainCollisions(chains);

    return chains;
  }

  /**
   * Expands each joined calculated field the report reads, by name or through the closure of an
   * own formula: a plan per joined metric, own plans with their joined metrics and joined-reading
   * dependencies inlined, and what each join path's raw CTE computes and projects for them. A field
   * the expansion cannot use is refused with its reason, on every surface that names it.
   *
   * The tree is one database read, so it is read only when the report reads such a field.
   */
  private async composeJoinedFormulas(
    dataMart: DataMart,
    blendableSchema: BlendableSchemaDto,
    namedColumns: readonly string[],
    ownPlans: readonly CalculatedFieldPlan[],
    nameStyle: BlendedFieldNameStyle
  ): Promise<JoinedFormulas> {
    const schemaFields = dataMart.schema?.fields ?? [];
    const ownColumnNames = new Set(collectSchemaFieldPaths(schemaFields));
    const calculated = blendableSchema.blendedFields.filter(f => f.isCalculated === true);
    // A native column wins over a joined field whose unified name it shares.
    const byName = new Map(
      calculated.filter(f => !ownColumnNames.has(f.name)).map(f => [f.name, f])
    );
    const identities = new Set(calculated.map(f => `${f.aliasPath}\u241F${f.originalFieldName}`));
    const named = [...new Set(namedColumns)].flatMap(column => byName.get(column) ?? []);
    // A selected and a filtered plan of one field expand alike. An own plan whose text alone reads
    // joined columns keeps its plan; one whose dependency reads joined data must inline it.
    const readers = [...new Map(ownPlans.map(plan => [plan.outputName, plan])).values()].filter(
      plan =>
        (plan.dependencies ?? []).some(p => hasLiveJoinedReference(p.formula)) ||
        this.liveReferencesOrNone(plan.formula).some(ref =>
          identities.has(`${ref.path}\u241F${ref.field}`)
        )
    );
    if (named.length === 0 && readers.length === 0) return NO_JOINED_FORMULAS;

    const tree = await this.blendableSchemaService.joinedFormulaTree(
      dataMart.id,
      dataMart.projectId,
      blendableSchema
    );
    const refusals: { column: string; message: string }[] = [];
    const aliasPaths = new Set<string>();
    const computed = new Map<
      string,
      { plans: Map<string, CalculatedFieldPlan>; columns: Set<string> }
    >();
    const compute = (
      path: string,
      plans: readonly CalculatedFieldPlan[],
      columns: readonly string[]
    ) => {
      const entry = computed.get(path) ?? { plans: new Map(), columns: new Set<string>() };
      for (const plan of plans) entry.plans.set(plan.outputName, plan);
      for (const column of columns) entry.columns.add(column);
      computed.set(path, entry);
    };
    const read = (expanded: ExpandedFormula) => {
      for (const path of expanded.readsPaths) aliasPaths.add(path);
      for (const [path, plans] of expanded.rowFieldsByPath) compute(path, plans, []);
      for (const [path, columns] of expanded.rawColumnsByPath) compute(path, [], columns);
    };

    const metricPlans = new Map<string, CalculatedFieldPlan>();
    for (const field of named) {
      const expansion = expandJoinedCalculatedField(field.aliasPath, field.originalFieldName, tree);
      if (expansion.kind === 'unavailable') {
        refusals.push({ column: field.name, message: expansion.reason });
      } else if (expansion.kind === 'column') {
        compute(field.aliasPath, [expansion.plan], expansion.rawColumns);
      } else {
        const { expanded } = expansion;
        read(expanded);
        metricPlans.set(field.name, {
          outputName: field.name,
          type: field.type,
          formula: expanded.formula,
          formulaOrigins: expanded.origins,
          level: 'metric',
          // Not additive: each group computes the formula over its own distinct joined rows.
          rollupAggregations: [],
          formulaOwnership: buildFormulaOwnerPlan(expanded.formula, tree.isAggregateFunction),
          alias: formatBlendedFieldDisplayName(field, nameStyle),
          description: field.description || undefined,
        });
      }
    }

    const expandedOwn = new Map<string, Partial<CalculatedFieldPlan>>();
    for (const plan of readers) {
      const expanded = expandOwnFormula(plan, schemaFields, tree);
      if ('kind' in expanded) {
        refusals.push({ column: plan.outputName, message: expanded.reason });
        continue;
      }
      read(expanded);
      expandedOwn.set(plan.outputName, {
        formula: expanded.formula,
        formulaOrigins: expanded.origins,
        formulaOwnership: buildFormulaOwnerPlan(expanded.formula, tree.isAggregateFunction),
        dependencies: expanded.dependencies,
      });
    }

    if (refusals.length > 0) {
      throw new InvalidQueryColumnsException(
        refusals.map(r => r.message).join(' '),
        { dataMartId: dataMart.id, joinedCalculatedColumns: refusals.map(r => r.column) },
        'JOINED_CALCULATED_FIELD_UNSUPPORTED'
      );
    }
    return {
      metricPlans,
      withJoinedReads: plan => {
        const expanded = expandedOwn.get(plan.outputName);
        return expanded ? { ...plan, ...expanded } : plan;
      },
      reads: {
        aliasPaths,
        byPath: new Map(
          [...computed].map(([path, { plans, columns }]) => [
            path,
            { calculatedColumns: [...plans.values()], rawColumns: [...columns] },
          ])
        ),
      },
    };
  }

  // Blended column refs are unified names from `buildBlendedFieldUnifiedName`
  // (flat: `<aliasPath>__<field>`; nested: same with a stable hash suffix). An alias
  // rename or relationship removal orphans them, and unmatched names would otherwise
  // be projected as native main columns — producing a cryptic storage error instead of this one.
  // Hidden fields are equally unavailable: schema-hidden ones are excluded from
  // reporting by definition, and blend-hidden ones are dropped from the final SELECT
  // while their data headers are still emitted — selecting either must fail here.
  private assertNoOrphanedColumnReferences(
    dataMart: DataMart,
    columnConfig: string[],
    blendedFieldsByName: ReadonlyMap<string, BlendedFieldDto>,
    /**
     * Every name someone hid, in both namespaces — own dotted paths AND joined unified names.
     * Taken from the schema rather than re-derived from `dataMart.schema`: the unknown columns
     * below are drawn from both, so a set built from the main Data Mart alone leaves a hidden
     * JOINED column called disconnected on this path only — the picker, the save and the SQL
     * preview would all be saying something else about the same column.
     */
    hiddenFieldNames: readonly string[]
  ): void {
    const schemaFields = dataMart.schema?.fields ?? [];
    if (schemaFields.length === 0) return;

    const nativeNames = new Set(collectSchemaFieldPaths(schemaFields));

    const unknownColumns = columnConfig.filter(col => {
      if (nativeNames.has(col)) return false;
      const blendedField = blendedFieldsByName.get(col);
      return !blendedField || blendedField.isHidden;
    });
    if (unknownColumns.length === 0) return;

    throwDisconnectedReportColumnsError(dataMart.id, unknownColumns, new Set(hiddenFieldNames));
  }

  private async assertAllRequestedSourcesAccessible(
    blendedFields: BlendedFieldDto[],
    availableSources: AvailableSourceDto[],
    referencedColumns: ReadonlySet<string>,
    preJoinAliasPaths: ReadonlySet<string>,
    uniqueCountAliasPaths: ReadonlySet<string>,
    formulaAliasPaths: ReadonlySet<string>,
    accessor: BlendableSchemaAccessor
  ): Promise<void> {
    const requested = blendedFields.filter(f => referencedColumns.has(f.name));
    // Counting a source's distinct keys reads that source, so it is access-checked like any
    // selected column — a Unique Count must not be a way around the reporting grant.
    const neededPaths = this.collectNeededAliasPaths(
      requested,
      new Set([...preJoinAliasPaths, ...uniqueCountAliasPaths, ...formulaAliasPaths])
    );

    const sourceByPath = new Map(availableSources.map(s => [s.aliasPath, s]));

    // The expansion refuses a path its tree lacks; this holds if the tree and the schema disagree.
    const unknownFormulaPaths = [...this.collectNeededAliasPaths([], formulaAliasPaths)].filter(
      path => !sourceByPath.has(path)
    );
    if (unknownFormulaPaths.length > 0) {
      throw new BusinessViolationException(
        'Cannot build report SQL: a calculated field reads join paths that this report cannot use: ' +
          unknownFormulaPaths.map(p => `"${p}"`).join(', '),
        { unavailableAliasPaths: unknownFormulaPaths }
      );
    }

    // Defence-in-depth: the save-time validator rejects slices on excluded
    // sources (FILTER_ALIAS_PATH_NOT_INCLUDED), but the run path resolves slices
    // through a fieldIndex that still includes excluded fields (isIncluded:false).
    // Refuse to build a slice against an excluded source here too.
    const excluded: AvailableSourceDto[] = [];
    for (const path of preJoinAliasPaths) {
      const src = sourceByPath.get(path);
      if (src && src.isIncluded === false) excluded.push(src);
    }
    if (excluded.length > 0) {
      const titles = excluded.map(s => `"${s.title}"`).join(', ');
      throw new BusinessViolationException(
        `Cannot build report SQL: a pre-join filter targets data marts excluded from reporting: ${titles}`,
        {
          excludedDataMartIds: excluded.map(s => s.dataMartId),
          excludedAliasPaths: excluded.map(s => s.aliasPath),
        }
      );
    }

    const denied: AvailableSourceDto[] = [];
    for (const path of neededPaths) {
      const src = sourceByPath.get(path);
      if (src && !src.isAccessibleForReporting) denied.push(src);
    }
    if (denied.length === 0) return;

    const userProjection = await this.userProjectionsFetcher.fetchUserProjection(accessor.userId);
    const userLabel =
      userProjection?.fullName?.trim() || userProjection?.email?.trim() || accessor.userId;
    const titles = denied.map(s => `"${s.title}"`).join(', ');
    throw new BusinessViolationException(
      `Cannot build report SQL, user "${userLabel}" is missing access to data marts: ${titles}`,
      {
        userId: accessor.userId,
        deniedDataMartIds: denied.map(s => s.dataMartId),
        deniedAliasPaths: denied.map(s => s.aliasPath),
      }
    );
  }

  private collectNeededAliasPaths(
    requestedFields: BlendedFieldDto[],
    preJoinAliasPaths?: ReadonlySet<string>
  ): Set<string> {
    const paths = new Set<string>();
    for (const field of requestedFields) {
      const segments = field.aliasPath.split('.');
      for (let i = 1; i <= segments.length; i++) {
        paths.add(segments.slice(0, i).join('.'));
      }
    }
    for (const aliasPath of preJoinAliasPaths ?? []) {
      const segments = aliasPath.split('.');
      for (let i = 1; i <= segments.length; i++) {
        paths.add(segments.slice(0, i).join('.'));
      }
    }
    return paths;
  }

  /**
   * Defence-in-depth check that runs after `cteName`/`outputAlias` have been
   * computed:
   *  - `cteName` must be unique across chains. Path-prefixed names derived from
   *    `aliasPath` should make this impossible, but a pathological mix of
   *    `targetAlias` values (e.g. `"a_b"` at one level and `"a"` then `"b"` at
   *    two levels) could still flatten to the same identifier — catch it here
   *    instead of letting the database reject duplicate CTE names.
   *  - `outputAlias` must be unique across all chains' blended fields, otherwise
   *    the final SELECT would have two columns with the same name.
   *
   * Both classes of conflict are user-fixable, so we surface them as
   * `BusinessViolationException` with a pointer to the offending relationships.
   */
  private assertNoChainCollisions(chains: ResolvedRelationshipChain[]): void {
    const cteNameOwners = new Map<string, string[]>();
    for (const chain of chains) {
      const owners = cteNameOwners.get(chain.cteName) ?? [];
      owners.push(chain.relationship.id);
      cteNameOwners.set(chain.cteName, owners);
    }
    for (const [cteName, owners] of cteNameOwners) {
      if (owners.length > 1) {
        throw new BusinessViolationException(
          `Duplicate CTE name: cteName "${cteName}" is produced by multiple relationship chains. ` +
            `This typically means two relationship targetAlias values flatten to the same identifier ` +
            `(e.g. "a_b" at one level vs "a"+"b" at two levels). ` +
            `Rename the targetAlias on one of these relationships so each chain produces a unique CTE.`,
          { cteName, relationshipIds: owners }
        );
      }
    }

    const outputAliasOwners = new Map<string, string[]>();
    for (const chain of chains) {
      for (const field of chain.blendedFields) {
        const owners = outputAliasOwners.get(field.outputAlias) ?? [];
        owners.push(chain.relationship.id);
        outputAliasOwners.set(field.outputAlias, owners);
      }
    }
    for (const [alias, owners] of outputAliasOwners) {
      if (owners.length > 1) {
        throw new BusinessViolationException(
          `Duplicate output column: outputAlias "${alias}" is produced by multiple chains. ` +
            `Rename one of the conflicting blended fields so each output column has a unique alias.`,
          { outputAlias: alias, relationshipIds: owners }
        );
      }
    }
  }
}
