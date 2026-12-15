import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { OwoxEventDispatcher } from '../../common/event-dispatcher/owox-event-dispatcher';
import { TriggerStatus } from '../../common/scheduler/shared/entities/trigger-status';
import { UiTrigger } from '../../common/scheduler/shared/entities/ui-trigger.entity';
import { AuthorizationContext } from '../../idp';
import { AccessDecisionService, Action, EntityType } from './access-decision';
import { UiTriggerService } from '../../common/scheduler/shared/ui-trigger.service';
import { InsightArtifactSqlPreviewTriggerResponseApiDto } from '../dto/presentation/insight-artifact-sql-preview-trigger-response-api.dto';
import { InsightArtifactSqlPreviewTrigger } from '../entities/insight-artifact-sql-preview-trigger.entity';
import { InsightArtifactSqlPreviewRequestedEvent } from '../events/insight-artifact-sql-preview-requested.event';

@Injectable()
export class InsightArtifactSqlPreviewTriggerService extends UiTriggerService<InsightArtifactSqlPreviewTriggerResponseApiDto> {
  protected override readonly ownerOnly = true;

  constructor(
    @InjectRepository(InsightArtifactSqlPreviewTrigger)
    triggerRepository: Repository<InsightArtifactSqlPreviewTrigger>,
    private readonly accessDecisionService: AccessDecisionService,
    private readonly eventDispatcher: OwoxEventDispatcher
  ) {
    super(triggerRepository);
  }

  protected override canRead(
    trigger: UiTrigger<InsightArtifactSqlPreviewTriggerResponseApiDto>,
    context: AuthorizationContext
  ): Promise<boolean> {
    return this.accessDecisionService.canAccess(
      context.userId,
      context.roles ?? [],
      EntityType.DATA_MART,
      (trigger as InsightArtifactSqlPreviewTrigger).dataMartId,
      Action.SEE,
      context.projectId
    );
  }

  async createTrigger(
    userId: string,
    projectId: string,
    dataMartId: string,
    insightArtifactId: string,
    sql?: string
  ): Promise<string> {
    const trigger = new InsightArtifactSqlPreviewTrigger();
    trigger.userId = userId;
    trigger.projectId = projectId;
    trigger.dataMartId = dataMartId;
    trigger.insightArtifactId = insightArtifactId;
    trigger.sql = sql;
    trigger.isActive = true;
    trigger.status = TriggerStatus.IDLE;

    const saved = await this.triggerRepository.save(trigger);
    this.eventDispatcher.publishExternalSafely(
      new InsightArtifactSqlPreviewRequestedEvent({
        projectId,
        dataMartId,
        userId,
        insightArtifactId,
        triggerId: saved.id,
      })
    );

    return saved.id;
  }
}
