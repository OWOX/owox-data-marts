import { z } from 'zod';
import { Profile, SocialProvider, SocialUser } from './social-provider.js';

export type MicrosoftProviderOptions = {
  clientId?: string;
  clientSecret?: string;
  redirectURI?: string;
  tenantId?: string;
  authority?: string;
  prompt?: string;
};

const guid = z.guid();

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
      tenantId: this.opts.tenantId ?? 'common',
      authority: this.opts.authority ?? 'https://login.microsoftonline.com',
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
    const email = profile.email ?? profile.preferred_username;
    if (typeof email !== 'string' || !z.email().safeParse(email).success) {
      throw new Error('[microsoft] Email is required in profile');
    }
    const verified = [profile.verified_primary_email, profile.verified_secondary_email].some(
      list => Array.isArray(list) && list.includes(email)
    );
    return {
      accountId,
      email,
      name: typeof profile.name === 'string' ? profile.name : null,
      image: null,
      emailVerified:
        profile.email === email &&
        (profile.email_verified === true ||
          (profile.email_verified === undefined &&
            (verified || profile.xms_edov === true || profile.xms_edov === '1'))),
    };
  }
}
