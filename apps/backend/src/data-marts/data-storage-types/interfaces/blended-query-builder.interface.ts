import { DataMartRelationship } from '../../entities/data-mart-relationship.entity';
import { DataStorageType } from '../enums/data-storage-type.enum';
import { AggregateFunction } from '../../dto/schemas/aggregate-function.schema';
import { FilterRule } from '../../dto/schemas/filter-config.schema';
import { SortRule } from '../../dto/schemas/sort-config.schema';
import { AggregationRule } from '../../dto/schemas/aggregation-config.schema';
import { DateTruncRule } from '../../dto/schemas/date-trunc-config.schema';
import { QueryBuildResult } from './data-mart-query-builder.interface';
import { GroupRestriction, RoutedGroupRestriction } from '../../dto/domain/group-restriction';
import { RoutedFilterRule } from '../../dto/domain/filter-clause';
import { CalculatedFieldPlan } from '../utils/sql-clause-renderer';

export interface BlendedFieldConfig {
  targetFieldName: string;
  outputAlias: string;
  isHidden: boolean;
  aggregateFunction: AggregateFunction;
  /** Gates the deterministic roll-up substitution — see `preJoinAggregateFunctionFor`. */
  targetFieldType?: string;
}

export interface ResolvedRelationshipChain {
  relationship: DataMartRelationship;
  targetTableReference: string;
  parentAlias: string;
  cteName: string;
  blendedFields: BlendedFieldConfig[];
  targetDataMartTitle: string;
  targetDataMartUrl: string;
  /**
   * The joined Data Mart's declared primary key — EVERY component or none. Consumers only check
   * that it is non-empty, so a partial composite key would look complete and de-duplicate rows
   * the key itself keeps distinct. Producers emit `[]` instead; see
   * `collectPrimaryKeyRowIdentity`.
   */
  targetPrimaryKeyFields?: string[];
  /**
   * The joined Data Mart's row-level calculated fields this query reads, as plans relative to
   * that Data Mart. `<cteName>_raw` computes each one as a column of its own name, so every later
   * CTE reads it like a physical column.
   */
  calculatedColumns?: CalculatedFieldPlan[];
  /** Physical columns those formulas read, hidden ones included; `_raw` must project them. */
  rawColumns?: string[];
}

/**
 * Storage field types for post-join filter columns (home native fields + blended
 * output aliases), so positional dialects (Athena) can cast date/time placeholders.
 * Pre-join slice types are resolved via the field index instead.
 */
export interface BlendedColumnTypes {
  postJoin?: ReadonlyMap<string, string>;
}

/**
 * Flat resolution entry for one blended field, keyed by its unified name from
 * `buildBlendedFieldUnifiedName` (identity = aliasPath + originalFieldName):
 * - flat:   `<aliasPath dots→_>`__`<originalFieldName>`
 * - nested: `<aliasPath dots→_>`__`<originalFieldName dots→_>`__`<sha1(aliasPath|originalFieldName)[0:8]>`
 * Single source of truth for resolving a unified column identifier back to the data it encodes.
 */
export interface BlendedFieldEntry {
  aliasPath: string; // 'category.details'
  cteName: string; // 'category_details'
  originalFieldName: string; // 'item.event_count' (nested-struct dots preserved)
  type: string;
  // The RAW source-field type, before the dedup effective-type resolution overwrites `type`.
  // Pre-join slices run on the raw column BEFORE dedup, so they type-check/cast by this.
  sourceFieldType: string;
  isIncluded: boolean; // false when the source is excluded from reporting
}

/**
 * What the SQL builder needs to emit one joined source's counting sleeve. It has no business
 * reading a display string, so it cannot see one.
 */
export interface JoinedUniqueCountSleeve {
  aliasPath: string;
  /** The chain CTE that owns it — its `_raw` variant is what the sleeve counts over. */
  cteName: string;
  /** All key components or none, from `collectPrimaryKeyRowIdentity`. Never empty here. */
  pkColumns: string[];
  /**
   * The SQL output column — `orders__unique_count`, from `buildJoinedUniqueCountColumnName`. It is
   * both the sleeve's `AS` alias and the `ReportDataHeader.name`, so it must be a legal identifier:
   * the source's free-form display prefix belongs in `displayLabel`, never here.
   */
  outputLabel: string;
}

/**
 * What the header resolver needs to name that same column: the two labels, and nothing about how
 * the SQL was built.
 */
export interface JoinedUniqueCountHeaderSource {
  /** Joins the header to the SQL column — see `JoinedUniqueCountSleeve.outputLabel`. */
  outputLabel: string;
  /** `<prefix> Unique Count` — the human string, carried as the header's display alias. */
  displayLabel: string;
}

/**
 * One joined source whose distinct primary keys the report counts, as the resolver produces it:
 * everything both consumers need. Each consumer takes only its own half above.
 */
export interface JoinedUniqueCountSource
  extends JoinedUniqueCountSleeve, JoinedUniqueCountHeaderSource {}

export interface BlendedQueryContext {
  mainTableReference: string;
  mainDataMartTitle: string;
  mainDataMartUrl: string;
  chains: ResolvedRelationshipChain[];
  columns: string[];
  /**
   * Each rule's clause is the one it CARRIES, read through `filterClauseOf` — the
   * builder never re-derives it. Typed as the plain rule here because the dialect specs drive this
   * builder with hand-built rules; the requirement to ROUTE is enforced on
   * {@link RoutedBlendedQueryContext}, which is what `BlendedQueryBuilderFacade` takes.
   */
  filters?: FilterRule[];
  sort?: SortRule[];
  limit?: number | null;
  // Post-join aggregation over the flat blended result (an outer GROUP BY on the
  // final SELECT). Mirrors DataMartQueryOptions; the pre-join rollup is unrelated.
  aggregations?: AggregationRule[];
  dateTruncs?: DateTruncRule[];
  uniqueCount?: boolean;
  primaryKeyColumns?: string[];
  /**
   * Joined sources with a per-source `COUNT(DISTINCT <key>)`. Separate from `uniqueCount` /
   * `primaryKeyColumns`, which stay the MAIN Data Mart's metric so legacy reports emit
   * byte-identical SQL.
   */
  uniqueCountSources?: JoinedUniqueCountSleeve[];
  columnTypes?: BlendedColumnTypes;
  /**
   * Calculated fields this query projects. Their names must NOT appear in `columns` — a metric
   * renders through this channel only (same contract as the flat builders).
   *
   * A formula may aggregate a JOINED source. Each such call is lifted into its own metric
   * sleeve and its call site replaced by that sleeve's pull, which the builder can only do with the
   * metric's `formulaOwnership`; without it a joined reference is refused rather than qualified
   * against `main`.
   */
  calculatedFields?: readonly CalculatedFieldPlan[];
  /**
   * Calculated fields a FILTER (or the group restriction's HAVING) names, whether or not this
   * query projects them. A predicate on one compares the field's FORMULA — its
   * name is a SELECT alias with no column behind it — so the plan must reach the renderer even
   * when the field is not selected. Deliberately not folded into `calculatedFields`: that list is
   * the PROJECTION, and a filter-only field added to it would appear in the SELECT and in the
   * headers under a name nobody asked for.
   */
  calculatedFilterMetrics?: readonly CalculatedFieldPlan[];
  fieldIndex?: ReadonlyMap<string, BlendedFieldEntry>;
  /**
   * Restricts this query to the rows of the GROUPS that survive the metric (HAVING) filters. Set
   * by Totals (no GROUP BY to filter) and by a `havingGroupBy` read (a different grain).
   *
   * The builder recomputes the surviving groups as one more CTE over the SAME sources and
   * semi-joins it (a GROUP BY result has distinct tuples, so the join adds no fan-out). Every
   * metric is then computed over the surviving ROWS, which is what keeps a symmetric aggregate
   * right: a COUNT DISTINCT entity present in two surviving groups still counts once.
   */
  groupRestriction?: GroupRestriction;
  /**
   * Collapse duplicate rows with `SELECT DISTINCT`. Set ONLY by `applyAutoCollapse` on a
   * projection that carries no metric — never stored on a `Report`.
   */
  distinct?: boolean;
}

/**
 * What `BlendedQueryBuilderFacade` takes — the same context with every filter's clause already
 * DECIDED. See {@link RoutedDataMartQueryOptions} for why the guard sits on the facade
 * boundary rather than on the builder's own option type.
 */
export type RoutedBlendedQueryContext = Omit<
  BlendedQueryContext,
  'filters' | 'groupRestriction'
> & {
  filters?: RoutedFilterRule[];
  groupRestriction?: RoutedGroupRestriction;
};

export interface BlendedQueryBuilder {
  readonly type: DataStorageType;
  buildBlendedQuery(context: BlendedQueryContext): string | QueryBuildResult;
}
