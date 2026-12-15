import { parseManifestJson, type ParseManifestResult } from './manifestJson';

/** A manifest address from an install link, and what the Builder may say about it. */
export interface ManifestLink {
  /** The parsed `href`: the address that the Builder fetches. */
  url: string;
  /** Host, path and query, for the user to read. */
  shown: string;
  /** True only for `main` of the OWOX community connectors repository. */
  trusted: boolean;
  repositoryPage?: string;
}

export const LINK_INVALID_MESSAGE = 'The link does not have a valid manifest address.';

// GitHub serves a fork's commit under the parent repository's raw URL, so only the `main` branch is trusted.
const TRUSTED_PATH =
  /^\/OWOX\/owox-community-connectors\/(?:refs\/heads\/)?main\/connectors\/([a-z0-9-]+)\/manifest\.json$/;

/** Reads the manifest address of an install link. A link without `url` is invalid. */
export function manifestLinkFrom(params: URLSearchParams): ManifestLink | 'invalid' {
  let url: URL;
  try {
    url = new URL(params.get('url') ?? '');
  } catch {
    return 'invalid';
  }
  if (url.protocol !== 'https:') return 'invalid';
  const slug =
    url.host === 'raw.githubusercontent.com' ? TRUSTED_PATH.exec(url.pathname)?.[1] : undefined;
  return {
    url: url.href,
    shown: url.host + url.pathname + url.search,
    trusted: slug !== undefined,
    ...(slug
      ? {
          repositoryPage: `https://github.com/OWOX/owox-community-connectors/tree/main/connectors/${slug}`,
        }
      : {}),
  };
}

// The backend measures the manifest as compact JSON against MAX_MANIFEST_SIZE_BYTES, so whitespace
// does not count.
const MAX_MANIFEST_BYTES = 120 * 1024;
// A cap on the body as received, so that the tab does not hold and parse a very large one.
const MAX_RECEIVED_BYTES = 1024 * 1024;
// JSON.stringify and sameManifest go down a manifest by recursion. A deeper manifest overflows
// the stack.
const MAX_DEPTH = 100;

/**
 * Whether `value` holds objects or arrays more than `levels` deep. It recurses `levels` times at
 * most, so it cannot overflow the stack.
 */
function nestedDeeperThan(value: unknown, levels: number): boolean {
  if (typeof value !== 'object' || value === null) return false;
  return levels === 0 || Object.values(value).some(item => nestedDeeperThan(item, levels - 1));
}

/**
 * Reads a body of at most `limit` bytes. Content-Length is the compressed size and a chunked body
 * has none, so it counts the decoded bytes as they arrive. Resolves to undefined past the limit.
 */
async function readUpTo(response: Response, limit: number): Promise<string | undefined> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let received = 0;
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    received += chunk.value.byteLength;
    if (received > limit) {
      void reader.cancel();
      return undefined;
    }
    text += decoder.decode(chunk.value, { stream: true });
  }
  return text + decoder.decode();
}

/** Fetches and checks the manifest of a link. `signal` cancels the request. It never rejects. */
export async function fetchLinkedManifest(
  link: ManifestLink,
  signal?: AbortSignal
): Promise<ParseManifestResult> {
  const host = new URL(link.url).host;
  const tooLarge = {
    ok: false,
    error: `The manifest from ${host} is not valid: Manifest is larger than 120 KiB.`,
  } as const;
  // One controller for the timeout and the caller's signal. AbortSignal.any needs Chrome 116 and
  // Safari 17.4.
  const controller = new AbortController();
  const abort = () => {
    controller.abort();
  };
  const timer = setTimeout(abort, 15_000);
  signal?.addEventListener('abort', abort);
  if (signal?.aborted) abort();
  let text: string;
  try {
    const response = await fetch(link.url, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(String(response.status));
    if (Number(response.headers.get('content-length')) > MAX_RECEIVED_BYTES) {
      abort();
      return tooLarge;
    }
    const body = await readUpTo(response, MAX_RECEIVED_BYTES);
    if (body === undefined) return tooLarge;
    text = body;
  } catch {
    return { ok: false, error: `Could not load the manifest from ${host}.` };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
  const result = parseManifestJson(text);
  if (!result.ok) {
    return { ok: false, error: `The manifest from ${host} is not valid: ${result.error}.` };
  }
  if (nestedDeeperThan(result.manifest, MAX_DEPTH)) {
    return {
      ok: false,
      error: `The manifest from ${host} is not valid: Manifest is nested too deeply.`,
    };
  }
  const compact = new TextEncoder().encode(JSON.stringify(result.manifest)).byteLength;
  return compact > MAX_MANIFEST_BYTES ? tooLarge : result;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, canonical(item)])
    );
  }
  return value;
}

export function sameManifest(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}
