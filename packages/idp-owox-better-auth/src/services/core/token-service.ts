import { Payload } from '@owox/idp-protocol';
import { createLocalJWKSet, decodeProtectedHeader, JWK, jwtVerify } from 'jose';
import { JWKSNoMatchingKey, JWSSignatureVerificationFailed } from 'jose/errors';
import type { JWTVerifyOptions } from 'jose/jwt/verify';
import ms from 'ms';
import { IdentityOwoxClient } from '../../client/index.js';
import { isUpstreamUnavailable } from '../../core/exceptions.js';
import { createServiceLogger } from '../../core/logger.js';
import { toPayload } from '../../mappers/client-payload-mapper.js';

const JWKS_RETRY_AFTER_MS = 30_000;
const JWKS_STALE_MAX_AGE_MS = 86_400_000;

export interface TokenServiceConfig {
  algorithm: string;
  clockTolerance: ms.StringValue | number;
  issuer: string;
  jwtKeyCacheTtl: ms.StringValue;
}

interface JwksCacheEntry {
  keys: JWK[];
  keyResolver: ReturnType<typeof createLocalJWKSet>;
  exp: number;
  fetchedAt: number;
  inflight?: Promise<JwksCacheEntry>;
}

/**
 * Validates and parses the JWTs of Identity OWOX using an inline JWKS cache.
 */
export class TokenService {
  private cacheEntry: JwksCacheEntry | null = null;
  private readonly logger = createServiceLogger(TokenService.name);

  constructor(
    private readonly client: IdentityOwoxClient,
    private readonly config: TokenServiceConfig
  ) {}

  normalizeToken(authorization: string): string {
    return authorization.replace(/^Bearer\s+/i, '').trim();
  }

  /** Reads any token that Identity OWOX signed, refresh and MCP tokens included. */
  async parse(token: string): Promise<Payload | null> {
    try {
      const { payload } = await this.verifyJwt(this.normalizeToken(token));
      return toPayload(payload);
    } catch {
      return null;
    }
  }

  /** Reads a token that may call the web API. The MCP server checks its own tokens and their scopes. */
  async parseAccessToken(token: string): Promise<Payload | null> {
    try {
      const { payload } = await this.verifyJwt(this.normalizeToken(token));
      if (payload.tokenType !== 'access_token' || payload.authFlow === 'mcp') return null;
      return toPayload(payload);
    } catch {
      return null;
    }
  }

  // ── JWKS cache ──────────────────────────────────────────────

  private async fetchJwks(): Promise<{ keys: JWK[] }> {
    const resp = await this.client.getJwks();
    return { keys: resp.keys };
  }

  private async loadKeys(ttlMs: number): Promise<JwksCacheEntry> {
    if (this.cacheEntry?.inflight) return this.cacheEntry.inflight;

    const inflight = (async (): Promise<JwksCacheEntry> => {
      let jwks: { keys: JWK[] };
      try {
        jwks = await this.fetchJwks();
      } catch (err) {
        const previous = this.cacheEntry;
        const now = Date.now();
        // Stale keys only while the key service is down: a rejected or unparsable key set must fail closed.
        if (
          !isUpstreamUnavailable(err) ||
          !previous?.keyResolver ||
          now - previous.fetchedAt >= JWKS_STALE_MAX_AGE_MS
        ) {
          throw err;
        }
        this.logger.warn('JWKS refresh failed, keeping cached keys', {
          keyAgeSeconds: Math.round((now - previous.fetchedAt) / 1000),
          status: err.status,
        });
        const stale: JwksCacheEntry = {
          keys: previous.keys,
          keyResolver: previous.keyResolver,
          fetchedAt: previous.fetchedAt,
          exp: Math.min(
            Math.max(previous.exp, now + JWKS_RETRY_AFTER_MS),
            previous.fetchedAt + JWKS_STALE_MAX_AGE_MS
          ),
        };
        this.cacheEntry = stale;
        return stale;
      }
      const entry: JwksCacheEntry = {
        keys: jwks.keys,
        keyResolver: createLocalJWKSet(jwks),
        exp: Date.now() + ttlMs,
        fetchedAt: Date.now(),
      };
      this.cacheEntry = entry;
      return entry;
    })();

    this.cacheEntry = { ...(this.cacheEntry ?? ({} as JwksCacheEntry)), inflight };
    try {
      return await inflight;
    } finally {
      if (this.cacheEntry) {
        this.cacheEntry.inflight = undefined;
      }
    }
  }

  private async getKeyResolver(ttlMs: number): Promise<ReturnType<typeof createLocalJWKSet>> {
    if (this.cacheEntry && this.cacheEntry.exp > Date.now()) {
      return this.cacheEntry.keyResolver;
    }
    return (await this.loadKeys(ttlMs)).keyResolver;
  }

  private async refreshKeyResolver(ttlMs: number): Promise<ReturnType<typeof createLocalJWKSet>> {
    return (await this.loadKeys(ttlMs)).keyResolver;
  }

  // ── JWT verification ────────────────────────────────────────

  private async verifyJwt(token: string) {
    const { alg } = decodeProtectedHeader(token);
    if (alg && alg !== this.config.algorithm) {
      throw new Error(`Unsupported JWT alg: ${alg}`);
    }

    const clockToleranceSeconds =
      typeof this.config.clockTolerance === 'string'
        ? ms(this.config.clockTolerance) / 1000
        : this.config.clockTolerance;

    const ttlMs = ms(this.config.jwtKeyCacheTtl);
    const jwtVerifyOptions: JWTVerifyOptions = {
      algorithms: [this.config.algorithm],
      clockTolerance: clockToleranceSeconds,
      issuer: this.config.issuer,
    };

    try {
      const key = await this.getKeyResolver(ttlMs);
      return await jwtVerify(token, key, jwtVerifyOptions);
    } catch (err) {
      const shouldRefresh =
        err instanceof JWKSNoMatchingKey || err instanceof JWSSignatureVerificationFailed;
      if (!shouldRefresh) throw err;

      const refreshedKey = await this.refreshKeyResolver(ttlMs);
      return await jwtVerify(token, refreshedKey, jwtVerifyOptions);
    }
  }
}
