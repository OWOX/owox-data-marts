import { createHash } from 'node:crypto';
import type { DashboardConfig } from './dashboard-config';
import { buildDashboardSiteWorker } from './dashboard-site';
import { getExportDashboardPage, type DashboardExportTarget } from './dashboard-resource';

export interface DashboardExportFile {
  filename: string;
  text: string;
  receipt: Record<string, unknown>;
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export function buildDashboardExport(
  dashboard: DashboardConfig,
  id: string,
  target: DashboardExportTarget,
  connector: string,
  publicOrigin: string
): DashboardExportFile {
  const page = getExportDashboardPage(dashboard, target, connector, publicOrigin);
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
  return {
    filename,
    text,
    receipt: {
      dashboard_id: id,
      export_to: target,
      filename,
      sha256: sha256(text),
      size_bytes: Buffer.byteLength(text),
      ...host,
    },
  };
}
