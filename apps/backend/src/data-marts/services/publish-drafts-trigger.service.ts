import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UiTrigger } from '../../common/scheduler/shared/entities/ui-trigger.entity';
import { AuthorizationContext } from '../../idp';
import { AccessDecisionService, Action, EntityType } from './access-decision';
import { UiTriggerService } from '../../common/scheduler/shared/ui-trigger.service';
import { TriggerStatus } from '../../common/scheduler/shared/entities/trigger-status';
import { PublishDraftsTrigger } from '../entities/publish-drafts-trigger.entity';
import { PublishDataStorageDraftsResponseApiDto } from '../dto/presentation/publish-data-storage-drafts-response-api.dto';

@Injectable()
export class PublishDraftsTriggerService extends UiTriggerService<PublishDataStorageDraftsResponseApiDto> {
  protected override readonly ownerOnly = true;

  constructor(
    @InjectRepository(PublishDraftsTrigger)
    triggerRepository: Repository<PublishDraftsTrigger>,
    private readonly accessDecisionService: AccessDecisionService
  ) {
    super(triggerRepository);
  }

  protected override canRead(
    trigger: UiTrigger<PublishDataStorageDraftsResponseApiDto>,
    context: AuthorizationContext
  ): Promise<boolean> {
    return this.accessDecisionService.canAccess(
      context.userId,
      context.roles ?? [],
      EntityType.STORAGE,
      (trigger as PublishDraftsTrigger).dataStorageId,
      Action.SEE,
      context.projectId
    );
  }

  async createTrigger(userId: string, projectId: string, dataStorageId: string): Promise<string> {
    const trigger = new PublishDraftsTrigger();
    trigger.userId = userId;
    trigger.projectId = projectId;
    trigger.dataStorageId = dataStorageId;
    trigger.isActive = true;
    trigger.status = TriggerStatus.IDLE;

    const saved = await this.triggerRepository.save(trigger);
    return saved.id;
  }
}
