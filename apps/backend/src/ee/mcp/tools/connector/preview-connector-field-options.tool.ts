import { Inject, Injectable } from '@nestjs/common';
import type { McpScope, Role } from '@owox/idp-protocol';
import { z } from 'zod';
import {
  MCP_CONNECTORS_FACADE,
  type McpConnectorsFacade,
} from '../../../../data-marts/facades/mcp-connectors.facade';
import type { McpAuthContext } from '../../auth/mcp-auth-context';
import { jsonToolResult, type McpToolDefinition, type McpToolResult } from '../mcp-tool.definition';
import { connectorFieldOptionsPreviewSchema } from './connector.schemas';

const inputSchema = connectorFieldOptionsPreviewSchema;
type Input = z.infer<typeof inputSchema>;

@Injectable()
export class PreviewConnectorFieldOptionsTool implements McpToolDefinition<Input> {
  readonly name = 'preview_connector_field_options';
  readonly description =
    'Read the available values for a parameter marked DYNAMIC_OPTIONS from a bundled or a custom connector. Pass a custom connector by its name. Select the saved Credential first: a list can wait for it. Supply the non-secret values of the fields in optionsDependsOn. A MULTIPLE field takes the picked values joined with ",". Each option has a value, a label and sometimes fills, which holds values for other fields of the configuration: set them with the pick. The result holds at most 300 options. If truncated is true, call again with search, a part of the label or value. If the value is not in the list after a search, the account can be past the values the list shows: ask the user to type it. The call can store a rotated token in the Credential. The tool requires editor access and write scope. It does not save configuration or grant source permissions.';
  readonly zodSchema = inputSchema;
  readonly outputSchema = {
    options: z.array(
      z.object({
        value: z.string(),
        label: z.string(),
        fills: z.record(z.string(), z.string()).optional(),
      })
    ),
    truncated: z.boolean(),
  };
  readonly annotations = {
    title: 'Preview connector field options',
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: true,
  };
  readonly requiredScopes: McpScope[] = ['mcp:write'];
  readonly requiredRole: Role = 'editor';

  constructor(@Inject(MCP_CONNECTORS_FACADE) private readonly connectors: McpConnectorsFacade) {}

  async handler(
    input: Input,
    context: McpAuthContext,
    signal?: AbortSignal
  ): Promise<McpToolResult> {
    const parsed = inputSchema.parse(input);
    const actor = { projectId: context.projectId, userId: context.userId, roles: context.roles };
    const { options, truncated } = await this.connectors.previewFieldOptions(
      actor,
      {
        connectorName: parsed.connector_name,
        configuration: parsed.configuration,
        credentialId: parsed.credential_id,
        dataMartId: parsed.data_mart_id,
        configurationId: parsed.configuration_id,
        field: parsed.field,
        search: parsed.search,
      },
      signal
    );
    return jsonToolResult({ options, truncated });
  }
}
