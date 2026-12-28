import { describe, expect, it, jest } from '@jest/globals';
import { magicLinkCall, MagicLinkService } from './magic-link-service.js';

type Auth = ConstructorParameters<typeof MagicLinkService>[0];

function serviceWith(sendLink: (email: string, callbackURL: string) => Promise<void> | void) {
  const auth = {
    options: { baseURL: 'http://127.0.0.1:3130' },
    handler: jest.fn(async (request: Request) => {
      const { email, callbackURL } = (await request.json()) as {
        email: string;
        callbackURL: string;
      };
      await sendLink(email, callbackURL);
      return new Response(null, { status: 200 });
    }),
  } as unknown as Auth;
  return new MagicLinkService(auth);
}

function writeLink(email: string) {
  magicLinkCall.getStore()!.link = `link-of-${email}`;
}

describe('MagicLinkService', () => {
  it('creates a link with a callback that has no role', async () => {
    let capturedCallback: string | undefined;
    const service = serviceWith((email, callbackURL) => {
      capturedCallback = callbackURL;
      writeLink(email);
    });

    await service.generateMagicLink('admin@example.com');

    expect(capturedCallback).toBe('http://127.0.0.1:3130/auth/magic-link-success');
  });

  it('returns the link of each call when the calls overlap', async () => {
    let finishFirst!: () => void;
    const secondDone = new Promise<void>(resolve => {
      finishFirst = resolve;
    });
    const service = serviceWith(async email => {
      if (email === 'first@example.com') await secondDone;
      writeLink(email);
      if (email === 'second@example.com') finishFirst();
    });

    const links = await Promise.all([
      service.generateMagicLink('first@example.com'),
      service.generateMagicLink('second@example.com'),
    ]);

    expect(links).toEqual(['link-of-first@example.com', 'link-of-second@example.com']);
  });

  it('fails when no link was made, also while another call gets one', async () => {
    let linkWritten!: () => void;
    const linkedDone = new Promise<void>(resolve => {
      linkWritten = resolve;
    });
    const service = serviceWith(async email => {
      if (email === 'none@example.com') return linkedDone;
      writeLink(email);
      linkWritten();
    });

    await Promise.all([
      expect(service.generateMagicLink('none@example.com')).rejects.toThrow('no link received'),
      expect(service.generateMagicLink('linked@example.com')).resolves.toBe(
        'link-of-linked@example.com'
      ),
    ]);
  });
});
