import type { McpDataMartsFacade } from '../../../data-marts/facades/mcp-data-marts.facade';
import type { McpAuthContext } from '../auth/mcp-auth-context';
import { SearchJoinedFieldsTool } from './search-joined-fields.tool';

describe('SearchJoinedFieldsTool', () => {
  const context: McpAuthContext = {
    clientId: 'mcp-client-1',
    userId: 'user-1',
    projectId: 'project-1',
    roles: ['viewer'],
    resource: 'https://mcp.owox.com/mcp',
    scopes: ['mcp:read'],
    authFlow: 'mcp',
  };
  const page = {
    hits: [
      {
        path: 'orders.items',
        title: 'Order items',
        fields: [{ name: 'orders_items__sku', alias: 'SKU', type: 'STRING' }],
      },
    ],
    nextCursor: 'next-page',
  };
  const facadeReturning = (result: unknown) =>
    ({
      searchJoinedFields: jest.fn().mockResolvedValue(result),
    }) as unknown as jest.Mocked<McpDataMartsFacade>;

  it('returns the hits and the next cursor', async () => {
    const facade = facadeReturning(page);
    const tool = new SearchJoinedFieldsTool(facade);

    const result = await tool.handler(
      { data_mart_id: 'dm_1', query: 'sku', cursor: 'page-2' },
      context
    );

    expect(facade.searchJoinedFields).toHaveBeenCalledWith({
      projectId: 'project-1',
      userId: 'user-1',
      roles: ['viewer'],
      dataMartId: 'dm_1',
      query: 'sku',
      cursor: 'page-2',
    });
    expect(result.structuredContent).toEqual(page);
  });

  it('starts from the first page for an empty cursor', async () => {
    const facade = facadeReturning({ hits: [], nextCursor: null });
    const tool = new SearchJoinedFieldsTool(facade);

    const result = await tool.handler({ data_mart_id: 'dm_1', query: 'sku', cursor: '' }, context);

    expect(facade.searchJoinedFields).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: undefined })
    );
    expect(result.structuredContent).toEqual({ hits: [], nextCursor: null });
  });

  it('rejects a query shorter than 2 characters', () => {
    const tool = new SearchJoinedFieldsTool({} as McpDataMartsFacade);

    expect(() => tool.parseInput({ data_mart_id: 'dm_1', query: ' a ' })).toThrow();
    expect(() => tool.parseInput({ data_mart_id: 'dm_1', query: 'ab', extra: 1 })).toThrow();
  });

  it('is a read-only tool for viewers', () => {
    const tool = new SearchJoinedFieldsTool({} as McpDataMartsFacade);

    expect(tool).toMatchObject({
      name: 'search_joined_fields',
      requiredScopes: ['mcp:read'],
      requiredRole: 'viewer',
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    });
  });
});
