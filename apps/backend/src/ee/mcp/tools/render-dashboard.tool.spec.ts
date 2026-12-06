import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { fetchPublicUrl } from '../../../common/helpers/safe-url.helper';
import type { McpAuthContext } from '../auth/mcp-auth-context';
import { dashboardConfigSchema } from '../dashboard/dashboard-config';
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
const tool = new RenderDashboardTool();
const brandedPreviewSchema = z.object({ dashboard_id: z.string(), config: dashboardConfigSchema });

describe('render_dashboard brand assets', () => {
  beforeEach(() => fetchAsset.mockReset());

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
    const preview = brandedPreviewSchema.parse(result.structuredContent);
    expect(preview.config).toEqual({
      ...config,
      theme: { logo: { src: logoData, alt: 'Shop' } },
    });
    const reopened = await tool.handler({ config: preview.config }, context);
    expect(reopened.isError).toBeFalsy();
    expect(reopened.structuredContent).toEqual({
      dashboard_id: preview.dashboard_id,
    });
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

  it('saves the exact embedded brand after the original URL changes', async () => {
    const src = 'https://brand.example/logo.svg';
    const original = { ...config, theme: { logo: { src, alt: 'Shop' } } };
    fetchAsset.mockResolvedValueOnce(
      new Response(logo, { headers: { 'content-type': 'image/svg+xml' } })
    );
    const result = await tool.handler({ config: original }, context);
    const preview = brandedPreviewSchema.parse(result.structuredContent);
    const options = {
      export_to: 'claude_artifact' as const,
      connector: 'My OWOX',
      dashboard_id: preview.dashboard_id,
    };
    fetchAsset.mockResolvedValueOnce(
      new Response(logo.replace('r="3"', 'r="4"'), { headers: { 'content-type': 'image/svg+xml' } })
    );
    expect((await tool.handler({ ...options, config: original }, context)).isError).toBe(true);
    const saved = await tool.handler({ ...options, config: preview.config }, context);
    expect(saved.isError).toBeFalsy();
    expect(saved.structuredContent).toMatchObject({
      filename: 'dashboard.html',
      dashboard_id: options.dashboard_id,
    });
    expect(saved.content).toContainEqual(
      expect.objectContaining({
        type: 'resource',
        resource: expect.objectContaining({ text: expect.stringContaining(logoData) }),
      })
    );
    expect(fetchAsset).toHaveBeenCalledTimes(2);
  });

  it('keeps the preview lightweight and reports incomplete file requests', async () => {
    const preview = await tool.handler({ config }, context);
    expect(preview.content.map(item => item.type)).toEqual(['text']);
    expect(preview.structuredContent).toEqual({
      dashboard_id: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect((await tool.handler({ config, part: 1 }, context)).isError).toBe(true);
    const oversizedPart = await tool.handler(
      {
        config,
        ...brandedPreviewSchema.pick({ dashboard_id: true }).parse(preview.structuredContent),
        export_to: 'chatgpt_site',
        connector: 'dev',
        part: 100_000,
      },
      context
    );
    expect(oversizedPart.isError).toBe(true);
  });

  it('requires the export fingerprint and frozen assets for each part', async () => {
    const original = {
      ...config,
      theme: { logo: { src: 'https://brand.example/logo.svg', alt: 'Shop' } },
    };
    const request = { config: original, export_to: 'claude_artifact' as const, connector: 'dev' };
    fetchAsset.mockResolvedValueOnce(new Response(logo));
    const file = await tool.handler(request, context);
    const frozen = brandedPreviewSchema.parse(file.structuredContent);
    const { sha256 } = z.object({ sha256: z.string() }).parse(file.structuredContent);
    expect(
      (await tool.handler({ ...request, config: frozen.config, part: 1 }, context)).isError
    ).toBe(true);
    expect(
      (await tool.handler({ ...request, dashboard_id: frozen.dashboard_id, part: 1 }, context))
        .isError
    ).toBe(true);
    const piece = await tool.handler({ ...request, ...frozen, part: 1 }, context);
    expect(piece.structuredContent).toMatchObject({
      part: 1,
      sha256,
    });
    expect(fetchAsset).toHaveBeenCalledTimes(1);
  });

  it('directs a missing Site connector to eligibility lookup and a Site Worker retry', async () => {
    const request = { config, export_to: 'chatgpt_site' as const };
    const missing = await tool.handler(request, context);
    expect(missing).toMatchObject({
      isError: true,
      content: [
        { type: 'text', text: expect.stringMatching(/list_plugin_eligibility.*chatgpt_site/) },
      ],
    });
    const retry = await tool.handler({ ...request, connector: 'fixture-connector' }, context);
    expect(retry.structuredContent).toMatchObject({
      filename: 'dashboard-worker.mjs',
      connector_id: 'fixture-connector',
    });
  });

  it('embeds a supplied WOFF2 file once when both font roles use it', async () => {
    const bytes = readFileSync(join(__dirname, '../../../../test/fixtures/dashboard-font.woff2'));
    fetchAsset.mockResolvedValueOnce(new Response(new Uint8Array(bytes)));
    const font = { family: 'Shop', src: 'https://brand.example/shop.woff2' };
    const theme = { font_body: font, font_mono: font };
    const result = await tool.handler({ config: { ...config, theme } }, context);
    const embedded = { ...font, src: 'data:font/woff2;base64,' + bytes.toString('base64') };
    expect(result.structuredContent).toMatchObject({
      config: { theme: { font_body: embedded, font_mono: embedded } },
    });
    expect(fetchAsset).toHaveBeenCalledTimes(1);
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
});
