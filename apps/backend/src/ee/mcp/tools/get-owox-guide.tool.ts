import { Injectable } from '@nestjs/common';
import type { McpScope } from '@owox/idp-protocol';
import { z } from 'zod';
import type { McpAuthContext } from '../auth/mcp-auth-context';
import { dashboardGuide } from '../instructions/dashboard-guides';
import { MCP_GUIDES, MCP_GUIDE_TOPICS, type McpGuideTopic } from '../instructions/mcp-guides';
import type { McpToolDefinition, McpToolResult } from './mcp-tool.definition';

// ChatGPT keeps the tool list from the time the app was added, so add topics but never rename them.
const inputSchema = z
  .object({
    topic: z.enum(MCP_GUIDE_TOPICS).describe('The guide topic that a tool description names.'),
  })
  .strict();

type GetOwoxGuideInput = { topic: McpGuideTopic };

@Injectable()
export class GetOwoxGuideTool implements McpToolDefinition<GetOwoxGuideInput> {
  readonly name = 'get_owox_guide';
  readonly description =
    `Return tool steps, rules and error handling for one OWOX task. Available topics include ${MCP_GUIDE_TOPICS.join(', ')}. ` +
    'Read the guide before a multi-step task or when a tool names its topic. One call per topic is enough for the conversation. It returns static text without reading project data. ' +
    'The dashboards guide covers project discovery and the required setup questions. ' +
    'For metric rules, use get_owox_guide({topic: "dashboard_reference"}). For a complete definition, use get_owox_guide({topic: "dashboard_example"}).';
  readonly zodSchema = inputSchema.shape;
  readonly annotations = {
    title: 'Get OWOX Guide',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  };
  readonly requiredScopes: McpScope[] = ['mcp:read'];

  parseInput(input: unknown): GetOwoxGuideInput {
    return inputSchema.parse(input);
  }

  async handler(input: GetOwoxGuideInput, context: McpAuthContext): Promise<McpToolResult> {
    const { topic } = this.parseInput(input);
    const text = topic === 'dashboards' ? dashboardGuide(context.integration) : MCP_GUIDES[topic];
    return { content: [{ type: 'text', text }] };
  }
}
