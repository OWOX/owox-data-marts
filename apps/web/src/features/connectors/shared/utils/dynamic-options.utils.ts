import type { ConnectorSpecificationResponseApiDto } from '../api/types/response';
import { ConnectorSpecificationAttribute } from '../enums/connector-specification-attribute.enum';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function hasMeaningfulValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (typeof value === 'number') return !Number.isNaN(value);
  if (Array.isArray(value)) return value.length > 0;
  if (isRecord(value)) return Object.values(value).some(hasMeaningfulValue);
  return true;
}

/**
 * A `oneOf` dependency (for example `AuthType`) is ready once one option is
 * selected and that option carries at least one value: a managed OAuth
 * credential reference, a pasted secret, or a masked secret of a saved config.
 */
function isOneOfDependencyReady(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const [selectedOption] = Object.keys(value);
  if (!selectedOption) return false;
  return hasMeaningfulValue(value[selectedOption]);
}

export function hasDynamicOptions(specification: ConnectorSpecificationResponseApiDto): boolean {
  return (
    specification.attributes?.includes(ConnectorSpecificationAttribute.DYNAMIC_OPTIONS) ?? false
  );
}

export function isMultipleField(specification: ConnectorSpecificationResponseApiDto): boolean {
  return specification.attributes?.includes(ConnectorSpecificationAttribute.MULTIPLE) ?? false;
}

/** What a list waits for beside its dependencies. */
export interface DynamicOptionsWaitRules {
  /** The dependencies the list waits for; the others only reload it. Absent: all of them. */
  required?: readonly string[];
  /** The list loads only once a Credential is picked. */
  needsCredential?: boolean;
}

/**
 * A list waits for a Credential when the form shows a Credential field. On an old key only a
 * bundled single list loads: a custom connector or a MULTIPLE list needs the Credential.
 */
export function listWaitsForCredential(form: {
  showsCredential: boolean;
  onOldKey: boolean;
  isCustom: boolean;
  multiple: boolean;
}): boolean {
  return form.showsCredential && (!form.onOldKey || form.isCustom || form.multiple);
}

/**
 * Tells whether every field the dynamic options wait for has a usable value,
 * so the options request has a chance to succeed.
 */
export function areDynamicOptionDependenciesReady(
  configuration: Record<string, unknown>,
  dependsOn: readonly string[] | undefined,
  { required = dependsOn, needsCredential = false }: DynamicOptionsWaitRules = {}
): boolean {
  if (needsCredential && typeof configuration._credential_id !== 'string') return false;

  return (required ?? []).every(dependency => {
    const value = configuration[dependency];
    if (!isRecord(value)) return hasMeaningfulValue(value);
    // A Credential fills the auth section, which then holds no values of its own.
    return typeof configuration._credential_id === 'string' || isOneOfDependencyReady(value);
  });
}

/**
 * Stable key of the dependency values: options are reloaded only when it changes,
 * so edits to unrelated fields never trigger a new provider request.
 */
export function getDynamicOptionsDependencyKey(
  configuration: Record<string, unknown>,
  dependsOn: readonly string[] | undefined,
  version?: number
): string {
  // Another Credential can open other files, and another version can list other values.
  const picked = (dependsOn ?? []).reduce<Record<string, unknown>>(
    (acc, dependency) => {
      acc[dependency] = configuration[dependency];
      return acc;
    },
    { _credential_id: configuration._credential_id, _version: version }
  );

  return JSON.stringify(picked);
}

type ListValueParse = ConnectorSpecificationResponseApiDto['parse'];

/** A value as the connector reads it: without the `strip` characters, then without the `prefix`. */
function normalizeListValue(value: string, parse: ListValueParse): string {
  let stripped = value;
  for (const char of parse?.strip ?? '') stripped = stripped.split(char).join('');
  const prefix = parse?.prefix;
  return prefix && stripped.startsWith(prefix) ? stripped.slice(prefix.length) : stripped;
}

/** Compares two values by the field's parse rule; the stored value itself never changes. */
export function sameListValue(a: string, b: string, parse?: ListValueParse): boolean {
  return a === b || normalizeListValue(a, parse) === normalizeListValue(b, parse);
}

export function findListOption<T extends { value: string }>(
  options: readonly T[],
  value: string,
  parse?: ListValueParse
): T | undefined {
  return options.find(option => sameListValue(option.value, value, parse));
}

/** The values of a list, split on commas and semicolons as the connectors split a `MULTIPLE` one. */
export function splitListValue(text: string, multiple = true): string[] {
  const parts = (multiple ? text.split(/[,;]/) : [text]).map(part => part.trim());
  return [...new Set(parts.filter(part => part !== ''))];
}

const LIST_NOUNS: Readonly<Record<string, string>> = {
  AccountIDs: 'account',
  AccountURNs: 'account',
  AdvertiserIDs: 'advertiser',
  CustomerId: 'customer',
  OrganizationURNs: 'organization',
  SpreadsheetId: 'spreadsheet',
  SheetName: 'sheet',
};

/** What the values of a list are called; a custom connector's are always options. */
export function listNouns(
  specification: Pick<ConnectorSpecificationResponseApiDto, 'name' | 'title'>,
  custom: boolean
): { one: string; many: string } {
  const one = custom
    ? 'option'
    : (LIST_NOUNS[specification.name] ?? (specification.title ?? specification.name).toLowerCase());
  return { one, many: `${one}s` };
}
