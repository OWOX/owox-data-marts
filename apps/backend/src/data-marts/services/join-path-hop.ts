import {
  AvailableSourceDto,
  BlendedFieldDto,
  MainGrainCollapse,
  MainGrainMultiplication,
} from '../dto/domain/blendable-schema.dto';
import { DataMartSchemaFieldStatus } from '../data-storage-types/enums/data-mart-schema-field-status.enum';
import {
  calculatedFieldLevelOf,
  calculatedFieldsOf,
  type CalculatedFieldConfig,
} from '../calculated-fields/calculated-field.utils';
import type { CalculatedFieldLevel } from '../calculated-fields/formula-level';
import type { DataMartSchemaField } from '../data-storage-types/data-mart-schema.type';
import {
  classifyJoinedUniqueCountAvailability,
  collectPrimaryKeyRowIdentity,
  declaredPrimaryKeyFields,
  getReportFieldType,
} from '../data-storage-types/data-mart-schema.utils';
import { BigQueryFieldMode } from '../data-storage-types/bigquery/enums/bigquery-field-mode.enum';
import {
  isArrayFieldType,
  isDateOrTimeFieldType,
  isNumericFieldType,
} from '../data-storage-types/field-type-compatibility';
import { BlendedFieldsConfig, BlendedSource } from '../dto/schemas/blended-fields-config.schema';
import { JoinCondition } from '../dto/schemas/join-condition.schema';
import { AggregateFunction } from '../dto/schemas/aggregate-function.schema';
import { resolveFieldGovernance } from '../dto/schemas/field-aggregation-governance';
import { categorizeFieldType } from '../dto/schemas/field-type-category';
import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';
import { DataMartRelationship } from '../entities/data-mart-relationship.entity';
import { DataMartStatus } from '../enums/data-mart-status.enum';
import { buildBlendedFieldUnifiedName } from './blended-field-name';
import { computeEffectiveType } from '../data-storage-types/field-aggregation';
import { StorageFieldType } from '../dto/domain/storage-field-type';
import { DataStorageType } from '../data-storage-types/enums/data-storage-type.enum';

// BOOL_OR and BOOL_AND read a truth value, so on any other type the stored override falls back.
export function isUsableOverride(fn: AggregateFunction | undefined, rawFieldType: string): boolean {
  if (fn !== 'BOOL_OR' && fn !== 'BOOL_AND') return fn !== undefined;
  return categorizeFieldType(rawFieldType) === 'boolean';
}

function getDefaultAggregateFunction(rawFieldType: string): AggregateFunction {
  if (isNumericFieldType(rawFieldType)) return 'SUM';
  if (isDateOrTimeFieldType(rawFieldType)) return 'MAX';
  return 'STRING_AGG';
}

interface RawSchemaField {
  name: string;
  type: string;
  status?: string;
  alias?: string;
  description?: string;
  mode?: BigQueryFieldMode;
  fields?: RawSchemaField[];
  calculated?: CalculatedFieldConfig;
}

interface FlatSchemaField {
  name: string;
  type: string;
  alias?: string;
  description?: string;
  calculated?: CalculatedFieldConfig;
}

export function flattenSchemaFields(
  fields: RawSchemaField[],
  prefix = '',
  includeDisconnectedFields = false
): FlatSchemaField[] {
  const result: FlatSchemaField[] = [];
  for (const field of fields) {
    // A calculated field carries a warehouse-derived status that means nothing for it; skipping it
    // here would hide it from HTTP Data's ad-hoc column sets and the MCP facade.
    if (
      !includeDisconnectedFields &&
      !field.calculated &&
      field.status === DataMartSchemaFieldStatus.DISCONNECTED
    )
      continue;
    const fullName = prefix ? `${prefix}.${field.name}` : field.name;
    const reportType = getReportFieldType(field);
    if (field.fields && field.fields.length > 0 && !isArrayFieldType(reportType)) {
      result.push(...flattenSchemaFields(field.fields, fullName, includeDisconnectedFields));
    } else {
      result.push({
        name: fullName,
        type: reportType,
        alias: field.alias,
        description: field.description,
        calculated: field.calculated,
      });
    }
  }
  return result;
}

/**
 * Both sides of every hop from the main Data Mart down to a source. A non-DISTINCT joined `COUNT`
 * is read off the joined Data Mart collapsed to one row per key and LEFT JOINed to main rows, so it
 * counts main rows with a match: it equals the joined rows only when every hop is one-to-one.
 * `multiplication` is the parent side (one joined row on several main rows, the count comes out
 * higher), `collapse` the target side (several joined rows on one match, it comes out lower).
 */
export interface GrainVerdict {
  multiplication: MainGrainMultiplication;
  keyFields: readonly string[];
  unprovenAt?: string;
  multipliedAt?: string;
  collapse: MainGrainCollapse;
  collapsedAt?: string;
}

const CLEAN_GRAIN: GrainVerdict = { multiplication: 'none', keyFields: [], collapse: 'none' };

/**
 * A chain is only as clean as its worst hop, per side, and the verdict closest to the main Data
 * Mart wins: 'unknown' must never soften a proven 'multiplies' above it — a mart with no primary key
 * anywhere would otherwise quietly downgrade every verdict beneath it, which is the one direction
 * this answer must not fail in.
 */
function worseGrain(parent: GrainVerdict, hop: GrainVerdict): GrainVerdict {
  const parentSide = (): Omit<GrainVerdict, 'collapse' | 'collapsedAt'> => {
    const pick =
      parent.multiplication === 'multiplies'
        ? parent
        : hop.multiplication === 'multiplies'
          ? hop
          : parent.multiplication === 'unknown'
            ? parent
            : hop;
    const { multiplication, keyFields, unprovenAt, multipliedAt } = pick;
    return { multiplication, keyFields, unprovenAt, multipliedAt };
  };
  const collapsing = parent.collapse === 'collapses' ? parent : hop;
  return {
    ...parentSide(),
    collapse: collapsing.collapse,
    collapsedAt: collapsing.collapsedAt,
  };
}

// Covered means EVERY declared primary-key component is in the key: a partial cover still leaves
// several rows per key value, and so does a nested component, which no join key can name.
const covers = (key: readonly string[], primaryKey: readonly string[]): boolean =>
  primaryKey.length > 0 && primaryKey.every(component => key.includes(component));

function hopGrain(
  parentPrimaryKey: readonly string[],
  targetPrimaryKey: readonly string[],
  joinConditions: readonly JoinCondition[],
  parentPath: string,
  aliasPath: string
): GrainVerdict {
  const parentKey = joinConditions.map(c => c.sourceFieldName);
  const targetKey = joinConditions.map(c => c.targetFieldName);
  // No primary key on the target is not "unknown" here: the message that comes of it says rows
  // CAN share a key, which is true either way, and has no key to name.
  const collapse: Pick<GrainVerdict, 'collapse' | 'collapsedAt'> = covers(
    targetKey,
    targetPrimaryKey
  )
    ? { collapse: 'none' }
    : { collapse: 'collapses', collapsedAt: aliasPath };

  if (parentPrimaryKey.length === 0) {
    return { multiplication: 'unknown', keyFields: [], unprovenAt: parentPath, ...collapse };
  }
  if (covers(parentKey, parentPrimaryKey)) {
    return { multiplication: 'none', keyFields: [], ...collapse };
  }
  // `aliasPath` travels with the key because `worseGrain` hands this whole verdict DOWN the chain
  // unchanged: without it a descendant carries an ancestor's key and nothing says whose it is.
  return {
    multiplication: 'multiplies',
    keyFields: parentKey,
    multipliedAt: aliasPath,
    ...collapse,
  };
}

export interface BlendableSchemaScope {
  readonly columnNames: readonly string[];
  readonly aliasPaths: readonly string[];
}

export interface JoinGraph {
  readonly relationshipsBySource: ReadonlyMap<string, DataMartRelationship[]>;
  readonly sourcesByPath: ReadonlyMap<string, BlendedSource>;
  readonly storageType: DataStorageType;
  readonly includeDraftTargets: boolean;
  /** Calculated field levels per Data Mart, so one request parses each Data Mart's formulas once. */
  readonly calculatedLevels: Map<string, ReadonlyMap<string, CalculatedFieldLevel>>;
}

export interface HopState {
  readonly dataMartId: string;
  readonly path: string;
  /** The depth the next hop gets: 1 below the main Data Mart. */
  readonly depth: number;
  /** `dataMartId`'s declared primary key, for deciding whether the next hop's key is unique on it. */
  readonly primaryKey: readonly string[];
  /** The verdict accumulated from the main Data Mart down to `dataMartId`. */
  readonly grain: GrainVerdict;
  readonly branchDmIds: ReadonlySet<string>;
}

export interface Hop {
  readonly source: AvailableSourceDto;
  readonly fields: BlendedFieldDto[];
  readonly hiddenNames: string[];
  /** The part of `hiddenNames` that Join Settings of the main Data Mart hide. */
  readonly joinHiddenNames: string[];
  /** `source.joinDescription` is the text of the main Data Mart, not of the relationship. */
  readonly hasMainJoinDescription: boolean;
  readonly next: HopState;
}

export function buildJoinGraph(
  relationships: DataMartRelationship[],
  config: BlendedFieldsConfig,
  storageType: DataStorageType,
  includeDraftTargets: boolean
): JoinGraph {
  const relationshipsBySource = new Map<string, DataMartRelationship[]>();
  for (const rel of relationships) {
    const list = relationshipsBySource.get(rel.sourceDataMart.id);
    if (list) list.push(rel);
    else relationshipsBySource.set(rel.sourceDataMart.id, [rel]);
  }
  return {
    relationshipsBySource,
    sourcesByPath: new Map(config.sources.map(s => [s.path, s])),
    storageType,
    includeDraftTargets,
    calculatedLevels: new Map(),
  };
}

function calculatedLevelsOf(
  graph: JoinGraph,
  dataMartId: string,
  rawFields: readonly DataMartSchemaField[]
): ReadonlyMap<string, CalculatedFieldLevel> {
  let levels = graph.calculatedLevels.get(dataMartId);
  if (!levels) {
    levels = new Map(
      calculatedFieldsOf(rawFields).map(field => [
        field.name,
        calculatedFieldLevelOf(field, rawFields),
      ])
    );
    graph.calculatedLevels.set(dataMartId, levels);
  }
  return levels;
}

export function rootHopState(mainDataMartId: string, mainPrimaryKey: readonly string[]): HopState {
  return {
    dataMartId: mainDataMartId,
    path: '',
    depth: 1,
    primaryKey: mainPrimaryKey,
    grain: CLEAN_GRAIN,
    branchDmIds: new Set([mainDataMartId]),
  };
}

export function childPath(parentPath: string, targetAlias: string): string {
  return parentPath ? `${parentPath}.${targetAlias}` : targetAlias;
}

export function traversableRelationships(
  graph: JoinGraph,
  state: Pick<HopState, 'dataMartId' | 'branchDmIds'>
): DataMartRelationship[] {
  return (graph.relationshipsBySource.get(state.dataMartId) ?? []).filter(rel => {
    // Skip relationships that don't have join conditions configured yet. They — and any
    // relationships they transitively expose — must not surface in the reporting column
    // picker, since without a JOIN there is no valid SQL to produce their rows.
    if (!rel.joinConditions || rel.joinConditions.length === 0) return false;

    // TypeORM eager join silently drops soft-deleted DMs, leaving targetDataMart undefined.
    // Surface this as a clear, actionable error so report-run failures point to the broken
    // relationship rather than collapsing into a generic "cannot read 'schema' of undefined".
    if (!rel.targetDataMart) {
      throw new BusinessViolationException(
        `Relationship "${rel.targetAlias ?? rel.id}" (id=${rel.id}) targets a data mart that has been deleted. ` +
          `Remove this relationship or restore the target data mart before running reports that depend on it.`,
        { relationshipId: rel.id, targetAlias: rel.targetAlias }
      );
    }

    // Reports cannot join against an unfinalized schema. The relationship editor opts in so an
    // analyst can configure a draft from its saved output schema before publishing it.
    if (!graph.includeDraftTargets && rel.targetDataMart.status !== DataMartStatus.PUBLISHED)
      return false;

    return !state.branchDmIds.has(rel.targetDataMart.id);
  });
}

/** With `keepField`, `fields` holds only the fields it keeps; the rest of the hop is the same. */
export function buildHop(
  graph: JoinGraph,
  state: HopState,
  rel: DataMartRelationship,
  keepField?: (originalFieldName: string, alias: string) => boolean
): Hop {
  const currentPath = childPath(state.path, rel.targetAlias);

  const sourceConfig = graph.sourcesByPath.get(currentPath);
  const isExcluded = sourceConfig?.isExcluded === true;
  const hiddenNames: string[] = [];
  const joinHiddenNames: string[] = [];

  const rawTargetFields = rel.targetDataMart.schema?.fields ?? [];
  const targetSchemaFields = rawTargetFields.filter(f => !f.isHiddenForReporting);
  // The draft-target opt-in identifies the relationship editor's configuration payload, which
  // also keeps disconnected fields available for overrides without exposing them to reports.
  const flatTargetFields = flattenSchemaFields(targetSchemaFields, '', graph.includeDraftTargets);
  // The unified names the line above just withheld. Built by the same flattening and the same
  // name builder as the fields below, so what a report stored before the field was hidden
  // matches here byte for byte — otherwise this surface keeps calling a hidden joined column
  // disconnected, which is the one thing this list exists to prevent.
  for (const field of flattenSchemaFields(
    rawTargetFields.filter(f => f.isHiddenForReporting),
    '',
    graph.includeDraftTargets
  )) {
    hiddenNames.push(buildBlendedFieldUnifiedName(currentPath, field.name));
  }

  // Each `targetAlias` segment in `currentPath` is validated against
  // `^[a-z0-9_]+$` in the Join Settings form, so the SQL-safe prefix
  // derived inside `buildBlendedFieldUnifiedName` is safe. `displayPrefix`
  // is free-form and must never flow into SQL identifiers.
  const displayPrefix = sourceConfig?.alias ?? rel.targetDataMart.title;

  const availableSource = new AvailableSourceDto();
  availableSource.aliasPath = currentPath;
  availableSource.title = rel.targetDataMart.title;
  availableSource.description = rel.targetDataMart.description ?? undefined;
  // Effective join description: the per-node override wins, the relationship-level
  // description is the inherited default — same resolution rule as `alias` above.
  availableSource.joinDescription = sourceConfig?.description ?? rel.description ?? undefined;
  availableSource.defaultAlias = displayPrefix;
  availableSource.depth = state.depth;
  availableSource.fieldCount = flatTargetFields.length;
  availableSource.isIncluded = !isExcluded;
  availableSource.relationshipId = rel.id;
  availableSource.dataMartId = rel.targetDataMart.id;
  // RAW schema, not targetSchemaFields: a hidden PK component still counts as a usable key.
  availableSource.uniqueCountAvailability = classifyJoinedUniqueCountAvailability(
    rel.targetDataMart.schema?.fields ?? []
  );
  // The same predicate the classifier and the sleeve read, so what the picker NAMES as the
  // counted key can never disagree with what the query counts by.
  availableSource.uniqueCountKeyFields = collectPrimaryKeyRowIdentity(
    rel.targetDataMart.schema?.fields ?? []
  );
  const targetPrimaryKey = declaredPrimaryKeyFields(rel.targetDataMart.schema?.fields ?? []);
  const grain = worseGrain(
    state.grain,
    hopGrain(state.primaryKey, targetPrimaryKey, rel.joinConditions, state.path, currentPath)
  );
  availableSource.mainGrainMultiplication = grain.multiplication;
  availableSource.mainGrainKeyFields = [...grain.keyFields];
  if (grain.unprovenAt !== undefined) availableSource.mainGrainUnprovenAt = grain.unprovenAt;
  if (grain.multipliedAt !== undefined) {
    availableSource.mainGrainMultipliedAt = grain.multipliedAt;
  }
  availableSource.mainGrainCollapse = grain.collapse;
  if (grain.collapsedAt !== undefined) availableSource.mainGrainCollapsedAt = grain.collapsedAt;

  const levels = calculatedLevelsOf(graph, rel.targetDataMart.id, rawTargetFields);
  const fields: BlendedFieldDto[] = [];
  for (const field of flatTargetFields) {
    const fieldOverride = sourceConfig?.fields?.[field.name];
    const alias = fieldOverride?.alias ?? field.alias ?? '';
    // Hidden in Join Settings rather than in the joined Data Mart's own schema. Different
    // switch, same fact for a report that selected the column: it is still there, and the
    // person who hid it can show it again.
    if (fieldOverride?.isHidden) {
      const name = buildBlendedFieldUnifiedName(currentPath, field.name);
      hiddenNames.push(name);
      joinHiddenNames.push(name);
    }
    if (keepField && !keepField(field.name, alias)) continue;
    const isArray = isArrayFieldType(field.type);
    const level = field.calculated && levels.get(field.name);
    // A metric is computed from the joined rows, never deduplicated, so Join Settings do not apply.
    const isMetric = level === 'metric';

    const dto = new BlendedFieldDto();
    dto.name = buildBlendedFieldUnifiedName(currentPath, field.name);
    dto.aliasPath = currentPath;
    dto.outputPrefix = displayPrefix;
    dto.sourceRelationshipId = rel.id;
    dto.sourceDataMartId = rel.targetDataMart.id;
    dto.sourceDataMartTitle = rel.targetDataMart.title;
    dto.targetAlias = rel.targetAlias;
    dto.originalFieldName = field.name;
    // Arrays use the dialect's JSON rollup, regardless of stale scalar overrides.
    const dedupFunction = isArray
      ? 'STRING_AGG'
      : !isMetric && isUsableOverride(fieldOverride?.aggregateFunction, field.type)
        ? fieldOverride!.aggregateFunction!
        : getDefaultAggregateFunction(field.type);
    // A joined field's value in the blended result is its DEDUP (pre-join) output, so its
    // effective type — and thus which report-level aggregations are legal/offered — follows
    // the dedup function, not the raw source type. E.g. COUNT_DISTINCT on a STRING
    // hitId yields a per-key INTEGER count → SUM/AVG/MIN/MAX become available (SUM default).
    // For the default dedups the effective type is type-PRESERVING for numeric (→SUM) and
    // date (→MAX), so it equals the raw type; but `other` (→STRING_AGG) intentionally
    // recategorizes to string, since the STRING_AGG output genuinely IS a string.
    const effectiveType = isMetric
      ? field.type
      : computeEffectiveType(field.type as StorageFieldType, dedupFunction, graph.storageType);
    // Carry the RAW type BEFORE overwriting `type` with the effective type, so the web can
    // recompute effective types for type-preserving dedups off the true base.
    dto.sourceFieldType = field.type;
    dto.type = effectiveType;
    dto.alias = alias;
    dto.description = field.description ?? '';
    dto.isHidden = fieldOverride?.isHidden ?? false;
    dto.isCalculated = field.calculated !== undefined;
    // A joined metric is not additive: each group computes the formula over its own joined rows.
    if (level) dto.calculated = isMetric ? { level, rollupAggregations: [] } : { level };
    dto.aggregateFunction = dedupFunction;
    // Arrays cannot be aggregated after the join. For other values, no override → the
    // effective-type governance default; explicit `[]` = none allowed. An explicit override
    // may only NARROW the effective type's SUPPORTED set: it used to be carried verbatim, so a
    // stored config could offer a function the type cannot run. The validator's type floor
    // catches the obvious ones (SUM/AVG on a non-number, COUNT_DISTINCT/STRING_AGG on a
    // non-scalar) but NOT percentiles — `P50` on a text field passed save-time validation and
    // only failed at the warehouse. Clamping here fixes it for every consumer at once: this
    // menu feeds the validator, the MCP field list and the web column picker.
    dto.postJoinAggregations =
      isArray || isMetric
        ? []
        : resolveFieldGovernance(effectiveType, {
            allowedAggregations: fieldOverride?.postJoinAggregations,
          }).allowedAggregations;
    dto.transitiveDepth = state.depth;

    fields.push(dto);
  }

  return {
    source: availableSource,
    fields,
    hiddenNames,
    joinHiddenNames,
    hasMainJoinDescription: sourceConfig?.description != null,
    next: {
      dataMartId: rel.targetDataMart.id,
      path: currentPath,
      depth: state.depth + 1,
      primaryKey: targetPrimaryKey,
      grain,
      branchDmIds: new Set([...state.branchDmIds, rel.targetDataMart.id]),
    },
  };
}
