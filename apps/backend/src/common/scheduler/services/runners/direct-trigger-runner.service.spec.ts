import { QueryFailedError, Repository } from 'typeorm';
import { Trigger } from '../../shared/entities/trigger.entity';
import { TriggerStatus } from '../../shared/entities/trigger-status';
import { TriggerHandler } from '../../shared/trigger-handler.interface';
import { GracefulShutdownService } from '../graceful-shutdown.service';
import { SystemTimeService } from '../system-time.service';
import { DirectTriggerRunnerService } from './direct-trigger-runner.service';

const deadlock = () =>
  new QueryFailedError(
    'UPDATE',
    [],
    new Error('Deadlock found when trying to get lock; try restarting transaction')
  );

describe('DirectTriggerRunnerService', () => {
  const shutdownService = {
    isInShutdownMode: () => false,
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
      { id: 'trigger-1', status: TriggerStatus.READY },
      expect.objectContaining({ status: TriggerStatus.IDLE })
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
    expect(trigger.onError).not.toHaveBeenCalled();
  });
});
