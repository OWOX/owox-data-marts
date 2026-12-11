import { Injectable } from '@nestjs/common';
import type { McpScope } from '@owox/idp-protocol';
import { z } from 'zod';
import { PublicOriginService } from '../../../common/config/public-origin.service';
import type { McpAuthContext } from '../auth/mcp-auth-context';
import { dashboardConfigSchema } from '../dashboard/dashboard-config';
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

const chatgptRenderInput = renderInput.extend({
  config: dashboardConfigSchema.omit({ ask_claude: true }).optional(),
});

@Injectable()
export class RenderDashboardTool implements McpToolDefinition<RenderInput> {
  readonly name = 'render_dashboard';
  readonly description =
    'Validate an OWOX dashboard definition and show a live preview of it. Use this tool for a dashboard, KPI scorecard or business review that the viewer can refresh. Read get_owox_guide({topic: "dashboards"}) before you write a definition. The result gives dashboard_id or the validation errors. This tool changes no project data and runs no queries. OWOX keeps a private temporary copy of the definition for its author, so that dashboard_id can open the same preview again. OWOX keeps the 100 definitions that the author used last in the project, each for 30 days after its last use. A changed definition gets a new dashboard_id. To open the preview again, send dashboard_id without config. If the definition has a logo link, OWOX reads the logo from that public link. The preview page loads its data with separate query_data_mart calls. Each of those calls uses one MCP Query Run.';
  readonly zodSchema = renderInput;
  readonly chatgptDefinition = { description: this.description, zodSchema: chatgptRenderInput };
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
      return {
        structuredContent: { dashboard_id: dashboard.id },
        content: [
          {
            type: 'text',
            text: `Prepared “${dashboard.config.title}” for ${dashboard.config.project.title}. A host that supports MCP Apps shows the dashboard in the conversation and loads data when the dashboard opens. If you do not see the dashboard, this host cannot show previews. To get the file, call get_dashboard_file with dashboard_id ${dashboard.id}, export_to and connector.`,
          },
        ],
        _meta: { dashboard_config: dashboard.config, public_origin: publicOrigin },
      };
    } catch (error) {
      return toToolError(error);
    }
  }
}
