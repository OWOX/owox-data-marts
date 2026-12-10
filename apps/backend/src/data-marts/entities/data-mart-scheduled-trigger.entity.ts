import { Column, Entity, JoinColumn, ManyToOne, type Relation } from 'typeorm';
import { ScheduledTrigger } from '../../common/scheduler/shared/entities/scheduled-trigger.entity';
import { createZodTransformer } from '../../common/zod/zod-transformer';
import { CreatorAwareEntity } from './creator-aware-entity.interface';
import { DataMart } from './data-mart.entity';
import { ScheduledTriggerType } from '../scheduled-trigger-types/enums/scheduled-trigger-type.enum';
import { DataMartStatus } from '../enums/data-mart-status.enum';
import {
  ScheduledTriggerConfig,
  ScheduledTriggerConfigSchema,
} from '../scheduled-trigger-types/scheduled-trigger-config.type';

/**
 * Entity representing a scheduled trigger for a data mart
 */
@Entity()
export class DataMartScheduledTrigger extends ScheduledTrigger implements CreatorAwareEntity {
  @Column({ type: 'varchar' })
  type: ScheduledTriggerType;

  @ManyToOne(() => DataMart, { eager: true })
  @JoinColumn()
  dataMart: Relation<DataMart>;

  @Column({
    type: 'json',
    transformer: createZodTransformer<ScheduledTriggerConfig>(ScheduledTriggerConfigSchema, false),
    nullable: true,
  })
  triggerConfig?: ScheduledTriggerConfig;

  @Column()
  createdById: string;

  /** A draft's trigger is skipped, not run: it moves to the next run without a last run. */
  onSuccess(lastRunTimestamp: Date) {
    if (this.dataMart && this.dataMart.status !== DataMartStatus.PUBLISHED) {
      this.scheduleNextRun(lastRunTimestamp);
      return;
    }
    super.onSuccess(lastRunTimestamp);
  }
}
