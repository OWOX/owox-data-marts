import { Injectable, Logger } from '@nestjs/common';
import { castError } from '@owox/internal-helpers';
import { BusinessViolationException } from '../../../../common/exceptions/business-violation.exception';
import { IdpProjectionsFacade } from '../../../../idp/facades/idp-projections.facade';
import { DestinationCredentialUnavailableException } from '../../../exceptions/destination-credential-unavailable.exception';
import { AccessDecisionService, Action, EntityType } from '../../../services/access-decision';
import { ReportAccessService } from '../../../services/report-access.service';
import { ReportService } from '../../../services/report.service';
import { DestinationCredentialBindingService } from '../../destination-credential-binding.service';
import { ReportTargetRequester } from '../../interfaces/data-destination-access-validator.interface';
import { GoogleSheetsApiAdapter } from '../adapters/google-sheets-api.adapter';

const EDIT_ROLES = new Set(['owner', 'organizer', 'fileOrganizer', 'writer']);
export const DRIVE_UNAVAILABLE_CODE = 'GOOGLE_DRIVE_UNAVAILABLE';

export interface SpreadsheetRequester {
  projectId: string;
  userId?: string;
  roles: string[];
  /** Resolved through the identity provider when absent. */
  email?: string;
}

export interface SpreadsheetAccess {
  /** `unconfirmed`: Google does not tell whether the member can edit the file. */
  verdict: 'allowed' | 'refused' | 'unconfirmed';
  /** Google confirms that the link opens for the member. */
  canOpen: boolean;
  driveCapable: boolean;
  email?: string;
}

type GoogleAccess = Pick<SpreadsheetAccess, 'verdict' | 'canOpen'>;

/**
 * Whether a member may have OWOX write into a spreadsheet with the Destination's
 * Google account: they can edit the file in Google, OWOX created it for them,
 * or they control that Google account.
 */
@Injectable()
export class GoogleSheetsRequesterAccessService {
  private readonly logger = new Logger(GoogleSheetsRequesterAccessService.name);

  constructor(
    private readonly idpProjectionsFacade: IdpProjectionsFacade,
    private readonly accessDecisionService: AccessDecisionService,
    private readonly destinationCredentials: DestinationCredentialBindingService,
    private readonly reportService: ReportService,
    private readonly reportAccessService: ReportAccessService
  ) {}

  async check(
    client: { adapter: GoogleSheetsApiAdapter; driveCapable: boolean },
    destinationId: string,
    spreadsheetId: string,
    requester: SpreadsheetRequester
  ): Promise<SpreadsheetAccess> {
    const controlsAccount = await this.controlsGoogleAccount(destinationId, requester);
    try {
      const access = await this.accessInGoogle(client, spreadsheetId, requester);
      return controlsAccount ? { ...access, verdict: 'allowed' } : access;
    } catch (error) {
      const driveUnavailable =
        error instanceof BusinessViolationException && error.code === DRIVE_UNAVAILABLE_CODE;
      if (!controlsAccount || !driveUnavailable) throw error;
      return { verdict: 'allowed', canOpen: false, driveCapable: client.driveCapable };
    }
  }

  /**
   * The part of {@link check} that Google answers, whoever controls the account of the client.
   * Throws `GOOGLE_DRIVE_UNAVAILABLE` when Google cannot answer now, and another error when
   * Google does not accept the Credential.
   */
  async accessInGoogle(
    { adapter, driveCapable }: { adapter: GoogleSheetsApiAdapter; driveCapable: boolean },
    spreadsheetId: string,
    requester: SpreadsheetRequester
  ): Promise<SpreadsheetAccess> {
    const { userId } = requester;
    const email =
      requester.email?.trim() ||
      (userId
        ? ((await this.idpProjectionsFacade.getUserProjection(userId))?.email ?? undefined)
        : undefined);

    const access: GoogleAccess =
      email && driveCapable
        ? await this.askGoogle(adapter, spreadsheetId, email, userId)
        : { verdict: 'unconfirmed', canOpen: false };
    return { ...access, driveCapable, email };
  }

  /** The message for a member who must not have OWOX write into the sheet, if any. */
  async refusal(
    access: SpreadsheetAccess,
    { spreadsheetId, sheetId }: { spreadsheetId: string; sheetId: number },
    { projectId, userId, roles, reportId }: ReportTargetRequester
  ): Promise<string | undefined> {
    if (access.verdict === 'allowed') return undefined;
    if (access.verdict === 'refused') {
      return (
        `This Google spreadsheet is not shared with you (${access.email}) as an editor. ` +
        'Ask its owner to share it with you as an editor, or pick a spreadsheet that you can edit.'
      );
    }

    const otherReportIds = await this.reportService.findIdsByGoogleSheet(
      projectId,
      spreadsheetId,
      sheetId,
      reportId
    );
    for (const otherReportId of otherReportIds) {
      if (!(await this.reportAccessService.canMutate(userId, roles, otherReportId, projectId))) {
        return (
          'This sheet already has a report that you cannot change, and OWOX Data Marts cannot ' +
          'confirm that you can edit the spreadsheet. Pick another sheet.'
        );
      }
    }
    this.logger.log(
      `Edit access of user ${userId} to spreadsheet ${spreadsheetId} is not confirmed ` +
        `(Drive scope: ${access.driveCapable}, email known: ${!!access.email}); ` +
        `accepted as the target of a report, sheet ${sheetId}`
    );
    return undefined;
  }

  /** The person who connects a Google account may have another email in OWOX. */
  async controlsGoogleAccount(
    destinationId: string,
    { userId, roles, projectId }: SpreadsheetRequester
  ): Promise<boolean> {
    if (!userId) return false;
    // A member who may only use a Credential can still own a Destination with it.
    const credentialId = await this.destinationCredentials.boundCredentialIdOfDestination(
      projectId,
      destinationId
    );
    return this.accessDecisionService.canAccess(
      userId,
      roles,
      credentialId ? EntityType.CREDENTIAL : EntityType.DESTINATION,
      credentialId ?? destinationId,
      Action.EDIT,
      projectId
    );
  }

  private async askGoogle(
    adapter: GoogleSheetsApiAdapter,
    spreadsheetId: string,
    requesterEmail: string,
    userId: string | undefined
  ): Promise<GoogleAccess> {
    const email = requesterEmail.toLowerCase();
    const domain = email.slice(email.lastIndexOf('@') + 1);
    const permissions = await adapter.listFilePermissions(spreadsheetId).catch((error: unknown) => {
      this.assertAccessDenied(error, spreadsheetId);
      const reason = GoogleSheetsApiAdapter.driveApiDisabled(error) ? ' (drive_api_disabled)' : '';
      this.logger.warn(
        `Could not read the access to spreadsheet ${spreadsheetId}${reason}: ${castError(error).message}`
      );
      return undefined;
    });
    if (!permissions) return { verdict: 'unconfirmed', canOpen: false };

    let canOpen = false;
    let canEdit = false;
    // Google gives a person without edit access a short list, without the owner of the file or the
    // managers of its Shared Drive.
    let hiddenEditors = !permissions.some(({ role }) => role === 'owner' || role === 'organizer');
    for (const permission of permissions) {
      const editRole = EDIT_ROLES.has(permission.role ?? '');
      if (
        permission.type === 'anyone' ||
        (permission.type === 'user' && permission.emailAddress?.toLowerCase() === email) ||
        (permission.type === 'domain' && permission.domain?.toLowerCase() === domain)
      ) {
        canOpen = true;
        canEdit ||= editRole;
      } else if (permission.type !== 'user') {
        // Google does not tell who belongs to a group, a target audience or another domain.
        hiddenEditors ||= editRole;
      }
    }
    if (canEdit) return { verdict: 'allowed', canOpen };
    // The mark covers a file whose share failed or went to another address of the member.
    const createdForMember =
      !!userId &&
      (await adapter.isFileCreatedFor(spreadsheetId, userId).catch((error: unknown) => {
        this.assertAccessDenied(error, spreadsheetId);
        return false;
      }));
    if (createdForMember) return { verdict: 'allowed', canOpen };
    return { verdict: hiddenEditors ? 'unconfirmed' : 'refused', canOpen };
  }

  /** Any other failure says nothing about the access: repeating the request must not get past the check. */
  private assertAccessDenied(error: unknown, spreadsheetId: string): void {
    if (GoogleSheetsApiAdapter.isAccessDenied(error)) return;
    this.logger.warn(
      `Google Drive did not answer about the access to spreadsheet ${spreadsheetId}: ${castError(error).message}`
    );
    // Google answers so when it gives no token, for example for a deleted service account key.
    if ([400, 401].includes(GoogleSheetsApiAdapter.httpStatusOf(error) ?? 0)) {
      throw new DestinationCredentialUnavailableException(
        'Google does not accept this Credential, so your access to the spreadsheet cannot be checked. ' +
          'Update the Credential or select another one.',
        false
      );
    }
    // Not a 5xx: the web app hides the text of those.
    throw new BusinessViolationException(
      'Google Drive is temporarily unavailable, so your access to the spreadsheet cannot be checked. ' +
        'Please try again in a few minutes.',
      undefined,
      DRIVE_UNAVAILABLE_CODE
    );
  }
}
