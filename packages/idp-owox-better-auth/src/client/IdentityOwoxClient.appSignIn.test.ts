import { describe, expect, it, jest } from '@jest/globals';
import { IdentityOwoxClient } from './IdentityOwoxClient.js';

function clientWithResponse(data: unknown): IdentityOwoxClient {
  return Object.assign(Object.create(IdentityOwoxClient.prototype), {
    clientBackchannelPrefix: '/internal-api',
    getC2cAuthHeader: jest.fn().mockResolvedValue({} as never),
    http: { post: jest.fn().mockResolvedValue({ data } as never) },
  }) as IdentityOwoxClient;
}

describe('IdentityOwoxClient App sign-in', () => {
  it.each([
    [
      { code: 'app-code', firstSignIn: true, creationSource: 'claude' },
      { code: 'app-code', firstSignIn: true, creationSource: 'claude' },
    ],
    [
      { code: 'app-code', firstSignIn: false, creationSource: null },
      { code: 'app-code', firstSignIn: false, creationSource: null },
    ],
    [{ code: 'app-code' }, { code: 'app-code' }],
    [{ code: 'app-code', firstSignIn: 'yes', creationSource: 1 }, { code: 'app-code' }],
  ])('accepts the response %j', async (data, expected) => {
    await expect(
      clientWithResponse(data).authorizeAppSignIn({
        state: 'app-' + 'a'.repeat(43),
        codeChallenge: 'a'.repeat(43),
        userInfo: { uid: 'subject', signinProvider: 'google', email: 'user@example.test' },
      })
    ).resolves.toEqual(expected);
  });
});
