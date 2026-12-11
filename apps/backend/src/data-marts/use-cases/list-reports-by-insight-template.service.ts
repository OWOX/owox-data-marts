import { Repository } from 'typeorm';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Report } from '../entities/report.entity';
import { ReportMapper } from '../mappers/report.mapper';
import { ReportDto } from '../dto/domain/report.dto';
import { ListReportsByInsightTemplateCommand } from '../dto/domain/list-reports-by-insight-template.command';
import { EmailConfigType } from '../data-destination-types/ee/email/schemas/email-config.schema';
import { TemplateSourceTypeEnum } from '../enums/template-source-type.enum';
import { UserProjectionsFetcherService } from '../services/user-projections-fetcher.service';
import { AccessDecisionService, EntityType, Action } from '../services/access-decision';
import { ReportAccessService } from '../services/report-access.service';
import { DataDestinationCredentialsResolver } from '../data-destination-types/data-destination-credentials-resolver.service';
import { resolveOwnerUsers } from '../utils/resolve-owner-users';

@Injectable()
export class ListReportsByInsightTemplateService {
  constructor(
    @InjectRepository(Report)
    private readonly reportRepository: Repository<Report>,
    private readonly mapper: ReportMapper,
    private readonly userProjectionsFetcherService: UserProjectionsFetcherService,
    private readonly accessDecisionService: AccessDecisionService,
    private readonly reportAccessService: ReportAccessService,
    private readonly credentialsResolver: DataDestinationCredentialsResolver
  ) {}

  async run(command: ListReportsByInsightTemplateCommand): Promise<ReportDto[]> {
    const canSeeDm = await this.accessDecisionService.canAccess(
      command.userId,
      command.roles,
      EntityType.DATA_MART,
      command.dataMartId,
      Action.SEE,
      command.projectId
    );
    if (!canSeeDm) {
      return [];
    }

    const reports = await this.reportRepository
      .createQueryBuilder('report')
      .leftJoinAndSelect('report.owners', 'owners')
      .leftJoinAndSelect('report.dataMart', 'dataMart')
      .leftJoinAndSelect('dataMart.storage', 'storage')
      .leftJoinAndSelect('report.dataDestination', 'dataDestination')
      .leftJoinAndSelect('dataDestination.credential', 'dataDestinationCredential')
      .where('dataMart.id = :dataMartId', { dataMartId: command.dataMartId })
      .andWhere('dataMart.projectId = :projectId', { projectId: command.projectId })
      .andWhere(`JSON_EXTRACT(report.destinationConfig, '$.type') = :type`, {
        type: EmailConfigType,
      })
      .andWhere(`JSON_EXTRACT(report.destinationConfig, '$.templateSource.type') = :sourceType`, {
        sourceType: TemplateSourceTypeEnum.INSIGHT_TEMPLATE,
      })
      .andWhere(
        `JSON_EXTRACT(report.destinationConfig, '$.templateSource.config.insightTemplateId') = :insightTemplateId`,
        {
          insightTemplateId: command.insightTemplateId,
        }
      )
      .getMany();

    const userProjectionsList = await this.userProjectionsFetcherService.fetchUserProjectionsList(
      reports.flatMap(report => [
        ...(report.createdById ? [report.createdById] : []),
        ...report.ownerIds,
      ])
    );
    const destinationSummaries = await this.credentialsResolver.summarize(
      command.projectId,
      command.userId,
      command.roles,
      reports.map(report => report.dataDestination)
    );

    return Promise.all(
      reports.map(async report => {
        const capabilities = await this.reportAccessService.computeCapabilitiesForReport(
          command.userId,
          command.roles,
          report,
          command.projectId
        );

        return this.mapper.toDomainDto(
          report,
          report.createdById ? (userProjectionsList.getByUserId(report.createdById) ?? null) : null,
          resolveOwnerUsers(report.ownerIds, userProjectionsList),
          capabilities,
          destinationSummaries
        );
      })
    );
  }
}
