import type { McpAuthContext } from '../auth/mcp-auth-context';
import { MCP_GUIDES, MCP_GUIDE_TOPICS } from '../instructions/mcp-guides';
import { GetOwoxGuideTool } from './get-owox-guide.tool';

describe('GetOwoxGuideTool', () => {
  const tool = new GetOwoxGuideTool();
  const context: McpAuthContext = {
    clientId: 'test',
    userId: 'user',
    projectId: 'project',
    roles: ['viewer'],
    resource: 'http://localhost/mcp',
    scopes: ['mcp:read'],
    authFlow: 'mcp',
  };

  it('is a read-only tool that every connection with mcp:read can call', () => {
    expect(tool.name).toBe('get_owox_guide');
    expect(tool.requiredScopes).toEqual(['mcp:read']);
    expect(tool).not.toHaveProperty('requiredRole');
    expect(tool.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
  });

  it('lists every topic in its description', () => {
    for (const topic of MCP_GUIDE_TOPICS) {
      expect(tool.description).toContain(topic);
    }
  });

  it.each(MCP_GUIDE_TOPICS)('returns the %s guide as text', async topic => {
    await expect(tool.handler({ topic }, context)).resolves.toEqual({
      content: [{ type: 'text', text: MCP_GUIDES[topic] }],
    });
  });

  it('gives each client the dashboard rules of its own host', async () => {
    const guideFor = async (integration: McpAuthContext['integration']) => {
      const result = await tool.handler({ topic: 'dashboards' }, { ...context, integration });
      return JSON.stringify(result.content);
    };

    const claude = await guideFor('claude');
    expect(claude).toContain('Host rules: Claude');
    expect(claude).not.toContain('Host rules: ChatGPT');

    const chatgpt = await guideFor('chatgpt');
    expect(chatgpt).toContain('Host rules: ChatGPT');
    expect(chatgpt).not.toContain('Host rules: Claude');

    const other = await guideFor('owox-data-marts');
    expect(other).toContain('Host rules: Claude');
    expect(other).toContain('Host rules: ChatGPT');
  });

  it('rejects a topic that has no guide', () => {
    expect(() => tool.parseInput({ topic: 'querying' })).toThrow();
    expect(() => tool.parseInput({})).toThrow();
  });
});
