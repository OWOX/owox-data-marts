import { z } from 'zod';
import { REPORT_AGGREGATE_FUNCTIONS } from '../dto/schemas/aggregate-function.schema';
import type { DataMartSchemaField } from './data-mart-schema.type';
import { BigQueryFieldMode } from './bigquery/enums/bigquery-field-mode.enum';
import { DataMartSchemaFieldStatus } from './enums/data-mart-schema-field-status.enum';
import { isCalculatedField } from '../calculated-fields/calculated-field.utils';
import { CALCULATED_FIELD_LEVELS } from '../calculated-fields/formula-level';
import { isArrayFieldType } from './field-type-compatibility';

/**
 * A field is "connected" when it still exists in the data source — i.e. its status is not
 * DISCONNECTED (CONNECTED and CONNECTED_WITH_DEFINITION_MISMATCH both mean the column is
 * present). Keeping this in one place means a future status that also signals "gone from
 * the source" only needs handling here.
 */
export function isConnected(field: DataMartSchemaField): boolean {
  // A calculated field is never returned by the warehouse, so warehouse-derived status says
  // nothing about it. It is always available.
  if (isCalculatedField(field)) return true;
  return field.status !== DataMartSchemaFieldStatus.DISCONNECTED;
}

// A hidden-for-reporting or DISCONNECTED node prunes its whole subtree; container
// nodes count as referenceable paths alongside their nested `a.b` leaves.
export function collectSchemaFieldPaths(
  fields: readonly DataMartSchemaField[],
  prefix = ''
): string[] {
  return collectSchemaFieldPathTypes(fields, prefix).map(field => field.name);
}

export function collectSchemaFieldPathTypes(
  fields: readonly DataMartSchemaField[],
  prefix = ''
): { name: string; type: string }[] {
  return collectSchemaFieldPathDescriptors(fields, prefix).map(({ name, type }) => ({
    name,
    type,
  }));
}

/**
 * The field type report and blending machinery must see. A BigQuery REPEATED field stores
 * its element type (`STRING` + mode `REPEATED`), but the column is an `ARRAY<STRING>`.
 * Normalizing it here keeps arrays column-only across downstream output controls.
 */
export function getReportFieldType<T extends { type: string }>(
  field: T
): T['type'] | `ARRAY<${T['type']}>` {
  return 'mode' in field && field.mode === BigQueryFieldMode.REPEATED
    ? (`ARRAY<${field.type}>` as `ARRAY<${T['type']}>`)
    : field.type;
}

// Same traversal as `collectSchemaFieldPathTypes` but exposes the underlying field so
// callers can read per-field governance (aggregationRole / allowedAggregations).
export function collectSchemaFieldPathDescriptors(
  fields: readonly DataMartSchemaField[],
  prefix = ''
): { name: string; type: string; field: DataMartSchemaField }[] {
  const result: { name: string; type: string; field: DataMartSchemaField }[] = [];
  for (const field of fields) {
    if (field.isHiddenForReporting) continue;
    if (!isConnected(field)) continue;
    const fullName = prefix ? `${prefix}.${field.name}` : field.name;
    const reportType = getReportFieldType(field);
    result.push({ name: fullName, type: reportType, field });
    if ('fields' in field && field.fields?.length && !isArrayFieldType(reportType)) {
      result.push(...collectSchemaFieldPathDescriptors(field.fields, fullName));
    }
  }
  return result;
}

/**
 * Column paths the analyst took off the reporting menu — hidden, not gone.
 *
 * A stored report that selected one of these still carries the name, and every list built for
 * reporting has already dropped it, so it reads to the rest of the system exactly like a column
 * the schema lost. It is not the same fact, and it does not have the same fix: nothing is broken
 * and no schema needs restoring — someone decided this column should not be reported on.
 *
 * Hiding a RECORD takes its subtree with it (`collectSchemaFieldPathDescriptors` stops descending),
 * so every path underneath is hidden too. A DISCONNECTED field is skipped even when it also
 * carries the flag: that column really is gone, which is the more useful thing to be told.
 */
export function collectHiddenForReportingPaths(
  fields: readonly DataMartSchemaField[],
  prefix = ''
): string[] {
  const result: string[] = [];
  for (const field of fields) {
    if (!isConnected(field)) continue;
    const fullName = prefix ? `${prefix}.${field.name}` : field.name;
    const children =
      'fields' in field && field.fields?.length && !isArrayFieldType(getReportFieldType(field))
        ? (field.fields as DataMartSchemaField[])
        : [];

    if (field.isHiddenForReporting) {
      // Every path underneath, hidden flag or not — the parent's flag already hides them all, and
      // `collectSchemaFieldPaths` would drop the ones carrying a flag of their own.
      result.push(
        fullName,
        ...collectFormulaReferenceableFields(children, fullName).map(({ name }) => name)
      );
      continue;
    }
    result.push(...collectHiddenForReportingPaths(children, fullName));
  }
  return result;
}

/**
 * The hidden-for-reporting columns a read may show when a caller names them: stored TOP-LEVEL
 * columns of the Data Mart, by name.
 *
 * - A calculated field stays hidden even when named — its formula may read other hidden columns,
 *   and showing a metric is a reporting decision, not a lookup of a stored value.
 * - A RECORD (or an array of RECORDs) stays hidden when a field under it carries the flag in its
 *   own right: the RECORD is read whole, which would hand out that field too. The flag is
 *   counted whatever the field's status, so a child that reappears in the source before the
 *   schema catches up is not handed out either.
 * - A nested path is never offered, hidden by its own flag or by its RECORD's. The BigQuery
 *   reader finds a nested value by walking the result row, and a row read straight from the
 *   table sends that walk to a top-level column of the same name whenever the RECORD is NULL —
 *   a value the caller did not name. A field of a hidden RECORD is read with the RECORD.
 */
export function collectRevealableHiddenFieldNames(
  fields: readonly DataMartSchemaField[]
): string[] {
  return fields
    .filter(
      field =>
        field.isHiddenForReporting === true &&
        isConnected(field) &&
        !isCalculatedField(field) &&
        !hasOwnHiddenDescendant(field)
    )
    .map(field => field.name);
}

function hasOwnHiddenDescendant(field: DataMartSchemaField): boolean {
  const children =
    'fields' in field && Array.isArray(field.fields) ? (field.fields as DataMartSchemaField[]) : [];
  return children.some(
    child => child.isHiddenForReporting === true || hasOwnHiddenDescendant(child)
  );
}

/**
 * A copy of `fields` with the TOP-LEVEL fields named in `names` shown for reporting, the rest left
 * as stored. A name that is not a top-level field — a nested path among them — shows nothing, so
 * a caller cannot show more than `collectRevealableHiddenFieldNames` offers by passing a path.
 * Fields that are not named keep their object, and with no names the input array itself comes
 * back.
 */
export function withHiddenFieldsShown(
  fields: readonly DataMartSchemaField[],
  names: readonly string[]
): DataMartSchemaField[] {
  if (names.length === 0) return fields as DataMartSchemaField[];
  const shown = new Set(names);
  return fields.map(field =>
    shown.has(field.name) && field.isHiddenForReporting === true
      ? ({ ...field, isHiddenForReporting: false } as DataMartSchemaField)
      : field
  );
}

// A calculated-field formula may legally reference a HIDDEN field: isHiddenForReporting takes a
// column off the reporting menu, it does not remove it from the source, and computing is not
// projecting. Deliberately NOT built on collectSchemaFieldPathDescriptors, whose callers
// (reporting/blending) depend on it pruning hidden fields. DISCONNECTED still prunes: a
// disconnected field really is gone from the source, unlike a hidden one.
export function collectFormulaReferenceableFields(
  fields: readonly DataMartSchemaField[],
  prefix = ''
): { name: string; field: DataMartSchemaField }[] {
  const result: { name: string; field: DataMartSchemaField }[] = [];
  for (const field of fields) {
    if (!isConnected(field)) continue;
    const fullName = prefix ? `${prefix}.${field.name}` : field.name;
    result.push({ name: fullName, field });
    if ('fields' in field && field.fields?.length && !isArrayFieldType(getReportFieldType(field))) {
      result.push(
        ...collectFormulaReferenceableFields(field.fields as DataMartSchemaField[], fullName)
      );
    }
  }
  return result;
}

// The MAIN Data Mart's `COUNT(DISTINCT …)` key, as `{ name (dotted path), type, field }`. Callers
// read `.name` (the column reference) and `.length`.
//
// HIDDEN components are KEPT. `isHiddenForReporting` takes a column off the reporting menu; it does
// not remove it from the source, and counting is not projecting. Both query paths can reach it: the
// flat one reads the source table directly, and the blended builder already adds the key columns to
// the main CTE's projection for exactly this metric.
//
// DISCONNECTED is all-or-nothing. Such a column really is gone, and counting by the REST of a
// composite key merges rows the key itself keeps distinct — a silent undercount, which is worse
// than withholding the metric.
//
// NESTED components stay, with their full `parent.child` path, so the reference targets the right
// column. That is where this rule differs from `collectPrimaryKeyRowIdentity`, which answers the
// fan-out row-identity question instead and rejects a nested key outright.
export function getMainUniqueCountKeyFields(
  fields: readonly DataMartSchemaField[]
): { name: string; type: string; field: DataMartSchemaField }[] {
  const result: { name: string; type: string; field: DataMartSchemaField }[] = [];
  let complete = true;

  const walk = (nodes: readonly DataMartSchemaField[], prefix: string, reachable: boolean) => {
    for (const field of nodes) {
      const fullName = prefix ? `${prefix}.${field.name}` : field.name;
      const isReachable = reachable && isConnected(field);
      if (field.isPrimaryKey) {
        if (isReachable) result.push({ name: fullName, type: String(field.type), field });
        else complete = false;
      }
      if ('fields' in field && field.fields?.length) {
        walk(field.fields as DataMartSchemaField[], fullName, isReachable);
      }
    }
  };
  walk(fields, '', true);

  return complete ? result : [];
}

// WHETHER this tuple is a valid row identity for de-duplicating fan-out — every component or none,
// since de-duplicating by PART of a composite key merges rows the key itself keeps distinct. Unlike
// getMainUniqueCountKeyFields, a hidden component still counts (hidden means off the reporting
// menu, not absent from the source) and a nested one disqualifies the whole key.
export function collectPrimaryKeyRowIdentity(fields: readonly DataMartSchemaField[]): string[] {
  const columns: string[] = [];
  let complete = true;

  const walk = (nodes: readonly DataMartSchemaField[], prefix: string, reachable: boolean) => {
    for (const field of nodes) {
      const fullName = prefix ? `${prefix}.${field.name}` : field.name;
      const isReachable = reachable && isConnected(field);
      if (field.isPrimaryKey) {
        if (isReachable && !fullName.includes('.')) columns.push(fullName);
        else complete = false;
      }
      if ('fields' in field && field.fields?.length) {
        walk(field.fields as DataMartSchemaField[], fullName, isReachable);
      }
    }
  };
  walk(fields, '', true);

  return complete ? columns : [];
}

// The primary key AS DECLARED — every component, nested ones by their dotted path, disconnected
// and hidden ones included — for asking whether a join key covers it. Not a row identity: unlike
// `collectPrimaryKeyRowIdentity` it never turns a declared key into "no key" because the key cannot
// de-duplicate, which would tell an analyst to set a key they already have.
export function declaredPrimaryKeyFields(fields: readonly DataMartSchemaField[]): string[] {
  const columns: string[] = [];
  const walk = (nodes: readonly DataMartSchemaField[], prefix: string) => {
    for (const field of nodes) {
      const fullName = prefix ? `${prefix}.${field.name}` : field.name;
      if (field.isPrimaryKey) columns.push(fullName);
      if ('fields' in field && field.fields?.length) {
        walk(field.fields as DataMartSchemaField[], fullName);
      }
    }
  };
  walk(fields, '');
  return columns;
}

// Verdicts for a JOINED source only, i.e. the `collectPrimaryKeyRowIdentity` rule. The MAIN Data
// Mart is governed by `getMainUniqueCountKeyFields` instead and can never be told
// `nested-primary-key`, so it has its own vocabulary (web: MAIN_UNIQUE_COUNT_AVAILABILITY_VALUES)
// rather than borrowing this one.
export const JOINED_UNIQUE_COUNT_AVAILABILITY_VALUES = [
  'available',
  'no-primary-key',
  'disconnected-primary-key',
  'nested-primary-key',
  'nested-and-disconnected-primary-key',
] as const;
export type JoinedUniqueCountAvailability =
  (typeof JOINED_UNIQUE_COUNT_AVAILABILITY_VALUES)[number];

// Every isPrimaryKey field anywhere in the RAW tree, with the two facts that can disqualify it: its
// dotted path (nested when it holds a dot) and whether it AND every ancestor are still connected.
// Status is not pruned — unlike collectSchemaFieldPathDescriptors, which drops those subtrees and so
// would make a declared-but-unreachable key silently disappear (reported as "no key" instead of
// "key exists but broken"). Reachability is computed exactly as collectPrimaryKeyRowIdentity walks
// it, so the diagnosis can never disagree with the predicate it explains.
function collectDeclaredPrimaryKeys(
  fields: readonly DataMartSchemaField[],
  prefix = '',
  reachable = true
): { path: string; reachable: boolean }[] {
  const result: { path: string; reachable: boolean }[] = [];
  for (const field of fields) {
    const fullName = prefix ? `${prefix}.${field.name}` : field.name;
    const isReachable = reachable && isConnected(field);
    if (field.isPrimaryKey) result.push({ path: fullName, reachable: isReachable });
    if ('fields' in field && field.fields?.length) {
      result.push(
        ...collectDeclaredPrimaryKeys(field.fields as DataMartSchemaField[], fullName, isReachable)
      );
    }
  }
  return result;
}

// Diagnoses WHY the Unique Count metric is/isn't offered for a joined source. `available` tracks
// collectPrimaryKeyRowIdentity exactly, since that is the predicate the query path uses to decide
// whether the metric survives; the other values explain an empty result to the picker.
// Never call this for the MAIN Data Mart — it answers the fan-out row-identity question, not the
// projectable-key one, and disagrees on hidden and nested keys.
//
// A key can fail BOTH ways at once — a nested component beside a disconnected one, or one component
// that is both. Naming only the nested cause sent the user to fix that, after which the metric was
// still withheld for the other reason with no warning that it would be.
export function classifyJoinedUniqueCountAvailability(
  fields: readonly DataMartSchemaField[]
): JoinedUniqueCountAvailability {
  if (collectPrimaryKeyRowIdentity(fields).length > 0) return 'available';
  const declared = collectDeclaredPrimaryKeys(fields);
  if (declared.length === 0) return 'no-primary-key';
  const nested = declared.some(d => d.path.includes('.'));
  const disconnected = declared.some(d => !d.reachable);
  if (nested && disconnected) return 'nested-and-disconnected-primary-key';
  if (nested) return 'nested-primary-key';
  return 'disconnected-primary-key';
}

// TRUE when the schema has at least one primary-key field usable as a dedup/join key — i.e.
// `isPrimaryKey` and NOT DISCONNECTED. Unlike `getMainUniqueCountKeyFields` (which ALSO prunes
// `isHiddenForReporting` for the reporting-view projection), a hidden PK still keys the join,
// so it counts here. Descends into nested fields but never into a DISCONNECTED subtree.
export function hasUsablePrimaryKey(fields: readonly DataMartSchemaField[]): boolean {
  for (const field of fields) {
    if (!isConnected(field)) continue;
    if (field.isPrimaryKey) return true;
    if ('fields' in field && field.fields?.length && hasUsablePrimaryKey(field.fields)) {
      return true;
    }
  }
  return false;
}

/**
 * How long a stored formula may be. Lives here, next to the schema it bounds, because the live
 * validation endpoint bounds its own request body by the same number — a request the save would
 * refuse must not be accepted by the editor's live channel, or the two disagree.
 */
export const CALCULATED_FORMULA_MAX_LENGTH = 10_000;

export function createBaseFieldSchemaForType<T extends z.ZodTypeAny>(schemaFieldType: T) {
  const typedSchema = z
    .object({
      name: z.string().min(1, 'Case sensitive field name is required'),
      type: schemaFieldType,
      alias: z.string().optional().describe('Field alias for output'),
      description: z.string().optional().describe('Field description'),
      isPrimaryKey: z
        .boolean()
        .default(false)
        .describe('Is field must be a part of a data mart primary key'),
      isHiddenForReporting: z
        .boolean()
        .default(false)
        .describe('Hide field from reporting and blending'),
      aggregationRole: z
        .enum(['dimension', 'metric'])
        .optional()
        .describe('Whether this field acts as a grouping dimension or an aggregatable metric'),
      allowedAggregations: z
        .array(z.enum(REPORT_AGGREGATE_FUNCTIONS))
        .optional()
        .describe(
          'Aggregation functions a report may apply to this field; absent = derive defaults by type. A calculated field whose calculated.level is not "column" accepts none.'
        ),
      calculated: z
        .object({
          // Stored form: dialect SQL with {{ref}} tags. Bounded because it lives in a JSON column
          // and renders into generated SQL.
          formula: z.string().min(1).max(CALCULATED_FORMULA_MAX_LENGTH),
          // Derived by CalculatedFieldValidatorService from the formula, never chosen: 'metric'
          // when the formula aggregates, 'column' when it is row-level. Accepted on the wire only
          // so a round-trip of an unchanged field validates, and optional because the web no
          // longer sends one at all. Every path that can INTRODUCE or EDIT a formula runs that
          // validator and refuses the save on any error, so no client-supplied level survives; the
          // two paths that touch a stored schema without it (the joined-alias rename cascade,
          // schema actualization) only carry an already-derived level through.
          //
          // Optional is load-bearing on READ, not just on the wire: `createZodTransformer.from`
          // parses this schema every time a Data Mart is loaded, so a required `level` would turn
          // one legacy row into a 500 for the whole Data Mart rather than a refused save. Read it
          // defensively for the same reason — `=== 'column'` is the row-level test, so an absent
          // value reads as 'metric', the pre-existing behaviour.
          level: z.enum(CALCULATED_FIELD_LEVELS).optional(),
          // 'skipped' = saved while the warehouse was unreachable; re-checked on the next save.
          warehouseValidation: z.enum(['passed', 'skipped']).optional(),
        })
        .optional()
        .describe(
          'Formula definition; present only on calculated fields. Responses also carry a read-only rollupAggregations on a metric: the functions that combine its computed values. A save ignores it.'
        ),
      status: z
        .nativeEnum(DataMartSchemaFieldStatus)
        .default(DataMartSchemaFieldStatus.DISCONNECTED)
        .describe(
          'Server-owned field status relative to the actual data mart schema; ignored on updates'
        ),
      inheritedFrom: z
        .object({ dataMartId: z.string(), dataMartTitle: z.string() })
        .optional()
        .describe(
          "Server-owned: the Data Mart referenced in this SQL Data Mart's query that this field " +
            'takes its alias and description from; those two are read-only while it is set'
        ),
    })
    // ROLLING-DEPLOY SAFETY, and it is about data loss rather than validation. This schema is a
    // TypeORM value transformer: `createZodTransformer.from` parses it on every entity LOAD, and a
    // bare `z.object` STRIPS keys it does not know. So a pod running the previous release, handed a
    // field carrying a key that release has never heard of, drops it on read — and then persists
    // the stripped version, because schema actualization writes the schema back on every report run
    // and on every Looker `getSchema`.
    //
    // That is how `calculated` can be lost during this feature's own rollout, and no code in this
    // release can prevent it: the pod doing the stripping is the OLD one. `.passthrough()` is
    // therefore the fix for the NEXT additive change to this shape, not for this one. Keys nothing
    // reads are carried through untouched rather than deleted, which is the safe direction — an
    // unknown key is inert, while a deleted one is an analyst's work gone with a success toast.
    .passthrough()
    .describe('Data mart schema field definition');
  return typedSchema;
}
