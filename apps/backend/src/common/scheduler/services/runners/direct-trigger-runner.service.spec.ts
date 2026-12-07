import { QueryFailedError, Repository } from 'typeorm';
import { Trigger } from '../../shared/entities/trigger.entity';
import { TriggerStatus } from '../../shared/entities/trigger-status';
import { TriggerHandler } from '../../shared/trigger-handler.interface';
import { GracefulShutdownService } from '../graceful-shutdown.service';
import { SystemTimeService } from '../system-time.service';
import { DirectTriggerRunnerService } from './direct-trigger-runner.service';

const queryError = (message: string, driver: object = {}) =>
  new QueryFailedError('UPDATE', [], Object.assign(new Error(message), driver));

const deadlock = () =>
  queryError('Deadlock found when trying to get lock; try restarting transaction', {
    code: 'ER_LOCK_DEADLOCK',
    errno: 1213,
  });

describe('DirectTriggerRunnerService', () => {
  const isInShutdownMode = jest.fn().mockReturnValue(false);
  const shutdownService = {
    isInShutdownMode,
    registerActiveProcess: (id: string) => id,
    unregisterActiveProcess: jest.fn(),
  } as unknown as GracefulShutdownService;

  function setup(save: jest.Mock, handleTrigger: jest.Mock = jest.fn()) {
    const repository = { save, update: jest.fn().mockResolvedValue({ affected: 1 }) };
    const handler = {
      handleTrigger,
      getTriggerRepository: () => repository as unknown as Repository<Trigger>,
    } as unknown as TriggerHandler<Trigger>;
    const trigger = {
      id: 'trigger-1',
      version: 5,
      status: TriggerStatus.READY,
      onSuccess: jest.fn(),
      onError: jest.fn(),
    } as unknown as Trigger;
    const runner = new DirectTriggerRunnerService(
      handler,
      new SystemTimeService(),
      shutdownService
    );
    return { runner, repository, trigger };
  }

  it('returns a claimed trigger to IDLE when the PROCESSING update hits a deadlock', async () => {
    const handleTrigger = jest.fn();
    const { runner, repository, trigger } = setup(
      jest.fn().mockRejectedValue(deadlock()),
      handleTrigger
    );

    await runner.runTriggers([trigger]);

    expect(handleTrigger).not.toHaveBeenCalled();
    expect(repository.update).toHaveBeenCalledWith(
      { id: 'trigger-1', version: 5, status: TriggerStatus.READY },
      { status: TriggerStatus.IDLE, version: expect.any(Function) }
    );
    expect(trigger.onError).not.toHaveBeenCalled();
  });

  it('does not return the trigger to IDLE when the deadlock comes after the handler started', async () => {
    const { runner, repository, trigger } = setup(
      jest.fn().mockResolvedValue(undefined),
      jest.fn().mockRejectedValue(deadlock())
    );

    await runner.runTriggers([trigger]);

    expect(repository.update).not.toHaveBeenCalled();
    expect(trigger.onError).not.toHaveBeenCalled();
  });

  it('keeps the transient error quiet when the return to IDLE fails too', async () => {
    const { runner, repository, trigger } = setup(jest.fn().mockRejectedValue(deadlock()));
    repository.update.mockRejectedValue(deadlock());

    await expect(runner.runTriggers([trigger])).resolves.toBeUndefined();
    expect(repository.update).toHaveBeenCalledTimes(1);
    expect(trigger.onError).not.toHaveBeenCalled();
  });

  it('returns a claimed trigger to IDLE when the PROCESSING update hits a lock wait timeout', async () => {
    const lockWaitTimeout = queryError('Lock wait timeout exceeded; try restarting transaction', {
      code: 'ER_LOCK_WAIT_TIMEOUT',
      errno: 1205,
    });
    const { runner, repository, trigger } = setup(jest.fn().mockRejectedValue(lockWaitTimeout));

    await runner.runTriggers([trigger]);

    expect(repository.update).toHaveBeenCalledTimes(1);
    expect(trigger.onError).not.toHaveBeenCalled();
  });

  it('returns a claimed trigger to IDLE when the PROCESSING update hits a busy SQLite database', async () => {
    const busy = queryError('database is locked', { code: 'SQLITE_BUSY_SNAPSHOT' });
    const { runner, repository, trigger } = setup(jest.fn().mockRejectedValue(busy));

    await runner.runTriggers([trigger]);

    expect(repository.update).toHaveBeenCalledTimes(1);
    expect(trigger.onError).not.toHaveBeenCalled();
  });

  it('marks the trigger as failed when the handler throws a lock wait timeout', async () => {
    const lockWaitTimeout = queryError('Lock wait timeout exceeded; try restarting transaction', {
      code: 'ER_LOCK_WAIT_TIMEOUT',
      errno: 1205,
    });
    const { runner, repository, trigger } = setup(
      jest.fn().mockResolvedValue(undefined),
      jest.fn().mockRejectedValue(lockWaitTimeout)
    );

    await runner.runTriggers([trigger]);

    expect(repository.update).not.toHaveBeenCalled();
    expect(trigger.onError).toHaveBeenCalledTimes(1);
  });

  it('logs a warning when the return to IDLE changes no row', async () => {
    const { runner, repository, trigger } = setup(jest.fn().mockRejectedValue(deadlock()));
    repository.update.mockResolvedValue({ affected: 0 });
    const warn = jest.spyOn(runner['logger'], 'warn').mockImplementation();

    await runner.runTriggers([trigger]);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('was not returned to IDLE'));
  });

  it('marks the trigger as failed when a database error only mentions a version', async () => {
    const save = jest
      .fn()
      .mockRejectedValueOnce(
        queryError('You have an error in your SQL syntax; check your MySQL server version', {
          code: 'ER_PARSE_ERROR',
          errno: 1064,
        })
      )
      .mockResolvedValue(undefined);
    const { runner, repository, trigger } = setup(save);

    await runner.runTriggers([trigger]);

    expect(repository.update).not.toHaveBeenCalled();
    expect(trigger.onError).toHaveBeenCalledTimes(1);
  });

  it('returns a claimed trigger to IDLE when the application shuts down before it starts', async () => {
    isInShutdownMode.mockReturnValueOnce(true);
    const save = jest.fn();
    const { runner, repository, trigger } = setup(save);

    await runner.runTriggers([trigger]);

    expect(save).not.toHaveBeenCalled();
    expect(repository.update).toHaveBeenCalledWith(
      { id: 'trigger-1', version: 5, status: TriggerStatus.READY },
      { status: TriggerStatus.IDLE, version: expect.any(Function) }
    );
  });
});
