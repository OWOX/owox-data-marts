import { Injectable } from '@nestjs/common';
import type { McpScope } from '@owox/idp-protocol';
import { z } from 'zod';
import type { McpAuthContext } from '../auth/mcp-auth-context';
import { dashboardConfigSchema } from '../dashboard/dashboard-config';
import { DASHBOARD_RESOURCE_URI } from '../dashboard/dashboard-resource';
import { dashboardExportResult, prepareDashboard } from '../dashboard/dashboard-export';
import { toToolError } from '../mappers/mcp-error.mapper';
import type { McpToolDefinition, McpToolResult } from './mcp-tool.definition';

const renderInput = z.strictObject({
  config: dashboardConfigSchema,
  export_to: z
    .enum(['claude_artifact', 'chatgpt_site'])
    .optional()
    .describe('Include a file for this host when the user asks to save the dashboard.'),
  connector: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .refine(
      value => !/\p{C}/u.test(value),
      'Use a connector name or ID without control characters.'
    )
    .optional()
    .describe(
      'For a file, supply the exact Claude connector display name or the eligible ChatGPT Sites connector ID.'
    ),
  dashboard_id: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional()
    .describe('Supply the fingerprint to save a previous preview or read a file part.'),
  part: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('To read a file part, use the returned dashboard_id and config. Start at 1.'),
});
type RenderInput = Omit<z.infer<typeof renderInput>, 'config'> & { config: unknown };

@Injectable()
export class RenderDashboardTool implements McpToolDefinition<RenderInput> {
  readonly name = 'render_dashboard';
  readonly description =
    'Open or update an OWOX dashboard, KPI scorecard or business review that the viewer can refresh. For a new dashboard, use get_owox_guide({topic: "dashboards"}). ' +
    'Ask the decision question alone. Wait for the user to finish setup before calling this tool. Identify untested queries when you deliver a draft. ' +
    'To save a file for Claude Artifacts or ChatGPT Sites, set export_to and connector. ' +
    'To save a previous preview, copy its config and dashboard_id. A live preview loads the visible page automatically. Each successful query costs one MCP Query Run.';
  readonly zodSchema = renderInput;
  readonly requiredScopes: McpScope[] = ['mcp:read'];
  readonly annotations = {
    title: 'Render an OWOX dashboard',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  };
  readonly _meta = { ui: { resourceUri: DASHBOARD_RESOURCE_URI, visibility: ['model'] } };

  async handler(
    { config, export_to, connector, dashboard_id, part }: RenderInput,
    context: McpAuthContext,
    signal?: AbortSignal
  ): Promise<McpToolResult> {
    try {
      if (export_to && !connector)
        throw new Error(
          export_to === 'chatgpt_site'
            ? 'Call Sites list_plugin_eligibility to find the canonical ID of an eligible OWOX connector. ' +
                'Retry render_dashboard with export_to="chatgpt_site" and that ID in connector to get dashboard-worker.mjs. ' +
                'If no eligible ID is available, give the user the dashboard JSON.'
            : 'Supply the connector for the selected export target.'
        );
      if (!export_to && (connector !== undefined || part !== undefined))
        throw new Error('Select export_to to request a file or a part.');
      if (part !== undefined && !dashboard_id)
        throw new Error('For a file part, supply the dashboard_id from the first export.');
      const {
        config: dashboard,
        id,
        embeddedBrandFiles,
      } = await prepareDashboard(config, context.projectId, part !== undefined, signal);
      if (dashboard_id && dashboard_id !== id) {
        throw new Error(
          'The definition or brand assets changed since the preview. Use the original config and dashboard_id, or open a new preview.'
        );
      }
      const result: McpToolResult =
        export_to && connector
          ? dashboardExportResult(dashboard, id, export_to, connector, part)
          : {
              content: [
                {
                  type: 'text',
                  text: `Opened “${dashboard.title}” for ${dashboard.project.title}. The dashboard loads data when you open it. Select Refresh data to update the page. To save this preview, call render_dashboard with its config, dashboard_id ${id}, export_to and connector. Use the returned config when present.`,
                },
              ],
              structuredContent: { dashboard_id: id },
            };
      if (part !== undefined) return result;
      if (embeddedBrandFiles)
        result.structuredContent = Object.assign({}, result.structuredContent, {
          config: dashboard,
        });
      return export_to && dashboard_id
        ? result
        : { ...result, _meta: { dashboard_config: dashboard } };
    } catch (error) {
      return toToolError(error);
    }
  }
}
