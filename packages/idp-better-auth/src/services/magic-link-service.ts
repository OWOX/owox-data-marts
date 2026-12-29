import { AsyncLocalStorage } from 'node:async_hooks';
import { betterAuth } from 'better-auth';

export const magicLinkCall = new AsyncLocalStorage<{ link?: string }>();

export class MagicLinkService {
  private static readonly DEFAULT_CALLBACK_URL = '/auth/magic-link-success';

  constructor(private readonly auth: Awaited<ReturnType<typeof betterAuth>>) {}

  async generateMagicLink(email: string): Promise<string> {
    // Generate magic link directly through Better Auth internals
    const baseUrlConfig = this.auth.options.baseURL;
    const baseURL =
      typeof baseUrlConfig === 'string'
        ? baseUrlConfig
        : (baseUrlConfig as { fallback?: string } | undefined)?.fallback || 'http://localhost:3000';

    const callbackURL = `${baseURL}${MagicLinkService.DEFAULT_CALLBACK_URL}`;
    // Create a mock Request object for Better Auth
    const mockRequest = new Request(`${baseURL}/auth/better-auth/sign-in/magic-link`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: email,
        callbackURL: callbackURL,
      }),
    });

    // Call Better Auth handler directly
    const call: { link?: string } = {};
    const response = await magicLinkCall.run(call, () => this.auth.handler(mockRequest));

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Magic link generation failed: ${response.status} ${errorText}`);
    }

    if (!call.link) {
      throw new Error('Magic link generation failed - no link received');
    }

    return call.link;
  }
}
