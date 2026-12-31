import { Injectable } from '@nestjs/common';
import { BusinessViolationException } from '../../../../common/exceptions/business-violation.exception';
import { DataDestination } from '../../../entities/data-destination.entity';
import { DestinationCredentialUnavailableException } from '../../../exceptions/destination-credential-unavailable.exception';
import { AccessDecisionService, Action, EntityType } from '../../../services/access-decision';
import { ReportAccessService } from '../../../services/report-access.service';
import { ReportService } from '../../../services/report.service';
import type { ResolvedDestinationCredential } from '../../destination-credential-binding.service';
import { ReportTargetRequester } from '../../interfaces/data-destination-access-validator.interface';
import { GoogleSheetsApiAdapter } from '../adapters/google-sheets-api.adapter';
import { GoogleSheetsApiAdapterFactory } from '../adapters/google-sheets-api-adapter.factory';
import { GoogleSheetsConfigSchema } from '../schemas/google-sheets-config.schema';
import {
  DRIVE_UNAVAILABLE_CODE,
  GoogleSheetsRequesterAccessService,
  SpreadsheetAccess,
} from './google-sheets-requester-access.service';

// The caller locks the Destination, and a new report on it waits for that lock (50 s by default in MySQL).
const CHECK_LIMIT_MS = 30_000;

/**
 * Checks, before a Google Sheets Destination gets another Credential, that the
 * member may have its Google account write into the spreadsheets of their reports.
 */
@Injectable()
export class GoogleSheetsCredentialChangeValidator {
  constructor(
    private readonly accessDecisionService: AccessDecisionService,
    private readonly reportService: ReportService,
    private readonly reportAccessService: ReportAccessService,
    private readonly adapterFactory: GoogleSheetsApiAdapterFactory,
    private readonly requesterAccess: GoogleSheetsRequesterAccessService
  ) {}

  async validateReports(
    destination: DataDestination,
    candidate: ResolvedDestinationCredential,
    requester: ReportTargetRequester
  ): Promise<void> {
    const { projectId, userId, roles } = requester;
    const controlsCandidate = await this.accessDecisionService.canAccess(
      userId,
      roles,
      EntityType.CREDENTIAL,
      candidate.credentialId,
      Action.EDIT,
      projectId
    );
    if (controlsCandidate) return;

    const reports = await this.reportService.getAllByDestinationIdAndProjectId(
      destination.id,
      projectId
    );
    let client: { adapter: GoogleSheetsApiAdapter; driveCapable: boolean } | undefined;
    const accessBySpreadsheet = new Map<string, SpreadsheetAccess>();
    const deadline = Date.now() + CHECK_LIMIT_MS;
    for (const report of reports) {
      const config = GoogleSheetsConfigSchema.safeParse(report.destinationConfig);
      if (!config.success) continue;
      // Created counts too: a member can choose the spreadsheet and then leave the report's owners.
      const isOwnChoice =
        report.createdById === userId ||
        (await this.reportAccessService.canMutate(userId, roles, report.id, projectId));
      if (!isOwnChoice) continue;

      const { spreadsheetId } = config.data;
      client ??= await this.createClient(projectId, candidate);
      let access = accessBySpreadsheet.get(spreadsheetId);
      if (!access) {
        if (Date.now() > deadline) {
          throw new BusinessViolationException(
            'Google did not answer in time about all spreadsheets of your reports. Please try again, ' +
              'or ask a person who can edit the Credential to select it.',
            undefined,
            DRIVE_UNAVAILABLE_CODE
          );
        }
        access = await this.requesterAccess.accessInGoogle(client, spreadsheetId, requester);
        accessBySpreadsheet.set(spreadsheetId, access);
      }
      const refusal = await this.requesterAccess.refusal(access, config.data, {
        ...requester,
        reportId: report.id,
      });
      if (refusal) {
        throw new BusinessViolationException(
          `This Credential cannot be used for the report "${report.title}". ${refusal}`,
          undefined,
          'REPORT_SPREADSHEET_NOT_EDITABLE'
        );
      }
    }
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
