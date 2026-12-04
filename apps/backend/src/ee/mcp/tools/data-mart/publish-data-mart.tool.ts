import { Inject, Injectable } from '@nestjs/common';
import type { McpScope, Role } from '@owox/idp-protocol';
import { z } from 'zod';
import { PublicOriginService } from '../../../../common/config/public-origin.service';
import {
  MCP_DATA_MART_MANAGEMENT_FACADE,
  type McpDataMartManagementFacade,
} from '../../../../data-marts/facades/mcp-data-mart-management.facade';
import type { McpAuthContext } from '../../auth/mcp-auth-context';
import { MCP_DEFAULT_SCHEDULE } from '../../instructions/mcp-guides';
import { jsonToolResult, type McpToolDefinition, type McpToolResult } from '../mcp-tool.definition';
import { DataMartToolMapper } from './data-mart-tool.mapper';
import { dataMartToolCall } from './data-mart-tool-error';
import { dataMartIdSchema, dataMartSummaryOutputSchema } from './data-mart.schemas';

type Input = z.input<typeof dataMartIdSchema>;

// The agent offers these steps only if it knows why they matter, so each step carries its reason.
const REPORT_REASON =
  'a report sends the data to Google Sheets, Looker Studio, email or a chat, where the team uses it';

const CONNECTOR_NEXT_STEP =
  'OWOX now loads the data for the first time. Find this run with list_data_mart_runs and poll get_data_mart_run until should_poll is false. Then tell the user the result.\n' +
  'If the load fails, explain error_summary to the user, help them fix the cause, such as the Credential or the connector settings, then start a new load with run_data_mart and follow it the same way.\n' +
  'After a successful load, offer the user two steps, and give the reason for each in one short sentence:\n' +
  '- A run schedule (create_data_mart_run_schedule). Reason: without a schedule, OWOX loads the data only this one time, and the data gets old.\n' +
  `- A report (add_report; first call get_owox_guide({topic: "reporting"})). Reason: ${REPORT_REASON}.\n` +
  `${MCP_DEFAULT_SCHEDULE}\n` +
  'Skip what the user already has or refused. Create them only when the user agrees.';

const REPORT_NEXT_STEP =
  'The Data Mart is ready for reports. Offer the user a report (add_report; first call get_owox_guide({topic: "reporting"})), and give the reason in one short sentence. ' +
  `Reason: ${REPORT_REASON}, and a report schedule keeps the data current. ${MCP_DEFAULT_SCHEDULE} Skip what the user already has or refused. Create the report only when the user agrees.`;

@Injectable()
export class PublishDataMartTool implements McpToolDefinition<Input> {
  readonly name = 'publish_data_mart';
  readonly description =
    'Publish a draft Data Mart with its existing owners, Contexts and sharing settings. Review setup first. Validate the definition before publication. Connector publication starts an asynchronous initial run that can replace existing warehouse data. Published status does not mean that data is ready. Check list_data_mart_runs for execution progress before reporting success. Before you publish, call get_owox_guide({topic: "data_mart_setup"}). It gives the checks before publication. To follow the initial run, call get_owox_guide({topic: "data_mart_runs"}).';
  readonly zodSchema = dataMartIdSchema;
  readonly outputSchema = dataMartSummaryOutputSchema.extend({
    next_step: z
      .string()
      .describe('What to offer the user after publication, with the reason to give for each step.'),
  }).shape;
  readonly annotations = {
    title: 'Publish Data Mart',
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  };
  readonly requiredScopes: McpScope[] = ['mcp:write'];
  readonly requiredRole: Role = 'editor';
  private readonly mapper = new DataMartToolMapper();

  constructor(
    @Inject(MCP_DATA_MART_MANAGEMENT_FACADE)
    private readonly dataMarts: McpDataMartManagementFacade,
    private readonly origin: PublicOriginService
  ) {}

  async handler(input: Input, context: McpAuthContext): Promise<McpToolResult> {
    const parsed = dataMartIdSchema.parse(input);
    const actor = this.mapper.toActor(context);
    const result = await dataMartToolCall(() => this.dataMarts.publish(actor, parsed.data_mart_id));
    const summary = this.mapper.toSummary(result, context.projectId, this.origin.getPublicOrigin());
    return jsonToolResult({
      ...summary,
      next_step: summary.definition_type === 'CONNECTOR' ? CONNECTOR_NEXT_STEP : REPORT_NEXT_STEP,
    });
  }
}
