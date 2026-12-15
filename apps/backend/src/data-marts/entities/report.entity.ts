import {
  BeforeInsert,
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
  type Relation,
} from 'typeorm';
import { v5 as uuidv5 } from 'uuid';
import { createZodTransformer } from '../../common/zod/zod-transformer';
import {
  DataDestinationConfig,
  DataDestinationConfigSchema,
} from '../data-destination-types/data-destination-config.type';
import {
  ReportColumnConfig,
  ReportColumnConfigSchema,
} from '../dto/schemas/report-column-config.schema';
import { FilterConfig, FilterConfigSchema } from '../dto/schemas/filter-config.schema';
import { SortConfig, SortConfigSchema } from '../dto/schemas/sort-config.schema';
import {
  AggregationConfig,
  AggregationConfigSchema,
} from '../dto/schemas/aggregation-config.schema';
import { DateTruncConfig, DateTruncConfigSchema } from '../dto/schemas/date-trunc-config.schema';
import {
  UniqueCountConfig,
  UniqueCountConfigSchema,
} from '../dto/schemas/unique-count-config.schema';
import {
  AutoAggregationOptOut,
  AutoAggregationOptOutSchema,
} from '../dto/schemas/auto-aggregation-opt-out.schema';
import { DataDestinationType } from '../data-destination-types/enums/data-destination-type.enum';
import { ReportRunStatus } from '../enums/report-run-status.enum';
import { CreatorAwareEntity } from './creator-aware-entity.interface';
import { DataDestination } from './data-destination.entity';
import { DataMart } from './data-mart.entity';
import { ReportOwner } from './report-owner.entity';

const REPORT_ID_NAMESPACE = '550e8400-e29b-41d4-a716-446655440000';

@Entity()
@Index('idx_report_search_by_mart', ['dataMart', 'createdAt', 'id'])
@Index('idx_report_search_by_destination', ['dataDestination', 'createdAt', 'id'])
export class Report implements CreatorAwareEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  title: string;

  @ManyToOne(() => DataMart, { eager: true, cascade: true })
  @JoinColumn()
  dataMart: Relation<DataMart>;

  @ManyToOne(() => DataDestination, { eager: true, cascade: true })
  @JoinColumn()
  dataDestination: Relation<DataDestination>;

  @Column({
    type: 'json',
    transformer: createZodTransformer<DataDestinationConfig>(DataDestinationConfigSchema),
  })
  destinationConfig: DataDestinationConfig;

  @Column({
    type: 'json',
    nullable: true,
    default: null,
    transformer: createZodTransformer<ReportColumnConfig>(ReportColumnConfigSchema, false),
  })
  columnConfig?: ReportColumnConfig;

  @Column({
    type: 'json',
    nullable: true,
    default: null,
    transformer: createZodTransformer<FilterConfig>(FilterConfigSchema, false),
  })
  filterConfig?: FilterConfig;

  @Column({
    type: 'json',
    nullable: true,
    default: null,
    transformer: createZodTransformer<SortConfig>(SortConfigSchema, false),
  })
  sortConfig?: SortConfig;

  @Column({
    type: 'int',
    nullable: true,
    default: null,
  })
  limitConfig?: number | null;

  @Column({
    type: 'json',
    nullable: true,
    default: null,
    transformer: createZodTransformer<AggregationConfig>(AggregationConfigSchema, false),
  })
  aggregationConfig?: AggregationConfig;

  @Column({
    type: 'json',
    nullable: true,
    default: null,
    transformer: createZodTransformer<DateTruncConfig>(DateTruncConfigSchema, false),
  })
  dateTruncConfig?: DateTruncConfig;

  @Column({
    type: 'json',
    nullable: true,
    default: null,
    transformer: createZodTransformer<UniqueCountConfig>(UniqueCountConfigSchema, false),
  })
  uniqueCountConfig?: UniqueCountConfig;

  @Column({
    type: 'json',
    nullable: true,
    default: null,
    transformer: createZodTransformer<AutoAggregationOptOut>(AutoAggregationOptOutSchema, false),
  })
  autoAggregationOptOut?: AutoAggregationOptOut;

  @Column({ type: 'varchar', nullable: true })
  runAfterConnectorRunById?: string | null;

  @Column({ nullable: true })
  lastRunAt?: Date;

  @Column({ type: 'varchar', nullable: true })
  lastRunStatus?: ReportRunStatus;

  @Column({ type: 'text', nullable: true })
  lastRunError?: string;

  @Column({ default: 0 })
  runsCount: number;

  @Column()
  createdById: string;

  @OneToMany(() => ReportOwner, owner => owner.report)
  owners: ReportOwner[];

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  modifiedAt: Date;

  // Only softDelete/restore may change lifecycle state, never a stale entity save.
  @DeleteDateColumn({ type: 'datetime', nullable: true, update: false })
  deletedAt?: Date | null;

  /**
   * Version number for optimistic locking. This helps prevent concurrent modifications to the same report.
   */
  @VersionColumn()
  version: number;

  /**
   * Generates the report ID before inserting into the database.
   *
   * For Looker Studio destinations, generates a deterministic UUID v5 based on the combination
   * of DataMart ID and DataDestination ID. This ensures that the same DataMart + DataDestination
   * combination always produces the same report ID, allowing only one report per combination.
   *
   * For other destination types (Google Sheets), relies on TypeORM's @PrimaryGeneratedColumn
   * to automatically generate a random UUID, allowing multiple reports per combination.
   *
   * @returns {void}
   */
  @BeforeInsert()
  generateId(): void {
    if (this.dataDestination.type === DataDestinationType.LOOKER_STUDIO) {
      const name = `${this.dataMart.id}:${this.dataDestination.id}`;
      this.id = uuidv5(name, REPORT_ID_NAMESPACE);
      this.title = '';
    }
    // For other types, use automatic generation via @PrimaryGeneratedColumn
  }

  get ownerIds(): string[] {
    return (this.owners ?? []).map(o => o.userId);
  }

  isEmailBasedDestination(): boolean {
    return this.dataDestination.isEmailBased();
  }
}
