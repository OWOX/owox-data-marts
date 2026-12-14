import { Injectable } from '@nestjs/common';
import type { McpScope } from '@owox/idp-protocol';
import { z } from 'zod';
import type { McpAuthContext } from '../auth/mcp-auth-context';
import { DashboardDefinitionService } from '../dashboard/dashboard-definition.service';
import type { DashboardExportTarget } from '../dashboard/dashboard-resource';
import { toToolError } from '../mappers/mcp-error.mapper';
import type { McpToolDefinition, McpToolResult } from './mcp-tool.definition';

const EXPORT_TO = 'The host that will publish the file.';
const connector = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine(value => !/\p{C}/u.test(value), 'Use a connector name or ID without control characters.');

const fileInput = z.strictObject({
  dashboard_id: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .describe('The ID that OWOX returned.'),
  export_to: z.enum(['claude_artifact', 'chatgpt_site']).describe(EXPORT_TO),
  connector: connector.describe(
    'The exact Claude connector display name or the eligible ChatGPT Sites connector ID.'
  ),
});
type FileInput = z.infer<typeof fileInput>;

const chatgptFileInput = fileInput.extend({
  export_to: z.enum(['chatgpt_site']).describe(EXPORT_TO),
  connector: connector.describe('The eligible ChatGPT Sites connector ID.'),
});

const describeTool = (saved: string) =>
  `Read the file of a stored OWOX dashboard for the publisher of the host. Use it after render_dashboard returns dashboard_id, when the user asks to save the dashboard as ${saved}. The result gives the receipt and the complete file as text. Only the author of the dashboard can read it. This tool changes no project data and runs no queries.`;

const EXPORT_INSTRUCTIONS: Record<DashboardExportTarget, string> = {
  claude_artifact:
    'Publish this exact HTML as a Claude Artifact. Give the publisher all returned capabilities without changes and open the published link.',
  chatgpt_site:
    'Publish dashboard-worker.mjs with the Worker ESM starter. The Worker serves the page and POST /api/dashboard/query. Save the file at worker/index.js. Build and verify dist/server/index.js. Keep the project ID when updating an existing Site. Declare the eligible plugin and connector in the hosting manifest.',
};

@Injectable()
export class GetDashboardFileTool implements McpToolDefinition<FileInput> {
  readonly name = 'get_dashboard_file';
  readonly description = describeTool('a Claude Artifact or a private ChatGPT Site');
  readonly zodSchema = fileInput;
  readonly chatgptDefinition = {
    description: describeTool('a private ChatGPT Site'),
    zodSchema: chatgptFileInput,
  };
  readonly requiredScopes: McpScope[] = ['mcp:read'];
  readonly annotations = {
    title: 'Get an OWOX dashboard file',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  };

  constructor(private readonly definitions: DashboardDefinitionService) {}

  async handler(
    { dashboard_id, export_to, connector }: FileInput,
    context: McpAuthContext
  ): Promise<McpToolResult> {
    try {
      const { projectId, userId } = context;
      const dashboard = await this.definitions.load(dashboard_id, { projectId, userId });
      const file = this.definitions.exportFile(dashboard, export_to, connector);
      const { sha256 } = file.receipt;
      const instructions = `The next text block is the complete ${file.filename}. Use that text exactly. Do not change or shorten it. If you can run code, check that its SHA-256 digest is ${sha256}. ${EXPORT_INSTRUCTIONS[export_to]}`;
      return {
        content: [
          { type: 'text', text: `${instructions}\n${JSON.stringify(file.receipt)}` },
          { type: 'text', text: file.text },
        ],
      };
    } catch (error) {
      return toToolError(error);
    }
  }
}
