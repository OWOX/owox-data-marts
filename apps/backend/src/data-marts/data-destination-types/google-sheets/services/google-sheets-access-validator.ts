import {
  DataDestinationAccessValidator,
  ReportTargetRequester,
  ValidationResult,
} from '../../interfaces/data-destination-access-validator.interface';
import { DataDestinationType } from '../../enums/data-destination-type.enum';
import { DataDestinationConfig } from '../../data-destination-config.type';
import { Injectable, Logger } from '@nestjs/common';
import { GoogleSheetsConfigSchema } from '../schemas/google-sheets-config.schema';
import { DataDestination } from '../../../entities/data-destination.entity';
import { GoogleSheetsApiAdapter } from '../adapters/google-sheets-api.adapter';
import { GoogleSheetsApiAdapterFactory } from '../adapters/google-sheets-api-adapter.factory';
import { sheetNotFoundSetupMessage } from '../../../errors/google-sheet-not-found.error';
import { DestinationCredentialUnavailableException } from '../../../exceptions/destination-credential-unavailable.exception';
import { GoogleSheetsRequesterAccessService } from './google-sheets-requester-access.service';

/**
 * Validator for Google Sheets access
 * Validates that the provided credentials and configuration allow access to the specified sheet
 */
@Injectable()
export class GoogleSheetsAccessValidator implements DataDestinationAccessValidator {
  private readonly logger = new Logger(GoogleSheetsAccessValidator.name);
  readonly type = DataDestinationType.GOOGLE_SHEETS;

  constructor(
    private readonly adapterFactory: GoogleSheetsApiAdapterFactory,
    private readonly requesterAccess: GoogleSheetsRequesterAccessService
  ) {}

  /**
   * Validates access to a Google Sheets destination
   *
   * @param destinationConfig - Configuration for the Google Sheets destination
   * @param dataDestination - Data destination entity containing credentials
   * @param requester - The member who points a report at the sheet
   * @returns Validation result with success status and optional error details
   */
  async validate(
    destinationConfig: DataDestinationConfig,
    dataDestination: DataDestination,
    requester?: ReportTargetRequester
  ): Promise<ValidationResult> {
    const configOpt = GoogleSheetsConfigSchema.safeParse(destinationConfig);
    if (!configOpt.success) {
      this.logger.warn('Invalid configuration format', configOpt.error);
      return new ValidationResult(false, 'Invalid configuration', {
        errors: configOpt.error.issues,
      });
    }

    let client: { adapter: GoogleSheetsApiAdapter; driveCapable: boolean } | undefined;
    let found: ValidationResult;
    try {
      client = await this.adapterFactory.createWithDriveScope(dataDestination, { markUsed: false });
      if (!client) {
        return new ValidationResult(
          false,
          'No authentication method available: neither OAuth nor Service Account credentials found'
        );
      }
      const { adapter } = client;
      const spreadsheet = await adapter.getSpreadsheet(
        configOpt.data.spreadsheetId,
        'properties.title,sheets.properties.sheetId,sheets.properties.title'
      );
      const sheet = adapter.findSheetById(spreadsheet, configOpt.data.sheetId);

      if (!spreadsheet?.properties?.title || !sheet || !sheet?.properties?.title) {
        const message = sheetNotFoundSetupMessage(
          configOpt.data.spreadsheetId,
          configOpt.data.sheetId
        );
        this.logger.warn(message);
        return new ValidationResult(false, message);
      }

      found = new ValidationResult(true, undefined, undefined, {
        spreadsheetTitle: spreadsheet.properties?.title,
        sheetTitle: sheet.properties?.title,
      });
    } catch (error) {
      // Keeps its code and reauthRequired, as the Google Chat validator does.
      if (error instanceof DestinationCredentialUnavailableException) throw error;
      const rawMessage = error instanceof Error ? error.message : '';
      this.logger.warn('Access check failed', error);
      const message = rawMessage.toLowerCase().includes('does not have permission')
        ? "The account used for authentication doesn't have access to this Google Sheet. Please share the spreadsheet with it and grant Editor permission."
        : rawMessage || 'Access check failed';
      return new ValidationResult(false, message);
    }

    if (!requester) return found;
    // Outside the try: a failure of our own database must not read as "no access".
    if (await this.requesterAccess.controlsGoogleAccount(dataDestination.id, requester)) {
      return found;
    }
    const access = await this.requesterAccess.accessInGoogle(
      client,
      configOpt.data.spreadsheetId,
      requester
    );
    const refusal = await this.requesterAccess.refusal(access, configOpt.data, requester);
    return refusal ? new ValidationResult(false, refusal) : found;
  }
}
