import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import type { McpAuthContext } from '../auth/mcp-auth-context';
import { McpConfigService } from '../config/mcp.config';
import { dashboardGuide } from '../instructions/dashboard-guides';
import { MCP_GUIDES, MCP_GUIDE_TOPICS } from '../instructions/mcp-guides';
import { GetOwoxGuideTool } from '../tools/get-owox-guide.tool';
import { MCP_SERVER_GUIDE_URL } from '../tools/mcp-docs-urls';
import { McpToolRegistry } from '../tools/mcp-tool.registry';
import { McpSdkServerFactory } from './mcp-sdk-server.factory';

describe('MCP prompts and resources through the SDK', () => {
  const dashboardTopics = ['dashboards', 'dashboard_reference', 'dashboard_example'] as const;
  const context: McpAuthContext = {
    clientId: 'mcp-client-1',
    userId: 'user-1',
    projectId: 'project-1',
    roles: ['editor'],
    resource: 'https://mcp.owox.com/mcp',
    scopes: ['mcp:read', 'mcp:write'],
    authFlow: 'mcp',
    integration: 'claude',
  };

  it.each(['claude', 'chatgpt'] as const)(
    'delivers dashboard authoring through the read-only guide tool to %s',
    async integration => {
      const server = new McpSdkServerFactory(
        new McpConfigService({ get: jest.fn() } as never),
        new McpToolRegistry([new GetOwoxGuideTool()]),
        { wrap: (_name: string, handler: unknown) => handler } as never
      ).create({ ...context, integration, scopes: ['mcp:read'] });
      const client = new Client({ name: 'test-client', version: '0.0.0' }, { capabilities: {} });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

      try {
        await server.connect(serverTransport);
        await client.connect(clientTransport);
        const { tools } = await client.listTools();
        expect(tools.find(tool => tool.name === 'get_owox_guide')?.inputSchema.properties).toEqual(
          expect.objectContaining({
            topic: expect.objectContaining({ enum: expect.arrayContaining([...dashboardTopics]) }),
          })
        );
        for (const topic of dashboardTopics) {
          const guide = await client.callTool({ name: 'get_owox_guide', arguments: { topic } });
          const text = topic === 'dashboards' ? dashboardGuide(integration) : MCP_GUIDES[topic];
          expect(guide.content).toEqual([{ type: 'text', text }]);
        }
      } finally {
        await client.close();
        await server.close();
      }
    }
  );

  it('lists and reads the prompts and resources that the claude.ai menu shows', async () => {
    const recordRead = jest.fn();
    const server = new McpSdkServerFactory(
      new McpConfigService({ get: jest.fn() } as never),
      new McpToolRegistry([]),
      { wrap: jest.fn(), recordRead } as never
    ).create(context);
    const client = new Client({ name: 'test-client', version: '0.0.0' }, { capabilities: {} });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);

      const { prompts } = await client.listPrompts();
      expect(prompts.map(p => p.title)).toEqual([
        'Explore my data',
        'Create a report',
        'Set up a Data Mart',
        'Check Data Mart runs',
        'Build a dashboard',
      ]);
      for (const [name, topic] of [
        ['create_report', 'reporting'],
        ['set_up_data_mart', 'data_mart_setup'],
        ['check_data_mart_runs', 'data_mart_runs'],
        ['build_dashboard', 'dashboards'],
      ] as const) {
        const prompt = await client.getPrompt({ name });
        expect(prompt.messages[0].content).toEqual({
          type: 'text',
          text: expect.stringContaining(MCP_GUIDES[topic]),
        });
        // The tool descriptions ask for the guide, so the prompt must say that it is already here.
        expect(prompt.messages[0].content).toMatchObject({
          text: expect.stringContaining(`do not call get_owox_guide({topic: "${topic}"})`),
        });
      }

      const { resources } = await client.listResources();
      expect(resources).toHaveLength(MCP_GUIDE_TOPICS.length + 2);
      for (const topic of dashboardTopics) {
        const uri = `owox://guides/${topic}`;
        expect(resources.map(resource => resource.uri)).toContain(uri);
        const guide = await client.readResource({ uri });
        expect(guide.contents).toEqual([
          { uri, mimeType: 'text/markdown', text: MCP_GUIDES[topic] },
        ]);
      }
      const read = await client.readResource({ uri: 'owox://guides/credentials' });
      expect(read.contents).toEqual([
        {
          uri: 'owox://guides/credentials',
          mimeType: 'text/markdown',
          text: MCP_GUIDES.credentials,
        },
      ]);

      const docs = await client.readResource({ uri: 'owox://docs/mcp' });
      expect(docs.contents).toEqual([
        {
          uri: 'owox://docs/mcp',
          mimeType: 'text/plain',
          text: expect.stringContaining(MCP_SERVER_GUIDE_URL),
        },
      ]);

      expect(recordRead.mock.calls).toEqual([
        ['prompts/get', 'create_report', expect.objectContaining({ mcpReq: expect.any(Object) })],
        ['prompts/get', 'set_up_data_mart', expect.any(Object)],
        ['prompts/get', 'check_data_mart_runs', expect.any(Object)],
        ['prompts/get', 'build_dashboard', expect.any(Object)],
        ...dashboardTopics.map(topic => [
          'resources/read',
          `owox://guides/${topic}`,
          expect.any(Object),
        ]),
        ['resources/read', 'owox://guides/credentials', expect.any(Object)],
        ['resources/read', 'owox://docs/mcp', expect.any(Object)],
      ]);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
