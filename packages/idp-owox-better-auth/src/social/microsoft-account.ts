import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { getCurrentAdapter, type AuthContext, type BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthMiddleware, getOAuthState, getSessionFromCtx } from 'better-auth/api';
import { decodeJwt } from 'jose';
import { AUTH_BASE_PATH } from '../core/constants.js';
import {
  consistentMicrosoftBindings,
  microsoftSubject,
  MicrosoftProvider,
  type MicrosoftProviderOptions,
} from './microsoft-provider.js';

interface Binding {
  stored: string;
  subject: string;
  owner?: string;
}

// Keep the provider decision local to this callback, including async PKCE completion.
// A second callback for the same owner must not change the first one's account.
type Attempt = {
  binding?: Binding;
  creatingUser?: boolean;
  link?: { userId: string; email: string };
  redirectLink?: boolean;
  confirmEmail?: boolean;
  reservation?: { identifier: string; value: string };
  release?: () => Promise<unknown>;
};
const callback = new AsyncLocalStorage<Attempt>();
export async function withSocialCallback<T>(run: () => Promise<T>): Promise<T> {
  const attempt: Attempt = {};
  try {
    return await callback.run(attempt, run);
  } finally {
    // The marker also expires after an interrupted request.
    await attempt.release?.().catch(() => undefined);
  }
}
export const currentMicrosoftBinding = (): Binding | undefined => callback.getStore()?.binding;

function conflict(): never {
  throw new Error('Microsoft account requires owner confirmation');
}

function rejectBinding(): never {
  throw new APIError('CONFLICT', {
    code: 'microsoft_binding_conflict',
    message: 'Microsoft sign-in could not be completed. Please try again.',
  });
}

async function validOrigin(
  profile: Record<string, unknown>,
  config: MicrosoftProviderOptions
): Promise<boolean> {
  const authority = (config.authority ?? 'https://login.microsoftonline.com').replace(/\/+$/, '');
  const tenant = config.resolveTenantId
    ? await config.resolveTenantId()
    : (config.tenantId ?? 'common');
  const personal = profile.tid === '9188040d-6c67-4c5b-b112-36a304b66dad';
  if (
    typeof profile.tid !== 'string' ||
    profile.aud !== config.clientId ||
    profile.iss !== `${authority}/${profile.tid}/v2.0`
  )
    return false;
  if (tenant === 'consumers') return personal;
  if (tenant === 'organizations') return !personal;
  return tenant === 'common' || tenant.toLowerCase() === profile.tid.toLowerCase();
}

// The fresh OAuth response identifies the account. The historical ID token is
// only a consistency check on an existing, exact oid, never a login credential.
async function legacyMatches(
  token: string | null | undefined,
  subject: string,
  config: MicrosoftProviderOptions
): Promise<boolean> {
  if (!token) return false;
  try {
    const claims = decodeJwt(token);
    const { oid, tid } = claims;
    return (
      typeof oid === 'string' &&
      typeof tid === 'string' &&
      subject === `${oid}:${tid}` &&
      (await validOrigin(claims, config))
    );
  } catch {
    return false;
  }
}

async function reserveObjectId(ctx: AuthContext, scope: Attempt, oid: string): Promise<void> {
  // Serialize callbacks across App instances via Better Auth's atomic
  // reservation. Do not retain a plaintext provider id in the marker.
  const identifier = 'ms-signin:' + createHash('sha256').update(oid.toLowerCase()).digest('hex');
  const value = randomUUID();
  const marker = { field: 'identifier', value: identifier };
  const reserve = () =>
    ctx.internalAdapter.reserveVerificationValue({
      identifier,
      value,
      expiresAt: new Date(Date.now() + 60_000),
    });
  if (!(await reserve())) {
    await ctx.adapter.deleteMany({
      model: 'verification',
      where: [marker, { field: 'expiresAt', operator: 'lt', value: new Date() }],
    });
    if (!(await reserve())) return conflict();
  }
  scope.reservation = { identifier, value };
  scope.release = () =>
    ctx.adapter.deleteMany({
      model: 'verification',
      where: [marker, { field: 'value', value }],
    });
}

async function hasMicrosoftAccount(
  adapter: Pick<AuthContext['adapter'], 'findMany'>,
  userId: string
): Promise<boolean> {
  const existing = await adapter.findMany({
    model: 'account',
    select: ['id'],
    where: [
      { field: 'providerId', value: 'microsoft' },
      { field: 'userId', value: userId },
    ],
    limit: 1,
  });
  return existing.length > 0;
}

function microsoftLinkAccountRowId(userId: string): string {
  // Better Auth preserves a forced id and its MySQL migrations use VARCHAR(36).
  // One stable row id per owner makes concurrent new links first-writer-wins.
  return 'msl_' + createHash('sha256').update(userId).digest('hex').slice(0, 32);
}

function isDuplicateKey(error: unknown): boolean {
  const { code, errno } = (error ?? {}) as { code?: unknown; errno?: unknown };
  return (
    code === 'SQLITE_CONSTRAINT_PRIMARYKEY' ||
    code === 'SQLITE_CONSTRAINT_UNIQUE' ||
    code === 'ER_DUP_ENTRY' ||
    errno === 1062
  );
}

export function microsoftAccountPlugin(config: MicrosoftProviderOptions): BetterAuthPlugin {
  const mapper = new MicrosoftProvider(config);
  return {
    id: 'owox-microsoft-account',
    hooks: {
      after: [
        {
          matcher: c =>
            !!c.path?.startsWith('/callback/') && callback.getStore()?.confirmEmail === true,
          handler: createAuthMiddleware(async c => {
            throw c.redirect(`${AUTH_BASE_PATH}/microsoft/confirm`);
          }),
        },
      ],
      before: [
        {
          matcher: c =>
            (c.path === '/link-social' || c.path === '/sign-in/social') &&
            c.body?.provider === 'microsoft' &&
            !!c.body.idToken,
          handler: createAuthMiddleware(async c => {
            // A direct ID-token link has no redirect state. Only use the session
            // of the explicit link endpoint, never a cookie on ordinary sign-in.
            const scope = callback.getStore();
            if (c.path === '/link-social') {
              const session = await getSessionFromCtx(c);
              if (scope && session)
                scope.link = { userId: session.user.id, email: session.user.email };
            }
            if (config.resolveTenantId) {
              let tenantId: string;
              try {
                tenantId = await config.resolveTenantId();
              } catch {
                throw new APIError('SERVICE_UNAVAILABLE', {
                  code: 'microsoft_tenant_unavailable',
                  message: 'Microsoft sign-in is temporarily unavailable. Please try again.',
                });
              }
              const microsoft = c.context.socialProviders.find(
                provider => provider.id === 'microsoft'
              );
              if (!microsoft?.idToken || !('jwks' in microsoft.idToken)) {
                throw new Error('Missing Microsoft ID token verifier');
              }
              const authority = (config.authority ?? 'https://login.microsoftonline.com').replace(
                /\/+$/,
                ''
              );
              microsoft.idToken.issuer = `${authority}/${tenantId}/v2.0`;
            }
          }),
        },
      ],
    },
    init(ctx) {
      const microsoft = ctx.socialProviders.find(provider => provider.id === 'microsoft');
      if (!microsoft) throw new Error('Missing Microsoft provider');
      const create = ctx.adapter.create.bind(ctx.adapter);
      ctx.adapter.create = async input => {
        try {
          return await create(input);
        } catch (error) {
          const attempt = callback.getStore();
          if (
            !attempt?.link ||
            input.model !== 'account' ||
            input.data.providerId !== 'microsoft' ||
            attempt.link.userId !== input.data.userId ||
            input.data.id !== microsoftLinkAccountRowId(attempt.link.userId) ||
            !isDuplicateKey(error)
          )
            throw error;
          if (attempt.redirectLink) {
            const headers = new Headers({
              location: `${AUTH_BASE_PATH}/error?error=unable_to_link_account`,
            });
            throw new APIError('FOUND', undefined, headers);
          }
          return rejectBinding();
        }
      };
      const resolve = async (claims: Record<string, unknown>) => {
        if (!(await validOrigin(claims, config))) return conflict();
        const { accountId: subject, email, emailVerified } = mapper.mapProfile(claims);
        const oid = subject.slice(0, 36);
        const scope = callback.getStore();
        if (!scope || scope.release) return conflict();
        await reserveObjectId(ctx, scope, oid);
        const entries = await ctx.adapter.findMany<{ accountId: string; userId: string }>({
          model: 'account',
          select: ['accountId', 'userId'],
          where: [
            { field: 'providerId', value: 'microsoft' },
            { field: 'accountId', operator: 'starts_with', value: oid },
          ],
          limit: 3,
        });
        if (!consistentMicrosoftBindings(entries, subject)) return conflict();
        const exact = entries.some(entry => entry.accountId === subject);
        const owner = entries[0]?.userId;
        // preferred_username is a mutable sign-in hint, not a mailbox claim.
        const claimedEmail = typeof claims.email === 'string' ? email : null;
        const byProfileEmail = email
          ? await ctx.internalAdapter.findUserByEmail(email.toLowerCase())
          : null;
        const byClaimedEmail = claimedEmail ? byProfileEmail : null;
        if (owner && !exact && byProfileEmail && byProfileEmail.user.id !== owner) {
          return conflict();
        }
        // Better Auth writes link from the authenticated /link-social session
        // and restores it only after validating the callback state.
        const oauthLink = (await getOAuthState())?.link;
        const link = oauthLink ?? scope.link;
        if (link) {
          const user = await ctx.internalAdapter.findUserById(link.userId);
          if (
            !user?.emailVerified ||
            link.email !== user.email ||
            (claimedEmail && byClaimedEmail?.user.id !== user.id) ||
            (owner && owner !== user.id)
          )
            return conflict();
          if (!owner && (await hasMicrosoftAccount(ctx.adapter, link.userId))) return conflict();
          scope.link = link;
          scope.redirectLink = !!oauthLink;
        } else if (!owner && (!emailVerified || byClaimedEmail)) {
          scope.confirmEmail = true;
          return conflict();
        }
        const stored = owner && !exact ? oid : subject;
        // A confirmed local mailbox takes precedence over a mutable profile.
        let verifiedEmail = link?.email ?? (emailVerified ? email : null);
        if (owner) {
          const previous = await ctx.internalAdapter.findAccountOwnerByKey({
            providerId: 'microsoft',
            accountId: stored,
          });
          if (
            previous?.kind !== 'owned' ||
            previous.user.id !== owner ||
            !previous.user.emailVerified
          )
            return conflict();
          if (
            stored === oid &&
            (!byProfileEmail || !(await legacyMatches(previous.account.idToken, subject, config)))
          )
            return conflict();
          verifiedEmail = previous.user.email;
        }
        if (!verifiedEmail) return conflict();
        scope.binding = { stored, subject, owner };
        return verifiedEmail;
      };
      // 1.7 reads userInfo.email before provisioning and derives the database
      // key separately. Resolve both from the same verified callback decision.
      const getUserInfo = microsoft.getUserInfo.bind(microsoft);
      microsoft.getUserInfo = async tokens => {
        try {
          const info = await getUserInfo(tokens);
          if (!info) return null;
          const email = await resolve(info.data as Record<string, unknown>);
          return { ...info, user: { ...info.user, email, emailVerified: true } };
        } catch {
          // Better Auth maps null to a controlled OAuth error. Never log claims.
          return null;
        }
      };
      microsoft.accountSubject = ({ profile }) => {
        const binding = currentMicrosoftBinding();
        if (!binding || microsoftSubject(profile as Record<string, unknown>) !== binding.subject) {
          return conflict();
        }
        return binding.stored;
      };
      // Only a new user in this callback or a confirmed owner can acquire a
      // Microsoft binding. A matching email alone cannot link an account.
      return {
        options: {
          databaseHooks: {
            user: {
              create: {
                before: async () => {
                  const attempt = callback.getStore();
                  if (attempt?.binding?.owner || attempt?.link) return false;
                  if (attempt?.binding) attempt.creatingUser = true;
                },
              },
            },
            account: {
              create: {
                before: async account => {
                  if (account.providerId !== 'microsoft') return;
                  const attempt = callback.getStore();
                  if (
                    !attempt?.binding ||
                    !attempt.reservation ||
                    attempt.binding.owner ||
                    attempt.binding.stored !== account.accountId ||
                    (!attempt.creatingUser && attempt.link?.userId !== account.userId)
                  ) {
                    return rejectBinding();
                  }
                  // Use Better Auth's transaction (including on SQLite). Throwing
                  // rolls back the new user too. Returning false only skips the account.
                  const adapter = await getCurrentAdapter(ctx.adapter);
                  const { identifier, value } = attempt.reservation;
                  const owned = await adapter.findOne({
                    model: 'verification',
                    select: ['id'],
                    where: [
                      { field: 'identifier', value: identifier },
                      { field: 'value', value },
                      { field: 'expiresAt', operator: 'gt', value: new Date() },
                    ],
                  });
                  if (!owned) return rejectBinding();
                  if (attempt.link) {
                    return { data: { id: microsoftLinkAccountRowId(account.userId) } };
                  }
                },
              },
            },
          },
        },
      };
    },
  };
}
