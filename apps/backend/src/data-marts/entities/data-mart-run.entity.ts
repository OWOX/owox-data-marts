import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
  type Relation,
} from 'typeorm';
import { CreatorAwareEntity } from './creator-aware-entity.interface';
import { DataMart } from './data-mart.entity';
import { DataMartRunStatus } from '../enums/data-mart-run-status.enum';
import { DataMartDefinition } from '../dto/schemas/data-mart-table-definitions/data-mart-definition';
import { RunType } from '../../common/scheduler/shared/types';
import { DataMartRunType } from '../enums/data-mart-run-type.enum';
import { DataMartRunReportDefinition } from '../dto/schemas/data-mart-run/data-mart-run-report-definition.schema';
import { DataMartRunInsightDefinition } from '../dto/schemas/data-mart-run/data-mart-run-insight-definition.schema';
import { DataMartRunInsightTemplateDefinition } from '../dto/schemas/data-mart-run/data-mart-run-insight-template-definition.schema';
import { DataMartRunAiSourceDefinition } from '../dto/schemas/data-mart-run/data-mart-run-ai-source-definition.schema';
import { createZodTransformer } from '../../common/zod/zod-transformer';
import {
  DataQualityRunSnapshot,
  DataQualityRunSnapshotSchema,
  DataQualityStoredCheckResult,
  DataQualityStoredCheckResultsSchema,
  DataQualitySummary,
  DataQualitySummarySchema,
} from '../dto/schemas/data-quality/data-quality-run.schema';

@Entity()
export class DataMartRun implements CreatorAwareEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => DataMart)
  @JoinColumn()
  dataMart: Relation<DataMart>;

  @Column()
  dataMartId: string;

  @Column({ type: 'varchar' })
  type: DataMartRunType;

  @Column({ type: 'json', nullable: true })
  definitionRun: DataMartDefinition | null;

  @Column({ type: 'varchar', nullable: true })
  insightId?: string | null;

  @Column({ type: 'json', nullable: true })
  insightDefinition?: DataMartRunInsightDefinition | null;

  @Column({ type: 'varchar', nullable: true })
  insightTemplateId?: string | null;

  @Column({ type: 'json', nullable: true })
  insightTemplateDefinition?: DataMartRunInsightTemplateDefinition | null;

  @Column({ type: 'json', nullable: true })
  aiSourceDefinition?: DataMartRunAiSourceDefinition | null;

  @Column({ type: 'varchar', nullable: true })
  reportId?: string | null;

  @Column({ type: 'json', nullable: true })
  reportDefinition?: DataMartRunReportDefinition | null;

  @Column({ type: 'varchar' })
  status: DataMartRunStatus;

  @Column({ nullable: true })
  createdById?: string;

  @Column({ type: 'varchar' })
  runType: RunType;

  @Column({ type: 'json', nullable: true })
  logs?: string[] | null;

  @Column({ type: 'json', nullable: true })
  errors?: string[] | null;

  @Column({ type: 'boolean', default: false })
  loaded: boolean;

  @CreateDateColumn()
  createdAt: Date;

  @Column({ type: 'datetime', nullable: true })
  startedAt?: Date | null;

  @Column({ type: 'datetime', nullable: true })
  finishedAt?: Date | null;

  @Column({ type: 'json', nullable: true })
  additionalParams?: Record<string, unknown> | null;

  @Column({
    type: 'json',
    nullable: true,
    select: false,
    transformer: createZodTransformer<DataQualityRunSnapshot | null>(
      DataQualityRunSnapshotSchema,
      false
    ),
  })
  dataQualitySnapshot?: DataQualityRunSnapshot | null;

  @Column({
    type: 'json',
    nullable: true,
    transformer: createZodTransformer<DataQualitySummary | null>(DataQualitySummarySchema, false),
  })
  dataQualitySummary?: DataQualitySummary | null;

  @Column({
    type: 'json',
    nullable: true,
    select: false,
    transformer: createZodTransformer<DataQualityStoredCheckResult[] | null>(
      DataQualityStoredCheckResultsSchema,
      false
    ),
  })
  dataQualityResults?: DataQualityStoredCheckResult[] | null;
}
