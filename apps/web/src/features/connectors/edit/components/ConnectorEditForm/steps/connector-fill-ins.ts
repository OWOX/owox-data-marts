import type { ConnectorSpecificationResponseApiDto } from '../../../../shared/api';
import type { ConnectorFieldOptionsState } from '../../../../shared/model/hooks/useConnectorFieldOptions';
import {
  findListOption,
  hasMeaningfulValue,
  sameListValue,
  splitListValue,
} from '../../../../shared/utils/dynamic-options.utils';

type ListValueParse = ConnectorSpecificationResponseApiDto['parse'];

/** What the form wrote into one field itself. */
export interface FillIn {
  /** The list's dependency key the rules last ran for; a `fills` target adds the value it gets. */
  key: string;
  /** The value the form wrote; gone once the member changes the field. */
  value?: string;
  /** Shown under the field while the field holds the value. */
  hint?: string;
  /** The list whose picked option gave the value, for a `fills` target. */
  source?: string;
  /** The member's value (saved, typed or copied) that equals the fill of the picks. */
  adopted?: boolean;
}

/** By field name. A typed value never has a `value` here; a saved one only as a `fills` target. */
export type FillIns = Readonly<Partial<Record<string, FillIn>>>;

/** One list field as the fill-in rules read it. */
export interface FillInList {
  name: string;
  required: boolean;
  /** A `MULTIPLE` field holds values split on commas and semicolons. */
  multiple: boolean;
  /** What one value of the list is called, e.g. `account`. */
  noun: string;
  /** The dependency key of the list for the current configuration. */
  key: string;
  state: ConnectorFieldOptionsState | undefined;
  /** How a typed value matches an option, e.g. without dashes. */
  parse?: ListValueParse;
}

type Configuration = Record<string, unknown>;

const without = <T>(record: Readonly<Record<string, T>>, name: string): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([key]) => key !== name));

// The hook keeps the old options while a new list loads, so they must not fill in again.
const isLoaded = ({ key, state }: FillInList) =>
  state?.status === 'loaded' && state.loadedKey === key;

/** The options of the picked values, in pick order; a value the list does not hold has none. */
function pickedOptions(configuration: Configuration, list: FillInList) {
  const value = configuration[list.name];
  if (!isLoaded(list) || typeof value !== 'string') return [];
  return splitListValue(value, list.multiple).flatMap(
    picked => findListOption(list.state?.options ?? [], picked, list.parse) ?? []
  );
}

/** A pick the loaded list does not hold, or a cut list: what the picks fill is not known. */
function fillsUnknown(configuration: Configuration, list: FillInList): boolean {
  const value = configuration[list.name];
  if (!isLoaded(list) || typeof value !== 'string') return false;
  return (
    list.state?.truncated === true ||
    splitListValue(value, list.multiple).length > pickedOptions(configuration, list).length
  );
}

/** The values the picked options give each `fills` target, in pick order. */
function pickedFills(configuration: Configuration, list: FillInList): Map<string, Set<string>> {
  const fills = new Map<string, Set<string>>();
  for (const option of pickedOptions(configuration, list)) {
    for (const [target, fill] of Object.entries(option.fills ?? {})) {
      fills.set(target, (fills.get(target) ?? new Set()).add(fill));
    }
  }
  return fills;
}

/**
 * Applies the fill-in rules to each list field and to the fields its picked options fill.
 * A key change clears the field's fill-in; an adopted `fills` target waits for the new list.
 * Only a list loaded for the current dependency key fills in, and only into an empty field.
 * Returns the given objects when nothing changes.
 * `parses` holds each field's own parse rule, by field name.
 */
export function applyFillIns(
  configuration: Configuration,
  fillIns: FillIns,
  lists: readonly FillInList[],
  parses: Readonly<Record<string, ListValueParse>> = {}
): { configuration: Configuration; fillIns: FillIns } {
  let nextConfiguration = configuration;
  let nextFillIns = fillIns;
  // Clears a stale fill-in of the field, then fills it in once per key.
  const settle = (name: string, key: string, loaded: boolean, fill: FillIn) => {
    const fillIn = nextFillIns[name];
    if (fillIn && fillIn.key !== key) {
      if (fillIn.value !== undefined && nextConfiguration[name] === fillIn.value) {
        nextConfiguration = without(nextConfiguration, name);
      }
      nextFillIns = without(nextFillIns, name);
    }
    if (nextFillIns[name] || !loaded) return;
    const saved = nextConfiguration[name];
    if (fill.value !== undefined && !hasMeaningfulValue(saved)) {
      nextConfiguration = { ...nextConfiguration, [name]: fill.value };
      nextFillIns = { ...nextFillIns, [name]: fill };
    } else if (
      fill.source !== undefined &&
      fill.value !== undefined &&
      typeof saved === 'string' &&
      sameListValue(saved, fill.value, parses[name])
    ) {
      // A saved target with the value of the picks follows them; the clear compares the raw value.
      nextFillIns = { ...nextFillIns, [name]: { ...fill, value: saved, adopted: true } };
    } else {
      // Once per key, so a value the member clears is not filled in again.
      const { source } = fill;
      nextFillIns = { ...nextFillIns, [name]: source === undefined ? { key } : { key, source } };
    }
  };
  for (const list of lists) {
    const { name, required, noun, key, state } = list;
    const loaded = isLoaded(list);
    const only = required && state?.options.length === 1 ? state.options[0].value : undefined;
    settle(name, key, loaded, { key, value: only, hint: `Only ${noun} available.` });

    const fills = pickedFills(nextConfiguration, list);
    const targets = new Set([
      ...fills.keys(),
      ...Object.keys(nextFillIns).filter(target => nextFillIns[target]?.source === name),
    ]);
    // A list key is JSON, so it never holds a line break.
    const listPart = `${key}\n`;
    const unknown = fillsUnknown(nextConfiguration, list);
    for (const target of targets) {
      const fillIn = nextFillIns[target];
      // A reload keeps the fill-in; the member's value also waits for a new key's list, as it can fail.
      if (!loaded && (fillIn?.adopted === true || fillIn?.key.startsWith(listPart))) continue;
      const value = fills.get(target)?.values().next().value;
      // A pick the list does not show may need the member's value, so it stays.
      if (fillIn?.adopted === true && value === undefined && unknown) continue;
      // Keyed by the value too, so a pick that gives the same value changes nothing.
      const targetKey = listPart + (value ?? '');
      settle(target, targetKey, loaded, { key: targetKey, value, source: name });
    }
  }
  return { configuration: nextConfiguration, fillIns: nextFillIns };
}

/**
 * For each list, the first field that its picked options fill with different values. A picked
 * option without a fill for the field counts as another value, as a run sends one value for all.
 */
export function mixedFills(
  configuration: Configuration,
  lists: readonly FillInList[]
): Record<string, string> {
  return Object.fromEntries(
    lists.flatMap(list => {
      const options = pickedOptions(configuration, list);
      const mixed = [...pickedFills(configuration, list)].find(
        ([target, values]) =>
          values.size > 1 || options.some(option => option.fills?.[target] === undefined)
      );
      return mixed ? [[list.name, mixed[0]]] : [];
    })
  );
}

/** The member changed the field, so its value is the member's now. */
export function forgetFillIn(fillIns: FillIns, name: string): FillIns {
  const fillIn = fillIns[name];
  return fillIn?.value === undefined ? fillIns : { ...fillIns, [name]: { key: fillIn.key } };
}

/** The hint of each field that still holds the value the form wrote. */
export function fillInHints(
  configuration: Configuration,
  fillIns: FillIns
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(fillIns).flatMap(([name, fillIn]) =>
      fillIn?.hint && fillIn.value !== undefined && configuration[name] === fillIn.value
        ? [[name, fillIn.hint]]
        : []
    )
  );
}
