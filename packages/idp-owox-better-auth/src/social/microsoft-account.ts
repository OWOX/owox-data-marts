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

function validOrigin(profile: Record<string, unknown>, config: MicrosoftProviderOptions): boolean {
  const authority = (config.authority ?? 'https://login.microsoftonline.com').replace(/\/+$/, '');
  const tenant = config.tenantId ?? 'common';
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
function legacyMatches(
  token: string | null | undefined,
  subject: string,
  config: MicrosoftProviderOptions
): boolean {
  if (!token) return false;
  try {
    const claims = decodeJwt(token);
    const { oid, tid } = claims;
    return (
      typeof oid === 'string' &&
      typeof tid === 'string' &&
      subject === `${oid}:${tid}` &&
      validOrigin(claims, config)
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
            c.path === '/link-social' && c.body?.provider === 'microsoft' && !!c.body.idToken,
          handler: createAuthMiddleware(async c => {
            // A direct ID-token link has no redirect state. Only use the session
            // of the explicit link endpoint, never a cookie on ordinary sign-in.
            const scope = callback.getStore();
            const session = await getSessionFromCtx(c);
            if (scope && session)
              scope.link = { userId: session.user.id, email: session.user.email };
          }),
        },
      ],
    },
    init(ctx) {
      const microsoft = ctx.socialProviders.find(provider => provider.id === 'microsoft');
      if (!microsoft) throw new Error('Missing Microsoft provider');
      const resolve = async (claims: Record<string, unknown>) => {
        if (!validOrigin(claims, config)) return conflict();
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
        const owner = entries[0]?.userId;
        const byEmail = email
          ? await ctx.internalAdapter.findUserByEmail(email.toLowerCase())
          : null;
        if (owner && byEmail && byEmail.user.id !== owner) return conflict();
        // Better Auth writes link from the authenticated /link-social session
        // and restores it only after validating the callback state.
        const link = (await getOAuthState())?.link ?? scope.link;
        if (link) {
          const user = await ctx.internalAdapter.findUserById(link.userId);
          if (
            !user?.emailVerified ||
            link.email !== user.email ||
            (email && byEmail?.user.id !== user.id) ||
            (owner && owner !== user.id)
          )
            return conflict();
          scope.link = link;
        } else if (!owner && (!emailVerified || byEmail)) {
          scope.confirmEmail = true;
          return conflict();
        }
        const stored = owner && !entries.some(e => e.accountId === subject) ? oid : subject;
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
            !previous.user.emailVerified ||
            (stored === oid &&
              (!byEmail || !legacyMatches(previous.account.idToken, subject, config)))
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
                },
              },
            },
          },
        },
      };
    },
  };
}
