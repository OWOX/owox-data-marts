import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { PublicOriginService } from '../../../common/config/public-origin.service';
import { fetchPublicUrl } from '../../../common/helpers/safe-url.helper';
import type { McpAuthContext } from '../auth/mcp-auth-context';
import { dashboardConfigSchema } from '../dashboard/dashboard-config';
import { DashboardDefinitionService } from '../dashboard/dashboard-definition.service';
import { McpDashboardDefinition } from '../dashboard/entities/mcp-dashboard-definition.entity';
import { DASHBOARD_FORECAST_GUIDE } from '../instructions/dashboard-guides';
import { RenderDashboardTool } from './render-dashboard.tool';

jest.mock('../../../common/helpers/safe-url.helper', () => ({ fetchPublicUrl: jest.fn() }));

const fetchAsset = jest.mocked(fetchPublicUrl);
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
const logo = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle r="3"/></svg>';
const logoData = 'data:image/svg+xml;base64,' + Buffer.from(logo).toString('base64');
const origin = new PublicOriginService(
  new ConfigService({ PUBLIC_ORIGIN: 'https://owox.example/app/' })
);
const fingerprint = z.object({ dashboard_id: z.string() });
let tool: RenderDashboardTool;
let dataSource: DataSource;

describe('render_dashboard', () => {
  beforeEach(async () => {
    fetchAsset.mockReset();
    dataSource = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [McpDashboardDefinition],
      synchronize: true,
    });
    await dataSource.initialize();
    tool = new RenderDashboardTool(
      new DashboardDefinitionService(dataSource.getRepository(McpDashboardDefinition), origin),
      origin
    );
  });

  afterEach(async () => {
    await dataSource.destroy();
  });

  async function storedId(): Promise<string> {
    return fingerprint.parse((await tool.handler({ config }, context)).structuredContent)
      .dashboard_id;
  }

  it('embeds the supplied public logo once under read scope and reopens the embedded definition offline', async () => {
    const src = 'https://brand.example/logo.svg';
    fetchAsset.mockResolvedValueOnce(
      new Response(logo, { headers: { 'content-type': 'image/svg+xml' } })
    );
    const theme = { logo: { src, alt: 'Shop' } };
    const result = await tool.handler({ config: { ...config, theme } }, context);
    expect(result.isError).toBeFalsy();
    expect(fetchAsset).toHaveBeenCalledWith(
      src,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
      { allowedProtocols: ['https:'] }
    );
    const { dashboard_id } = fingerprint.parse(result.structuredContent);
    expect(dashboard_id).toMatch(/^[a-f0-9]{64}$/);
    expect(result.structuredContent).toEqual({ dashboard_id });
    expect(JSON.stringify(result.content)).not.toContain(logoData);
    const embedded = dashboardConfigSchema.parse(result._meta?.dashboard_config);
    expect(embedded).toEqual({
      ...config,
      theme: { logo: { src: logoData, alt: 'Shop' } },
    });
    const reopened = await tool.handler({ config: embedded }, context);
    expect(reopened.isError).toBeFalsy();
    expect(reopened.structuredContent).toEqual(result.structuredContent);
    expect(reopened._meta).toEqual(result._meta);
    expect(fetchAsset).toHaveBeenCalledTimes(1);
  });

  it('validates the project before reading any brand asset', async () => {
    const result = await tool.handler(
      {
        config: {
          ...config,
          project: { id: 'other', title: 'Other' },
          theme: { logo: { src: 'https://brand.example/logo.png' } },
        },
      },
      context
    );
    expect(result.isError).toBe(true);
    expect(fetchAsset).not.toHaveBeenCalled();
  });

  it('ignores dashboard_id when the call has a config', async () => {
    const monthly = {
      ...config,
      anchor: { query: 'orders', value: 'amount' },
      queries: {
        ...config.queries,
        monthly: {
          data_mart_id: 'sales',
          scope: 'range',
          date_field: 'day',
          input: { fields: ['day'], date_buckets: [{ field: 'day', unit: 'MONTH' }] },
        },
      },
    };
    const other = await storedId();
    const stored = await tool.handler({ config: monthly, dashboard_id: other }, context);
    expect(stored.isError).toBeFalsy();
    expect(stored._meta?.dashboard_config).toMatchObject({
      queries: { monthly: { input: { limit: 36 } } },
    });
    expect(fingerprint.parse(stored.structuredContent).dashboard_id).not.toBe(other);
  });

  it('gives a changed logo link a new dashboard_id and keeps the earlier embedded logo', async () => {
    const original = { ...config, theme: { logo: { src: 'https://brand.example/logo.svg' } } };
    fetchAsset.mockResolvedValueOnce(new Response(logo));
    const first = await tool.handler({ config: original }, context);
    const { dashboard_id } = fingerprint.parse(first.structuredContent);
    const replacement = logo.replace('r="3"', 'r="7"');
    fetchAsset.mockResolvedValueOnce(new Response(replacement));
    const replaced = await tool.handler(
      { config: { ...config, theme: { logo: { src: 'https://brand.example/new.svg' } } } },
      context
    );
    expect(fingerprint.parse(replaced.structuredContent).dashboard_id).not.toBe(dashboard_id);
    expect(replaced._meta?.dashboard_config).toMatchObject({
      theme: {
        logo: { src: 'data:image/svg+xml;base64,' + Buffer.from(replacement).toString('base64') },
      },
    });
    const earlier = await tool.handler({ dashboard_id }, context);
    expect(earlier._meta?.dashboard_config).toMatchObject({ theme: { logo: { src: logoData } } });
    expect(fetchAsset).toHaveBeenCalledTimes(2);
  });

  it('rejects the file inputs as unknown keys', () => {
    const base = { config, dashboard_id: 'a'.repeat(64) };
    expect(tool.zodSchema.safeParse(base).success).toBe(true);
    for (const extra of [{ export_to: 'claude_artifact' }, { connector: 'dev' }, { part: 1 }])
      expect(tool.zodSchema.safeParse({ ...base, ...extra }).success).toBe(false);
  });

  it('warns when the text of a forecast quotes a figure', async () => {
    const example = JSON.parse(DASHBOARD_FORECAST_GUIDE.match(/```json\n([\s\S]*?)\n```/)![1]);
    const forecastContext = { ...context, projectId: example.project.id };
    const text = async (definition: object) =>
      (await tool.handler({ config: definition }, forecastContext)).content[0];
    expect(await text(example)).toEqual({
      type: 'text',
      text: expect.not.stringContaining('Warnings:'),
    });
    expect(await text({ ...example, lede: 'Revenue grows 12% next year.' })).toEqual({
      type: 'text',
      text: expect.stringMatching(
        /connector\. Warnings: lede quotes a figure \(“Revenue grows 12% next year\.”\)\. Let the page show the numbers\.$/
      ),
    });
  });

  it('gives each host one definition that does not name a host', () => {
    expect(tool).not.toHaveProperty('chatgptDefinition');
    expect(tool.description + JSON.stringify(z.toJSONSchema(tool.zodSchema))).not.toMatch(
      /claude/i
    );
    expect(tool.zodSchema.safeParse({ config: { ...config, ask_agent: false } }).success).toBe(
      true
    );
  });

  it('reads the ask_claude key of OWOX 0.48.0 as ask_agent', async () => {
    const result = await tool.handler({ config: { ...config, ask_claude: false } }, context);
    expect(result._meta?.dashboard_config).toMatchObject({ ask_agent: false });
    expect(result._meta?.dashboard_config).not.toHaveProperty('ask_claude');
    const current = await tool.handler({ config: { ...config, ask_agent: false } }, context);
    expect(result.structuredContent).toEqual(current.structuredContent);
    expect(tool.zodSchema.safeParse({ config: { ...config, ask_claude: false } }).success).toBe(
      true
    );
    expect(tool.zodSchema.safeParse({ config: { ...config, ask_claude: true } }).success).toBe(
      false
    );
  });

  it('declares an idempotent tool that stores a definition and has a preview resource', () => {
    expect(tool.annotations).toEqual({
      title: 'Render an OWOX dashboard',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    });
    expect(tool._meta.ui.resourceUri).toBe('ui://owox/dashboard-v1.html');
  });

  it('supplies the deployment origin to the preview even for an older cloud config', async () => {
    const preview = await tool.handler(
      { config: { ...config, app_url: 'https://app.owox.com' } },
      context
    );
    expect(preview._meta?.public_origin).toBe('https://owox.example');
  });

  it('points the preview text to get_dashboard_file', async () => {
    const preview = await tool.handler({ config }, context);
    const dashboard_id = fingerprint.parse(preview.structuredContent).dashboard_id;
    expect(preview.content).toContainEqual({
      type: 'text',
      text: expect.stringMatching(
        new RegExp(
          `To get the file, call get_dashboard_file with dashboard_id ${dashboard_id}, export_to and connector\\.$`
        )
      ),
    });
    expect(preview.structuredContent).toEqual({ dashboard_id });
  });

  it.each([
    { family: 'Shop', src: 'https://brand.example/shop.woff2' },
    { family: 'Shop', src: 'data:font/woff2;base64,AAAA' },
  ])('rejects a font file without a request', async font => {
    const theme = { font_mono: font };
    const result = await tool.handler({ config: { ...config, theme } }, context);
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain(
      'Provide a font family name. OWOX does not accept font files.'
    );
    expect(fetchAsset).not.toHaveBeenCalled();
  });

  it('uses the supplied image bytes only as a static logo', async () => {
    const invalid =
      'data:image/svg+xml;base64,' +
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><foreignObject/></svg>').toString(
        'base64'
      );
    const result = await tool.handler(
      { config: { ...config, theme: { logo: { src: invalid } } } },
      context
    );
    expect(result.isError).toBe(true);
    expect(fetchAsset).not.toHaveBeenCalled();
  });

  it('rejects a remote logo over the size limit when the response has no content-length', async () => {
    const body = new Response('x'.repeat(50_001));
    expect(body.headers.get('content-length')).toBeNull();
    fetchAsset.mockResolvedValueOnce(body);
    const result = await tool.handler(
      { config: { ...config, theme: { logo: { src: 'https://brand.example/logo.png' } } } },
      context
    );
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('Dashboard logo exceeds 50000 bytes.');
  });

  it('rejects a remote SVG logo that contains a script', async () => {
    fetchAsset.mockResolvedValueOnce(
      new Response('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
    );
    const result = await tool.handler(
      { config: { ...config, theme: { logo: { src: 'https://brand.example/logo.svg' } } } },
      context
    );
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('Unsupported dashboard logo file.');
  });

  it.each([
    new Response('<html>Not an image</html>', { headers: { 'content-type': 'image/png' } }),
    new Response(logo, { headers: { 'content-length': '300001' } }),
    new Response(null, { status: 404 }),
  ])('rejects an invalid or unavailable remote logo', async response => {
    fetchAsset.mockResolvedValueOnce(response);
    const result = await tool.handler(
      { config: { ...config, theme: { logo: { src: 'https://brand.example/logo.png' } } } },
      context
    );
    expect(fetchAsset).toHaveBeenCalledTimes(1);
    expect(result.isError).toBe(true);
    expect(result._meta?.dashboard_config).toBeUndefined();
  });

  it('hides a stored dashboard from another user of the project', async () => {
    const colleague = { ...context, userId: 'colleague' };
    const dashboard_id = await storedId();
    const opened = await tool.handler({ dashboard_id }, colleague);
    expect(opened.isError).toBe(true);
    expect(JSON.stringify(opened.content)).toContain('Only the author can use');
    const own = await tool.handler({ config: { ...config, title: 'Mine' } }, colleague);
    expect(fingerprint.parse(own.structuredContent).dashboard_id).not.toBe(dashboard_id);
    const original = await tool.handler({ dashboard_id }, context);
    expect(original._meta?.dashboard_config).toMatchObject({ title: 'Orders' });
  });

  it('reports an unknown dashboard_id', async () => {
    const result = await tool.handler({ dashboard_id: 'a'.repeat(64) }, context);
    expect(result).toMatchObject({
      isError: true,
      content: [
        {
          type: 'text',
          text: 'OWOX has no dashboard with this dashboard_id for this user. Only the author can use a stored dashboard. OWOX keeps a definition for 30 days after its last use. Send the config again.',
        },
      ],
    });
  });

  it('asks for config or dashboard_id', async () => {
    const result = await tool.handler({}, context);
    expect(result).toMatchObject({
      isError: true,
      content: [{ text: 'Supply config or dashboard_id.' }],
    });
  });

  it('lists every validation problem', async () => {
    const bad = {
      ...config,
      pages: [
        {
          title: 'Overview',
          components: [
            { type: 'trend', metric: 'first' },
            { type: 'trend', metric: 'second' },
          ],
        },
      ],
    };
    const result = await tool.handler({ config: bad }, context);
    expect(result.isError).toBe(true);
    const [{ text }] = z.array(z.object({ text: z.string() })).parse(result.content);
    expect(text.split('\n')).toEqual(['Unknown metric "first".', 'Unknown metric "second".']);
  });
});
