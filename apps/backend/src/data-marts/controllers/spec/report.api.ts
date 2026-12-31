import { applyDecorators } from '@nestjs/common';
import {
  ApiBody,
  ApiCreatedResponse,
  ApiExtraModels,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
} from '@nestjs/swagger';
import { ReportResponseApiDto } from '../../dto/presentation/report-response-api.dto';
import { ReportOutputSchemaFieldApiDto } from '../../dto/presentation/report-output-schema-field-api.dto';
import { ReconnectGoogleSheetResponseDto } from '../../dto/presentation/google-sheets/reconnect-google-sheet-response.dto';
import {
  createReportRequestBodySchema,
  REPORT_OPENAPI_MODELS,
  updateReportRequestBodySchema,
} from './report-openapi';

const TARGET_NOT_ACCEPTED =
  'The configuration is not valid; or the Google account of the Destination cannot open the ' +
  'spreadsheet; or the caller cannot edit the spreadsheet, or it is not possible to confirm that ' +
  'they can and the sheet has a report that they cannot change; or Google Drive cannot answer now ' +
  '(code GOOGLE_DRIVE_UNAVAILABLE)';
const CHANGED_MEANWHILE =
  'The Credential of the Destination or the target of the report changed during the request. ' +
  'Read the report and send the request again';

export function CreateReportSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Create a new report' }),
    ApiExtraModels(...REPORT_OPENAPI_MODELS),
    ApiBody({ schema: createReportRequestBodySchema }),
    ApiCreatedResponse({
      description: 'The report has been successfully created.',
      type: ReportResponseApiDto,
    }),
    ApiResponse({ status: 400, description: TARGET_NOT_ACCEPTED }),
    ApiResponse({ status: 409, description: CHANGED_MEANWHILE })
  );
}

export function ListReportsByDataMartSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Get all reports for a data mart' }),
    ApiParam({ name: 'dataMartId', description: 'Data mart ID' }),
    ApiOkResponse({
      description: 'List of reports for the data mart',
      type: [ReportResponseApiDto],
    })
  );
}

export function GetReportSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Get a report by ID' }),
    ApiParam({ name: 'id', description: 'Report ID' }),
    ApiOkResponse({
      description: 'The report',
      type: ReportResponseApiDto,
    })
  );
}

export function DeleteReportSpec() {
  return applyDecorators(
    ApiOperation({
      summary: 'Delete a report',
      description:
        'Soft-deletes the report, retaining its configuration and run history. ' +
        'Deleted reports are excluded from report lists and cannot be read or run.',
    }),
    ApiParam({ name: 'id', description: 'Report ID' }),
    ApiOkResponse({
      description: 'The report has been successfully deleted.',
    })
  );
}

export function RunReportSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Trigger a manual report run' }),
    ApiParam({ name: 'id', description: 'Report ID' }),
    ApiCreatedResponse({
      description: 'The manual report run trigger has been successfully created.',
    })
  );
}

export function ReconnectGoogleSheetSpec() {
  return applyDecorators(
    ApiOperation({
      summary: 'Reconnect a Google Sheets report to a sheet named after the report',
      description:
        'Points the report at a sheet (tab) named after the report title, creating it when ' +
        'the spreadsheet has none, and repairs the stored sheet ID. Recovers a report whose ' +
        'sheet was deleted or re-created. No request body.',
    }),
    ApiParam({ name: 'id', description: 'Report ID' }),
    ApiOkResponse({
      description: 'The report has been reconnected to the sheet.',
      type: ReconnectGoogleSheetResponseDto,
    }),
    ApiResponse({ status: 400, description: TARGET_NOT_ACCEPTED }),
    ApiResponse({ status: 409, description: CHANGED_MEANWHILE })
  );
}

export function UpdateReportSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Update an existing report' }),
    ApiParam({ name: 'id', description: 'Report ID' }),
    ApiExtraModels(...REPORT_OPENAPI_MODELS),
    ApiBody({ schema: updateReportRequestBodySchema }),
    ApiOkResponse({
      description: 'The report has been successfully updated.',
      type: ReportResponseApiDto,
    }),
    ApiResponse({
      status: 400,
      description: `${TARGET_NOT_ACCEPTED}. The access of the caller is checked only when the spreadsheet, the sheet or the Destination changes`,
    }),
    ApiResponse({ status: 409, description: CHANGED_MEANWHILE })
  );
}

export function ListReportsByInsightTemplateSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Get email reports that use an insight template' }),
    ApiParam({ name: 'dataMartId', description: 'Data mart ID' }),
    ApiParam({ name: 'insightTemplateId', description: 'Insight template ID' }),
    ApiOkResponse({
      description: 'List of email reports that use the insight template as their template source',
      type: [ReportResponseApiDto],
    })
  );
}

export function GetReportOutputSchemaSpec() {
  return applyDecorators(
    ApiOperation({ summary: "Get the resolved column schema of a report's output" }),
    ApiParam({ name: 'id', description: 'Report ID' }),
    ApiOkResponse({
      description:
        "The columns the report's rows will carry, in the order they are projected, as of the Data Mart's last schema actualization. `name` is the key each row is keyed by; `title` is the alias configured for it, absent when there is none. Columns the report synthesises — aggregated (`<column> | <FN>`), Unique Count, calculated fields — appear here and nowhere in the Data Mart schema. This reads the stored schema rather than the warehouse, so a column added warehouse-side and not yet actualized is missing here until a run or a data read picks it up.",
      type: [ReportOutputSchemaFieldApiDto],
    })
  );
}

export function GetReportGeneratedSqlSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Get the generated SQL for a report' }),
    ApiParam({ name: 'id', description: 'Report ID' }),
    ApiOkResponse({
      description: 'The generated SQL query for the report.',
      schema: {
        type: 'object',
        required: ['sql', 'canModifySource'],
        properties: {
          sql: { type: 'string' },
          canModifySource: {
            type: 'boolean',
            description:
              'Whether the caller has maintenance (edit) access to the source data mart. False for read-only viewers, who can read and copy the SQL but cannot dry-run it or copy it as a new data mart.',
          },
        },
      },
    })
  );
}

export function CopyReportAsDataMartSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Copy a report as a new data mart with SQL definition' }),
    ApiParam({ name: 'id', description: 'Report ID' }),
    ApiCreatedResponse({
      description: 'The new data mart has been successfully created.',
      schema: {
        type: 'object',
        required: ['dataMartId'],
        properties: { dataMartId: { type: 'string', format: 'uuid' } },
      },
    })
  );
}
