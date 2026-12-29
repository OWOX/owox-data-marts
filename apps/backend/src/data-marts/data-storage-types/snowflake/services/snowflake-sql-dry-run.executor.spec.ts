import { SnowflakeAuthMethod } from '../enums/snowflake-auth-method.enum';
import { SnowflakeDataMartValidator } from './snowflake-datamart.validator';
import { SnowflakeSqlDryRunExecutor } from './snowflake-sql-dry-run.executor';

describe('Snowflake dry run', () => {
  const credentials = {
    authMethod: SnowflakeAuthMethod.PASSWORD,
    username: 'u',
    password: 'p',
  } as never;
  const config = { account: 'a', warehouse: 'w' } as never;
  const setup = (plan: Promise<unknown>) => {
    const adapter = {
      executeDryRunQuery: jest.fn(() => plan),
      destroy: jest.fn().mockRejectedValue(new Error('already closed')),
    };
    const factory = { create: () => adapter } as never;
    const queryBuilder = { buildQuery: () => 'SELECT 1' } as never;
    return {
      adapter,
      dryRun: () =>
        new SnowflakeSqlDryRunExecutor(factory).execute(credentials, config, 'SELECT 1'),
      validate: () =>
        new SnowflakeDataMartValidator(factory, queryBuilder).validate(
          { sqlQuery: 'SELECT 1' } as never,
          config,
          credentials
        ),
    };
  };
  const plan = { GlobalStats: { bytesAssigned: 10 } };

  it.each(['dryRun', 'validate'] as const)('%s closes the connection after a plan', async name => {
    const { adapter, [name]: run } = setup(Promise.resolve(plan));

    await run();

    expect(adapter.destroy).toHaveBeenCalledTimes(1);
  });

  it.each(['dryRun', 'validate'] as const)('%s closes it after a failed plan', async name => {
    const { adapter, [name]: run } = setup(Promise.reject(new Error('syntax error')));

    expect(JSON.stringify(await run())).toContain('syntax error');

    expect(adapter.destroy).toHaveBeenCalledTimes(1);
  });
});
