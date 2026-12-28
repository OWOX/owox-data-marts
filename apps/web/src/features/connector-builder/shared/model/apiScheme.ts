/** The scheme of a Base URL; null when it is no valid URL or has another scheme. */
export function apiSchemeOf(baseUrl: unknown): 'http' | 'https' | null {
  // Typed as text in the manifest, but Import JSON and Code mode let any JSON through.
  if (typeof baseUrl !== 'string') return null;
  try {
    // Parsed as the server parses it, so an address that the server reads as HTTP is HTTP here.
    const { protocol } = new URL(baseUrl);
    return protocol === 'http:' ? 'http' : protocol === 'https:' ? 'https' : null;
  } catch {
    return null;
  }
}

/** The warning for a connector that sends its keys to these hosts over plain HTTP. */
export function plainHttpKeysText(hosts: string[]): string {
  return `This connector sends the keys to ${hosts.join(', ')} over HTTP, without encryption.`;
}
