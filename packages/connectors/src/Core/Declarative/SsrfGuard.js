/**
 * Copyright (c) OWOX, Inc.
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

// NOTE: node:dns/promises and undici are loaded through a LAZY DYNAMIC import, deliberately,
// and must not be converted back to a top-level `import ... from`.
//
// The connector bundle is assembled by ConnectorBuilder.processEntityFile
// (vite.config.js), which concatenates every Core file into a single scope and
// STRIPS every line starting with `import`. SsrfGuard is the only Core file that
// imports a node builtin, so a static import here silently vanished from dist/
// and left `dnsLookup(...)` referencing nothing. The resulting ReferenceError
// was swallowed by _assertResolvesToPublic's former bare catch, which failed
// OPEN -- so in the SHIPPED BUNDLE the resolve-and-validate check never ran at
// all, while every unit test (importing this ESM source directly) stayed green.
//
// A dynamic import is not at the start of a line, so the stripper leaves it
// alone, and source and bundle now execute the exact same path.
//
// `redactUrl` is a different case and a STATIC import is correct for it: it is a
// Core file, so the bundler concatenates its (hoisted) declaration into the same
// scope and stripping this line leaves the call resolving fine — the same way
// every other Declarative file reaches Core symbols.
import { redactUrl } from '../AbstractSource.js';

let dnsLookupPromise;

async function defaultLookup(host, options) {
  dnsLookupPromise ??= import('node:dns/promises').then(m => m.lookup);
  const lookup = await dnsLookupPromise;
  return lookup(host, { ...options, all: true });
}

let localEgressWarned = false;
let localEgressRefusedWarned = false;

/**
 * Network egress boundary for declarative connectors. Every outbound URL the
 * Requester builds is validated here: scheme must be https, or http for a host that
 * the manifest itself writes with http://, host must be on the manifest-declared
 * allowlist, and neither the literal host NOR any address it resolves to may be a
 * private, loopback, or link-local target (cloud metadata at 169.254.169.254).
 *
 * The keys of a connector go with each request, so an API must not choose plain HTTP for
 * them: assertNotDowngraded refuses an http address that came from an https one, also when
 * the manifest writes that host with http://.
 *
 * DNS resolve-and-validate (assertAllowed/assertPublicHttps are async) closes the
 * static "public-hostname → internal-IP" DNS-rebinding vector: after the literal
 * checks pass, the host is resolved (all A/AAAA) and the request is rejected if
 * ANY resolved address is blocked.
 *
 * That check runs before the request, and fetch resolves the host again, so a DNS server can
 * give a public address first and an internal address second. DeclarativeSource thus sends each
 * request, redirect hops included, through `dispatcher()`: an undici Agent that makes the same
 * check inside the lookup of the connection, where the checked address is the one connected to.
 * The check before the request stays for its clear message and for a literal IP, which has no
 * lookup.
 */
const BLOCKED_IPV4 = [
  /^127\./, // loopback
  /^10\./, // RFC1918
  /^192\.168\./, // RFC1918
  /^172\.(1[6-9]|2[0-9]|3[0-1])\./, // RFC1918 172.16/12
  /^169\.254\./, // link-local (cloud metadata)
  /^0\./, // "this" network
  // CGNAT 100.64.0.0/10 (second octet 64-127). Not merely "reserved": it is
  // where Alibaba Cloud and OCI serve instance metadata (100.100.100.200),
  // and where GKE places several internal ranges.
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^198\.1[89]\./, // 198.18.0.0/15 benchmarking (RFC 2544)
  /^192\.0\.0\./, // 192.0.0.0/24 IETF protocol assignments
  /^(192\.0\.2|198\.51\.100|203\.0\.113)\./, // documentation (RFC 5737)
  /^(22[4-9]|23\d)\./, // 224.0.0.0/4 multicast
  /^2(4\d|5[0-5])\./, // 240.0.0.0/4 reserved, with the limited broadcast address
  /^34\.118\.(22[4-9]|23\d)\./, // 34.118.224.0/20, the default GKE Service range
  /^168\.63\.129\.16$/, // the Azure platform address
];

// IPv6 patterns. `URL.hostname` wraps literals in brackets (e.g. "[::1]"), but
// `dns.lookup` returns BARE addresses (e.g. "::1"), so these match an optional
// leading bracket to cover both call sites.
const BLOCKED_IPV6 = [
  // Outside global unicast 2000::/3: loopback, unspecified, link-local, unique-local, site-local,
  // multicast, and the IPv4-mapped and NAT64 forms, which embed an arbitrary IPv4 address.
  /^(?!\[?[23][0-9a-f]{3}:)/i,
  /^\[?2002:/i, // 6to4, which embeds an IPv4 address
  /^\[?2001:0{0,4}:/i, // Teredo 2001::/32
  /^\[?2001:0?db8:/i, // documentation 2001:db8::/32
  /^\[?3fff:0?[0-9a-f]{0,3}:/i, // documentation 3fff::/20
];

// Resolver failures that PROVE there is no address to connect to: nothing to block, and fetch
// reports the DNS error more clearly. Every OTHER failure means "we do not know" and fails
// closed. See _assertResolvesToPublic.
const CONCLUSIVE_DNS_FAILURES = new Set(['ENOTFOUND', 'ENODATA']);

// How many times a resolver that did not answer is asked before the check fails closed. The
// guard runs before a request and outside its retries, so without this one resolver hiccup
// failed the account although the fetch would have asked again.
const INCONCLUSIVE_LOOKUP_ATTEMPTS = 3;

// A refusal decided by the URL and its DNS answer alone: asking again gives the same answer, so a
// caller may remember it (`isRefusal`). A lookup that did not answer stays a plain error.
function refusal(message) {
  return Object.assign(new Error(message), { isRefusal: true });
}

export class SsrfGuard {
  /**
   * True if `ip` is a private/loopback/link-local address. Accepts both the
   * bracketed form `URL.hostname` produces for IPv6 literals and the bare form
   * `dns.lookup` returns.
   * @param {string} ip
   * @returns {boolean}
   */
  static isBlockedIp(ip) {
    if (typeof ip !== 'string' || ip.length === 0) return false;
    // IPv6 if it contains a colon (bracketed or bare).
    if (ip.includes(':')) {
      return BLOCKED_IPV6.some(re => re.test(ip));
    }
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
      return BLOCKED_IPV4.some(re => re.test(ip));
    }
    return false;
  }

  /**
   * @param {string[]} allowedHosts - hostnames declared in the manifest
   * @param {{ plainHttpHosts?: string[], lookup?: (host: string, options?: object) => Promise<Array<{address:string,family:number}>>, sleep?: (ms: number) => Promise<void>, context?: object }} [options]
   *   `plainHttpHosts`: the hosts that the manifest writes with http://. Test doubles for
   *   `lookup` (default `dns.lookup`, all) and `sleep`; the run's `context`.
   */
  constructor(allowedHosts = [], { plainHttpHosts = [], lookup, sleep, context } = {}) {
    this.allowedHosts = new Set(allowedHosts.map(h => SsrfGuard._normalizeHost(h)));
    this.plainHttpHosts = new Set(plainHttpHosts.map(h => SsrfGuard._normalizeHost(h)));
    this.lookup = lookup || defaultLookup;
    this.sleep = sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.context = context;
  }

  static _normalizeHost(host) {
    return host.toLowerCase().replace(/\.$/, '');
  }

  /**
   * Test/dev egress relaxation. When OW_ALLOW_LOCAL_EGRESS==='1', SsrfGuard
   * drops the scheme + private/loopback IP checks (BUT keeps the manifest
   * host allowlist). The redirect rule and the HTTPS-to-HTTP rule stay on: they
   * keep the keys from an address that the manifest did not choose. Off by
   * default; notes it once so it can never be silently on.
   *
   * Defense-in-depth: in production (NODE_ENV==='production') the flag is
   * always refused, even if set — a leaked/misconfigured env var can never
   * disable SSRF protection in prod. The refusal is logged once with a
   * distinct message, separate from the "honored" notice.
   *
   * Both notices deliberately use `console.log` (stdout), NOT `console.warn`/
   * `console.error` (stderr): the backend records every raw stderr line of the
   * connector-runner child process as an ERROR of the run
   * (ConnectorOutputCaptureService.captureError). These two lines are
   * informational-only (expected, one-time-per-process test/dev egress
   * notices, not a fault), so they must not surface as a run error merely
   * because OW_ALLOW_LOCAL_EGRESS was legitimately honored.
   * @returns {boolean}
   */
  static _allowLocalEgress() {
    const flagSet = process.env.OW_ALLOW_LOCAL_EGRESS === '1';
    if (!flagSet) return false;

    if (process.env.NODE_ENV === 'production') {
      if (!localEgressRefusedWarned) {
        localEgressRefusedWarned = true;
        // eslint-disable-next-line no-console
        console.log(
          '[SsrfGuard] OW_ALLOW_LOCAL_EGRESS ignored in production — SSRF protection remains enabled.'
        );
      }
      return false;
    }

    if (!localEgressWarned) {
      localEgressWarned = true;
      // eslint-disable-next-line no-console
      console.log(
        '[SsrfGuard] OW_ALLOW_LOCAL_EGRESS=1 — local/private egress is ALLOWED (test/dev only).'
      );
    }
    return true;
  }

  _parseUrl(rawUrl) {
    try {
      return new URL(rawUrl);
    } catch {
      // Redacted: a rejection here is thrown, and a thrown error is persisted to
      // viewer-readable run history exactly like a log line. The string may be a
      // credential-bearing URL — `authentication.inject.into: "query"` puts the
      // credential in the query string, and a download link from an API is typically
      // SIGNED — so only the unparsable origin+path part is echoed back (nothing in a
      // Credential run, see redactUrl), which is what identifies the offending value
      // anyway.
      throw new Error(`SsrfGuard: invalid URL "${redactUrl(rawUrl, this.context)}"`);
    }
  }

  /** HTTPS, or HTTP for a host that the manifest writes with http://. No other scheme. */
  _assertScheme(url, host) {
    if (url.protocol === 'https:') return;
    if (url.protocol === 'http:' && this.plainHttpHosts.has(host)) return;
    // A built-in connector has no manifest that could name an http:// address.
    const exception = this.plainHttpHosts.size
      ? `, unless the connector's manifest writes it with http://`
      : '';
    throw refusal(
      `Cannot send a request to ${url.protocol}//${url.host}: the address must use https://${exception}.`
    );
  }

  /**
   * Refuses an http address that did not come from an http one, whatever its host is.
   * @param {string} nextUrl - the address that the API gave
   * @param {string} fromUrl - the request or the Base URL that it came from
   */
  assertNotDowngraded(nextUrl, fromUrl) {
    const next = this._parseUrl(nextUrl);
    if (next.protocol !== 'http:') return;
    const from = this._parseUrl(fromUrl);
    if (from.protocol === 'http:') return;
    throw refusal(
      `The API at ${from.protocol}//${from.host} gave the address http://${next.host}. ` +
        `A connector that uses HTTPS does not send requests over HTTP.`
    );
  }

  /**
   * Per-hop check of a node request or a token request.
   * @param {string} nextUrl
   * @param {string} fromUrl - the address that redirected
   */
  async assertRedirect(nextUrl, fromUrl) {
    this.assertNotDowngraded(nextUrl, fromUrl);
    const next = this._parseUrl(nextUrl);
    const from = this._parseUrl(fromUrl);
    // A hop to another origin loses the Authorization header, so the author would see a 401
    // with no cause, and a key in any other header goes in plain text on each run.
    if (
      from.protocol === 'http:' &&
      next.protocol === 'https:' &&
      SsrfGuard._normalizeHost(from.hostname) === SsrfGuard._normalizeHost(next.hostname)
    ) {
      throw refusal(
        `The API redirects http://${from.host} to https://${next.host}. ` +
          `Change the address in the connector to https://${next.host}.`
      );
    }
    await this.assertAllowed(nextUrl);
  }

  /**
   * @param {string} rawUrl
   * @throws if the URL is not allowed
   */
  async assertAllowed(rawUrl) {
    const url = this._parseUrl(rawUrl);
    const host = SsrfGuard._normalizeHost(url.hostname);
    const allowLocal = SsrfGuard._allowLocalEgress();

    if (!allowLocal) this._assertScheme(url, host);

    if (!allowLocal && this._isBlockedLiteralHost(host)) {
      throw new Error(`SsrfGuard: blocked IP/host "${host}"`);
    }

    if (!this.allowedHosts.has(host)) {
      throw new Error(`SsrfGuard: host "${host}" is not allowed`);
    }

    if (!allowLocal) {
      await this._assertResolvesToPublic(host);
    }
  }

  /**
   * For dynamic download URLs returned by a trusted API: enforce the scheme (https, or
   * http for a host that the manifest writes with http://) + the
   * private/loopback/link-local IP blocklist (literal AND resolved), but NOT the
   * manifest allowlist (the host is not known at manifest-authoring time).
   * @param {string} rawUrl
   */
  async assertPublicHttps(rawUrl) {
    const url = this._parseUrl(rawUrl);
    if (SsrfGuard._allowLocalEgress()) return;
    const host = SsrfGuard._normalizeHost(url.hostname);
    this._assertScheme(url, host);
    if (this._isBlockedLiteralHost(host)) {
      throw refusal(`SsrfGuard: blocked IP/host "${host}"`);
    }
    await this._assertResolvesToPublic(host);
  }

  /**
   * The undici Agent for `fetch` that refuses a blocked address when the connection opens. One
   * per guard, so the connections of a run are reused.
   * @returns {Promise<import('undici').Agent | undefined>} undefined when local egress is allowed
   */
  async dispatcher() {
    if (SsrfGuard._allowLocalEgress()) return undefined;
    // Not undici 6: the fetch of Node 26 rejects its Agent.
    this._dispatcher ??= import('undici').then(
      ({ Agent }) => new Agent({ connect: { lookup: this._connectLookup.bind(this) } })
    );
    return this._dispatcher;
  }

  /**
   * `net.connect`'s lookup: every failure goes to the callback, so no socket opens. The options
   * hold ADDRCONFIG, without which an IPv4-only host gets IPv6 answers and a short IPv4 attempt.
   */
  _connectLookup(host, options, callback) {
    this.lookup(host, options)
      .then(addrs => {
        if (!addrs.length) throw new Error(`SsrfGuard: host "${host}" has no address`);
        this._refuseBlockedAddress(host, addrs);
        return addrs;
      })
      .then(
        addrs =>
          options.all ? callback(null, addrs) : callback(null, addrs[0].address, addrs[0].family),
        callback
      );
  }

  /**
   * Literal-host block: "localhost", or a literal IP that is private/blocked.
   * (Hostnames are resolved separately in _assertResolvesToPublic.)
   * @param {string} host
   * @returns {boolean}
   */
  _isBlockedLiteralHost(host) {
    if (host === 'localhost') return true;
    return SsrfGuard.isBlockedIp(host);
  }

  /**
   * Resolve the host (all A/AAAA) and reject if ANY resolved address is blocked.
   *
   * Only a conclusive "this name has no address" (ENOTFOUND/ENODATA) is tolerated and left for
   * the subsequent fetch to report. An INCONCLUSIVE failure (EAI_AGAIN, ESERVFAIL, a resolver
   * timeout) means the check did not run, so it fails closed: `dispatcher()` checks again when
   * the connection opens, but ShortLinksUtils sends its requests without it.
   * @param {string} host
   */
  async _assertResolvesToPublic(host) {
    // A literal IP was already vetted by _isBlockedLiteralHost; resolving it is a
    // no-op that just echoes it back, so skip the lookup for literals.
    const isLiteralIp =
      host.startsWith('[') || host.includes(':') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
    if (isLiteralIp) return;

    let addrs;
    for (let attempt = 1; ; attempt++) {
      try {
        addrs = await this.lookup(host);
        break;
      } catch (err) {
        if (CONCLUSIVE_DNS_FAILURES.has(err?.code)) {
          // No such name: nothing to block; let fetch surface the DNS error.
          return;
        }
        if (attempt >= INCONCLUSIVE_LOOKUP_ATTEMPTS) {
          throw new Error(
            `SsrfGuard: host "${host}" could not be resolved for validation (${err?.code || err?.message || 'unknown error'})`
          );
        }
        await this.sleep(attempt * 500);
      }
    }
    this._refuseBlockedAddress(host, addrs);
  }

  /** Refuses the whole host when ANY address is blocked: a connection can get any of them. */
  _refuseBlockedAddress(host, addrs) {
    const list = Array.isArray(addrs) ? addrs : [addrs];
    for (const a of list) {
      const address = a && typeof a === 'object' ? a.address : a;
      if (SsrfGuard.isBlockedIp(address)) {
        throw refusal(`SsrfGuard: host "${host}" resolves to blocked address "${address}"`);
      }
    }
  }
}
