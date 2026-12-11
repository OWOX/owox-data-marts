import { RunType } from '../../../common/scheduler/shared/types';
import { UserProjectionDto } from '../../../idp/dto/domain/user-projection.dto';
import { DataMartRunStatus } from '../../enums/data-mart-run-status.enum';
import { DataMartRunType } from '../../enums/data-mart-run-type.enum';
import { DataMartRunInsightDefinition } from '../schemas/data-mart-run/data-mart-run-insight-definition.schema';
import { DataMartRunInsightTemplateDefinition } from '../schemas/data-mart-run/data-mart-run-insight-template-definition.schema';
import { DataMartRunReportDefinition } from '../schemas/data-mart-run/data-mart-run-report-definition.schema';
import { DataMartRunAiSourceDefinition } from '../schemas/data-mart-run/data-mart-run-ai-source-definition.schema';
import { DataMartDefinition } from '../schemas/data-mart-table-definitions/data-mart-definition';
import { DataQualityRunDetailsDto, DataQualitySummaryDto } from './data-quality.dto';

export class DataMartRunDto {
  constructor(
    public readonly id: string,
    public readonly status: DataMartRunStatus,
    public readonly type: DataMartRunType,
    public readonly runType: RunType,
    public readonly dataMartId: string,
    public readonly definitionRun: DataMartDefinition | null,
    public readonly reportId: string | null,
    public readonly reportDefinition: DataMartRunReportDefinition | null,
    public readonly insightId: string | null,
    public readonly insightDefinition: DataMartRunInsightDefinition | null,
    public readonly insightTemplateId: string | null,
    public readonly insightTemplateDefinition: DataMartRunInsightTemplateDefinition | null,
    public readonly aiSourceDefinition: DataMartRunAiSourceDefinition | null,
    public readonly logs: string[] | null,
    public readonly errors: string[] | null,
    public readonly createdAt: Date,
    public readonly startedAt: Date | null,
    public readonly finishedAt: Date | null,
    public readonly createdByUser: UserProjectionDto | null,
    public readonly additionalParams: Record<string, unknown> | null,
    public readonly qualitySummary: DataQualitySummaryDto | null = null,
    public readonly dataQuality: DataQualityRunDetailsDto | null = null,
    public readonly loaded: boolean = false
  ) {}
}
