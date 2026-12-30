import { betterAuth, type GenericEndpointContext } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { magicLink, organization } from 'better-auth/plugins';
import { magicLinkCall } from '../services/magic-link-service.js';
import { CLIENT_IP_HEADER } from './client-ip.js';
import { BetterAuthConfig } from '../types/index.js';
import { createAccessControl } from 'better-auth/plugins/access';
import { LoggerFactory, LogLevel } from '@owox/internal-helpers';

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

export async function createBetterAuthConfig(
  config: BetterAuthConfig,
  options?: { adapter?: unknown }
): Promise<ReturnType<typeof betterAuth>> {
  const logger = LoggerFactory.createNamedLogger('better-auth');
  const database = options?.adapter;

  const plugins: unknown[] = [];

  plugins.push(
    magicLink({
      sendMagicLink: async ({ token, url }) => {
        let link: string;
        try {
          const original = new URL(url);
          const tokenParam = original.searchParams.get('token') || token;
          const callbackParam = original.searchParams.get('callbackURL') || '';
          const preConfirmPage = new URL(original.origin);
          preConfirmPage.pathname = '/auth/magic-link';
          preConfirmPage.searchParams.set('token', tokenParam);
          if (callbackParam) {
            preConfirmPage.searchParams.set('callbackURL', callbackParam);
          }
          link = preConfirmPage.toString();
        } catch {
          link = url;
        }
        const call = magicLinkCall.getStore();
        if (call) call.link = link;
      },
      expiresIn: config.magicLinkTtl,
      disableSignUp: true,
    })
  );

  const ac = createAccessControl({
    project: ['create', 'update', 'delete', 'view'],
  });

  const adminRole = ac.newRole({
    project: ['create', 'update', 'delete', 'view'],
  });

  const editorRole = ac.newRole({
    project: ['create', 'update', 'delete', 'view'],
  });

  const viewerRole = ac.newRole({
    project: ['view'],
  });

  plugins.push(
    organization({
      ac,
      roles: {
        admin: adminRole,
        editor: editorRole,
        viewer: viewerRole,
      },
      allowUserToCreateOrganization: false,
      organizationLimit: 1,
      async sendInvitationEmail(_data) {
        return;
      },
    })
  );

  const calcBaseURL = config.baseURL || `http://localhost:${process.env.PORT || '3000'}`;
  const authConfig: Record<string, unknown> = {
    database,
    plugins,
    session: {
      expiresIn: config.session?.maxAge || 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
    },
    trustedOrigins: [calcBaseURL, ...(config.trustedOrigins || [])],
    baseURL: calcBaseURL,
    secret: config.secret,
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      requireEmailVerification: true,
    },
    hooks: {
      // Security: the Better Auth `/change-password` endpoint is exposed through
      // the request handler. By default it only revokes other sessions when the
      // caller opts in via `revokeOtherSessions`. Force it on so a password
      // change always invalidates the user's other sessions while Better Auth
      // issues a fresh session for the current one. Logic extracted to
      // forceRevokeOtherSessionsOnChangePassword for unit testing.
      before: createAuthMiddleware(async ctx => forceRevokeOtherSessionsOnChangePassword(ctx)),
    },
    databaseHooks: {
      session: {
        create: {
          // Better Auth needs the address only for the sign-in limit, and nothing reads the saved one.
          before: async () => ({ data: { ipAddress: '' } }),
          after: async (
            session: { userId: string; token: string } | null,
            ctx: GenericEndpointContext | null
          ) => {
            // Null when a reset deleted the new row before Better Auth read it back.
            if (!session) return;
            let password: string;
            if (ctx?.path === '/sign-in/email') password = ctx.body.password;
            else if (ctx?.path === '/change-password') password = ctx.body.newPassword;
            else return;

            // A password reset can run between the password check and the new session.
            const { internalAdapter, password: passwords } = ctx.context;
            const account = await internalAdapter.findCredentialAccount(session.userId);
            const hash = account?.password;
            if (hash && (await passwords.verify({ hash, password }))) return;
            await internalAdapter.deleteSession(session.token);
            throw new APIError('UNAUTHORIZED', {
              message: 'Invalid email or password',
              code: 'INVALID_EMAIL_OR_PASSWORD',
            });
          },
        },
      },
    },
    advanced: {
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
      cookies: {
        session_token: {
          name: 'refreshToken',
          attributes: {
            httpOnly: true,
            secure:
              config.baseURL?.includes('localhost') ||
              config.baseURL?.includes('127.0.0.1') ||
              !config.baseURL?.startsWith('https://')
                ? false
                : true,
          },
        },
      },
    },
    logger: {
      disabled: false,
      disableColors: true,
      level: 'error',
      log: (level: string, message: string, ...args: unknown[]) => {
        switch (level) {
          case 'error':
            logger.log(LogLevel.ERROR, message, { args });
            break;
          case 'warn':
            logger.log(LogLevel.WARN, message, { args });
            break;
          case 'info':
            logger.log(LogLevel.INFO, message, { args });
            break;
          case 'debug':
            logger.log(LogLevel.DEBUG, message, { args });
            break;
          default:
            logger.log(LogLevel.INFO, message, { args });
        }
      },
    },
    rateLimit: {
      // Without this, Better Auth has a limit only when NODE_ENV is `production`.
      enabled: true,
      // ponytail: each instance counts alone, so N instances allow N times more. Use 'database' if one exact limit is needed.
      storage: 'memory',
      customRules: {
        // Many people can open their links from one address at once, and a token cannot be guessed.
        '/magic-link/verify': { window: 10, max: 100 },
        // The server makes these links for an admin, so all admins would share one counter.
        '/sign-in/magic-link': (_request: Request, rule: { window: number; max: number }) =>
          magicLinkCall.getStore() ? false : rule,
      },
    },
    telemetry: { enabled: false },
    basePath: '/auth/better-auth',
  } as Record<string, unknown>;

  return betterAuth(authConfig);
}
