import { Injectable } from '@nestjs/common';
import type { McpClientIntegration } from '../../../idp/facades/mcp-client.facade';
import { mcpSystemInstructions } from './mcp-system-instructions';

@Injectable()
export class McpInstructionsService {
  getInstructions(integration?: McpClientIntegration): string {
    return mcpSystemInstructions(integration);
  }
}
