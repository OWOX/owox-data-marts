import { isViewOnlyPayload, type Payload } from '@owox/idp-protocol';
import { castError } from '@owox/internal-helpers';
import type { Request, Response } from 'express';
import { createServiceLogger } from '../../core/logger.js';
import type { DatabaseStore } from '../../store/database-store.js';
import { isSecureRequest } from '../../utils/cookie-policy.js';

export interface SignalsConfig {
  cookiePrefix: string;
  cookieDomain: string;
}

export interface UserSignalView {
  name: string;
  value: Record<string, string>;
  context?: Record<string, string>;
  occurredAt?: string;
  firstSeenAt: string;
  lastSeenAt: string;
  seenCount: number;
}

export interface ParsedSignal {
  /** JSON object with sorted keys. */
  value: string;
  /** JSON object with sorted keys. */
  context?: string;
  /** Milliseconds since the epoch. */
  occurredAt?: number;
}

const MAX_RAW_LENGTH = 1024;
const MAX_SIGNALS_PER_REQUEST = 10;
const MAX_VALUE_FIELDS = 8;
const MAX_CONTEXT_FIELDS = 4;
const MAX_FIELD_LENGTH = 64;
const MAX_PATH_LENGTH = 200;
const MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_CLOCK_AHEAD_MS = 5 * 60 * 1000;
const ADOPTED_COOKIE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
// Cookies written from one link, names and encoded values together: they are sent back on
// every request to the whole domain, where a header that is too large is refused.
const MAX_ADOPTED_COOKIE_BYTES = 4096;

const NAME = /^[a-z][a-z0-9_]{0,31}$/;
const FIELD = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PATH = /^\/[A-Za-z0-9/_.-]*$/;
const TOP_LEVEL_KEYS = new Set(['value', 'context', 'at']);

const isField = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_FIELD_LENGTH && FIELD.test(value);

const isPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= MAX_PATH_LENGTH &&
  PATH.test(value) &&
  !value.includes('//');

/** The flat string map as JSON with sorted keys, or `undefined` when it breaks a rule. */
function canonicalFields(
  input: unknown,
  minFields: number,
  maxFields: number,
  accepts: (value: unknown) => boolean
): string | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const entries = Object.entries(input);
  if (entries.length < minFields || entries.length > maxFields) return undefined;
  if (!entries.every(([key, value]) => NAME.test(key) && !(key in {}) && accepts(value))) {
    return undefined;
  }
  return JSON.stringify(Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1))));
}

/**
 * Reads one signal as sent in a cookie or a query parameter: a JSON object
 * `{ value, context?, at? }`. A signal that breaks any rule is refused whole,
 * except for an unusable `at`, which is only left out.
 */
export function parseSignal(raw: string, now: number = Date.now()): ParsedSignal | undefined {
  if (raw.length > MAX_RAW_LENGTH) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  if (!Object.keys(parsed).every(key => TOP_LEVEL_KEYS.has(key))) return undefined;
  const signal = parsed as { value?: unknown; context?: unknown; at?: unknown };

  const value = canonicalFields(signal.value, 1, MAX_VALUE_FIELDS, isField);
  if (!value) return undefined;

  let context: string | undefined;
  if (signal.context !== undefined) {
    context = canonicalFields(
      signal.context,
      0,
      MAX_CONTEXT_FIELDS,
      field => isField(field) || isPath(field)
    );
    if (!context) return undefined;
    if (context === '{}') context = undefined;
  }

  const at = signal.at;
  const occurredAt =
    typeof at === 'number' &&
    Number.isSafeInteger(at) &&
    at >= now - MAX_AGE_MS &&
    at <= now + MAX_CLOCK_AHEAD_MS
      ? at
      : undefined;

  return { value, ...(context ? { context } : {}), ...(occurredAt ? { occurredAt } : {}) };
}

/**
 * Records the signals a user arrives with. A signal travels in a cookie named
 * `<prefix><name>`; the same name as a query parameter of a sign-in or sign-up
 * page is turned into that cookie first.
 *
 * Off unless configured. Nothing is recorded for a view-only session or a
 * request without a user. A cookie is cleared once its signal is recorded or
 * refused, and kept when recording fails, so the next request tries again.
 * Failures are only logged, never thrown, and cookie values are never logged.
 */
export class UserSignalsService {
  private readonly logger = createServiceLogger(UserSignalsService.name);

  constructor(
    private readonly config: SignalsConfig | undefined,
    private readonly store: DatabaseStore
  ) {}

  /**
   * Moves signal query parameters into cookies and redirects to the same page
   * without them. Returns true when it has answered the request.
   */
  adopt(req: Request, res: Response): boolean {
    const config = this.config;
    if (!config || req.method !== 'GET') return false;
    try {
      const url = new URL(req.originalUrl, 'http://localhost');
      const keys = [...new Set(url.searchParams.keys())].filter(key =>
        key.startsWith(config.cookiePrefix)
      );
      if (keys.length === 0) return false;

      // Cookies already held count too, so repeated links cannot pile them up.
      // A held cookie named in the link is either replaced or cleared below.
      const all = this.signalCookies(req, config.cookiePrefix);
      const heldNames = new Set(all.map(cookie => cookie.name));
      const held = all.filter(cookie => !keys.includes(cookie.name));
      let budget =
        MAX_ADOPTED_COOKIE_BYTES -
        held.reduce((sum, c) => sum + c.name.length + encodeURIComponent(c.value).length, 0);
      let room = MAX_SIGNALS_PER_REQUEST - held.length;
      for (const key of keys) {
        const raw = url.searchParams.get(key) ?? '';
        url.searchParams.delete(key);
        const size = key.length + encodeURIComponent(raw).length;
        if (
          room > 0 &&
          size <= budget &&
          NAME.test(key.slice(config.cookiePrefix.length)) &&
          parseSignal(raw)
        ) {
          // Readable by scripts and on the shared domain, so the site that set it can replace it.
          res.cookie(key, raw, {
            domain: config.cookieDomain,
            path: '/',
            sameSite: 'lax',
            secure: isSecureRequest(req),
            maxAge: ADOPTED_COOKIE_MAX_AGE_MS,
          });
          budget -= size;
          room -= 1;
        } else if (heldNames.has(key)) {
          res.clearCookie(key, { domain: config.cookieDomain, path: '/' });
        }
      }
      res.redirect(`${url.pathname.replace(/^\/+/, '/')}${url.search}`);
      return true;
    } catch (error) {
      this.logger.warn('User signal parameters not adopted', {
        error: castError(error).message,
      });
      return res.headersSent;
    }
  }

  /** Never throws. */
  async collect(req: Request, res: Response, payload: Payload | null | undefined): Promise<void> {
    const config = this.config;
    if (!config || !payload?.userId || isViewOnlyPayload(payload)) return;
    try {
      const cookies = this.signalCookies(req, config.cookiePrefix).slice(
        0,
        MAX_SIGNALS_PER_REQUEST
      );
      for (const cookie of cookies) {
        try {
          const name = cookie.name.slice(config.cookiePrefix.length);
          const signal = parseSignal(cookie.value);
          if (signal) {
            await this.store.recordUserSignal({ userId: payload.userId, name, ...signal });
          }
          res.clearCookie(cookie.name, { domain: config.cookieDomain, path: '/' });
        } catch (error) {
          this.logger.warn('User signal not recorded', { error: castError(error).message });
        }
      }
    } catch (error) {
      this.logger.warn('User signals not collected', { error: castError(error).message });
    }
  }

  /** `undefined` when the feature is off or the read failed. */
  async list(userId: string): Promise<UserSignalView[] | undefined> {
    if (!this.config) return undefined;
    try {
      const views: UserSignalView[] = [];
      for (const signal of await this.store.getUserSignals(userId)) {
        const value = parseFields(signal.value);
        if (!value) continue;
        const context = signal.context ? parseFields(signal.context) : undefined;
        views.push({
          name: signal.name,
          value,
          ...(context ? { context } : {}),
          ...(signal.occurredAt ? { occurredAt: signal.occurredAt } : {}),
          firstSeenAt: signal.firstSeenAt,
          lastSeenAt: signal.lastSeenAt,
          seenCount: signal.seenCount,
        });
      }
      return views;
    } catch (error) {
      this.logger.warn('User signals not read', { error: castError(error).message });
      return undefined;
    }
  }

  /**
   * Cookies of the request named `<prefix><signal name>`, one per name, values decoded.
   * A name that cannot be a signal is not ours to read or clear.
   */
  private signalCookies(req: Request, prefix: string): { name: string; value: string }[] {
    const header = req.headers?.cookie;
    if (typeof header !== 'string') return [];
    const found = new Map<string, string>();
    for (const pair of header.split(';')) {
      const at = pair.indexOf('=');
      if (at < 0) continue;
      const name = pair.slice(0, at).trim();
      if (!name.startsWith(prefix) || found.has(name)) continue;
      if (!NAME.test(name.slice(prefix.length))) continue;
      let value = '';
      try {
        value = decodeURIComponent(pair.slice(at + 1).trim());
      } catch {
        // an undecodable value is refused like any other invalid one
      }
      found.set(name, value);
    }
    return [...found].map(([name, value]) => ({ name, value }));
  }
}

function parseFields(raw: string): Record<string, string> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
  } catch {
    // not a JSON object
  }
  return undefined;
}
