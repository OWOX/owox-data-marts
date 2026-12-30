import type { LoggerService } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { warnMysqlWithoutTls } from '@owox/internal-helpers';
import { DataSource, DataSourceOptions } from 'typeorm';
import { MysqlDriver } from 'typeorm/driver/mysql/MysqlDriver';
import { createDataSourceOptions, CustomDataSourceLogger } from './data-source-options.config';

jest.mock('@owox/internal-helpers', () => ({
  ...jest.requireActual('@owox/internal-helpers'),
  warnMysqlWithoutTls: jest.fn(),
}));

describe('CustomDataSourceLogger', () => {
  const createSink = () => {
    const sink = { log: jest.fn(), error: jest.fn(), warn: jest.fn() };
    const output = () =>
      JSON.stringify([sink.log.mock.calls, sink.error.mock.calls, sink.warn.mock.calls]);
    return { sink, logger: sink as unknown as LoggerService, output };
  };

  it('never prints the parameters of a plugin_action_execution query', () => {
    const { sink, logger: sinkLogger, output } = createSink();
    const logger = new CustomDataSourceLogger(sinkLogger, 'all');
    const insert =
      'INSERT INTO `plugin_action_execution`(`id`, `input`, `tokenHash`) VALUES (?, ?, ?)';
    const parameters = ['execution-1', '{"secret":"action input"}', 'token-hash'];

    logger.logQueryError('ER_DATA_TOO_LONG', insert, parameters);
    logger.logQuery(insert, parameters);
    logger.logQuerySlow(100, 'UPDATE "plugin_action_execution" SET "result" = ?', parameters);

    expect(output()).not.toContain('action input');
    expect(output()).not.toContain('token-hash');
    expect(sink.error).toHaveBeenCalledWith(`[QUERY ERROR] ${insert}`, 'ER_DATA_TOO_LONG');
    expect(sink.log).toHaveBeenCalledWith(insert);
    expect(sink.warn).toHaveBeenCalledWith(
      '[SLOW QUERY] (100ms): UPDATE "plugin_action_execution" SET "result" = ?'
    );
  });

  it('never prints the parameters of a plugin_action_schedule query', () => {
    const { sink, logger: sinkLogger, output } = createSink();
    const logger = new CustomDataSourceLogger(sinkLogger, 'all');
    const insert = 'INSERT INTO `plugin_action_schedule`(`id`, `parameters`) VALUES (?, ?)';
    const update = 'UPDATE "plugin_action_schedule" SET "parameters" = ? WHERE "id" = ?';
    const parameters = ['schedule-1', '{"secret":"schedule parameters"}'];

    logger.logQueryError('ER_DATA_TOO_LONG', insert, parameters);
    logger.logQuery(update, parameters);
    logger.logQuerySlow(100, update, parameters);

    expect(output()).not.toContain('schedule parameters');
    expect(sink.error).toHaveBeenCalledWith(`[QUERY ERROR] ${insert}`, 'ER_DATA_TOO_LONG');
    expect(sink.log).toHaveBeenCalledWith(update);
    expect(sink.warn).toHaveBeenCalledWith(`[SLOW QUERY] (100ms): ${update}`);
  });

  it('never prints the parameters of a project_notification_settings query', () => {
    const { sink, logger: sinkLogger, output } = createSink();
    const logger = new CustomDataSourceLogger(sinkLogger, 'all');
    const update = 'UPDATE `project_notification_settings` SET `webhookUrl` = ? WHERE `id` = ?';

    logger.logQueryError('ER_DATA_TOO_LONG', update, ['https://hooks.example.com/key-1', '1']);

    expect(output()).not.toContain('key-1');
    expect(sink.error).toHaveBeenCalledWith(`[QUERY ERROR] ${update}`, 'ER_DATA_TOO_LONG');
  });

  it('never prints the parameters of a query on a credential table', () => {
    const { sink, logger: sinkLogger, output } = createSink();
    const logger = new CustomDataSourceLogger(sinkLogger, ['error']);
    const credential = 'INSERT INTO "credential"("id", "secret") VALUES (?, ?)';
    const storageCredential =
      'INSERT INTO "data_storage_credentials"("id", "credentials") VALUES (?, ?)';

    logger.logQueryError('SQLITE_CONSTRAINT', credential, ['credential-1', 'super-secret']);
    logger.logQueryError('SQLITE_CONSTRAINT', storageCredential, ['row-1', 'super-secret']);

    expect(output()).not.toContain('super-secret');
    expect(sink.error).toHaveBeenCalledWith(`[QUERY ERROR] ${credential}`, 'SQLITE_CONSTRAINT');
    expect(sink.error).toHaveBeenCalledWith(
      `[QUERY ERROR] ${storageCredential}`,
      'SQLITE_CONSTRAINT'
    );
  });

  it('never prints the parameters of a project_member_api_key query', () => {
    const { sink, logger: sinkLogger, output } = createSink();
    const logger = new CustomDataSourceLogger(sinkLogger, 'all');
    const update = 'UPDATE `project_member_api_key` SET `keyHashParams` = ? WHERE `apiKeyId` = ?';

    logger.logQueryError('ER_LOCK_DEADLOCK', update, ['{"secretSha256":"key hash"}', 'pmk_1']);

    expect(output()).not.toContain('key hash');
    expect(sink.error).toHaveBeenCalledWith(`[QUERY ERROR] ${update}`, 'ER_LOCK_DEADLOCK');
  });

  it('prints the parameters of a query on another table', () => {
    const { sink, logger: sinkLogger } = createSink();
    const logger = new CustomDataSourceLogger(sinkLogger, ['error']);
    const insert = 'INSERT INTO `plugin_installation`(`id`) VALUES (?)';

    logger.logQueryError('ER_DUP_ENTRY', insert, ['installation-1']);

    expect(sink.error).toHaveBeenCalledWith(
      `[QUERY ERROR] ${insert} -- Parameters: ["installation-1"]`,
      'ER_DUP_ENTRY'
    );
  });
});

describe('createDataSourceOptions for MySQL', () => {
  // What mysql2 gets: TypeORM drops driver options that are not in `extra`.
  const driverOptions = async (options: DataSourceOptions) => {
    const { driver } = new DataSource(options);
    expect(driver).toBeInstanceOf(MysqlDriver);
    return (
      driver as unknown as {
        createConnectionOptions(options: object, credentials: object): object;
      }
    ).createConnectionOptions(options, options);
  };

  beforeEach(() => jest.mocked(warnMysqlWithoutTls).mockClear());

  it.each([
    ['off', {}, undefined],
    ['on', { DB_MYSQL_SSL: 'true' }, {}],
  ])('allows public key retrieval with TLS %s', async (_, env, ssl) => {
    const options = createDataSourceOptions(new ConfigService({ DB_TYPE: 'mysql', ...env }));

    await expect(driverOptions(options)).resolves.toMatchObject({ allowPublicKeyRetrieval: true });
    expect(warnMysqlWithoutTls).toHaveBeenCalledWith(ssl, 'DB_MYSQL_SSL', expect.anything());
  });
});
