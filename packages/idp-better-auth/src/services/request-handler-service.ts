import { createBetterAuthConfig } from '../auth/auth-config.js';
import { setClientIp, warnAboutClientIp } from '../auth/client-ip.js';
import {
  type Express,
  type Request as ExpressRequest,
  type Response as ExpressResponse,
  type NextFunction,
} from 'express';
import { logger } from '../logger.js';

export class RequestHandlerService {
  private static readonly AUTH_ROUTE_PREFIX = '/auth/better-auth';
  private static readonly PUBLIC_PATHS: ReadonlySet<string> = new Set([
    '/auth/better-auth/magic-link/verify',
    '/auth/better-auth/sign-in/email',
    '/auth/better-auth/sign-out',
    '/auth/better-auth/get-session',
    '/auth/better-auth/change-password',
  ]);

  constructor(private readonly auth: Awaited<ReturnType<typeof createBetterAuthConfig>>) {}

  setupBetterAuthHandler(expressApp: Express): void {
    expressApp.use(async (req: ExpressRequest, res: ExpressResponse, next: NextFunction) => {
      if (!req.path.startsWith(RequestHandlerService.AUTH_ROUTE_PREFIX)) {
        return next();
      }

      try {
        // Better Auth finds the route in this URL, so no part of it comes from the Host header.
        const url = new URL(`http://localhost${req.originalUrl}`);
        if (!RequestHandlerService.PUBLIC_PATHS.has(url.pathname)) {
          res.status(404).json({ error: 'Not found' });
          return;
        }

        const fetchRequest = this.convertExpressToFetchRequest(req, url);
        const response = await this.auth.handler(fetchRequest);
        if (response.status === 429) warnAboutClientIp('The request limit refused a request', req);

        response.headers.forEach((value: string, key: string) => {
          res.set(key, value);
        });

        res.status(response.status);
        const body = await response.text();
        res.send(body);
      } catch (error) {
        logger.error('Auth handler error', { path: req.path }, error as Error);
        res.status(500).json({ error: 'Internal server error' });
      }
    });
  }

  convertExpressToFetchRequest(req: ExpressRequest, url: URL): Request {
    try {
      const method = req.method;
      const headers = new Headers();

      for (const [key, value] of Object.entries(req.headers)) {
        if (typeof value === 'string') {
          headers.set(key, value);
        }
      }
      setClientIp(headers, req);

      const fetchRequest = new Request(url, {
        method,
        headers,
        body: method !== 'GET' && method !== 'HEAD' ? JSON.stringify(req.body) : undefined,
      });

      return fetchRequest;
    } catch (error) {
      logger.error('Failed to convert Express request to Fetch request', {}, error as Error);
      throw new Error('Failed to convert request format');
    }
  }
}
