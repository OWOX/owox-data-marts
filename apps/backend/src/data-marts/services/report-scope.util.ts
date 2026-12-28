import type { ReportLike, ReportLikeReadPlan } from '../dto/domain/report-like-read-plan';
import { collectSchemaFieldPaths } from '../data-storage-types/data-mart-schema.utils';
import { joinedUniqueCountSources } from '../dto/schemas/unique-count-sources';
import type { BlendableSchemaScope } from './join-path-hop';

export type ReportScopeInput = Pick<
  ReportLikeReadPlan,
  | 'columnConfig'
  | 'filterConfig'
  | 'sortConfig'
  | 'aggregationConfig'
  | 'dateTruncConfig'
  | 'uniqueCountConfig'
  | 'groupRestriction'
  | 'havingGroupBy'
>;

/**
 * The column names and alias paths a report reads. A pre-join filter names its source by column,
 * so its path comes from the column name.
 */
export function collectReportScope(report: ReportScopeInput): BlendableSchemaScope {
  const columnNames = new Set([
    ...(report.columnConfig ?? []),
    ...(report.filterConfig ?? []).map(rule => rule.column),
    ...(report.sortConfig ?? []).map(rule => rule.column),
    ...(report.aggregationConfig ?? []).map(rule => rule.column),
    ...(report.dateTruncConfig ?? []).map(rule => rule.column),
    ...(report.groupRestriction?.dimensions ?? []),
    ...(report.groupRestriction?.having ?? []).map(rule => rule.column),
    ...(report.havingGroupBy?.column ?? []),
  ]);
  return {
    columnNames: [...columnNames],
    aliasPaths: joinedUniqueCountSources(report.uniqueCountConfig),
  };
}

/** Whether a filter names a column the main Data Mart's schema lacks, such as a joined one. */
export function filtersNameColumnOutsideMain(report: ReportLike): boolean {
  const ownColumns = new Set(collectSchemaFieldPaths(report.dataMart.schema?.fields ?? []));
  return (report.filterConfig ?? []).some(rule => !ownColumns.has(rule.column));
}
