import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TriggerStatus } from '../../common/scheduler/shared/entities/trigger-status';
import { UiTrigger } from '../../common/scheduler/shared/entities/ui-trigger.entity';
import { AuthorizationContext } from '../../idp';
import { AccessDecisionService, Action, EntityType } from './access-decision';
import { UiTriggerService } from '../../common/scheduler/shared/ui-trigger.service';
import { AiRunTriggerResponseApiDto } from '../dto/presentation/ai-run-trigger-response-api.dto';
import { AiAssistantRunTrigger } from '../entities/ai-assistant-run-trigger.entity';

@Injectable()
export class AiAssistantRunTriggerService extends UiTriggerService<AiRunTriggerResponseApiDto> {
  protected override readonly ownerOnly = true;

  constructor(
    @InjectRepository(AiAssistantRunTrigger)
    triggerRepository: Repository<AiAssistantRunTrigger>,
    private readonly accessDecisionService: AccessDecisionService
  ) {
    super(triggerRepository);
  }

  protected override canRead(
    trigger: UiTrigger<AiRunTriggerResponseApiDto>,
    context: AuthorizationContext
  ): Promise<boolean> {
    return this.accessDecisionService.canAccess(
      context.userId,
      context.roles ?? [],
      EntityType.DATA_MART,
      (trigger as AiAssistantRunTrigger).dataMartId,
      Action.SEE,
      context.projectId
    );
  }

  async createTrigger(params: {
    userId: string;
    projectId: string;
    dataMartId: string;
    sessionId: string;
    userMessageId: string;
  }): Promise<string> {
    const trigger = new AiAssistantRunTrigger();
    trigger.userId = params.userId;
    trigger.projectId = params.projectId;
    trigger.dataMartId = params.dataMartId;
    trigger.sessionId = params.sessionId;
    trigger.userMessageId = params.userMessageId;
    trigger.isActive = true;
    trigger.status = TriggerStatus.IDLE;

    const saved = await this.triggerRepository.save(trigger);
    return saved.id;
  }

  async listBySession(params: {
    userId: string;
    projectId: string;
    dataMartId: string;
    sessionId: string;
  }): Promise<AiAssistantRunTrigger[]> {
    const { userId, projectId, dataMartId, sessionId } = params;
    return (this.triggerRepository as Repository<AiAssistantRunTrigger>).find({
      where: {
        userId,
        projectId,
        dataMartId,
        sessionId,
      },
      order: { createdAt: 'DESC' },
    });
  }
}
