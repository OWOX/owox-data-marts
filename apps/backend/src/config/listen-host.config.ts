import type { AddressInfo } from 'node:net';

/**
 * Host for app.listen. HOST wins. Without authentication every request gets the admin role,
 * so by default only this computer can connect. Otherwise the server listens on every interface.
 */
export function resolveListenHost(
  host: string | undefined,
  unauthenticated: boolean
): string | undefined {
  // ConfigService.get falls back to the raw process.env value when validation unsets a blank HOST.
  return host?.trim() || (unauthenticated ? '127.0.0.1' : undefined);
}

function isLoopbackAddress(address: string): boolean {
  return address === '::1' || /^(::ffff:)?127\./.test(address);
}

/** The startup line for the bound address. It is a warning when anyone can get admin access. */
export function describeListenAddress(
  { address, port }: AddressInfo,
  unauthenticated: boolean
): { warn: boolean; message: string } {
  const where = address.includes(':') ? `[${address}]:${port}` : `${address}:${port}`;
  if (!unauthenticated) {
    return { warn: false, message: `Listening on ${where}` };
  }
  if (isLoopbackAddress(address)) {
    return {
      warn: false,
      message: `Listening on ${where} (this computer only; to accept other hosts, set an identity provider and HOST)`,
    };
  }
  return {
    warn: true,
    message:
      `IDP_PROVIDER is none: every request gets the admin role. The server listens on ${where}, ` +
      'so any client that can reach this port gets admin access. ' +
      'Set IDP_PROVIDER=better-auth, or set HOST=127.0.0.1 ' +
      '(in a container, publish the port on 127.0.0.1 instead).',
  };
}
