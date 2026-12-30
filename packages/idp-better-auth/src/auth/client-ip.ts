import { isIP, SocketAddress } from 'node:net';
import type { Request } from 'express';
import { logger } from '../logger.js';

export const CLIENT_IP_HEADER = 'x-owox-client-ip';

/** People without an address, or behind one address, share one counter of the sign-in limit. */
export function warnAboutClientIp(event: string, req: Request): void {
  logger.warn(`${event}. If all people have the same address or none, check TRUST_PROXY_HOPS`, {
    path: req.path,
    ip: req.ip,
  });
}

/** Gives Better Auth the address that Express found. A value that the client sent is always replaced. */
export function setClientIp(headers: Headers, req: Request): void {
  // Some proxies write the port too, such as 192.0.2.1:51234.
  const ip = req.ip && !isIP(req.ip) ? SocketAddress.parse(req.ip)?.address : req.ip;
  if (ip) {
    headers.set(CLIENT_IP_HEADER, ip);
    return;
  }
  headers.delete(CLIENT_IP_HEADER);
  warnAboutClientIp('No client address for the sign-in limit', req);
}
