import { Injectable } from '@nestjs/common';
import type { McpScope } from '@owox/idp-protocol';
import { z } from 'zod';
import { PublicOriginService } from '../../../common/config/public-origin.service';
import type { McpAuthContext } from '../auth/mcp-auth-context';
import { dashboardConfigSchema, forecastProseWarnings } from '../dashboard/dashboard-config';
import { DASHBOARD_RESOURCE_URI } from '../dashboard/dashboard-resource';
import { DashboardDefinitionService } from '../dashboard/dashboard-definition.service';
import { toToolError } from '../mappers/mcp-error.mapper';
import type { McpToolDefinition, McpToolResult } from './mcp-tool.definition';

const renderInput = z.strictObject({
  config: dashboardConfigSchema.optional(),
  dashboard_id: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional()
    .describe(
      'The ID that OWOX returned. Send it without config to open your stored dashboard again.'
    ),
});
type RenderInput = Omit<z.infer<typeof renderInput>, 'config'> & { config?: unknown };

@Injectable()
export class RenderDashboardTool implements McpToolDefinition<RenderInput> {
  readonly name = 'render_dashboard';
  readonly description =
    'Validate an OWOX dashboard definition, store it and show a live preview. Use this tool for a dashboard, KPI scorecard, business review or forecast that the viewer can refresh. Read get_owox_guide({topic: "dashboards"}) before you write a definition. For a forecast, also read get_owox_guide({topic: "dashboard_forecast"}). The result gives dashboard_id or the validation errors. OWOX keeps the 100 definitions that the author used last in the project, each for 30 days after its last use. A changed definition gets a new dashboard_id. To open a stored dashboard again, send dashboard_id without config. Side effects: OWOX stores the definition. If the definition has a logo link, OWOX reads the logo from that public link. The preview page runs query_data_mart when it opens. Each successful query uses one MCP Query Run. When the viewer selects Export to Google Sheets, the page creates or updates OWOX Reports and starts Report Runs.';
  readonly zodSchema = renderInput;
  readonly requiredScopes: McpScope[] = ['mcp:read'];
  readonly annotations = {
    title: 'Render an OWOX dashboard',
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  };
  readonly _meta = { ui: { resourceUri: DASHBOARD_RESOURCE_URI, visibility: ['model'] } };

  constructor(
    private readonly definitions: DashboardDefinitionService,
    private readonly publicOriginService: PublicOriginService
  ) {}

  async handler(
    { config, dashboard_id }: RenderInput,
    context: McpAuthContext,
    signal?: AbortSignal
  ): Promise<McpToolResult> {
    try {
      if (config === undefined && dashboard_id === undefined)
        throw new Error('Supply config or dashboard_id.');
      const { projectId, userId } = context;
      const owner = { projectId, userId };
      const dashboard =
        config !== undefined
          ? await this.definitions.register(config, owner, signal)
          : await this.definitions.load(dashboard_id!, owner);
      const publicOrigin = new URL(this.publicOriginService.getPublicOrigin()).origin;
      const warnings = forecastProseWarnings(dashboard.config);
      return {
        structuredContent: { dashboard_id: dashboard.id },
        content: [
          {
            type: 'text',
            text: `Prepared “${dashboard.config.title}” for ${dashboard.config.project.title}. A host that supports MCP Apps shows the dashboard in the conversation and loads data when the dashboard opens. If you do not see the dashboard, this host cannot show previews. To get the file, call get_dashboard_file with dashboard_id ${dashboard.id}, export_to and connector.${warnings.length ? ` Warnings: ${warnings.join(' ')}` : ''}`,
          },
        ],
        _meta: { dashboard_config: dashboard.config, public_origin: publicOrigin },
      };
    } catch (error) {
      return toToolError(error);
    }
  }
}
