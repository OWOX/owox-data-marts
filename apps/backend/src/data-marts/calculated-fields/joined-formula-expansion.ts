import { hasSeveralArguments } from '../data-storage-types/blending/metric-sleeve.planner';
import type { DataMartSchemaField } from '../data-storage-types/data-mart-schema.type';
import { DataStorageType } from '../data-storage-types/enums/data-storage-type.enum';
import {
  collectFormulaReferenceableFields,
  collectSchemaFieldPathDescriptors,
} from '../data-storage-types/data-mart-schema.utils';
import type { CalculatedFieldPlan } from '../data-storage-types/utils/sql-clause-renderer';
import { UNIQUE_COUNT_FIELD_TOKEN } from '../dto/schemas/unique-count-sources';
import {
  brokenReferencesOf,
  calculatedDependencyPlans,
  calculatedFieldLevelOf,
  calculatedFieldsOf,
  type CalculatedSchemaField,
  type JoinedReferenceIndex,
} from './calculated-field.utils';
import {
  hasLiveJoinedReference,
  isLiveReference,
  liveFormulaReferences,
} from './formula-live-reference';
import { buildFormulaOwnerPlan, nestedJoinedCall } from './formula-owner-plan';
import {
  FormulaCycleError,
  FormulaExpansionGuard,
  FormulaExpansionTooLargeError,
  FormulaReferenceSyntaxError,
  renderFormula,
  serializeFormulaReference,
} from './formula-reference';
import { readSetQuantifier } from './set-quantifier';
import { closingAnyLineComment, scanSql, type SqlToken } from './sql-token-scanner';

/** A text range of an expanded formula that a joined Data Mart wrote. Outside every range the origin is A (''). */
export interface FormulaOrigin {
  start: number;
  end: number;
  path: string;
}

export interface ExpandedFormula {
  formula: string;
  origins: FormulaOrigin[];
  /** Every alias path the formula reads, for the chain set and the access check. */
  readsPaths: string[];
  /** Physical columns each path must project into `<path>_raw`, hidden ones included. */
  rawColumnsByPath: ReadonlyMap<string, string[]>;
  /** Row-level calculated fields each path must compute in `<path>_raw`. */
  rowFieldsByPath: ReadonlyMap<string, CalculatedFieldPlan[]>;
}

export interface JoinedFormulaTree {
  /** A's join tree: each alias path, its access for this user and the state of its fields. */
  index: JoinedReferenceIndex;
  /** Each alias path's Data Mart fields, hidden ones included. */
  rawFieldsByPath: ReadonlyMap<string, readonly DataMartSchemaField[]>;
  isAggregateFunction: (name: string) => boolean;
  storageType: DataStorageType;
}

export type UnavailableExpansion = { kind: 'unavailable'; reason: string };

export type JoinedCalculatedFieldExpansion =
  | { kind: 'column'; plan: CalculatedFieldPlan; rawColumns: string[] }
  | { kind: 'metric'; expanded: ExpandedFormula }
  | UnavailableExpansion;

/** Unwinds the whole expansion at the first field it cannot use. */
class UnavailableField extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

interface Expansion {
  tree: JoinedFormulaTree;
  /** The field the caller asked about; every reason names it. */
  label: string;
  guard: FormulaExpansionGuard;
  reads: Set<string>;
  rawColumns: Map<string, Set<string>>;
  rowFields: Map<string, Map<string, CalculatedFieldPlan>>;
  /** A's own fields and the own dependencies that stay references. Absent for a joined field. */
  own?: { fields: readonly DataMartSchemaField[]; kept: Set<string> };
}

interface Piece {
  text: string;
  /** Relative to `text`. */
  origins: FormulaOrigin[];
}

export function expandJoinedCalculatedField(
  path: string,
  field: string,
  tree: JoinedFormulaTree
): JoinedCalculatedFieldExpansion {
  const expansion = expansionOf(tree, `${path}.${field}`);
  return attempt(expansion.label, () => {
    readableSource(expansion, path);
    const fields = tree.rawFieldsByPath.get(path) ?? [];
    const calculated = calculatedFieldsOf(fields).find(f => f.name === field);
    if (!calculated) {
      throw new UnavailableField(`\`${expansion.label}\` is not a calculated field.`);
    }
    if (calculatedFieldLevelOf(calculated, fields) === 'column') {
      return { kind: 'column', ...rowFieldOf(expansion, path, calculated, fields) };
    }
    const piece = expandMetric(expansion, path, field, calculated.calculated.formula);
    const origins = [{ start: 0, end: piece.text.length, path }, ...piece.origins];
    return { kind: 'metric', expanded: expandedOf(expansion, piece.text, origins) };
  });
}

/** A's formula with each joined metric and each own dependency that reads joined data inlined. */
export function expandOwnFormula(
  plan: CalculatedFieldPlan,
  ownFields: readonly DataMartSchemaField[],
  tree: JoinedFormulaTree
): (ExpandedFormula & { dependencies?: readonly CalculatedFieldPlan[] }) | UnavailableExpansion {
  const kept = new Set<string>();
  const expansion = expansionOf(tree, plan.outputName, { fields: ownFields, kept });
  return attempt(expansion.label, () => {
    const piece = expandMetric(expansion, '', plan.outputName, plan.formula);
    assertRoutable(expansion, piece.text, true);
    const dependencies = plan.dependencies?.filter(d => kept.has(d.outputName));
    return {
      ...expandedOf(expansion, piece.text, piece.origins),
      dependencies: dependencies?.length ? dependencies : undefined,
    };
  });
}

function expansionOf(tree: JoinedFormulaTree, label: string, own?: Expansion['own']): Expansion {
  const guard = new FormulaExpansionGuard();
  return { tree, label, guard, reads: new Set(), rawColumns: new Map(), rowFields: new Map(), own };
}

function attempt<T>(label: string, run: () => T): T | UnavailableExpansion {
  try {
    return run();
  } catch (e) {
    if (e instanceof UnavailableField) return { kind: 'unavailable', reason: e.reason };
    // The chain can name fields that the joined Data Mart hides, so the reason names only the label.
    if (e instanceof FormulaCycleError) {
      return { kind: 'unavailable', reason: `\`${label}\` reads a formula that refers to itself.` };
    }
    if (e instanceof FormulaExpansionTooLargeError) {
      return { kind: 'unavailable', reason: `\`${label}\` reads a formula that is too large.` };
    }
    // A formula saved before validation can be unparseable; it must not fail the whole schema.
    if (e instanceof FormulaReferenceSyntaxError) {
      return { kind: 'unavailable', reason: `\`${label}\` reads a formula that cannot be parsed.` };
    }
    throw e;
  }
}

function expandedOf(
  expansion: Expansion,
  formula: string,
  origins: FormulaOrigin[]
): ExpandedFormula {
  return {
    formula,
    origins,
    readsPaths: [...expansion.reads],
    rawColumnsByPath: new Map([...expansion.rawColumns].map(([path, c]) => [path, [...c]])),
    rowFieldsByPath: new Map([...expansion.rowFields].map(([path, f]) => [path, [...f.values()]])),
  };
}

/** Keyed `<path>.<field>`, so `b.total` that reads `b.c.total` is not a cycle. */
function expandMetric(expansion: Expansion, path: string, field: string, formula: string): Piece {
  const key = path ? `${path}.${field}` : field;
  const piece = expansion.guard.expand(key, () => render(expansion, formula, path));
  expansion.guard.charge(key, piece.text);
  if (path) assertRoutable(expansion, piece.text, false);
  return piece;
}

/** Rewrites every reference to A's paths and inlines each live metric reference in parentheses. */
function render(expansion: Expansion, formula: string, writer: string): Piece {
  if (writer) assertFieldReferencesOnly(expansion, formula, writer, false);
  const origins: FormulaOrigin[] = [];
  let tokens: SqlToken[] | undefined;
  let shift = 0;
  const text = renderFormula(formula, ref => {
    const path = [writer, ref.path].filter(Boolean).join('.');
    tokens ??= scanSql(formula);
    // A reference in a comment is dead text: rewritten, never inlined, read or refused.
    const inlined = isLiveReference(tokens, ref)
      ? resolve(expansion, path, ref.field, writer)
      : undefined;
    const out = inlined
      ? `(${inlined.text})`
      : serializeFormulaReference({ path, field: ref.field });
    if (inlined) {
      // renderFormula emits references in source order, so `shift` places this one in the output.
      const start = ref.start + shift + 1;
      if (path) origins.push({ start, end: start + inlined.text.length, path });
      for (const o of inlined.origins) {
        origins.push({ start: o.start + start, end: o.end + start, path: o.path });
      }
    }
    shift += out.length - (ref.end - ref.start);
    return out;
  });
  return { text: closingAnyLineComment(text), origins };
}

/** The inlined text of a live reference, or `undefined` when it stays a reference. */
function resolve(
  expansion: Expansion,
  path: string,
  field: string,
  writer: string
): Piece | undefined {
  if (!path) return resolveOwn(expansion, field);
  // A reads a joined field through its blended index, where a hidden one is not offered.
  const writtenByA = writer === '';
  const source = readableSource(expansion, path, !writtenByA);
  const fields = expansion.tree.rawFieldsByPath.get(path) ?? [];
  const calculated = calculatedFieldsOf(fields).find(f => f.name === field);
  // Hidden fields are readable only in the formula's own Data Mart, as in its own reports.
  const hiddenRefused = path !== writer;
  if (calculated && !(hiddenRefused && calculated.isHiddenForReporting)) {
    if (calculatedFieldLevelOf(calculated, fields) !== 'column') {
      return expandMetric(expansion, path, field, calculated.calculated.formula);
    }
    const row = rowFieldOf(expansion, path, calculated, fields);
    const rows = expansion.rowFields.get(path) ?? new Map<string, CalculatedFieldPlan>();
    expansion.rowFields.set(path, rows.set(field, row.plan));
    for (const column of row.rawColumns) addRawColumn(expansion, path, column);
    return undefined;
  }
  const exists =
    !writtenByA && collectFormulaReferenceableFields(fields).some(d => d.name === field);
  const known = writtenByA
    ? !calculated && source.fields.get(field) === 'ok'
    : hiddenRefused
      ? collectSchemaFieldPathDescriptors(fields).some(d => d.name === field)
      : exists;
  if (known) {
    addRawColumn(expansion, path, field);
    return undefined;
  }
  const reads = `\`${expansion.label}\` reads`;
  // A joined Data Mart's formula can name fields this user cannot see; A's formula names its own.
  const what = writtenByA ? `\`${path}.${field}\`, which` : 'a field that';
  if (calculated || (writtenByA ? source.fields.has(field) : hiddenRefused && exists)) {
    throw new UnavailableField(`${reads} ${what} this report cannot use.`);
  }
  throw new UnavailableField(
    field === UNIQUE_COUNT_FIELD_TOKEN
      ? `${reads} \`${path}.${field}\`, a Unique Count measure that a formula cannot read.`
      : `${reads} ${what} does not exist.`
  );
}

/** A's own reference: inline a metric dependency that reads joined data, keep every other one. */
function resolveOwn(expansion: Expansion, field: string): Piece | undefined {
  const own = expansion.own;
  const dependency = own && calculatedFieldsOf(own.fields).find(f => f.name === field);
  if (!own || !dependency) return undefined;
  const closure = calculatedDependencyPlans(dependency, own.fields) ?? [];
  const readsJoined = [dependency.calculated.formula, ...closure.map(p => p.formula)].some(
    hasLiveJoinedReference
  );
  if (readsJoined && calculatedFieldLevelOf(dependency, own.fields) !== 'column') {
    return expandMetric(expansion, '', field, dependency.calculated.formula);
  }
  own.kept.add(field);
  for (const plan of closure) own.kept.add(plan.outputName);
  return undefined;
}

/** `checkAccess` is off for A's own text: the report's access check refuses it, as without inlining. */
function readableSource(expansion: Expansion, path: string, checkAccess = true) {
  const source = expansion.tree.index.get(path);
  const reads = `\`${expansion.label}\` reads \`${path}\``;
  if (!source) throw new UnavailableField(`${reads}, a join path that this report cannot use.`);
  if (checkAccess && !source.isAccessible) {
    throw new UnavailableField(`${reads}, a joined Data Mart that you cannot use in reports.`);
  }
  expansion.reads.add(path);
  return source;
}

/** A row-level field of `path`, planned relative to its own Data Mart. */
function rowFieldOf(
  expansion: Expansion,
  path: string,
  field: CalculatedSchemaField,
  fields: readonly DataMartSchemaField[]
): { plan: CalculatedFieldPlan; rawColumns: string[] } {
  const plan: CalculatedFieldPlan = {
    outputName: field.name,
    type: String(field.type),
    formula: field.calculated.formula,
    level: 'column',
    dependencies: calculatedDependencyPlans(field, fields),
  };
  const closure = new Map(plan.dependencies?.map(d => [d.outputName, d]));
  // Parsed before the broken check, which reads an unparseable formula as a missing field.
  const columns = [plan, ...closure.values()]
    .flatMap(p => liveFormulaReferences(p.formula))
    .filter(ref => !ref.path && !closure.has(ref.field))
    .map(ref => ref.field);
  for (const p of [plan, ...closure.values()]) {
    assertFieldReferencesOnly(expansion, p.formula, path, true);
  }
  // Substituted as the renderer does, so a loop or an oversize chain gets the reason, not a run error.
  const substitute = (current: CalculatedFieldPlan): string => {
    const key = `${path}.${current.outputName}`;
    const tokens = scanSql(current.formula);
    const text = expansion.guard.expand(key, () =>
      renderFormula(current.formula, ref => {
        const dependency =
          !ref.path && isLiveReference(tokens, ref) ? closure.get(ref.field) : undefined;
        return dependency ? `(${substitute(dependency)})` : serializeFormulaReference(ref);
      })
    );
    return expansion.guard.charge(key, text);
  };
  substitute(plan);
  if (brokenReferencesOf(field, fields).length > 0) {
    throw new UnavailableField(`\`${expansion.label}\` reads a field that does not exist.`);
  }
  return { plan, rawColumns: [...new Set(columns)] };
}

/** The rules `planFormulaSleeves` enforces on a joined call, as reasons rather than run-time errors. */
function assertRoutable(expansion: Expansion, formula: string, writtenByA: boolean): void {
  const { label } = expansion;
  const { plan, violations } = buildFormulaOwnerPlan(formula, expansion.tree.isAggregateFunction);
  for (const violation of violations) {
    if (violation.kind === 'mixed-owner-call') {
      const what = violation.paths.includes('')
        ? 'its own Data Mart and a joined one'
        : 'two joined Data Marts';
      throw new UnavailableField(`\`${label}\` mixes ${what} in one aggregation.`);
    }
    // A's own metric dependencies stay references, so they can stand outside an aggregation.
    if (!writtenByA) {
      throw new UnavailableField(`\`${label}\` reads a field outside an aggregation.`);
    }
  }
  // The run refuses this too; a field of a deeper Data Mart can become a metric after the save.
  const nested = writtenByA ? undefined : nestedJoinedCall(plan.calls);
  if (nested) {
    throw new UnavailableField(`\`${label}\` puts ${nested.fn} inside another aggregation.`);
  }
  const tokens = scanSql(formula);
  for (const call of plan.calls) {
    if (call.owner.kind !== 'joined') continue;
    if (hasSeveralArguments(tokens, call)) {
      throw new UnavailableField(
        `\`${label}\` gives ${call.fn} more than one argument. ` +
          'An aggregation over a joined Data Mart takes one argument.'
      );
    }
    if (call.fn !== 'COUNT' && readSetQuantifier(tokens, call).distinct) {
      throw new UnavailableField(
        `\`${label}\` uses ${call.fn}(DISTINCT ...). ` +
          'Over a joined Data Mart, only COUNT(DISTINCT ...) is possible.'
      );
    }
  }
}

/** Storages that read `"…"` as a string, not a name. */
const DOUBLE_QUOTED_STRINGS = new Set([
  DataStorageType.GOOGLE_BIGQUERY,
  DataStorageType.LEGACY_GOOGLE_BIGQUERY,
  DataStorageType.DATABRICKS,
]);

/** Inlined into the report, a name outside a tag reads `main`; only a row-level formula reads its own table. */
function assertFieldReferencesOnly(
  expansion: Expansion,
  formula: string,
  writer: string,
  rowLevel: boolean
): void {
  // A tag becomes a literal, so the word after it reads as it does after any operand.
  const quotedStrings = DOUBLE_QUOTED_STRINGS.has(expansion.tree.storageType);
  const code = scanSql(renderFormula(formula, () => '0'))
    .filter(t => t.kind !== 'comment')
    .map(t =>
      quotedStrings && t.kind === 'quotedIdentifier' && t.value.startsWith('"')
        ? { ...t, kind: 'string' as const }
        : t
    );
  const isDot = (t: SqlToken | undefined) => t?.kind === 'punct' && t.value === '.';
  const isColon = (t: SqlToken | undefined) => t?.kind === 'punct' && t.value === ':';
  const isName = (t: SqlToken | undefined) => t?.kind === 'word' || t?.kind === 'quotedIdentifier';
  const isWord = (t: SqlToken | undefined, word: string) =>
    t?.kind === 'word' && t.value.toUpperCase() === word;
  const columns = new Set(
    (expansion.tree.rawFieldsByPath.get(writer) ?? []).map(f => f.name.toLowerCase())
  );
  // In `[…]` and `{…}`, a name after `:` is a value: a slice bound or a struct field.
  let depth = 0;
  const nested = code.map(t => {
    if (t.value === '[' || t.value === '{') depth++;
    if (t.value === ']' || t.value === '}') depth = Math.max(0, depth - 1);
    return depth > 0;
  });
  for (const [i, token] of code.entries()) {
    if (!isName(token) || isDot(code[i - 1])) continue;
    // `x:key.sub` reads a path in a semi-structured value, as on Snowflake and Databricks.
    if (isColon(code[i - 1]) && !isColon(code[i - 2]) && !nested[i]) continue;
    let last = i;
    while (isDot(code[last + 1]) && isName(code[last + 2])) last += 2;
    // A function, also a qualified one such as `SAFE.DIVIDE(`.
    if (code[last + 1]?.value === '(') continue;
    const name = token.kind === 'word' ? token.value : token.value.slice(1, -1);
    const own = columns.has(name.toLowerCase());
    // SQL words: `EXTRACT(day FROM`, `INTERVAL 1 day`, `AS date`, `date '2024-01-01'`.
    const syntax =
      token.kind === 'word' &&
      ((isWord(code[i - 2], 'EXTRACT') && code[i - 1]?.value === '(') ||
        code[i - 1]?.kind === 'number' ||
        code[i - 1]?.kind === 'string' ||
        isWord(code[i - 1], 'AS') ||
        code[i + 1]?.kind === 'string' ||
        // A type after `::`, but not a slice step in `[::n]`.
        (isColon(code[i - 1]) && isColon(code[i - 2]) && code[i - 3]?.value !== '['));
    const qualified = last > i;
    if (rowLevel ? qualified && !own : qualified || (own && !syntax)) {
      throw new UnavailableField(
        `\`${expansion.label}\` reads a column without a field reference.`
      );
    }
  }
}

function addRawColumn(expansion: Expansion, path: string, column: string): void {
  const columns = expansion.rawColumns.get(path) ?? new Set<string>();
  expansion.rawColumns.set(path, columns.add(column));
}
