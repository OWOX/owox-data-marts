import { Readable } from 'node:stream';
import { SqlRunBatch } from '../../../dto/domain/sql-run-batch.dto';
import { SnowflakeAuthMethod } from '../enums/snowflake-auth-method.enum';
import { SnowflakeSqlRunExecutor } from './snowflake-sql-run.executor';

describe('SnowflakeSqlRunExecutor', () => {
  const setup = (total: number, failAt?: number) => {
    let produced = 0;
    const stream = new Readable({
      objectMode: true,
      highWaterMark: 10,
      read() {
        if (produced === failAt) this.emit('error', new Error('chunk download failed'));
        else if (produced === total) this.push(null);
        else this.push({ ID: ++produced });
      },
    });
    const adapter = {
      executeQuery: jest.fn().mockResolvedValue({
        queryId: 'q1',
        metadata: { columns: [{ name: 'ID' }] },
        streamRows: () => stream,
      }),
      destroy: jest.fn().mockResolvedValue(undefined),
    };
    const executor = new SnowflakeSqlRunExecutor(
      { create: () => adapter } as never,
      { buildQuery: () => 'SELECT built' } as never
    );
    const run = (sql?: string) =>
      executor.execute<{ ID: number }>(
        { authMethod: SnowflakeAuthMethod.PASSWORD, username: 'u', password: 'p' } as never,
        { account: 'a', warehouse: 'w' } as never,
        {} as never,
        sql,
        { maxRowsPerBatch: 100 }
      );
    return { run, adapter, stream, produced: () => produced };
  };
  const collect = async (batches: AsyncIterable<SqlRunBatch<{ ID: number }>>) => {
    const result: SqlRunBatch<{ ID: number }>[] = [];
    for await (const batch of batches) result.push(batch);
    return result;
  };

  it.each([
    [250, [100, 100, 50]],
    [200, [100, 100, 0]],
  ])('returns every row of %i in batches', async (total, sizes) => {
    const { run, adapter } = setup(total);

    const batches = await collect(run('SELECT 1'));

    expect(batches.map(batch => batch.rows.length)).toEqual(sizes);
    expect(batches.flatMap(batch => batch.rows.map(row => row.ID))).toEqual(
      Array.from({ length: total }, (_, i) => i + 1)
    );
    expect(batches[0].columns).toEqual(['ID']);
    expect(adapter.destroy).toHaveBeenCalledTimes(1);
  });

  it('returns the columns of an empty result', async () => {
    const { run, adapter } = setup(0);

    expect(await collect(run())).toEqual([new SqlRunBatch([], null, ['ID'])]);
    expect(adapter.executeQuery.mock.calls[0][0]).toBe('SELECT built');
  });

  it('reads only the rows that the caller takes', async () => {
    const { run, adapter, stream, produced } = setup(1_000_000);

    for await (const batch of run('SELECT 1')) {
      expect(batch.rows).toHaveLength(100);
      break;
    }

    expect(produced()).toBeLessThan(200);
    expect(stream.destroyed).toBe(true);
    expect(adapter.destroy).toHaveBeenCalledTimes(1);
  });

  it('fails when the rows cannot be read to the end', async () => {
    const { run, adapter } = setup(250, 120);

    await expect(collect(run('SELECT 1'))).rejects.toThrow('chunk download failed');
    expect(adapter.destroy).toHaveBeenCalledTimes(1);
  });
});
