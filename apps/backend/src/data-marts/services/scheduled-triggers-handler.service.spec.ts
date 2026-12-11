import { ScheduledTriggersHandlerService } from './scheduled-triggers-handler.service';
import { DataMartStatus } from '../enums/data-mart-status.enum';
import type { DataMartScheduledTrigger } from '../entities/data-mart-scheduled-trigger.entity';

describe('ScheduledTriggersHandlerService', () => {
  const createService = () => {
    const processorFacade = { process: jest.fn().mockResolvedValue(undefined) };
    const service = new ScheduledTriggersHandlerService(
      {} as never,
      {} as never,
      processorFacade as never
    );
    return { service, processorFacade };
  };

  const triggerOf = (status: DataMartStatus) =>
    ({
      id: 't-1',
      type: 'CONNECTOR_RUN',
      dataMart: { id: 'dm-1', status },
    }) as never as DataMartScheduledTrigger;

  it('processes a trigger of a published Data Mart', async () => {
    const { service, processorFacade } = createService();
    const trigger = triggerOf(DataMartStatus.PUBLISHED);

    await service.handleTrigger(trigger);

    expect(processorFacade.process).toHaveBeenCalledWith(trigger, undefined);
  });

  it('skips a trigger of a draft Data Mart until it is published', async () => {
    const { service, processorFacade } = createService();

    await service.handleTrigger(triggerOf(DataMartStatus.DRAFT));

    expect(processorFacade.process).not.toHaveBeenCalled();
  });
});
