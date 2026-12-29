import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { MagicLinkService } from './magic-link-service.js';

describe('MagicLinkService', () => {
  beforeEach(() => {
    delete (global as unknown as { lastMagicLink?: string }).lastMagicLink;
  });

  it('creates a link with a callback that has no role', async () => {
    let capturedBody: { callbackURL: string } | undefined;
    const auth = {
      options: { baseURL: 'http://127.0.0.1:3130' },
      handler: jest.fn(async (request: Request) => {
        const body = (await request.json()) as { callbackURL: string };
        capturedBody = body;
        (global as unknown as { lastMagicLink?: string }).lastMagicLink =
          `${body.callbackURL}?token=generated`;
        return new Response(null, { status: 200 });
      }),
    } as unknown as ConstructorParameters<typeof MagicLinkService>[0];

    await new MagicLinkService(auth).generateMagicLink('admin@example.com');

    expect(capturedBody?.callbackURL).toBe('http://127.0.0.1:3130/auth/magic-link-success');
  });
});
