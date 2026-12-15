import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Repository } from 'typeorm';
import { AuthorizationContext } from '../../../idp';
import { TriggerStatus } from './entities/trigger-status';
import { UiTrigger } from './entities/ui-trigger.entity';

/**
 * Abstract service for managing UI triggers business logic.
 *
 * This class encapsulates all business logic related to UI triggers,
 * including fetching, status management, and lifecycle operations.
 *
 * @template UiResponseType The type of the response payload associated with the UI trigger.
 */
@Injectable()
export abstract class UiTriggerService<UiResponseType> {
  protected readonly logger: Logger;

  // True when the trigger's ID is never listed to other users; each trigger type must choose.
  protected abstract readonly ownerOnly: boolean;

  // True when the caller may see the data behind the trigger's parent entity.
  protected abstract canRead(
    trigger: UiTrigger<UiResponseType>,
    context: AuthorizationContext
  ): Promise<boolean>;

  protected constructor(
    protected readonly triggerRepository: Repository<UiTrigger<UiResponseType>>
  ) {
    this.logger = new Logger(this.constructor.name);
  }

  /**
   * Get trigger status by ID, scoped to the authenticated project.
   */
  async getTriggerStatus(triggerId: string, context: AuthorizationContext): Promise<TriggerStatus> {
    this.logger.debug(`Checking trigger status for trigger ${triggerId}`);
    const trigger = await this.getVisibleTrigger(triggerId, context);
    return trigger.status;
  }

  /**
   * Get trigger response and handle different status cases, scoped to the authenticated project.
   */
  async getTriggerResponse(
    triggerId: string,
    context: AuthorizationContext
  ): Promise<UiResponseType> {
    this.logger.debug(`Getting trigger response for trigger ${triggerId}`);
    const trigger = await this.getVisibleTrigger(triggerId, context);
    // Other readers follow the run; only the creator consumes the result.
    const isCreator = context.userId === trigger.userId;

    if (trigger.status === TriggerStatus.SUCCESS) {
      const response = trigger.uiResponse;
      if (isCreator) await this.triggerRepository.remove(trigger);
      return response;
    }

    if (trigger.status === TriggerStatus.ERROR) {
      const response = trigger.uiResponse;
      if (isCreator) await this.triggerRepository.remove(trigger);
      throw new BadRequestException(response);
    }

    if (trigger.status === TriggerStatus.CANCELLED) {
      if (isCreator) await this.triggerRepository.remove(trigger);
      throw new BadRequestException('Request was cancelled by user');
    }

    throw new HttpException('Trigger response is not ready', 408);
  }

  /**
   * Abort trigger run, scoped to the authenticated project and user.
   */
  async abortTriggerRun(triggerId: string, context: AuthorizationContext): Promise<void> {
    this.logger.debug(`Aborting trigger run for trigger ${triggerId}`);
    const trigger = await this.getTriggerById(triggerId, context.projectId);

    if (trigger.userId !== context.userId) {
      if (this.ownerOnly || !(await this.canRead(trigger, context))) {
        throw new NotFoundException(`Trigger with id ${triggerId} not found`);
      }
      throw new ForbiddenException('You are not allowed to cancel this trigger');
    }

    if (trigger.status === TriggerStatus.IDLE) {
      await this.triggerRepository.remove(trigger);
      return;
    }

    if (trigger.status === TriggerStatus.PROCESSING || trigger.status === TriggerStatus.READY) {
      trigger.status = TriggerStatus.CANCELLING;
      await this.triggerRepository.save(trigger);
      return;
    }

    if (trigger.status === TriggerStatus.SUCCESS) {
      this.logger.debug(
        `Trigger ${triggerId} already in final state ${trigger.status}, removing it`
      );
      await this.triggerRepository.remove(trigger);
      return;
    }

    throw new BadRequestException("Request can't be cancelled at current state");
  }

  private async getVisibleTrigger(
    id: string,
    context: AuthorizationContext
  ): Promise<UiTrigger<UiResponseType>> {
    const trigger = await this.getTriggerById(id, context.projectId);
    if (
      (this.ownerOnly && trigger.userId !== context.userId) ||
      !(await this.canRead(trigger, context))
    ) {
      throw new NotFoundException(`Trigger with id ${id} not found`);
    }
    return trigger;
  }

  /**
   * Get trigger by ID, scoped to the authenticated project.
   *
   * The `projectId` filter is the tenant boundary: a trigger that belongs to a
   * different project is treated as non-existent so callers cannot read, remove,
   * or abort triggers outside their project.
   */
  protected async getTriggerById(
    id: string,
    projectId: string
  ): Promise<UiTrigger<UiResponseType>> {
    // Fail closed when projectId is missing: TypeORM drops `undefined` keys from
    // the where clause, which would otherwise collapse the query to `{ id }` and
    // silently disable the tenant boundary.
    if (!projectId) {
      throw new NotFoundException(`Trigger with id ${id} not found`);
    }

    const trigger = await this.triggerRepository.findOne({
      where: { id, projectId },
    });
    if (!trigger) {
      throw new NotFoundException(`Trigger with id ${id} not found`);
    }
    return trigger;
  }
}
