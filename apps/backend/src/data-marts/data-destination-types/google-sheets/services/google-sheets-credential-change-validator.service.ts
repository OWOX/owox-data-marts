import { Injectable, Logger } from '@nestjs/common';
import { runWithConcurrency } from '@owox/internal-helpers';
import { BusinessViolationException } from '../../../../common/exceptions/business-violation.exception';
import { IdpProjectionsFacade } from '../../../../idp/facades/idp-projections.facade';
import { DataDestination } from '../../../entities/data-destination.entity';
import type { Report } from '../../../entities/report.entity';
import { DestinationCredentialUnavailableException } from '../../../exceptions/destination-credential-unavailable.exception';
import { AccessDecisionService, Action, EntityType } from '../../../services/access-decision';
import { ReportService } from '../../../services/report.service';
import type { ResolvedDestinationCredential } from '../../destination-credential-binding.service';
import { ReportTargetRequester } from '../../interfaces/data-destination-access-validator.interface';
import { GoogleSheetsApiAdapterFactory } from '../adapters/google-sheets-api-adapter.factory';
import { GoogleSheetsConfigSchema } from '../schemas/google-sheets-config.schema';
import {
  DRIVE_UNAVAILABLE_CODE,
  GoogleSheetsRequesterAccessService,
} from './google-sheets-requester-access.service';

// The caller locks the Destination, and a report save on it waits for that lock (50 s by default in
// MySQL). The last requests to Google can take 20 s more.
const CHECK_LIMIT_MS = 20_000;
const GOOGLE_CONCURRENCY = 10;

/** A person who must be able to edit the spreadsheet of a report. */
interface ReportCheck {
  report: Report;
  target: { spreadsheetId: string; sheetId: number };
  person: ReportTargetRequester;
}

/**
 * Checks, before a Google Sheets Destination gets another Credential, that its Google account
 * may write into the spreadsheets of the Destination's reports. The member answers for the reports
 * that they created, own or can change; the creator and the owners answer for the other reports.
 */
@Injectable()
export class GoogleSheetsCredentialChangeValidator {
  private readonly logger = new Logger(GoogleSheetsCredentialChangeValidator.name);

  constructor(
    private readonly accessDecisionService: AccessDecisionService,
    private readonly reportService: ReportService,
    private readonly idpProjectionsFacade: IdpProjectionsFacade,
    private readonly adapterFactory: GoogleSheetsApiAdapterFactory,
    private readonly requesterAccess: GoogleSheetsRequesterAccessService
  ) {}

  async validateReports(
    destination: DataDestination,
    candidate: ResolvedDestinationCredential,
    requester: ReportTargetRequester
  ): Promise<void> {
    const { projectId, userId } = requester;
    if (await this.controls(candidate, requester)) return;

    const deadline = Date.now() + CHECK_LIMIT_MS;
    const found = await this.checksFor(destination.id, requester);
    const people = new Map(found.map(({ person }) => [person.userId, person]));
    for (const person of people.values()) {
      if (person !== requester && (await this.controls(candidate, person))) {
        people.delete(person.userId);
      }
    }
    const checks = found.filter(({ person }) => people.has(person.userId));
    if (checks.length === 0) return;

    const client = await this.createClient(projectId, candidate);
    const keyOf = ({ target, person }: ReportCheck) => `${person.userId} ${target.spreadsheetId}`;
    const questions = [...new Map(checks.map(check => [keyOf(check), check])).values()];
    const answers = await runWithConcurrency(questions, GOOGLE_CONCURRENCY, async question => {
      this.assertInTime(deadline);
      const { target, person } = question;
      return this.requesterAccess.accessInGoogle(client, target.spreadsheetId, person);
    });
    const accessByKey = new Map(questions.map((question, i) => [keyOf(question), answers[i]]));

    for (const check of checks) {
      this.assertInTime(deadline);
      const { report, target, person } = check;
      const refusal = await this.requesterAccess.refusal(accessByKey.get(keyOf(check))!, target, {
        ...person,
        reportId: report.id,
      });
      if (!refusal) continue;
      this.logger.warn(
        `Credential ${candidate.credentialId} refused for report ${report.id}: user ${person.userId} may not write into its spreadsheet`
      );
      throw new BusinessViolationException(
        person.userId === userId
          ? `This Credential cannot be used for the report "${report.title}". ${refusal}`
          : // Without the title and the email: the member may not see this report.
            'This Credential cannot be used for a report of another member: Google does not show ' +
              'that they can edit its spreadsheet. Ask a person who can edit the Credential to select it.',
        undefined,
        'REPORT_SPREADSHEET_NOT_EDITABLE'
      );
    }
  }

  /** A person who can edit the Credential may write with it into any spreadsheet. */
  private controls(
    { credentialId }: ResolvedDestinationCredential,
    { projectId, userId, roles }: ReportTargetRequester
  ): Promise<boolean> {
    return this.accessDecisionService.canAccess(
      userId,
      roles,
      EntityType.CREDENTIAL,
      credentialId,
      Action.EDIT,
      projectId
    );
  }

  /** The reports of the member first: they can fix those themselves. */
  private async checksFor(
    destinationId: string,
    requester: ReportTargetRequester
  ): Promise<ReportCheck[]> {
    const { projectId, userId, roles } = requester;
    const reports = await this.reportService.getAllByDestinationIdAndProjectId(
      destinationId,
      projectId
    );
    const canEditDataMart = await this.accessDecisionService.canAccessMany(
      userId,
      roles,
      EntityType.DATA_MART,
      [...new Set(reports.map(report => report.dataMart.id))],
      Action.EDIT,
      projectId
    );

    const own: ReportCheck[] = [];
    const others: Omit<ReportCheck, 'person'>[] = [];
    for (const report of reports) {
      const config = GoogleSheetsConfigSchema.safeParse(report.destinationConfig);
      if (!config.success) continue;
      const target = config.data;
      // Created counts too: a member can choose the spreadsheet and then leave the report's owners.
      const isOwn =
        report.createdById === userId ||
        report.ownerIds.includes(userId) ||
        canEditDataMart.get(report.dataMart.id);
      if (isOwn) own.push({ report, target, person: requester });
      else others.push({ report, target });
    }
    if (others.length === 0) return own;

    const members = new Map(
      (await this.idpProjectionsFacade.getProjectMembers(projectId))
        .filter(member => !member.isOutbound)
        .map(member => [member.userId, member])
    );
    return own.concat(
      others.flatMap(other => {
        const people = [...new Set([other.report.createdById, ...other.report.ownerIds])];
        // A person who left the project cannot run the report.
        const current = people.filter(id => members.has(id));
        return (current.length > 0 ? current : people).map(id => {
          const member = members.get(id);
          const person = {
            projectId,
            userId: id,
            roles: member ? [member.role] : [],
            email: member?.email,
          };
          return { ...other, person };
        });
      })
    );
  }

  private assertInTime(deadline: number): void {
    if (Date.now() <= deadline) return;
    throw new BusinessViolationException(
      'OWOX could not check all reports of this Destination in time. ' +
        'Ask a person who can edit the Credential to select it.',
      undefined,
      DRIVE_UNAVAILABLE_CODE
    );
  }

  private async createClient(projectId: string, candidate: ResolvedDestinationCredential) {
    try {
      return await this.adapterFactory.createForCandidate(projectId, candidate);
    } catch (error) {
      if (error instanceof DestinationCredentialUnavailableException && error.reauthRequired) {
        // The original text reads as if the current Credential of the Destination were broken.
        throw new DestinationCredentialUnavailableException(
          'The selected Credential must be reconnected before this Destination can use it.',
          true
        );
      }
      throw error;
    }
  }
}
