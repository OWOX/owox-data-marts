import type {
  CallToolResult,
  StandardSchemaWithJSON,
  ToolAnnotations,
} from '@modelcontextprotocol/server';
import type { McpScope, Role } from '@owox/idp-protocol';
import type { ZodRawShape } from 'zod';
import type { McpAuthContext } from '../auth/mcp-auth-context';

export const MCP_TOOL_DEFINITIONS = Symbol('MCP_TOOL_DEFINITIONS');

export type McpToolResult = CallToolResult;

export function jsonToolResult(structuredContent: Record<string, unknown>): McpToolResult {
  return {
    structuredContent,
    content: [{ type: 'text', text: JSON.stringify(structuredContent, null, 2) }],
  };
}

export interface McpToolDefinition<TInput = unknown> {
  readonly name: string;
  readonly description: string;
  readonly zodSchema: ZodRawShape | StandardSchemaWithJSON;
  readonly outputSchema?: ZodRawShape;
  readonly annotations?: ToolAnnotations;
  /** MCP extension metadata advertised by tools/list, including MCP Apps UI bindings. */
  readonly _meta?: Record<string, unknown>;
  readonly requiredScopes: McpScope[];
  readonly requiredRole?: Role;
  /**
   * ChatGPT lists only the tools whose every call it can review: `hidden` keeps a tool out of
   * its list, `only` lists a tool there alone. Other clients list every tool except `only`.
   */
  readonly chatgpt?: 'only' | 'hidden';
  /** The description and input schema that ChatGPT lists in place of the ones above. */
  readonly chatgptDefinition?: Pick<McpToolDefinition, 'description' | 'zodSchema'>;
  /** False leaves the tool out of the list on this deployment. */
  isAvailable?(): boolean;
  handler(input: TInput, context: McpAuthContext, signal?: AbortSignal): Promise<McpToolResult>;
}
