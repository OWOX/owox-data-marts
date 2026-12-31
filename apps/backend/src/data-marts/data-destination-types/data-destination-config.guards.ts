import { DataDestinationConfig, DataDestinationConfigSchema } from './data-destination-config.type';
import { EmailConfig, EmailConfigType } from './ee/email/schemas/email-config.schema';
import {
  GoogleSheetsConfig,
  GoogleSheetsConfigType,
} from './google-sheets/schemas/google-sheets-config.schema';
import {
  LookerStudioConnectorConfig,
  LookerStudioConnectorConfigType,
} from './looker-studio-connector/schemas/looker-studio-connector-config.schema';
import { ExcelConfig, ExcelConfigType } from './excel/schemas/excel-config.schema';

export function isValidDataDestinationConfig(
  destination: unknown
): destination is DataDestinationConfig {
  return DataDestinationConfigSchema.safeParse(destination).success;
}

export function isEmailConfig(definition: DataDestinationConfig): definition is EmailConfig {
  return definition.type === EmailConfigType;
}

export function isGoogleSheetsConfig(
  definition: DataDestinationConfig
): definition is GoogleSheetsConfig {
  return definition.type === GoogleSheetsConfigType;
}

export function isSameGoogleSheet(a: DataDestinationConfig, b: DataDestinationConfig): boolean {
  return (
    isGoogleSheetsConfig(a) &&
    isGoogleSheetsConfig(b) &&
    a.spreadsheetId === b.spreadsheetId &&
    a.sheetId === b.sheetId
  );
}

export function isLookerStudioConnectorConfig(
  definition: DataDestinationConfig
): definition is LookerStudioConnectorConfig {
  return definition.type === LookerStudioConnectorConfigType;
}

export function isExcelConfig(definition: DataDestinationConfig): definition is ExcelConfig {
  return definition.type === ExcelConfigType;
}
