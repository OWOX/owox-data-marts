import { Inject, Injectable } from '@nestjs/common';
import type { McpScope, Role } from '@owox/idp-protocol';
import { z } from 'zod';
import { PublicOriginService } from '../../../../common/config/public-origin.service';
import {
  MCP_CREDENTIALS_FACADE,
  type McpCredentialsFacade,
} from '../../../../data-marts/credentials/facades/mcp-credentials.facade';
import type { McpAuthContext } from '../../auth/mcp-auth-context';
import { jsonToolResult, type McpToolDefinition, type McpToolResult } from '../mcp-tool.definition';
import { CredentialToolMapper } from './credential-tool.mapper';
import { startCredentialSetupSchema, credentialSetupOutputSchema } from './credential.schemas';

type Input = z.infer<typeof startCredentialSetupSchema>;

@Injectable()
export class StartCredentialSetupTool implements McpToolDefinition<Input> {
  readonly name = 'start_credential_setup';
  readonly description =
    'Start authenticated browser setup to create a Credential, replace its secrets or reconnect an account. ' +
    'For a known Storage or Destination, select a compatible definition_id using storage_types or destination_types from list_credential_definitions. ' +
    'Match the requested authentication method. Always pass that definition_id when creating a Credential for the known target. ' +
    'For BigQuery, use google-oauth for Google sign-in or google-service-account for a service-account key. ' +
    'Use credential_id to update an existing Credential. Omit both IDs only if the user explicitly requests a provider picker without a known target. ' +
    'For a new Credential, optionally pass title to prefill its name. The user can change this name. ' +
    'Omit title to use the provider or connected account name. Do not pass title with credential_id. ' +
    'For a custom connector, always pass its connector_id, also with credential_id. A new form then opens with its hosts and key fields, and the page warns the user if the connector sends the keys over HTTP. Never supply secrets.\n\n' +
    'The tool returns an expiring setup_id and a url for the current user and project. ' +
    'The user must sign in with the same OWOX account that connected MCP and remain in the connected project. ' +
    'Use get_credential_setup_status to identify the exact saved Credential. Do not infer completion from the newest list item. Before you start a setup, call get_owox_guide({topic: "credentials"}). It gives the setup link rules and how to find and validate the saved Credential.';
  readonly zodSchema = startCredentialSetupSchema;
  readonly outputSchema = {
    ...credentialSetupOutputSchema,
    url: z.string(),
    instructions: z.string(),
  };
  readonly annotations = {
    title: 'Set up Credential',
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: false,
  };
  readonly requiredScopes: McpScope[] = ['mcp:write'];
  readonly requiredRole: Role = 'viewer';
  private readonly mapper = new CredentialToolMapper();

  constructor(
    @Inject(MCP_CREDENTIALS_FACADE) private readonly credentials: McpCredentialsFacade,
    private readonly publicOrigin: PublicOriginService
  ) {}

  async handler(input: Input, context: McpAuthContext): Promise<McpToolResult> {
    const parsed = startCredentialSetupSchema.parse(input);
    const result = await this.credentials.startSetup(this.mapper.toActor(context), {
      definitionId:
        parsed.definition_id ??
        (parsed.connector_id && !parsed.credential_id ? 'custom-connector' : undefined),
      credentialId: parsed.credential_id,
      title: parsed.title,
    });
    return jsonToolResult({
      ...this.mapper.toSetup(result),
      url: this.mapper.toSetupUrl(
        context.projectId,
        result.id,
        this.publicOrigin.getPublicOrigin(),
        parsed.connector_id
      ),
      instructions:
        'Open this URL. Sign in with the same OWOX account that connected MCP. Complete the Credential form in the connected project. Enter secrets only in that form. Then call get_credential_setup_status with this setup_id. Use wait_seconds to wait up to 25 seconds.\n\nA completed status identifies the saved Credential. This status does not mean that the provider verified it. The tool does not promise a background notification when setup completes.',
    });
  }
}
