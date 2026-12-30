import { Logger } from '@nestjs/common';
import { DataStorageType } from '../../data-storage-types/enums/data-storage-type.enum';
import { SqlDryRunCommand } from '../../dto/domain/sql-dry-run.command';
import { SqlDryRunResult } from '../../dto/domain/sql-dry-run-result.dto';
import { SharedAgentContext } from '../ai-insights-types';
import { SqlAgent } from './sql.agent';
import { QueryRepairAction, SqlExecutionAgentInput, SqlExecutionStatus } from './types';

const TABLE = '`p.ds.orders`';
const ALLOWED_SQL = `SELECT id FROM ${TABLE} LIMIT 10`;
const OTHER_TABLE_SQL = 'SELECT id FROM `p.ds.salaries` LIMIT 10';
const DATA_MART_SQL = 'SELECT * FROM `p.ds.orders`';

describe('SqlAgent', () => {
  const shared = {
    projectId: 'project-1',
    dataMartId: 'data-mart-1',
    budgets: {},
  } as SharedAgentContext;

  const createAgent = (options: {
    built: string;
    repaired?: string[];
    dryRun?: (sql: string, dataMartId: string) => SqlDryRunResult;
    storageType?: DataStorageType;
    tableName?: string;
  }) => {
    const dryRun = options.dryRun ?? (() => SqlDryRunResult.success(5));
    const dryRunService = {
      run: jest.fn(async (command: SqlDryRunCommand) => dryRun(command.sql, command.dataMartId)),
    };
    const runService = {
      runRows: jest.fn(async function* (_command: { sql: string }) {
        yield { id: 1 };
      }),
    };
    const repairAgent = { run: jest.fn() };
    for (const sql of options.repaired ?? []) {
      repairAgent.run.mockResolvedValueOnce({ action: QueryRepairAction.RETRY_SQL, sql });
    }
    const advisorAgent = {
      run: jest.fn().mockResolvedValue({ sqlError: 'error', sqlErrorSuggestion: 'suggestion' }),
    };
    const agent = new SqlAgent(
      dryRunService as never,
      runService as never,
      { run: jest.fn().mockResolvedValue({ sql: options.built }) } as never,
      repairAgent as never,
      advisorAgent as never
    );
    const input = {
      prompt: 'How many orders?',
      plan: {},
      rawSchema: { storageType: options.storageType ?? DataStorageType.GOOGLE_BIGQUERY },
      fullyQualifiedTableName: options.tableName ?? TABLE,
    } as SqlExecutionAgentInput;

    return {
      run: (dataMartId = shared.dataMartId) => agent.run(input, { ...shared, dataMartId }),
      dryRunSqls: () => dryRunService.run.mock.calls.map(([command]) => command.sql),
      runSqls: () => runService.runRows.mock.calls.map(([command]) => command.sql),
      runService,
      repairAgent,
      advisorAgent,
    };
  };

  let warn: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => warn.mockRestore());

  it('checks, runs and returns the SQL without comments', async () => {
    const test = createAgent({ built: `${ALLOWED_SQL} -- newest first` });

    const result = await test.run();

    expect(result).toMatchObject({
      status: SqlExecutionStatus.OK,
      sql: ALLOWED_SQL,
      dryRunBytes: 5,
      rows: [{ id: 1 }],
    });
    expect(test.dryRunSqls()).toEqual([ALLOWED_SQL]);
    expect(test.runSqls()).toEqual([ALLOWED_SQL]);
  });

  it('repairs SQL that reads another table before it reaches the warehouse', async () => {
    const test = createAgent({ built: OTHER_TABLE_SQL, repaired: [ALLOWED_SQL] });

    const result = await test.run();

    expect(result.status).toBe(SqlExecutionStatus.OK);
    expect(test.dryRunSqls()).toEqual([ALLOWED_SQL]);
    expect(test.runSqls()).toEqual([ALLOWED_SQL]);
    expect(warn.mock.calls.map(([message]) => message)).toEqual([
      expect.stringMatching(
        /^The AI query of Data Mart data-mart-1 \(GOOGLE_BIGQUERY\) was refused: /
      ),
    ]);
    expect(warn.mock.calls[0][0]).not.toContain(TABLE);
    expect(test.repairAgent.run.mock.calls[0][0].attempts).toEqual([
      {
        sql: OTHER_TABLE_SQL,
        error: { kind: 'not_allowed', message: expect.stringContaining(TABLE) },
      },
    ]);
  });

  it('ends with an error when the repaired SQL reads another table too', async () => {
    const test = createAgent({ built: OTHER_TABLE_SQL, repaired: [OTHER_TABLE_SQL] });

    const result = await test.run();

    expect(result).toMatchObject({ status: SqlExecutionStatus.SQL_ERROR, rows: null });
    expect(test.dryRunSqls()).toEqual([]);
    expect(test.runService.runRows).not.toHaveBeenCalled();
    expect(test.advisorAgent.run.mock.calls[0][0].sqlStepError.kind).toBe('not_allowed');
  });

  it('checks the SQL that repairs an execution error', async () => {
    const test = createAgent({
      built: ALLOWED_SQL,
      repaired: [OTHER_TABLE_SQL, OTHER_TABLE_SQL],
    });
    test.runService.runRows.mockImplementationOnce(() => {
      throw new Error('Division by zero');
    });

    const result = await test.run();

    expect(result.status).toBe(SqlExecutionStatus.SQL_ERROR);
    expect(test.dryRunSqls()).toEqual([ALLOWED_SQL]);
    expect(test.runSqls()).toEqual([ALLOWED_SQL]);
  });

  it('keeps the error kind of an invalid dry run', async () => {
    const test = createAgent({
      built: ALLOWED_SQL,
      repaired: [ALLOWED_SQL],
      dryRun: () => SqlDryRunResult.failed('Unrecognized name: id'),
    });

    await test.run();

    expect(test.advisorAgent.run.mock.calls[0][0].sqlStepError).toMatchObject({
      kind: 'dry_run_error',
      message: 'Unrecognized name: id',
    });
  });

  describe('tables that the dry run reports', () => {
    const reports = (tables: string[]) => SqlDryRunResult.success(5, undefined, tables);

    it('runs SQL that reads only the tables of the Data Mart', async () => {
      const test = createAgent({
        built: ALLOWED_SQL,
        dryRun: sql =>
          reports(sql === DATA_MART_SQL ? ['p.ds.orders', 'p.ds.base'] : ['p.ds.orders']),
      });

      expect((await test.run()).status).toBe(SqlExecutionStatus.OK);
      expect(test.dryRunSqls()).toEqual([ALLOWED_SQL, DATA_MART_SQL]);
      expect(warn).not.toHaveBeenCalled();
    });

    it('refuses a table that the Data Mart does not read, and loads its tables once', async () => {
      const secondSql = `SELECT name FROM ${TABLE}`;
      const test = createAgent({
        built: ALLOWED_SQL,
        repaired: [secondSql],
        dryRun: sql =>
          reports(sql === DATA_MART_SQL ? ['p.ds.orders'] : ['p.ds.orders', 'p.ds.salaries']),
      });

      const result = await test.run();

      expect(result.status).toBe(SqlExecutionStatus.SQL_ERROR);
      expect(test.runService.runRows).not.toHaveBeenCalled();
      expect(test.dryRunSqls()).toEqual([ALLOWED_SQL, DATA_MART_SQL, secondSql]);
      const { error } = test.repairAgent.run.mock.calls[0][0].attempts[0];
      expect(error).toMatchObject({ kind: 'not_allowed', message: expect.stringContaining(TABLE) });
      expect(error.message).not.toContain('salaries');
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledWith(
        'The AI query of Data Mart data-mart-1 was refused: it reads 1 table(s) outside the Data Mart'
      );
    });

    it('loads the tables of each Data Mart that one agent answers for', async () => {
      const test = createAgent({
        built: ALLOWED_SQL,
        dryRun: (sql, dataMartId) =>
          reports(
            sql === DATA_MART_SQL && dataMartId === 'data-mart-2' ? ['p.ds.base'] : ['p.ds.orders']
          ),
        repaired: [ALLOWED_SQL],
      });

      expect((await test.run()).status).toBe(SqlExecutionStatus.OK);
      expect((await test.run('data-mart-2')).status).toBe(SqlExecutionStatus.SQL_ERROR);
      expect(test.runSqls()).toEqual([ALLOWED_SQL]);
    });

    it('runs the SQL with one warning when the tables of the Data Mart are unknown', async () => {
      const secondSql = `SELECT name FROM ${TABLE}`;
      const test = createAgent({
        built: ALLOWED_SQL,
        repaired: [secondSql],
        dryRun: sql =>
          sql === DATA_MART_SQL ? SqlDryRunResult.failed('No access') : reports(['p.ds.orders']),
      });
      test.runService.runRows.mockImplementationOnce(() => {
        throw new Error('Division by zero');
      });

      expect((await test.run()).status).toBe(SqlExecutionStatus.OK);
      expect(test.dryRunSqls()).toEqual([ALLOWED_SQL, DATA_MART_SQL, secondSql]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('No access'));
    });

    it('does one dry run when the Storage reports no tables', async () => {
      const sql = 'SELECT id FROM db.public.orders';
      const test = createAgent({
        built: sql,
        storageType: DataStorageType.AWS_REDSHIFT,
        tableName: 'db.public.orders',
      });

      expect((await test.run()).status).toBe(SqlExecutionStatus.OK);
      expect(test.dryRunSqls()).toEqual([sql]);
    });
  });
});
