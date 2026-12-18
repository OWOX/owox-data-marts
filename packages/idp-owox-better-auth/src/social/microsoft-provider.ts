import { z } from 'zod';
import type { MicrosoftProviderConfig } from '../types/index.js';
import { Profile, SocialProvider, SocialUser } from './social-provider.js';

export type MicrosoftProviderOptions = {
  clientId?: string;
  clientSecret?: string;
  redirectURI?: string;
  tenantId?: string;
  authority?: string;
  prompt?: string;
  resolveTenantId?: () => Promise<string>;
};

export type MicrosoftTenantResolverConfig = MicrosoftProviderConfig & {
  resolveTenantId?: () => Promise<string>;
};

const guid = z.guid();
const DEFAULT_MICROSOFT_AUTHORITY = 'https://login.microsoftonline.com';
const BUILT_IN_MICROSOFT_TENANTS = ['common', 'organizations', 'consumers'];

function normalizedMicrosoftAuthority(authority: string | undefined): string {
  return (authority?.trim() || DEFAULT_MICROSOFT_AUTHORITY).replace(/\/+$/, '');
}

function normalizedMicrosoftTenant(tenantId: string | undefined): string {
  return (tenantId?.trim() || 'common').toLowerCase();
}

// Entra accepts a domain as the configured tenant, but returns a GUID in tid
// and iss. Resolve the domain before checking callback claims.
export async function resolveMicrosoftTenant(
  options: MicrosoftProviderConfig
): Promise<MicrosoftProviderConfig> {
  const tenant = normalizedMicrosoftTenant(options.tenantId);
  const authority = normalizedMicrosoftAuthority(options.authority);
  if (BUILT_IN_MICROSOFT_TENANTS.includes(tenant) || guid.safeParse(tenant).success) {
    return { ...options, tenantId: tenant, authority };
  }
  if (!z.hostname().safeParse(tenant).success || !tenant.includes('.')) {
    throw new Error('[microsoft] Invalid tenant domain or tenant ID');
  }
  if (new URL(authority).protocol !== 'https:')
    throw new Error('[microsoft] HTTPS authority required');
  const response = await fetch(`${authority}/${tenant}/v2.0/.well-known/openid-configuration`, {
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('[microsoft] Tenant discovery failed');
  const { issuer } = z.object({ issuer: z.string() }).parse(await response.json());
  const tenantId = issuer.split('/').at(-2);
  if (!guid.safeParse(tenantId).success || issuer !== `${authority}/${tenantId}/v2.0`) {
    throw new Error('[microsoft] Unexpected tenant issuer');
  }
  return { ...options, tenantId, authority };
}

/**
 * Keeps tenant-domain discovery on the Microsoft callback path. Fixed tenant
 * identifiers need no network request. A domain is resolved once, concurrent
 * callbacks share that request, and a failed request is cleared so a later
 * Microsoft callback can recover without restarting the other auth methods.
 */
export function createMicrosoftTenantResolver(
  options: MicrosoftProviderConfig
): MicrosoftTenantResolverConfig {
  const tenantId = normalizedMicrosoftTenant(options.tenantId);
  const authority = normalizedMicrosoftAuthority(options.authority);
  const normalized = { ...options, tenantId, authority };

  if (BUILT_IN_MICROSOFT_TENANTS.includes(tenantId) || guid.safeParse(tenantId).success) {
    return normalized;
  }

  let resolvedTenantId: string | undefined;
  let pending: Promise<string> | undefined;
  return {
    ...normalized,
    resolveTenantId: () => {
      if (resolvedTenantId) return Promise.resolve(resolvedTenantId);
      if (!pending) {
        pending = resolveMicrosoftTenant(normalized)
          .then(resolved => {
            resolvedTenantId = resolved.tenantId;
            if (!resolvedTenantId) throw new Error('[microsoft] Tenant discovery returned no ID');
            return resolvedTenantId;
          })
          .finally(() => {
            pending = undefined;
          });
      }
      return pending;
    },
  };
}

export function microsoftSubject(profile: { oid?: unknown; tid?: unknown }): string {
  if (!guid.safeParse(profile.oid).success || !guid.safeParse(profile.tid).success) {
    throw new Error('Invalid Microsoft identity');
  }
  return `${profile.oid}:${profile.tid}`;
}

export function isMicrosoftSubject(key: string): boolean {
  const parts = key.split(':');
  return parts.length === 2 && parts.every(part => guid.safeParse(part).success);
}

export function consistentMicrosoftBindings(
  entries: { accountId: string; userId: string }[],
  subject: string
): boolean {
  const oid = subject.slice(0, 36);
  return (
    entries.length <= 2 &&
    entries.every(e => e.accountId === subject || e.accountId === oid) &&
    new Set(entries.map(e => e.userId)).size <= 1 &&
    new Set(entries.map(e => e.accountId)).size === entries.length
  );
}

/** Maps Microsoft Entra ID profile data into the app user format. */
export class MicrosoftProvider implements SocialProvider {
  public providerId = 'microsoft';

  constructor(private readonly opts: MicrosoftProviderOptions) {
    this.validate();
  }

  private validate() {
    const missing = ['clientId', 'clientSecret'].filter(
      key => !(this.opts as Record<string, string | undefined>)[key]
    );
    if (missing.length) {
      throw new Error(`[microsoft] Missing required secrets: ${missing.join(', ')}`);
    }
  }

  buildConfig() {
    return {
      clientId: this.opts.clientId,
      clientSecret: this.opts.clientSecret,
      redirectURI: this.opts.redirectURI,
      tenantId: normalizedMicrosoftTenant(this.opts.tenantId),
      authority: normalizedMicrosoftAuthority(this.opts.authority),
      prompt: this.opts.prompt ?? 'select_account',
      mapProfileToUser: (profile: Record<string, unknown>) => {
        const mapped = this.mapProfile(profile);
        const { accountId, ...user } = mapped;
        return { ...user, id: accountId };
      },
    };
  }

  mapProfile(profile: Profile): SocialUser {
    const accountId = microsoftSubject(profile);
    // A guest UPN or a phone number is not a mailbox. The account key
    // remains usable for a returning user who already has a verified email.
    const email = z.email().safeParse(profile.email ?? profile.preferred_username).data ?? null;
    const verified = [profile.verified_primary_email, profile.verified_secondary_email].some(
      list => Array.isArray(list) && list.includes(email)
    );
    return {
      accountId,
      email,
      name: typeof profile.name === 'string' ? profile.name : null,
      image: null,
      emailVerified:
        !!email &&
        profile.email === email &&
        (profile.email_verified === true ||
          (profile.email_verified === undefined &&
            (verified || profile.xms_edov === true || profile.xms_edov === '1'))),
    };
  }
}
