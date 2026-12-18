import type { DataMartSchemaField } from '../data-storage-types/data-mart-schema.type';
import { collectSchemaFieldPaths } from '../data-storage-types/data-mart-schema.utils';
import type { FilterRule } from '../dto/schemas/filter-config.schema';
import type { FilterClause, RoutedFilterRule } from '../dto/domain/filter-clause';
import type { BlendableSchemaDto } from '../dto/domain/blendable-schema.dto';
import { calculatedFieldLevelOf, calculatedFieldsOf } from './calculated-field.utils';
import { isAggregateLevel, type CalculatedFieldLevel } from './formula-level';

/**
 * Stamps each rule with the clause its predicate belongs in — the factory seat for the verdict
 * {@link filterClauseOf} reads everywhere downstream. Idempotent, because the Totals path routes
 * twice: `composeTotals` splits the report's rules, then `compose` routes the plan it built.
 *
 * Two things put a predicate after the GROUP BY, and both are read HERE rather than downstream: the
 * rule's own `function`, and the FIELD's level — an AGGREGATE-level Calculated Field is already an
 * aggregate and carries no function. The level comes through `calculatedFieldLevelOf`, since the
 * recorded `level` is a cache and the formula's own text answers first.
 */
export function routeFilterClauses(
  filters: readonly FilterRule[] | undefined,
  schemaFields: readonly DataMartSchemaField[],
  // A joined calculated metric is an aggregate too, and A's schema does not hold it.
  joinedMetricNames: ReadonlySet<string> = new Set()
): RoutedFilterRule[] {
  const rules = filters ?? [];
  if (rules.length === 0) return [];
  const aggregateLevelNames = new Set(
    calculatedFieldsOf(schemaFields)
      .filter(f => isAggregateLevel(calculatedFieldLevelOf(f, schemaFields)))
      .map(f => f.name)
  );
  return rules.map(rule => {
    const clause: FilterClause =
      rule.function || aggregateLevelNames.has(rule.column) || joinedMetricNames.has(rule.column)
        ? 'having'
        : 'where';
    return { ...rule, clause };
  });
}

/** Blended name → level of each usable joined calculated field; none without a schema. */
export function joinedCalculatedLevelsOf(
  blendableSchema: BlendableSchemaDto | undefined,
  schemaFields: readonly DataMartSchemaField[]
): Map<string, CalculatedFieldLevel> {
  // A native column may own the name a blended name folds to, and the native column wins.
  const ownColumns = new Set(collectSchemaFieldPaths(schemaFields));
  const levels = new Map<string, CalculatedFieldLevel>();
  for (const field of blendableSchema?.blendedFields ?? []) {
    const level = field.calculated?.level;
    if (level && !field.unavailableReason && !ownColumns.has(field.name)) {
      levels.set(field.name, level);
    }
  }
  return levels;
}

/** The blended names of the joined calculated metrics in the schema; none without a schema. */
export function joinedMetricNamesOf(
  blendableSchema: BlendableSchemaDto | undefined,
  schemaFields: readonly DataMartSchemaField[]
): Set<string> {
  return new Set(
    [...joinedCalculatedLevelsOf(blendableSchema, schemaFields)]
      .filter(([, level]) => isAggregateLevel(level))
      .map(([name]) => name)
  );
}
