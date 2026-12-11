import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchLinkedManifest,
  manifestLinkFrom,
  sameManifest,
  type ManifestLink,
} from './manifestLink';

const RAW = 'https://raw.githubusercontent.com';
const OK_PATH = '/OWOX/owox-community-connectors/main/connectors/stripe/manifest.json';

const linkOf = (url: string) => manifestLinkFrom(new URLSearchParams({ url }));

describe('manifestLinkFrom', () => {
  it('trusts main of the community repository', () => {
    for (const path of [OK_PATH, OK_PATH.replace('/main/', '/refs/heads/main/')]) {
      const link = linkOf(RAW + path) as ManifestLink;
      expect(link.trusted).toBe(true);
      expect(link.repositoryPage).toBe(
        'https://github.com/OWOX/owox-community-connectors/tree/main/connectors/stripe'
      );
    }
  });

  it('does not trust anything else', () => {
    const sha = 'a'.repeat(40);
    const urls = [
      `${RAW}/OWOX/owox-community-connectors/${sha}/connectors/stripe/manifest.json`,
      `${RAW}/OWOX/owox-community-connectors/refs/tags/v1/connectors/stripe/manifest.json`,
      `${RAW}/OWOX/owox-community-connectors/refs/heads/feature-x/connectors/stripe/manifest.json`,
      `${RAW}/owox/owox-community-connectors/main/connectors/stripe/manifest.json`,
      `${RAW}/OWOX/other-repo/main/connectors/stripe/manifest.json`,
      `https://gist.githubusercontent.com${OK_PATH}`,
      `${RAW}:8443${OK_PATH}`,
      `${RAW}/OWOX/owox-community-connectors/main/connectors/a%2Fb/manifest.json`,
      `${RAW}/OWOX/owox-community-connectors/main/connectors/x/../../../evil/main/connectors/y/manifest.json`,
      `${RAW}/OWOX/owox-community-connectors/main/connectors/stripe/README.md`,
    ];
    for (const url of urls) {
      const link = linkOf(url) as ManifestLink;
      expect(link.trusted, url).toBe(false);
      expect(link.repositoryPage, url).toBeUndefined();
    }
  });

  it('rejects a missing or bad url', () => {
    expect(manifestLinkFrom(new URLSearchParams())).toBe('invalid');
    expect(manifestLinkFrom(new URLSearchParams({ uri: RAW + OK_PATH }))).toBe('invalid');
    expect(linkOf('not a url')).toBe('invalid');
    expect(linkOf('http://example.com/m.json')).toBe('invalid');
    expect(linkOf('javascript:alert(1)')).toBe('invalid');
  });

  it('shows host, path and query', () => {
    expect((linkOf('https://example.com/a/m.json?x=1#top') as ManifestLink).shown).toBe(
      'example.com/a/m.json?x=1'
    );
  });
});

describe('fetchLinkedManifest', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const link = linkOf('https://EXAMPLE.com/x/../m.json') as ManifestLink;
  const TOO_LARGE = 'The manifest from example.com is not valid: Manifest is larger than 120 KiB.';
  const stubBody = (body: string, headers?: HeadersInit) => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(body, { headers })));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };
  /** A fetch that answers only by failing when its signal aborts. */
  const stubAbortableFetch = () => {
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        })
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  it('fails when the fetch fails', async () => {
    const error = 'Could not load the manifest from example.com.';
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('net')));
    expect(await fetchLinkedManifest(link)).toEqual({ ok: false, error });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
    expect(await fetchLinkedManifest(link)).toEqual({ ok: false, error });
  });

  it('gives up after 15 seconds', async () => {
    vi.useFakeTimers();
    const fetchMock = stubAbortableFetch();

    const result = fetchLinkedManifest(link);
    vi.advanceTimersByTime(14_999);
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(false);
    vi.advanceTimersByTime(1);

    expect(await result).toEqual({
      ok: false,
      error: 'Could not load the manifest from example.com.',
    });
  });

  it('stops when the caller aborts', async () => {
    const fetchMock = stubAbortableFetch();
    const caller = new AbortController();

    const result = fetchLinkedManifest(link, caller.signal);
    caller.abort();

    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(await result).toEqual({
      ok: false,
      error: 'Could not load the manifest from example.com.',
    });
  });

  it('refuses a manifest over 120 KiB as compact JSON', async () => {
    stubBody(JSON.stringify({ name: 'Big', nodes: {}, notes: 'x'.repeat(120 * 1024) }));
    expect(await fetchLinkedManifest(link)).toEqual({ ok: false, error: TOO_LARGE });
  });

  it('accepts a pretty-printed manifest whose compact JSON fits', async () => {
    const manifest = { name: 'Wide', nodes: {}, notes: 'x'.repeat(100 * 1024) };
    stubBody(JSON.stringify(manifest, null, 2) + ' '.repeat(30 * 1024));

    const result = await fetchLinkedManifest(link);

    expect(result.ok && result.manifest.name).toBe('Wide');
  });

  it('refuses a body over 1 MiB by its Content-Length', async () => {
    stubBody('{"name":"Small","nodes":{}}', { 'Content-Length': String(1024 * 1024 + 1) });
    expect(await fetchLinkedManifest(link)).toEqual({ ok: false, error: TOO_LARGE });
  });

  it('refuses a body over 1 MiB without a Content-Length', async () => {
    stubBody(' '.repeat(1024 * 1024) + '{"name":"Small","nodes":{}}');
    expect(await fetchLinkedManifest(link)).toEqual({ ok: false, error: TOO_LARGE });
  });

  it('stops reading a body with no end once it passes 1 MiB', async () => {
    let chunks = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunks += 1;
        controller.enqueue(new Uint8Array(64 * 1024).fill(32));
      },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(endless)));
    expect(await fetchLinkedManifest(link)).toEqual({ ok: false, error: TOO_LARGE });
    expect(chunks).toBeLessThan(20);
  });

  /** A manifest `levels` deep: the root object, then arrays or objects inside `x`. */
  const nested = (levels: number, open = '[', close = ']') =>
    `{"nodes":{},"x":${open.repeat(levels - 1)}${open === '[' ? '' : '0'}${close.repeat(levels - 1)}}`;

  it('accepts a manifest 100 levels deep', async () => {
    stubBody(nested(100));
    expect((await fetchLinkedManifest(link)).ok).toBe(true);
  });

  it.each([
    ['101 levels', nested(101)],
    // sameManifest cannot compare it, although JSON.stringify can measure it.
    ['2,000 levels of objects', nested(2_000, '{"a":', '}')],
    // JSON.stringify cannot measure it.
    ['10,000 levels of arrays', nested(10_000)],
  ])('refuses a manifest nested %s deep', async (_name, body) => {
    stubBody(body);
    expect(await fetchLinkedManifest(link)).toEqual({
      ok: false,
      error: 'The manifest from example.com is not valid: Manifest is nested too deeply.',
    });
  });

  it('reports a parse error', async () => {
    stubBody('[]');
    expect(await fetchLinkedManifest(link)).toEqual({
      ok: false,
      error: 'The manifest from example.com is not valid: Manifest must be a JSON object.',
    });
  });

  it('parses a good body from the normalized href, with no cookies and no referrer', async () => {
    const fetchMock = stubBody('{"name":"Stripe","nodes":{}}');
    expect(link.url).toBe('https://example.com/m.json');
    const result = await fetchLinkedManifest(link);
    expect(result.ok && result.manifest.name).toBe('Stripe');
    expect(fetchMock).toHaveBeenCalledWith(
      link.url,
      expect.objectContaining({ credentials: 'omit', referrerPolicy: 'no-referrer' })
    );
  });
});

describe('sameManifest', () => {
  it('ignores key order but not array order', () => {
    expect(sameManifest({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 })).toBe(true);
    expect(sameManifest({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
  });
});
