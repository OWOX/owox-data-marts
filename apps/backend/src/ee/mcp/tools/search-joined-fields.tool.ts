import { Inject, Injectable } from '@nestjs/common';
import type { McpScope, Role } from '@owox/idp-protocol';
import { z } from 'zod';
import {
  MCP_DATA_MARTS_FACADE,
  type McpDataMartsFacade,
} from '../../../data-marts/facades/mcp-data-marts.facade';
import type { McpAuthContext } from '../auth/mcp-auth-context';
import { jsonToolResult, type McpToolDefinition, type McpToolResult } from './mcp-tool.definition';

const inputSchema = z
  .object({
    data_mart_id: z.string().trim().min(1),
    query: z
      .string()
      .trim()
      .min(2)
      .describe('Text to find in joined source titles, aliases, field names and field aliases.'),
    cursor: z
      .string()
      .optional()
      .describe('The nextCursor of the previous page. Omit it for the first page.'),
  })
  .strict();

type SearchJoinedFieldsInput = z.infer<typeof inputSchema>;

@Injectable()
export class SearchJoinedFieldsTool implements McpToolDefinition<SearchJoinedFieldsInput> {
  readonly name = 'search_joined_fields';
  readonly description =
    'Find joined sources and joined fields of a published OWOX Data Mart by text, at any join depth, shallow joins first. Use it when get_data_mart_details_by_id returns joinPathMode lazy and the field you need is not in the listed level. Copy a field name verbatim into query_data_mart. For the full field details of a hit, call get_data_mart_details_by_id with path set to the parent of the hit path (orders for orders.items). For a top-level hit, call get_data_mart_details_by_id with detail_level=with_joined_fields and no path. When nextCursor is not null, call again with it to get more hits; a page can have fewer hits and still have a next page.';
  readonly zodSchema = inputSchema.shape;
  readonly outputSchema = {
    hits: z
      .array(
        z.object({
          path: z.string().describe('Alias path of the joined source, such as orders.items.'),
          title: z.string().describe('Title of the joined Data Mart.'),
          fields: z
            .array(
              z.object({
                name: z.string().describe('Joined field name. Copy it verbatim.'),
                alias: z.string().describe('Analyst-set field alias; empty when unset.'),
                type: z.string(),
                calculated: z
                  .object({ level: z.string(), rollupAggregations: z.array(z.string()).optional() })
                  .optional()
                  .describe(
                    'Present on a joined Calculated Field. level "metric" is already aggregated, and its rollupAggregations is [] because its values for separate groups cannot be added up; "column" is a row-level dimension.'
                  ),
              })
            )
            .describe('The fields of this source that match. Empty when only the source matches.'),
        })
      )
      .describe('Matches in a fixed order, shallow join paths first.'),
    nextCursor: z
      .string()
      .nullable()
      .describe('Send it as cursor to get the next page; null when the search is complete.'),
  };
  readonly annotations = {
    title: 'Search Joined Fields',
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  };
  readonly requiredScopes: McpScope[] = ['mcp:read'];
  readonly requiredRole: Role = 'viewer';

  constructor(@Inject(MCP_DATA_MARTS_FACADE) private readonly dataMarts: McpDataMartsFacade) {}

  parseInput(input: unknown): SearchJoinedFieldsInput {
    return inputSchema.parse(input);
  }

  async handler(input: SearchJoinedFieldsInput, context: McpAuthContext): Promise<McpToolResult> {
    const parsed = this.parseInput(input);
    const result = await this.dataMarts.searchJoinedFields({
      projectId: context.projectId,
      userId: context.userId,
      roles: context.roles,
      dataMartId: parsed.data_mart_id,
      query: parsed.query,
      cursor: parsed.cursor || undefined,
    });
    return jsonToolResult({ ...result });
  }
}
