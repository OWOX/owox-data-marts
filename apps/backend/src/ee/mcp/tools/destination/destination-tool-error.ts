import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { BusinessViolationException } from '../../../../common/exceptions/business-violation.exception';
import {
  DestinationFolderAccessException,
  type DestinationFolderAccessReason,
} from '../../../../data-marts/facades/mcp-data-destinations.facade';
import { logMcpToolError } from '../../observability/log-mcp-tool-error';

const SAFE_BAD_REQUEST_MESSAGES = new Set([
  'Only Looker Studio destinations support key rotation.',
  'Only Google Sheets destinations support a Drive folder.',
]);

const REPORT_NOT_EDITABLE_CODE = 'REPORT_SPREADSHEET_NOT_EDITABLE';
const DRIVE_UNAVAILABLE_CODE = 'GOOGLE_DRIVE_UNAVAILABLE';

const SERVICE_ACCOUNT_EMAIL_HINT = 'The service account email shows on the Credential in OWOX.';

const FOLDER_ACCESS_MESSAGES: Record<DestinationFolderAccessReason, string> = {
  drive_api_disabled:
    'The Google Drive API is not enabled in the Google Cloud project of the service account. Enable the Google Drive API in that project, wait one minute, then try again. The Google Sheets API alone is not sufficient.',
  not_found: `The Drive folder was not found, or the service account is not a member of its Shared Drive. Make sure that the folder URL is correct. Add the service account to the Shared Drive with the Content Manager role. A sharing link is not sufficient. ${SERVICE_ACCOUNT_EMAIL_HINT}`,
  forbidden: `Google Drive denied the service account access to this folder. Add the service account to the Shared Drive with the Content Manager role. Make sure that no Drive sharing policy of the organization blocks it. ${SERVICE_ACCOUNT_EMAIL_HINT}`,
  not_folder:
    'The Drive URL does not point to a folder. Use the URL of a folder in a Shared Drive.',
  not_shared_drive: 'The folder must be in a Shared Drive. Folders in My Drive are not supported.',
  cannot_add_files: `The service account cannot create files in this folder. Give it the Content Manager role in the Shared Drive. The Viewer and Commenter roles are not sufficient. ${SERVICE_ACCOUNT_EMAIL_HINT}`,
};

/** Provider errors can contain saved Credential values. Return only fixed messages. */
export async function destinationToolCall<T>(
  execute: () => Promise<T>,
  operation?: 'delete'
): Promise<T> {
  try {
    return await execute();
  } catch (error) {
    const status = error instanceof HttpException ? error.getStatus() : undefined;
    if (error instanceof BadRequestException && SAFE_BAD_REQUEST_MESSAGES.has(error.message)) {
      // Rebuild the exception to discard extra fields in its response.
      throw new BadRequestException(error.message);
    }
    // An unknown reason falls through to the generic 400 message below.
    if (
      error instanceof DestinationFolderAccessException &&
      Object.hasOwn(FOLDER_ACCESS_MESSAGES, error.reason)
    ) {
      throw new BadRequestException(FOLDER_ACCESS_MESSAGES[error.reason]);
    }
    if (error instanceof BusinessViolationException && error.code === REPORT_NOT_EDITABLE_CODE) {
      throw new BadRequestException(
        'Before this Destination can use this Credential, the members of each of its reports need Editor access to the spreadsheet of the report. Select this Credential for the Destination in OWOX to see the reason, or ask a person who can edit the Credential to select it.'
      );
    }
    // The message of this code is a fixed text.
    if (error instanceof BusinessViolationException && error.code === DRIVE_UNAVAILABLE_CODE) {
      throw new BadRequestException(error.message);
    }
    if (status === 403) {
      throw new ForbiddenException('You do not have permission for this Destination operation.');
    }
    if (status === 404) {
      throw new NotFoundException('The Destination or Credential was not found in this project.');
    }
    if (status === 409) {
      throw new ConflictException(
        'The Destination operation conflicts with its current state. Read the Destination before retrying.'
      );
    }
    if (operation === 'delete' && error instanceof BusinessViolationException) {
      throw new BadRequestException('Cannot delete this Destination while Reports reference it.');
    }
    if (status === 400 || error instanceof BusinessViolationException) {
      throw new BadRequestException(
        'Check the supplied fields, Credential access, and Drive folder in OWOX before retrying this operation.'
      );
    }
    logMcpToolError(error, 'Destination operation');
    throw new InternalServerErrorException(
      'The Destination operation failed. Check its configuration in OWOX before retrying.'
    );
  }
}
