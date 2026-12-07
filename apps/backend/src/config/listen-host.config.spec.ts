import { describeListenAddress, resolveListenHost } from './listen-host.config';

describe('resolveListenHost', () => {
  it('listens only on loopback without authentication', () => {
    expect(resolveListenHost(undefined, true)).toBe('127.0.0.1');
  });

  it('listens on every interface with authentication', () => {
    expect(resolveListenHost(undefined, false)).toBeUndefined();
  });

  it('treats a blank HOST as unset', () => {
    expect(resolveListenHost('   ', true)).toBe('127.0.0.1');
    expect(resolveListenHost('   ', false)).toBeUndefined();
    expect(resolveListenHost(' 0.0.0.0 ', true)).toBe('0.0.0.0');
  });

  it('takes HOST in both modes', () => {
    expect(resolveListenHost('0.0.0.0', true)).toBe('0.0.0.0');
    expect(resolveListenHost('10.0.0.5', false)).toBe('10.0.0.5');
  });
});

describe('describeListenAddress', () => {
  const at = (address: string) => ({ address, family: '', port: 3000 });

  it('marks a loopback address as this computer only', () => {
    for (const address of ['127.0.0.1', '127.0.1.1', '::1', '::ffff:127.0.0.1']) {
      const line = describeListenAddress(at(address), true);
      expect(line.warn).toBe(false);
      expect(line.message).toContain('this computer only');
    }
  });

  it('warns when an unauthenticated server is reachable from other hosts', () => {
    for (const address of ['0.0.0.0', '::', '192.168.1.5']) {
      const line = describeListenAddress(at(address), true);
      expect(line.warn).toBe(true);
      expect(line.message).toContain('admin access');
    }
  });

  it('only reports the address when authentication is on', () => {
    expect(describeListenAddress(at('::'), false)).toEqual({
      warn: false,
      message: 'Listening on [::]:3000',
    });
    expect(describeListenAddress(at('0.0.0.0'), false).message).toBe('Listening on 0.0.0.0:3000');
  });
});
