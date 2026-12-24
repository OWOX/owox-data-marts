import { asText } from './asText';
import type { BuilderManifest, ManifestParameter } from './manifest.types';

/** A run writes it; nobody types it, so it is neither asked for nor kept. */
export const GENERATED_REFRESH_TOKEN = 'GeneratedRefreshToken';

const PARAMETER_REFERENCE = /\{\{\s*parameters\.([A-Za-z0-9_]+)\s*\}\}/g;

function collectReferences(value: unknown, into: Set<string>): void {
  if (typeof value === 'string') {
    for (const match of value.matchAll(PARAMETER_REFERENCE)) into.add(match[1]);
    return;
  }
  if (value && typeof value === 'object') {
    for (const nested of Object.values(value)) collectReferences(nested, into);
  }
}

/**
 * The parameters that hold a credential: those marked SECRET and those the authentication
 * block refers to. The parser marks the latter SECRET only when the manifest is saved, so the
 * editor's copy of the manifest does not say so yet.
 */
export function credentialParameterNames(manifest: {
  parameters: Record<string, Pick<ManifestParameter, 'attributes'>>;
  authentication?: unknown;
}): Set<string> {
  const names = new Set(
    Object.entries(manifest.parameters)
      .filter(([, parameter]) => (parameter.attributes ?? []).includes('SECRET'))
      .map(([name]) => name)
  );
  collectReferences(manifest.authentication, names);
  if (GENERATED_REFRESH_TOKEN in manifest.parameters) names.add(GENERATED_REFRESH_TOKEN);
  return names;
}

/** The branch of a selective authentication that a test picks: the typed value, else the default. */
export function testSelection(
  manifest: Pick<BuilderManifest, 'parameters' | 'authentication'>,
  values: Record<string, string>
): string {
  const name =
    manifest.authentication?.type === 'selective' ? manifest.authentication.selectionParameter : '';
  return name
    ? values[name] ||
        asText((manifest.parameters as Partial<typeof manifest.parameters>)[name]?.default)
    : '';
}
