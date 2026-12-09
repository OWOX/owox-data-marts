import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SCHEDULER_FACADE, SchedulerFacade } from '../../common/scheduler/shared/scheduler.facade';
import { TriggerHandler } from '../../common/scheduler/shared/trigger-handler.interface';
import { DataMartScheduledTrigger } from '../entities/data-mart-scheduled-trigger.entity';
import { ScheduledTriggerProcessorFacade } from '../scheduled-trigger-types/facades/scheduled-trigger-processor.facade';
import { DataMartStatus } from '../enums/data-mart-status.enum';

@Injectable()
export class ScheduledTriggersHandlerService
  implements TriggerHandler<DataMartScheduledTrigger>, OnModuleInit
{
  private readonly logger = new Logger(ScheduledTriggersHandlerService.name);

  constructor(
    @InjectRepository(DataMartScheduledTrigger)
    private readonly repository: Repository<DataMartScheduledTrigger>,
    @Inject(SCHEDULER_FACADE)
    private readonly schedulerFacade: SchedulerFacade,
    private readonly processorFacade: ScheduledTriggerProcessorFacade
  ) {}

  async handleTrigger(
    trigger: DataMartScheduledTrigger,
    options?: { signal?: AbortSignal }
  ): Promise<void> {
    // A draft keeps its schedule; the trigger starts firing once the Data Mart is published.
    if (trigger.dataMart.status !== DataMartStatus.PUBLISHED) {
      this.logger.debug(
        `Skipping trigger ${trigger.type} ${trigger.id} of an unpublished data mart`
      );
      return;
    }
    try {
      this.logger.log(`Processing trigger ${trigger.type} ${trigger.id}`);
      await this.processorFacade.process(trigger, options?.signal);
      this.logger.log(`Trigger ${trigger.type} ${trigger.id} processed successfully`);
    } catch (error) {
      this.logger.error(`Error processing trigger ${trigger.type} ${trigger.id}`, error);
    }
  }

  getTriggerRepository(): Repository<DataMartScheduledTrigger> {
    return this.repository;
  }

  processingCronExpression(): string {
    return '* * * * *'; // every minute
  }

  stuckTriggerTimeoutSeconds(): number {
    return 60 * 60; // 1 hour
  }

  async onModuleInit(): Promise<void> {
    // Self-register with the scheduler facade
    await this.schedulerFacade.registerTriggerHandler(this);
  }
}
