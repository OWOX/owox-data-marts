import { jest } from '@jest/globals';
import { warnMysqlWithoutTls } from './warn-mysql-without-tls.js';

// The helper remembers each variable name, so each test uses its own.
describe('warnMysqlWithoutTls', () => {
  it.each([
    ['UNDEFINED_SSL', undefined],
    ['NULL_SSL', null],
  ])('warns with %s', (variable, ssl) => {
    const logger = { warn: jest.fn() };

    warnMysqlWithoutTls(ssl, variable, logger);

    expect(logger.warn).toHaveBeenCalledWith(
      `MySQL connects without TLS. Someone on the network path can read the data and recover the password. To turn TLS on, set ${variable}.`
    );
  });

  it('does not warn with TLS', () => {
    const logger = { warn: jest.fn() };

    warnMysqlWithoutTls({}, 'TLS_SSL', logger);

    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('warns once for one variable', () => {
    const logger = { warn: jest.fn() };

    warnMysqlWithoutTls(undefined, 'ONCE_SSL', logger);
    warnMysqlWithoutTls(undefined, 'ONCE_SSL', logger);

    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('warns for each variable', () => {
    const logger = { warn: jest.fn() };

    warnMysqlWithoutTls(undefined, 'FIRST_SSL', logger);
    warnMysqlWithoutTls(undefined, 'SECOND_SSL', logger);

    expect(logger.warn).toHaveBeenCalledTimes(2);
  });
});
