import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { Request } from 'express';

const warn = jest.fn();
jest.unstable_mockModule('../logger.js', () => ({ logger: { warn } }));

const { CLIENT_IP_HEADER, setClientIp } = await import('./client-ip.js');

function result(ip: string | undefined) {
  const headers = new Headers({ [CLIENT_IP_HEADER]: '203.0.113.9' });
  setClientIp(headers, { ip, path: '/auth/api/sign-in' } as Request);
  return headers.get(CLIENT_IP_HEADER);
}

describe('setClientIp', () => {
  beforeEach(() => warn.mockClear());

  it.each([
    ['192.0.2.1', '192.0.2.1'],
    ['192.0.2.1:51234', '192.0.2.1'],
    ['::ffff:192.0.2.1', '::ffff:192.0.2.1'],
    ['2001:db8::1', '2001:db8::1'],
    ['[2001:db8::1]:443', '2001:db8::1'],
  ])('replaces the sent value with the address of %s', (ip, expected) => {
    expect(result(ip)).toBe(expected);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([undefined, 'unknown'])('removes the sent value and writes a log for %p', ip => {
    expect(result(ip)).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('No client address'), {
      path: '/auth/api/sign-in',
      ip,
    });
  });
});
