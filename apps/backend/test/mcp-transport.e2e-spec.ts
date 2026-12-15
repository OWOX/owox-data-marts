import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { INestApplication } from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { Client } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { z } from 'zod';
import { closeTestApp, createTestApp, setupPublishedDataMart } from '@owox/test-utils';
import { DATA_STORAGE_REPORT_READER_RESOLVER } from '../src/data-marts/data-storage-types/data-storage-providers';
import { DataStorageType } from '../src/data-marts/data-storage-types/enums/data-storage-type.enum';
import { DataMartSchemaProviderFacade } from '../src/data-marts/data-storage-types/facades/data-mart-schema-provider.facade';
import type { DataStorageReportReader } from '../src/data-marts/data-storage-types/interfaces/data-storage-report-reader.interface';
import { ReportDataBatch } from '../src/data-marts/dto/domain/report-data-batch.dto';
import { ReportDataDescription } from '../src/data-marts/dto/domain/report-data-description.dto';
import { ReportDataHeader } from '../src/data-marts/dto/domain/report-data-header.dto';
import { DataMartRun } from '../src/data-marts/entities/data-mart-run.entity';
import { DataMartRunStatus } from '../src/data-marts/enums/data-mart-run-status.enum';
import { DataMartRunType } from '../src/data-marts/enums/data-mart-run-type.enum';
import { DataMartTableReferenceService } from '../src/data-marts/services/data-mart-table-reference.service';
import { SourceDataLastUpdatedService } from '../src/data-marts/services/source-data-last-updated.service';
import { MCP_AUTH_PORT } from '../src/ee/mcp/auth/mcp-auth.port';
import type { McpAuthPort } from '../src/ee/mcp/auth/mcp-auth.port';
import { dashboardGuide } from '../src/ee/mcp/instructions/dashboard-guides';
import type { QueryDataMartInput } from '../src/ee/mcp/tools/query-data-mart.input';

/**
 * Exercises the real createMcpHandler mount (McpHttpEntryService + McpAuthMiddleware) end to end:
 * a real @modelcontextprotocol/client talking real HTTP to a real listening NestJS app, not a
 * mocked McpServer/HttpAdapterHost like the unit specs use. NullIdpProvider's verifyMcpAccessToken
 * always returns null (it has no MCP support). The test auth port issues a read/write identity
 * and a read-only identity for each dashboard client on the shared MCP resource.
 */
describe('MCP transport (e2e)', () => {
  let app: INestApplication | undefined;
  let baseUrl: URL;
  let dataMartId: string;
  let runs: Repository<DataMartRun>;
  const originalMcpPublicBaseUrl = process.env.MCP_PUBLIC_BASE_URL;
  const originalOwoxAuthPublicBaseUrl = process.env.OWOX_AUTH_PUBLIC_BASE_URL;
  const TEST_TOKEN = 'e2e-mcp-token';
  const dashboardClients = new Map<string, 'claude' | 'chatgpt'>([
    ['e2e-claude-dashboard', 'claude'],
    ['e2e-chatgpt-dashboard', 'chatgpt'],
  ]);
  let hasProjectAccess = true;

  const fakeAuthPort: McpAuthPort = {
    verifyToken: async (token, resource) => {
      const integration = dashboardClients.get(token);
      if ((!integration && token !== TEST_TOKEN) || !hasProjectAccess) return null;
      return {
        clientId: 'e2e-client',
        // Matches the REST fixture's NullIdpProvider identity.
        userId: '0',
        projectId: '0',
        roles: ['admin'],
        resource,
        scopes: integration ? ['mcp:read'] : ['mcp:read', 'mcp:write'],
        authFlow: 'mcp',
        integration,
      };
    },
  };

  beforeAll(async () => {
    process.env.OWOX_AUTH_PUBLIC_BASE_URL = 'https://app.owox.com';

    const reader: DataStorageReportReader = {
      type: DataStorageType.GOOGLE_BIGQUERY,
      honorsQueryTimeout: true,
      prepareReportData: async () => new ReportDataDescription([new ReportDataHeader('date')]),
      readReportDataBatch: async () => new ReportDataBatch([['2026-10-20']], null),
      finalize: async () => undefined,
      getState: () => null,
      initFromState: async () => undefined,
    };
    // Only warehouse I/O is replaced: the MCP tool, facade, composer, validators and run
    // persistence stay real, so a rejected request is checked against actual SQLite rows.
    const testApp = await createTestApp([
      { provide: MCP_AUTH_PORT, useValue: fakeAuthPort },
      {
        provide: DATA_STORAGE_REPORT_READER_RESOLVER,
        useValue: { resolve: async () => reader },
      },
      {
        provide: DataMartSchemaProviderFacade,
        useValue: {
          getActualDataMartSchema: async () => ({
            type: 'bigquery-data-mart-schema',
            fields: [
              { name: 'date', type: 'DATE', mode: 'NULLABLE', status: 'CONNECTED' },
              { name: 'revenue', type: 'NUMERIC', mode: 'NULLABLE', status: 'CONNECTED' },
            ],
          }),
        },
      },
      {
        provide: DataMartTableReferenceService,
        useValue: {
          resolveTableName: async () => '`test.dataset.data`',
          ensureSqlViewIsUpToDate: async () => '`test.dataset.data`',
        },
      },
      {
        provide: SourceDataLastUpdatedService,
        useValue: {
          resolveForSql: async () => ({
            dataLastUpdatedAt: null,
            computedAt: '2026-10-20T00:00:00.000Z',
            coverage: 'unavailable',
            sources: [],
          }),
        },
      },
    ]);
    app = testApp.app;
    ({ dataMartId } = await setupPublishedDataMart(testApp.agent));
    runs = app.get<Repository<DataMartRun>>(getRepositoryToken(DataMartRun));

    // A real @modelcontextprotocol/client needs an actual listening address — supertest drives
    // the app in-process and can't be reused for a real HTTP client transport. MCP_PUBLIC_BASE_URL
    // is set only now, from the real assigned port: McpResourceResolverService compares against
    // `req.host`, which (confirmed empirically, this Express version) includes the port — so the
    // configured base URL has to match that shape exactly for the shared-resource identity check
    // to succeed. McpConfigService/McpResourceResolverService both read it live per request (a
    // getter over ConfigService, not cached at construction), so setting it post-listen is safe.
    await app.listen(0);
    const address = app.getHttpServer().address() as AddressInfo;
    process.env.MCP_PUBLIC_BASE_URL = `http://127.0.0.1:${address.port}`;
    baseUrl = new URL(`http://127.0.0.1:${address.port}/mcp`);
  });

  afterAll(async () => {
    if (app) {
      await closeTestApp(app);
    }
    if (originalMcpPublicBaseUrl === undefined) {
      delete process.env.MCP_PUBLIC_BASE_URL;
    } else {
      process.env.MCP_PUBLIC_BASE_URL = originalMcpPublicBaseUrl;
    }
    if (originalOwoxAuthPublicBaseUrl === undefined) {
      delete process.env.OWOX_AUTH_PUBLIC_BASE_URL;
    } else {
      process.env.OWOX_AUTH_PUBLIC_BASE_URL = originalOwoxAuthPublicBaseUrl;
    }
  });

  const connectClient = async (
    era: 'legacy' | 'modern' = 'legacy',
    token = TEST_TOKEN
  ): Promise<Client> => {
    const client = new Client(
      { name: 'e2e-test-client', version: '1.0.0' },
      era === 'modern' ? { versionNegotiation: { mode: 'auto' } } : undefined
    );
    const transport = new StreamableHTTPClientTransport(baseUrl, {
      authProvider: { token: async () => token } as never,
    });
    await client.connect(transport);
    expect(client.getProtocolEra()).toBe(era);
    return client;
  };

  it.each([...dashboardClients])(
    'returns a dashboard definition and exports its file without running server-side queries for %s',
    async (token, integration) => {
      const client = await connectClient('legacy', token);
      try {
        const uri = 'ui://owox/dashboard-v1.html';
        const before = await runs.countBy({ dataMartId });
        const { tools } = await client.listTools();
        const render = tools.find(tool => tool.name === 'render_dashboard');
        expect(render).toMatchObject({
          _meta: { ui: { resourceUri: uri, visibility: ['model'] } },
          annotations: {
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: true,
            openWorldHint: true,
          },
        });
        expect(Object.keys(render?.inputSchema.properties ?? {}).sort()).toEqual([
          'config',
          'dashboard_id',
        ]);
        const fileTool = tools.find(tool => tool.name === 'get_dashboard_file');
        expect(fileTool).toMatchObject({
          annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          },
          inputSchema: {
            required: ['dashboard_id', 'export_to', 'connector'],
            properties: {
              export_to: {
                enum:
                  integration === 'chatgpt'
                    ? ['chatgpt_site']
                    : ['claude_artifact', 'chatgpt_site'],
              },
              connector: { type: 'string' },
            },
          },
        });
        expect(fileTool?._meta).toBeUndefined();
        expect(/claude/i.test(JSON.stringify([render, fileTool, client.getInstructions()]))).toBe(
          integration !== 'chatgpt'
        );
        expect(tools.find(tool => tool.name === 'query_data_mart')).toMatchObject({
          _meta: { ui: { visibility: ['model', 'app'] } },
          annotations: { readOnlyHint: false },
        });
        const guide = await client.callTool({
          name: 'get_owox_guide',
          arguments: { topic: 'dashboards' },
        });
        expect(guide.isError).toBeFalsy();
        expect(guide.content).toEqual([{ type: 'text', text: dashboardGuide(integration) }]);
        const { resources } = await client.listResources();
        expect(resources.map(resource => resource.uri)).toContain(uri);
        const pageDate = resources.find(resource => resource.uri === uri)?.annotations
          ?.lastModified;
        expect(Date.parse(pageDate ?? '')).toBeLessThanOrEqual(Date.now());
        if (integration === 'chatgpt')
          expect(resources.map(resource => resource.uri)).toEqual([uri]);
        const { contents } = await client.readResource({ uri });
        const sdk = readFileSync(
          require.resolve('@modelcontextprotocol/ext-apps/app-with-deps'),
          'utf8'
        );
        const { text: html } = z.object({ text: z.string() }).parse(contents[0]);
        const inlineModule = html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1];
        expect(inlineModule?.includes(sdk)).toBe(true);
        expect(contents[0]).toMatchObject({
          mimeType: 'text/html;profile=mcp-app',
          text: expect.stringContaining('<!doctype html>'),
          _meta: {
            ui: {
              csp: {
                connectDomains: [],
                resourceDomains: ['https://fonts.googleapis.com', 'https://fonts.gstatic.com'],
              },
            },
          },
        });
        const source = { data_mart_id: dataMartId, fields: [{ name: 'revenue' }] };
        const config = {
          version: 1,
          title: 'Revenue review',
          project: { id: '0', title: 'Local project' },
          theme: {
            logo: {
              src:
                'data:image/svg+xml;base64,' +
                Buffer.from(
                  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><circle r="8"/></svg>'
                ).toString('base64'),
              alt: 'Local shop',
            },
            font_body: 'Georgia',
            tokens: { dark: { '--metric': '#2255aa' } },
          },
          queries: {
            revenue: {
              data_mart_id: dataMartId,
              scope: 'static',
              input: {
                fields: ['revenue'],
                aggregations: [{ field: 'revenue', function: 'SUM' }],
              },
            },
          },
          metrics: {
            amount: {
              label: 'Revenue',
              kind: 'additive',
              format: 'number',
              direction: 'up',
              static: { query: 'revenue', value: 'revenue | SUM' },
              sources: [source],
            },
          },
          pages: [{ title: 'Revenue', components: [{ type: 'scorecards', metrics: ['amount'] }] }],
        };
        const renderConfig = (definition: typeof config) =>
          client.callTool({ name: 'render_dashboard', arguments: { config: definition } });
        const result = await renderConfig(config);
        expect(result.isError).toBeFalsy();
        expect(result._meta?.dashboard_config).toEqual(config);
        const { dashboard_id: dashboardId } = z
          .object({ dashboard_id: z.string().regex(/^[a-f0-9]{64}$/) })
          .parse(result.structuredContent);
        const target = integration === 'claude' ? 'claude_artifact' : 'chatgpt_site';
        const args = {
          dashboard_id: dashboardId,
          export_to: target,
          connector: 'OWOX development',
        };
        const exported = await client.callTool({ name: 'get_dashboard_file', arguments: args });
        expect(exported.isError).toBeFalsy();
        expect(exported.structuredContent).toBeUndefined();
        expect(exported._meta).toBeUndefined();
        const [{ text: receipt }, { text: file }] = z
          .array(z.object({ text: z.string() }))
          .length(2)
          .parse(exported.content);
        const metadata = z
          .object({ sha256: z.string(), size_bytes: z.int().positive() })
          .loose()
          .parse(JSON.parse(receipt.split('\n').at(-1) ?? ''));
        expect(metadata).not.toHaveProperty('part_count');
        expect(file.includes(sdk)).toBe(false);
        expect(createHash('sha256').update(file).digest('hex')).toBe(metadata.sha256);
        expect(Buffer.byteLength(file)).toBe(metadata.size_bytes);
        expect(file).toContain('Revenue');
        expect(file).toContain('query_data_mart');
        expect(file).not.toContain(token);
        const again = await renderConfig(config);
        expect(again.structuredContent).toMatchObject({ dashboard_id: dashboardId });
        const changed = await renderConfig({ ...config, title: 'Different dashboard' });
        expect(changed.isError).toBeFalsy();
        expect(changed.structuredContent).not.toMatchObject({ dashboard_id: dashboardId });
        const earlier = await client.callTool({
          name: 'render_dashboard',
          arguments: { dashboard_id: dashboardId },
        });
        expect(earlier._meta?.dashboard_config).toEqual(config);
        const rejected = await client.callTool({
          name: 'render_dashboard',
          arguments: { config, export_to: target },
        });
        expect(rejected.isError).toBe(true);
        expect(tools.map(tool => tool.name)).not.toContain('export_dashboard');
        expect(
          (await renderConfig({ ...config, project: { ...config.project, id: 'other' } })).isError
        ).toBe(true);
        const denied = await client.callTool({
          name: 'query_data_mart',
          arguments: { data_mart_id: dataMartId, fields: ['date'] },
        });
        expect(denied.isError).toBe(true);
        expect(await runs.countBy({ dataMartId })).toBe(before);
      } finally {
        await client.close();
      }
    }
  );

  it('gets the file of an earlier preview with dashboard_id only', async () => {
    const client = await connectClient('legacy', 'e2e-claude-dashboard');
    try {
      const config = {
        version: 1,
        title: 'Notes',
        project: { id: '0', title: 'Local project' },
        queries: { orders: { data_mart_id: dataMartId, input: { fields: ['revenue'] } } },
        metrics: {},
        pages: [{ title: 'Notes', components: [{ type: 'notes', items: ['Hello'] }] }],
      };
      const preview = await client.callTool({ name: 'render_dashboard', arguments: { config } });
      const { dashboard_id } = z
        .object({ dashboard_id: z.string().regex(/^[a-f0-9]{64}$/) })
        .parse(preview.structuredContent);
      const saved = await client.callTool({
        name: 'get_dashboard_file',
        arguments: { dashboard_id, export_to: 'claude_artifact', connector: 'OWOX development' },
      });
      expect(saved.isError).toBeFalsy();
      expect(saved.structuredContent).toBeUndefined();
      expect(saved._meta?.dashboard_config).toBeUndefined();
      const [{ text }] = z.array(z.object({ text: z.string() })).parse(saved.content);
      expect(JSON.parse(text.split('\n').at(-1) ?? '')).toMatchObject({
        dashboard_id,
        filename: 'dashboard.html',
      });
    } finally {
      await client.close();
    }
  });

  it('serves protocol 2026-07-28 via server/discover and negotiates the modern era', async () => {
    const client = new Client(
      { name: 'e2e-test-client', version: '1.0.0' },
      { versionNegotiation: { mode: 'auto' } }
    );
    const transport = new StreamableHTTPClientTransport(baseUrl, {
      authProvider: { token: async () => TEST_TOKEN } as never,
    });

    await client.connect(transport);
    try {
      expect(client.getProtocolEra()).toBe('modern');

      const tools = await client.listTools();
      expect(Array.isArray(tools.tools)).toBe(true);
      expect(tools.tools.length).toBeGreaterThan(0);
    } finally {
      await client.close();
    }
  });

  it('keeps serving a legacy (2025-era) client via the initialize handshake, unpinned', async () => {
    const client = await connectClient();
    try {
      expect(client.getProtocolEra()).toBe('legacy');

      const tools = await client.listTools();
      expect(Array.isArray(tools.tools)).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('answers a standalone GET (legacy server-initiated SSE probe) with 405, pinning the onTransportError log-severity heuristic', async () => {
    // McpHttpEntryService.isExpectedStandaloneSseRejection assumes a legacy client's standalone GET
    // (opening a server-initiated stream outside a request/response) comes back as exactly GET+405
    // under the new SDK, the same signature the deleted transport handler used to generate itself —
    // pinning it here so a future SDK bump that changes this status silently breaks that assumption
    // via a real test failure instead of quietly turning expected-probe logs into WARN noise.
    const response = await fetch(baseUrl, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        accept: 'text/event-stream',
      },
    });

    expect(response.status).toBe(405);
  });

  it('rejects a token for the wrong resource scope (still real auth, not just a stub pass-through)', async () => {
    const client = new Client({ name: 'e2e-test-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(baseUrl, {
      authProvider: { token: async () => 'not-the-test-token' } as never,
    });

    await expect(client.connect(transport)).rejects.toThrow();
  });

  it('returns an actionable 401 on the next request when a connected user loses project access', async () => {
    const client = await connectClient();
    try {
      await expect(client.listTools()).resolves.toEqual(
        expect.objectContaining({ tools: expect.any(Array) })
      );
      hasProjectAccess = false;

      const response = await fetch(baseUrl, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TEST_TOKEN}`,
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      });

      expect(response.status).toBe(401);
      const body = await response.json();
      expect(body).toEqual({
        statusCode: 401,
        error: 'Unauthorized',
        message: expect.stringMatching(/check your project access.*administrator.*reconnect/),
      });
      expect(response.headers.get('www-authenticate')).toContain('error="invalid_token"');
      expect(response.headers.get('www-authenticate')).toContain(
        `error_description="${body.message}"`
      );
      expect(response.headers.get('www-authenticate')).toContain(
        `resource_metadata="${baseUrl.origin}/.well-known/oauth-protected-resource"`
      );
      await expect(client.listTools()).rejects.toThrow();
    } finally {
      hasProjectAccess = true;
      await client.close();
    }
  });

  describe.each(['legacy', 'modern'] as const)('query_data_mart run history (%s)', era => {
    beforeAll(async () => {
      const client = await connectClient(era);
      try {
        const details = await client.callTool({
          name: 'get_data_mart_details_by_id',
          arguments: { data_mart_id: dataMartId },
        });
        expect(details.isError).toBeFalsy();
        expect(details.structuredContent).toMatchObject({
          fields: expect.arrayContaining([
            expect.objectContaining({ name: 'date', type: 'DATE' }),
            expect.objectContaining({ name: 'revenue', type: 'NUMERIC' }),
          ]),
        });
      } finally {
        await client.close();
      }
    });

    const invalidQueries: Array<{
      name: string;
      args: Partial<QueryDataMartInput>;
      errorCode: string;
    }> = [
      { name: 'unknown selected field', args: { fields: ['ghost'] }, errorCode: 'field_not_found' },
      {
        name: 'unknown filter field',
        args: { filters: [{ field: 'ghost', operator: 'eq', value: 'x' }] },
        errorCode: 'field_not_found',
      },
      {
        name: 'unknown sort field',
        args: { sort: [{ field: 'ghost', direction: 'asc' }] },
        errorCode: 'field_not_found',
      },
      {
        name: 'aggregation incompatible with the field type',
        args: { aggregations: [{ field: 'date', function: 'SUM' }] },
        errorCode: 'aggregation_not_allowed',
      },
      {
        name: 'date bucket on a numeric field',
        args: { fields: ['revenue'], date_buckets: [{ field: 'revenue', unit: 'MONTH' }] },
        errorCode: 'invalid_date_bucket',
      },
      {
        name: 'filter operator incompatible with the field type',
        args: { filters: [{ field: 'revenue', operator: 'contains', value: 'x' }] },
        errorCode: 'invalid_operator',
      },
      {
        name: 'invalid filter value',
        args: { filters: [{ field: 'date', operator: 'between', value: 'x' }] },
        errorCode: 'invalid_filter_value',
      },
    ];

    it.each(invalidQueries)(
      'returns a tool error and creates no run for $name',
      async ({ args, errorCode }) => {
        const countBefore = await runs.countBy({ dataMartId });
        const client = await connectClient(era);
        try {
          const result = await client.callTool({
            name: 'query_data_mart',
            arguments: { data_mart_id: dataMartId, fields: ['date'], limit: 10, ...args },
          });

          expect(result.isError).toBe(true);
          expect(result.structuredContent).toMatchObject({ error_code: errorCode });
          expect(await runs.countBy({ dataMartId })).toBe(countBefore);
        } finally {
          await client.close();
        }
      }
    );

    it.each([{ fields: [] }, { limit: 0 }, { limit: 1001 }])(
      'creates no run when the SDK rejects malformed arguments: %j',
      async args => {
        const countBefore = await runs.countBy({ dataMartId });
        const client = await connectClient(era);
        try {
          const result = await client.callTool({
            name: 'query_data_mart',
            arguments: { data_mart_id: dataMartId, fields: ['date'], limit: 10, ...args },
          });

          expect(result.isError).toBe(true);
          expect(result.content).toEqual([
            expect.objectContaining({
              type: 'text',
              text: expect.stringContaining('Input validation error'),
            }),
          ]);
          expect(await runs.countBy({ dataMartId })).toBe(countBefore);
        } finally {
          await client.close();
        }
      }
    );

    it('returns rows and persists exactly one MCP_QUERY run for a valid query', async () => {
      const before = await runs.findBy({ dataMartId });
      const client = await connectClient(era);
      try {
        const result = await client.callTool({
          name: 'query_data_mart',
          arguments: { data_mart_id: dataMartId, fields: ['date'], limit: 10 },
        });

        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toMatchObject({
          columns: ['date'],
          returned_rows: 1,
          rows: 'date\n2026-10-20',
          source: { data_mart: { id: dataMartId } },
        });
        const after = await runs.findBy({ dataMartId });
        const created = after.filter(run => !before.some(existing => existing.id === run.id));
        expect(created).toEqual([
          expect.objectContaining({
            type: DataMartRunType.MCP_QUERY,
            status: DataMartRunStatus.SUCCESS,
            createdById: '0',
          }),
        ]);
      } finally {
        await client.close();
      }
    });
  });
});
