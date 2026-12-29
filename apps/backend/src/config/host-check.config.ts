import type { Express } from 'express';
import { isIP } from 'node:net';

/**
 * Without an identity provider every caller is an admin, so the server answers only on addresses
 * that no other website can own: localhost, an IP address, and the names in its own settings.
 * Reads the Host header itself, because `req.hostname` takes X-Forwarded-Host, which a page can set.
 * A browser always sends Host, so a request without one is a health probe or a similar client.
 */
export function registerHostCheck(app: Express, env: NodeJS.ProcessEnv = process.env): void {
  const names = new Set(['localhost']);
  for (const setting of [env.HOST, env.PUBLIC_ORIGIN, env.LOOKER_STUDIO_DESTINATION_ORIGIN]) {
    const name = hostnameOf(setting);
    if (name) names.add(name);
  }

  app.use((req, res, next) => {
    const { host } = req.headers;
    const hostname = hostnameOf(host);
    if (
      host === undefined ||
      (hostname && (names.has(hostname) || isIP(hostname.replace(/^\[|\]$/g, ''))))
    ) {
      next();
      return;
    }
    res.status(403).json({
      message:
        'This address is not allowed without an identity provider. Open the server on localhost ' +
        'or its IP address, or set PUBLIC_ORIGIN to the address you use and restart the server. ' +
        'A reverse proxy must keep the Host header.',
    });
  });
}

function hostnameOf(address: string | undefined): string | undefined {
  const value = address?.trim();
  if (!value) return undefined;
  try {
    return new URL(/^https?:\/\//i.test(value) ? value : `http://${value}`).hostname;
  } catch {
    return undefined;
  }
}
