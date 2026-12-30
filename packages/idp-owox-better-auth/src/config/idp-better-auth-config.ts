import { LogLevel } from '@owox/internal-helpers';
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { magicLink } from 'better-auth/plugins';
import {
  AUTH_BASE_PATH,
  BETTER_AUTH_BASE_PATH,
  BETTER_AUTH_SESSION_COOKIE,
  CLIENT_IP_HEADER,
} from '../core/constants.js';
import { createServiceLogger } from '../core/logger.js';
import { GoogleProvider } from '../social/google-provider.js';
import { createMicrosoftTenantResolver, MicrosoftProvider } from '../social/microsoft-provider.js';
import { currentMicrosoftBinding, microsoftAccountPlugin } from '../social/microsoft-account.js';
import { BetterAuthConfig } from '../types/index.js';
import { resolveNameWithFallback } from '../utils/email-utils.js';
import { isSecureOrigin } from '../utils/url-utils.js';

/**
 * Builds Better Auth configuration with social providers and cookies.
 */
type MagicLinkSender = (params: { email: string; token: string; url: string }) => Promise<void>;
type ResetPasswordSender = (params: { email: string; token: string; url: string }) => Promise<void>;

type AuthOptions = {
  adapter?: unknown;
  magicLinkSender?: MagicLinkSender;
  resetPasswordSender?: ResetPasswordSender;
};

/**
 * Better Auth `before` hook handler: forces `revokeOtherSessions: true` onto the
 * `/change-password` request body so a password change always revokes the user's
 * other sessions (the acting session keeps a freshly issued token). Other paths
 * pass through unchanged. Extracted from the config for unit testing.
 */
export function forceRevokeOtherSessionsOnChangePassword(ctx: {
  path: string;
  body?: unknown;
}): { context: { body: Record<string, unknown> } } | undefined {
  if (ctx.path === '/change-password') {
    return {
      context: {
        body: { ...(ctx.body as Record<string, unknown> | undefined), revokeOtherSessions: true },
      },
    };
  }
  return undefined;
}

const RETURN_ADDRESS_NAMES = ['callbackURL', 'errorCallbackURL', 'newUserCallbackURL'];

/** Refuses a path such as `/.//host`: Better Auth shortens it to `//host`, which is another website. */
export function refuseReturnAddressOutsideSite(ctx: { query?: unknown; body?: unknown }): void {
  // Remove when Better Auth refuses such a path: https://github.com/better-auth/better-auth/pull/13530
  for (const source of [ctx.query, ctx.body] as (Record<string, unknown> | undefined)[]) {
    for (const name of RETURN_ADDRESS_NAMES) {
      const value = source?.[name];
      if (typeof value !== 'string' || !value.startsWith('/')) continue;
      if (!URL.parse(value, 'http://localhost')?.pathname.startsWith('//')) continue;
      throw new APIError('FORBIDDEN', { code: 'INVALID_CALLBACK_URL', message: `Invalid ${name}` });
    }
  }
}

export async function createBetterAuthConfig(
  config: BetterAuthConfig,
  options?: AuthOptions
): Promise<ReturnType<typeof betterAuth>> {
  const betterAuthLogger = createServiceLogger('BetterAuth');
  const database = options?.adapter;
  const plugins: unknown[] = [];
  const emailAndPasswordConfig: Record<string, unknown> = {
    enabled: true,
    requireEmailVerification: false,
    // Password sign-up is not a product flow; users get a password only on
    // the password setup page after they prove the mailbox.
    disableSignUp: true,
    // Security: on a successful password reset, delete the user's OTHER Better
    // Auth sessions so a stale session can't be used to mint fresh platform
    // tokens after a credential change. The acting reset flow clears its own
    // cookies right after, so revoking all sessions here is safe.
    revokeSessionsOnPasswordReset: true,
  };

  if (options?.resetPasswordSender) {
    emailAndPasswordConfig.sendResetPassword = async ({
      user,
      token,
      url,
    }: {
      user: { email: string };
      token: string;
      url: string;
    }) => {
      await options.resetPasswordSender?.({ email: user.email, token, url });
    };
    emailAndPasswordConfig.resetPasswordTokenExpiresIn = config.magicLinkTtl ?? 60 * 60;
  }

  const basePath = BETTER_AUTH_BASE_PATH;

  const trustedOrigins = Array.from(
    new Set([
      ...(config.trustedOrigins && config.trustedOrigins.length > 0
        ? config.trustedOrigins
        : [config.baseURL]),
    ])
  );

  const authConfig: Record<string, unknown> = {
    database,
    plugins,
    session: {
      expiresIn: config.session?.maxAge || 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
    },
    trustedOrigins: Array.from(new Set(trustedOrigins)),
    baseURL: config.baseURL,
    secret: config.secret,
    emailAndPassword: emailAndPasswordConfig,
    hooks: {
      // Security: the Better Auth `/change-password` endpoint is proxied here
      // through BetterAuthProxyHandler, which forwards every `/better-auth/*`
      // route. By default change-password only revokes other sessions when the
      // caller opts in via `revokeOtherSessions`. Force it on so a password
      // change always invalidates the user's other sessions while Better Auth
      // issues a fresh session for the current one. Logic extracted to
      // forceRevokeOtherSessionsOnChangePassword for unit testing.
      before: createAuthMiddleware(async ctx => {
        refuseReturnAddressOutsideSite(ctx);
        return forceRevokeOtherSessionsOnChangePassword(ctx);
      }),
    },
    databaseHooks: {
      session: {
        create: {
          // Expired session rows stay in the database, so they hold no client address.
          before: async () => ({ data: { ipAddress: '' } }),
        },
      },
      user: {
        create: {
          before: async (user: Record<string, unknown>) => {
            const resolvedName = resolveNameWithFallback(user.name, user.email);
            if (!resolvedName) {
              return;
            }
            return {
              data: {
                ...user,
                name: resolvedName,
              },
            };
          },
        },
      },
    },
    user: {
      additionalFields: {
        lastLoginMethod: {
          type: 'string',
          required: false,
          input: false,
        },
        firstLoginMethod: {
          type: 'string',
          required: false,
          input: false,
        },
        biUserId: {
          type: 'string',
          required: false,
          input: false,
        },
      },
    },
    rateLimit: {
      // The library turns the limit on by itself only when NODE_ENV is production.
      enabled: true,
      // ponytail: each instance counts alone. Use shared storage if the sum over instances is too high.
      storage: 'memory',
      customRules: {
        // These requests check no password, and a whole office can share one address.
        '/sign-in/social': { window: 10, max: 100 },
        '/magic-link/verify': { window: 10, max: 100 },
        '/sign-in/magic-link': { window: 60, max: 20 },
      },
    },
    advanced: {
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
      cookies: {
        session_token: {
          name: BETTER_AUTH_SESSION_COOKIE,
          attributes: {
            httpOnly: true,
            sameSite: 'lax',
            path: '/',
            secure: isSecureBaseURL(config.baseURL),
          },
        },
      },
    },
    logger: {
      disabled: false,
      disableColors: true,
      level: 'error',
      log: (level: string, message: string, ...args: unknown[]) => {
        const BA_LOG_LEVEL_MAP: Record<string, LogLevel> = {
          error: LogLevel.ERROR,
          warn: LogLevel.WARN,
          info: LogLevel.INFO,
          debug: LogLevel.DEBUG,
        };
        const logLevel = BA_LOG_LEVEL_MAP[level] ?? LogLevel.INFO;
        // A failed account insert can include the SQL and OAuth tokens in the driver error.
        betterAuthLogger.log(logLevel, message, {
          source: 'better-auth-internal',
          args: currentMicrosoftBinding() ? [] : args,
        });
      },
    },
    onAPIError: {
      errorURL: `${AUTH_BASE_PATH}/error`,
    },
    telemetry: { enabled: false },
    basePath,
  } as Record<string, unknown>;

  const defaultRedirect = (provider: string): string =>
    `${config.baseURL.replace(/\/$/, '')}${basePath}/callback/${provider}`;

  const microsoft = config.socialProviders?.microsoft
    ? createMicrosoftTenantResolver(config.socialProviders.microsoft)
    : undefined;
  const socialProviders = buildSocialProviders(
    { ...config, socialProviders: { ...config.socialProviders, microsoft } },
    defaultRedirect
  );
  if (socialProviders) authConfig.socialProviders = socialProviders;
  if (microsoft) plugins.push(microsoftAccountPlugin(microsoft));

  plugins.push(
    magicLink({
      sendMagicLink: async ({ email, token, url }) => {
        const sender = options?.magicLinkSender;
        if (!sender) {
          betterAuthLogger.error('Magic link sender is not configured');
          throw new Error('Magic link sender is not configured');
        }
        await sender({ email, token, url });
      },
      expiresIn: config.magicLinkTtl ?? 60 * 60,
      disableSignUp: false,
    })
  );

  return betterAuth(authConfig);
}

function isSecureBaseURL(baseURL: string): boolean {
  try {
    const url = new URL(baseURL);
    return isSecureOrigin(url.protocol, url.hostname);
  } catch {
    return false;
  }
}

function buildSocialProviders(
  config: BetterAuthConfig,
  redirectBuilder: (provider: string) => string
): Record<string, unknown> | undefined {
  if (!config.socialProviders) return undefined;

  const providers: Record<string, unknown> = {};

  if (config.socialProviders.google) {
    const googleProvider = new GoogleProvider({
      ...config.socialProviders.google,
      redirectURI: config.socialProviders.google.redirectURI ?? redirectBuilder('google'),
    });
    providers.google = googleProvider.buildConfig();
  }

  if (config.socialProviders.microsoft) {
    const microsoftProvider = new MicrosoftProvider({
      ...config.socialProviders.microsoft,
      redirectURI: config.socialProviders.microsoft.redirectURI ?? redirectBuilder('microsoft'),
    });
    providers.microsoft = microsoftProvider.buildConfig();
  }

  return Object.keys(providers).length ? providers : undefined;
}
