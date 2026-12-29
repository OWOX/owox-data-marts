import { describe, expect, it, jest } from '@jest/globals';

const warn = jest.fn();
jest.unstable_mockModule('../core/logger.js', () => ({
  createServiceLogger: () => ({ warn }),
}));

const { loadDbConfigFromEnv } = await import('./idp-owox-config.js');

const env = {
  IDP_OWOX_DB_TYPE: 'mysql',
  IDP_OWOX_MYSQL_HOST: 'db',
  IDP_OWOX_MYSQL_USER: 'u',
  IDP_OWOX_MYSQL_PASSWORD: 'p',
  IDP_OWOX_MYSQL_DB: 'd',
};

describe('loadDbConfigFromEnv MySQL TLS warning', () => {
  it('warns once and only without TLS', () => {
    loadDbConfigFromEnv({ ...env, IDP_OWOX_MYSQL_SSL: 'true' });
    expect(warn).not.toHaveBeenCalled();

    loadDbConfigFromEnv(env);
    loadDbConfigFromEnv(env);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('IDP_OWOX_MYSQL_SSL'));
  });
});
