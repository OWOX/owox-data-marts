import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import type { BetterAuthPlugin } from 'better-auth';
import { decodeJwt } from 'jose';
import { MicrosoftProvider, type MicrosoftProviderOptions } from './microsoft-provider.js';

interface Binding {
  stored: string;
  subject: string;
  owner?: string;
}

// Keep the provider decision local to this callback, including async PKCE completion.
// A second callback for the same owner must not change the first one's account.
type Attempt = { binding?: Binding; creatingUser?: boolean; release?: () => Promise<unknown> };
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

export function microsoftAccountPlugin(config: MicrosoftProviderOptions): BetterAuthPlugin {
  const mapper = new MicrosoftProvider(config);
  return {
    id: 'owox-microsoft-account',
    init(ctx) {
      const microsoft = ctx.socialProviders.find(provider => provider.id === 'microsoft');
      if (!microsoft) throw new Error('Missing Microsoft provider');
      // 1.7 derives the actual database key from accountSubject, independently
      // of mapProfileToUser. Only change the Microsoft provider on this instance.
      microsoft.accountSubject = async ({ profile }) => {
        const claims = profile as Record<string, unknown>;
        if (!validOrigin(claims, config)) return conflict();
        const { accountId: subject, email, emailVerified } = mapper.mapProfile(claims);
        const oid = subject.slice(0, 36);
        const scope = callback.getStore();
        if (!scope || scope.release || !email) return conflict();
        // Serialize callbacks across App instances via Better Auth's atomic
        // reservation. Do not retain a plaintext provider id in the marker.
        const identifier =
          'ms-signin:' + createHash('sha256').update(oid.toLowerCase()).digest('hex');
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
        scope.release = () =>
          ctx.adapter.deleteMany({
            model: 'verification',
            where: [marker, { field: 'value', value }],
          });
        const entries = await ctx.adapter.findMany<{ accountId: string; userId: string }>({
          model: 'account',
          select: ['accountId', 'userId'],
          where: [
            { field: 'providerId', value: 'microsoft' },
            { field: 'accountId', operator: 'starts_with', value: oid },
          ],
          limit: 3,
        });
        if (
          entries.length > 2 ||
          entries.some(e => e.accountId !== subject && e.accountId !== oid) ||
          new Set(entries.map(e => e.userId)).size > 1 ||
          new Set(entries.map(e => e.accountId)).size !== entries.length
        )
          return conflict();
        const owner = entries[0]?.userId;
        const byEmail = await ctx.internalAdapter.findUserByEmail(email.toLowerCase());
        if (owner && byEmail && byEmail.user.id !== owner) return conflict();
        if (!owner && !emailVerified) return conflict();
        const stored = owner && !entries.some(e => e.accountId === subject) ? oid : subject;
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
        }
        scope.binding = { stored, subject, owner };
        return stored;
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
                  if (attempt?.binding?.owner) return false;
                  if (attempt?.binding) attempt.creatingUser = true;
                },
              },
            },
            account: {
              create: {
                before: async (account, context) => {
                  if (account.providerId !== 'microsoft') return;
                  const attempt = callback.getStore();
                  if (
                    !attempt?.binding ||
                    attempt.binding.owner ||
                    attempt.binding.stored !== account.accountId ||
                    (!attempt.creatingUser && context?.context.session?.user.id !== account.userId)
                  ) {
                    return false;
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
