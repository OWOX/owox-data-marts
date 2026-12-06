import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { validateDashboard, type DashboardConfig } from './dashboard-config';
import { stringifySortedJson } from './dashboard-rules';
import { buildDashboardSiteWorker } from './dashboard-site';
import { embedDashboardTheme } from './dashboard-theme';
import { getExportDashboardPage, type DashboardExportTarget } from './dashboard-resource';
import { jsonToolResult, type McpToolResult } from '../tools/mcp-tool.definition';

const PART_CHARACTERS = 8192;

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export async function prepareDashboard(
  input: unknown,
  projectId: string,
  requireEmbeddedAssets: boolean,
  signal?: AbortSignal
) {
  const config = validateDashboard(input, projectId);
  const theme = config.theme;
  const embeddedBrandFiles = [theme?.logo, theme?.font_body, theme?.font_mono].some(
    asset => asset && typeof asset === 'object' && asset.src.startsWith('https://')
  );
  if (requireEmbeddedAssets && embeddedBrandFiles)
    throw new Error('For a file part, use the config with embedded assets from the first export.');
  if (theme) config.theme = await embedDashboardTheme(theme, signal);
  const canonical = stringifySortedJson(config);
  return {
    config: JSON.parse(canonical) as DashboardConfig,
    id: sha256(canonical),
    embeddedBrandFiles,
  };
}

export function dashboardExportResult(
  dashboard: DashboardConfig,
  id: string,
  target: DashboardExportTarget,
  connector: string,
  part?: number
): McpToolResult {
  const page = getExportDashboardPage(dashboard, target, connector);
  const claude = target === 'claude_artifact';
  const text = claude ? page.join('') : buildDashboardSiteWorker(page);
  const filename = claude ? 'dashboard.html' : 'dashboard-worker.mjs';
  const tools = ['get_project_context', 'query_data_mart'];
  const host = claude
    ? { capabilities: { mcp: { servers: [{ server: connector, tools }] } } }
    : {
        worker_source_path: 'worker/index.js',
        worker_path: 'dist/server/index.js',
        connector_id: connector,
        action_selection_mode: 'all',
        tools,
      };
  const encoded = gzipSync(text).toString('base64');
  const receipt = {
    dashboard_id: id,
    export_to: target,
    filename,
    sha256: sha256(text),
    size_bytes: Buffer.byteLength(text),
    part_count: Math.ceil(encoded.length / PART_CHARACTERS),
    ...host,
  };
  if (part !== undefined) {
    if (part > receipt.part_count)
      throw new Error(`Choose a file part from 1 through ${receipt.part_count}.`);
    const start = (part - 1) * PART_CHARACTERS;
    return jsonToolResult({
      ...receipt,
      part,
      encoding: 'gzip+base64',
      data: encoded.slice(start, start + PART_CHARACTERS),
    });
  }
  const instruction = claude
    ? 'Publish this exact HTML as a Claude Artifact. Give the publisher the returned MCP capabilities and open the published link.'
    : 'Publish dashboard-worker.mjs with the Worker ESM starter. The Worker serves the page and POST /api/dashboard/query. Save the file at worker/index.js. Build and verify dist/server/index.js. Keep the project ID when updating an existing Site. Declare the eligible plugin and connector in the hosting manifest.';
  return {
    structuredContent: receipt,
    content: [
      {
        type: 'text',
        text: `Save the embedded file as ${filename}. Verify its SHA-256 digest. ${instruction} If the client truncates the file, use dashboard_id ${id} and the returned config when present. Keep export_to and connector unchanged. Request parts 1 through ${receipt.part_count}. Join the data strings in order. Decode base64 once and decompress gzip once.\n${JSON.stringify(receipt)}`,
      },
      {
        type: 'resource',
        resource: {
          uri: `owox://dashboard-exports/${receipt.sha256}/${filename}`,
          mimeType: claude ? 'text/html' : 'text/javascript',
          text,
        },
      },
    ],
  };
}
