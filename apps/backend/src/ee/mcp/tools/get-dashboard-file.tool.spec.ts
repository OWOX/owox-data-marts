import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { PublicOriginService } from '../../../common/config/public-origin.service';
import type { McpAuthContext } from '../auth/mcp-auth-context';
import { DashboardDefinitionService } from '../dashboard/dashboard-definition.service';
import { McpDashboardDefinition } from '../dashboard/entities/mcp-dashboard-definition.entity';
import { GetDashboardFileTool } from './get-dashboard-file.tool';
import type { McpToolResult } from './mcp-tool.definition';

const config = {
  version: 1,
  title: 'Orders',
  project: { id: 'orders', title: 'Shop' },
  queries: { orders: { data_mart_id: 'sales', input: { fields: ['amount'] } } },
  metrics: {},
  pages: [{ title: 'Overview', components: [{ type: 'notes', items: ['Orders'] }] }],
};
const context: McpAuthContext = {
  clientId: 'test',
  userId: 'user',
  projectId: 'orders',
  roles: ['viewer'],
  resource: 'http://localhost/mcp',
  scopes: ['mcp:read'],
  authFlow: 'mcp',
};
const origin = new PublicOriginService(
  new ConfigService({ PUBLIC_ORIGIN: 'https://owox.example/app/' })
);
const request = { export_to: 'claude_artifact' as const, connector: 'dev' };
let tool: GetDashboardFileTool;
let definitions: DashboardDefinitionService;
let dataSource: DataSource;
let dashboardId: string;

function blocks(result: McpToolResult): { instructions: string; receipt: unknown; file: string } {
  const [first, second] = z
    .array(z.object({ type: z.literal('text'), text: z.string() }))
    .length(2)
    .parse(result.content);
  const [instructions, receipt] = first.text.split('\n');
  return { instructions, receipt: JSON.parse(receipt), file: second.text };
}

describe('get_dashboard_file', () => {
  beforeEach(async () => {
    dataSource = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [McpDashboardDefinition],
      synchronize: true,
    });
    await dataSource.initialize();
    definitions = new DashboardDefinitionService(
      dataSource.getRepository(McpDashboardDefinition),
      origin
    );
    tool = new GetDashboardFileTool(definitions);
    dashboardId = (await definitions.register(config, context)).id;
  });

  afterEach(async () => {
    await dataSource.destroy();
  });

  it('declares a read-only tool without a preview resource', () => {
    expect(tool.annotations).toEqual({
      title: 'Get an OWOX dashboard file',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(tool.requiredScopes).toEqual(['mcp:read']);
    expect(tool).not.toHaveProperty('_meta');
  });

  it('returns the instructions with the receipt, then the complete file as text', async () => {
    const result = await tool.handler({ dashboard_id: dashboardId, ...request }, context);
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toBeUndefined();
    const { instructions, receipt, file } = blocks(result);
    const { sha256, size_bytes } = z
      .object({ sha256: z.string(), size_bytes: z.number() })
      .parse(receipt);
    expect(instructions).toBe(
      `The next text block is the complete dashboard.html. Use that text exactly. Do not change or shorten it. If you can run code, check that its SHA-256 digest is ${sha256}. Publish this exact HTML as a Claude Artifact. Give the publisher all returned capabilities without changes and open the published link.`
    );
    expect(receipt).toEqual({
      dashboard_id: dashboardId,
      export_to: 'claude_artifact',
      filename: 'dashboard.html',
      sha256,
      size_bytes,
      capabilities: expect.any(Object),
    });
    expect(createHash('sha256').update(file).digest('hex')).toBe(sha256);
    expect(Buffer.byteLength(file)).toBe(size_bytes);
    expect(file).toMatch(/^<!doctype html>/i);
    expect(file).toContain('Orders');
  });

  it('gives the Worker file and its instruction for a ChatGPT Site', async () => {
    const result = await tool.handler(
      { dashboard_id: dashboardId, export_to: 'chatgpt_site', connector: 'fixture-connector' },
      context
    );
    const { instructions, receipt, file } = blocks(result);
    expect(instructions).toContain('The next text block is the complete dashboard-worker.mjs.');
    expect(instructions).toContain('Publish dashboard-worker.mjs with the Worker ESM starter.');
    expect(receipt).toMatchObject({
      filename: 'dashboard-worker.mjs',
      connector_id: 'fixture-connector',
    });
    expect(file).toContain('/api/dashboard/query');
  });

  it('does not give the file to another user or another project', async () => {
    for (const other of [
      { ...context, userId: 'colleague' },
      { ...context, projectId: 'other' },
    ]) {
      const result = await tool.handler({ dashboard_id: dashboardId, ...request }, other);
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain('OWOX has no dashboard');
      expect(result.structuredContent).toBeUndefined();
    }
  });

  it('reports an unknown dashboard_id', async () => {
    const result = await tool.handler({ dashboard_id: 'a'.repeat(64), ...request }, context);
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('30 days');
  });

  it('requires dashboard_id, export_to and connector and rejects unknown keys', () => {
    const valid = {
      dashboard_id: 'a'.repeat(64),
      export_to: 'claude_artifact',
      connector: 'dev',
    };
    expect(tool.zodSchema.safeParse(valid).success).toBe(true);
    for (const key of ['dashboard_id', 'export_to', 'connector'] as const) {
      const { [key]: _omitted, ...rest } = valid;
      expect(tool.zodSchema.safeParse(rest).success).toBe(false);
    }
    expect(tool.zodSchema.safeParse({ ...valid, config }).success).toBe(false);
    expect(tool.zodSchema.safeParse({ ...valid, part: 1 }).success).toBe(false);
  });

  it('gives ChatGPT a definition that names only the ChatGPT Site', () => {
    const { description, zodSchema } = tool.chatgptDefinition;
    expect(description + JSON.stringify(z.toJSONSchema(zodSchema))).not.toMatch(/claude/i);
    const valid = { dashboard_id: 'a'.repeat(64), export_to: 'chatgpt_site', connector: 'owox' };
    expect(zodSchema.safeParse(valid).success).toBe(true);
    expect(zodSchema.safeParse({ ...valid, export_to: 'claude_artifact' }).success).toBe(false);
    expect(zodSchema.safeParse({ ...valid, config }).success).toBe(false);
  });
});
