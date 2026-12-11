import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UiTrigger } from '../../common/scheduler/shared/entities/ui-trigger.entity';
import { AuthorizationContext } from '../../idp';
import { AccessDecisionService, Action, EntityType } from './access-decision';
import { UiTriggerService } from '../../common/scheduler/shared/ui-trigger.service';
import { TriggerStatus } from '../../common/scheduler/shared/entities/trigger-status';
import { SchemaActualizeTrigger } from '../entities/schema-actualize-trigger.entity';
import { SchemaActualizeResponseApiDto } from '../dto/presentation/schema-actualize-response-api.dto';

@Injectable()
export class SchemaActualizeTriggerService extends UiTriggerService<SchemaActualizeResponseApiDto> {
  protected override readonly ownerOnly = true;

  constructor(
    @InjectRepository(SchemaActualizeTrigger)
    triggerRepository: Repository<SchemaActualizeTrigger>,
    private readonly accessDecisionService: AccessDecisionService
  ) {
    super(triggerRepository);
  }

  protected override canRead(
    trigger: UiTrigger<SchemaActualizeResponseApiDto>,
    context: AuthorizationContext
  ): Promise<boolean> {
    return this.accessDecisionService.canAccess(
      context.userId,
      context.roles ?? [],
      EntityType.DATA_MART,
      (trigger as SchemaActualizeTrigger).dataMartId,
      Action.SEE,
      context.projectId
    );
  }

  async createTrigger(userId: string, projectId: string, dataMartId: string): Promise<string> {
    const trigger = new SchemaActualizeTrigger();
    trigger.userId = userId;
    trigger.projectId = projectId;
    trigger.dataMartId = dataMartId;
    trigger.isActive = true;
    trigger.status = TriggerStatus.IDLE;

    const saved = await this.triggerRepository.save(trigger);
    return saved.id;
  }
}
