import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { z } from 'zod';
import { PublicOriginService } from '../../../common/config/public-origin.service';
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
const origin = new PublicOriginService(
  new ConfigService({ PUBLIC_ORIGIN: 'https://owox.example/app/' })
);
const fingerprint = z.object({ dashboard_id: z.string() });
const receipt = fingerprint.extend({ sha256: z.string(), part_count: z.number() });
let tool: RenderDashboardTool;

describe('render_dashboard brand assets', () => {
  beforeEach(() => {
    fetchAsset.mockReset();
    tool = new RenderDashboardTool(origin);
  });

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
    // Existing clients received this fingerprint for the embedded fixture.
    expect(dashboard_id).toBe('800862a296052333da68dc2b0115dbdde6933a1e045e9659f61dfd24b9bb5787');
    expect(result.structuredContent).toEqual({ dashboard_id });
    expect(JSON.stringify(result.content)).not.toContain(logoData);
    const embedded = dashboardConfigSchema.parse(result._meta?.dashboard_config);
    expect(embedded).toEqual({
      ...config,
      theme: { logo: { src: logoData, alt: 'Shop' } },
    });
    const reopened = await tool.handler({ config: embedded, dashboard_id }, context);
    expect(reopened.isError).toBeFalsy();
    expect(reopened.structuredContent).toEqual({ dashboard_id });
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

  it('requires a new preview when an older dashboard used a different query limit', async () => {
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
    // This preview used the query tool's previous default of 20 rows.
    const dashboard_id = '0ea2377e67f579921fe56b114d24c7d109e8c7665dcb1d56151f6546446a9bb4';
    const old = await tool.handler({ config: monthly, dashboard_id }, context);
    expect(old).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining('open a new preview') }],
    });
    const fresh = await tool.handler({ config: monthly }, context);
    expect(fresh._meta?.dashboard_config).toMatchObject({
      queries: { monthly: { input: { limit: 36 } } },
    });
    expect(fingerprint.parse(fresh.structuredContent).dashboard_id).not.toBe(dashboard_id);
  });

  it('saves the exact embedded brand after the original URL changes', async () => {
    const src = 'https://brand.example/logo.svg';
    const original = { ...config, theme: { logo: { src, alt: 'Shop' } } };
    fetchAsset.mockResolvedValueOnce(
      new Response(logo, { headers: { 'content-type': 'image/svg+xml' } })
    );
    const result = await tool.handler({ config: original }, context);
    const { dashboard_id } = fingerprint.parse(result.structuredContent);
    const options = {
      export_to: 'claude_artifact' as const,
      connector: 'My OWOX',
      dashboard_id,
    };
    fetchAsset.mockResolvedValueOnce(
      new Response(logo.replace('r="3"', 'r="4"'), { headers: { 'content-type': 'image/svg+xml' } })
    );
    const updated = await tool.handler({ config: original }, context);
    expect(fingerprint.parse(updated.structuredContent).dashboard_id).not.toBe(dashboard_id);
    const saved = await tool.handler({ ...options, config: original }, context);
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
    fetchAsset.mockResolvedValueOnce(new Response(logo.replace('r="3"', 'r="7"')));
    const edited = {
      ...original,
      theme: { logo: { src: 'https://brand.example/replacement.svg', alt: 'Shop' } },
    };
    const mismatch = await tool.handler({ ...options, config: edited }, context);
    expect(mismatch.isError).toBe(true);
    expect(mismatch.content).toContainEqual({
      type: 'text',
      text: expect.stringContaining('brand assets changed'),
    });
    expect(fetchAsset).toHaveBeenCalledTimes(3);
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
        ...fingerprint.parse(preview.structuredContent),
        export_to: 'chatgpt_site',
        connector: 'dev',
        part: 100_000,
      },
      context
    );
    expect(oversizedPart.isError).toBe(true);
  });

  it('reassembles branded parts using the submitted links and the original fingerprint', async () => {
    const original = {
      ...config,
      theme: { logo: { src: 'https://brand.example/logo.svg', alt: 'Shop' } },
    };
    const request = { config: original, export_to: 'claude_artifact' as const, connector: 'dev' };
    fetchAsset.mockResolvedValueOnce(new Response(logo));
    const file = await tool.handler(request, context);
    const { dashboard_id, sha256, part_count } = receipt.parse(file.structuredContent);
    expect(file.structuredContent).not.toHaveProperty('config');
    expect((await tool.handler({ ...request, part: 1 }, context)).isError).toBe(true);
    const assembled: string[] = [];
    for (let part = 1; part <= part_count; part++) {
      const piece = await tool.handler({ ...request, dashboard_id, part }, context);
      expect(piece.structuredContent).toMatchObject({ part, sha256, dashboard_id });
      assembled.push(z.object({ data: z.string() }).parse(piece.structuredContent).data);
    }
    const html = gunzipSync(Buffer.from(assembled.join(''), 'base64')).toString();
    expect(createHash('sha256').update(html).digest('hex')).toBe(sha256);
    expect(html).toContain(logoData);
    expect(file.content).toContainEqual(
      expect.objectContaining({
        type: 'resource',
        resource: expect.objectContaining({ text: html }),
      })
    );
    expect(fetchAsset).toHaveBeenCalledTimes(1);
  });

  it('reads a branded part on another server only when the linked files still match', async () => {
    const request = {
      config: { ...config, theme: { logo: { src: 'https://brand.example/logo.svg' } } },
      export_to: 'chatgpt_site' as const,
      connector: 'dev',
    };
    fetchAsset.mockResolvedValueOnce(new Response(logo));
    const file = await tool.handler(request, context);
    const { dashboard_id, sha256 } = receipt.parse(file.structuredContent);
    const part = { ...request, dashboard_id, part: 1 };
    const other = new RenderDashboardTool(origin);
    fetchAsset.mockResolvedValueOnce(new Response(logo));
    const restored = await other.handler(part, context);
    expect(restored.structuredContent).toMatchObject({ dashboard_id, sha256, part: 1 });
    expect((await other.handler(part, context)).structuredContent).toEqual(
      restored.structuredContent
    );
    expect((await other.handler(part, { ...context, projectId: 'other' })).isError).toBe(true);
    fetchAsset.mockResolvedValueOnce(new Response(logo.replace('r="3"', 'r="4"')));
    const changed = await new RenderDashboardTool(origin).handler(part, context);
    expect(changed.isError).toBe(true);
    expect(changed.content).toContainEqual({
      type: 'text',
      text: expect.stringContaining('brand assets changed'),
    });
    expect(changed.structuredContent).toBeUndefined();
    expect(fetchAsset).toHaveBeenCalledTimes(3);
  });

  it('checks the original fingerprint when newer dashboards displace its brand files', async () => {
    const branded = { ...config, theme: { logo: { src: 'https://brand.example/logo.svg' } } };
    fetchAsset.mockImplementation(async () => new Response(logo));
    const original = await tool.handler({ config: branded }, context);
    const { dashboard_id } = fingerprint.parse(original.structuredContent);
    for (let i = 0; i < 8; i++) {
      const newer = await tool.handler({ config: { ...branded, title: `Orders ${i}` } }, context);
      expect(newer.isError).toBeFalsy();
    }
    fetchAsset.mockResolvedValueOnce(new Response(logo.replace('r="3"', 'r="4"')));
    const retry = await tool.handler({ config: branded, dashboard_id }, context);
    expect(retry.isError).toBe(true);
    expect(retry.content).toContainEqual({
      type: 'text',
      text: expect.stringContaining('brand assets changed'),
    });
  });

  it('supplies the deployment origin to the preview and export even for an older cloud config', async () => {
    const legacy = { ...config, app_url: 'https://app.owox.com' };
    const preview = await tool.handler({ config: legacy }, context);
    expect(preview._meta?.public_origin).toBe('https://owox.example');
    const saved = await tool.handler(
      { config: legacy, export_to: 'claude_artifact', connector: 'dev' },
      context
    );
    const { resource } = z
      .object({ resource: z.object({ text: z.string() }) })
      .parse(saved.content.find(item => item.type === 'resource'));
    const definition = resource.text.match(/id="dashboard-definition">(.*?)<\/script>/s)?.[1];
    expect(JSON.parse(definition!)).toMatchObject({ public_origin: 'https://owox.example' });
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
    expect(result._meta?.dashboard_config).toMatchObject({
      theme: { font_body: embedded, font_mono: embedded },
    });
    expect(result.structuredContent).not.toHaveProperty('config');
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
