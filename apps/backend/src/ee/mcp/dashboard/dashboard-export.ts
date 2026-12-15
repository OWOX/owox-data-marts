import { createHash } from 'node:crypto';
import type { DashboardConfig } from './dashboard-config';
import { FORECAST_COMPONENT_TYPES } from './dashboard-config.schema';
import { buildDashboardSiteWorker } from './dashboard-site';
import { getExportDashboardPage, type DashboardExportTarget } from './dashboard-resource';

export interface DashboardExportFile {
  filename: string;
  text: string;
  receipt: Record<string, unknown>;
}

const REPORT_TOOLS = [
  'list_destinations',
  'add_destination',
  'get_credential_setup_status',
  'add_report',
  'update_report',
  'run_report',
  'get_report_run_status',
];
// Each viewer of the page reads all documents of a collection and writes only their own one.
const ownDocumentRules = (path: string) => [
  { path, read: 'view', write: 'owner' },
  { path: path + '/{self}', read: 'view', write: 'interact' },
];

// The Artifact publisher asks for this tag after the title. The agent publishes the exported file
// without changes, so OWOX writes the tag.
function withSearchDescription(head: string, dashboard: DashboardConfig): string {
  const title = Array.from(dashboard.title);
  const types = dashboard.pages.flatMap(page => page.components.map(component => component.type));
  const isForecast = (type: string) =>
    (FORECAST_COMPONENT_TYPES as readonly string[]).includes(type);
  const forecast = types.some(isForecast);
  const review =
    !forecast || types.some(type => !isForecast(type) && type !== 'notes' && type !== 'data');
  const names = [
    ...(review ? ['a KPI dashboard', 'a business review'] : []),
    ...(forecast ? ['a revenue forecast', 'a unit economics model'] : []),
  ];
  const description = [
    `“${title.length > 100 ? title.slice(0, 99).join('') + '…' : dashboard.title}” is a live OWOX dashboard that reads its numbers from OWOX Data Marts through the viewer's OWOX connection.`,
    review &&
      'The viewer opens its pages, refreshes the data and reads the scorecards, charts and tables.',
    forecast &&
      'The viewer moves the forecast levers, and the forecast cards and the chart follow.',
    `It is also called ${names.slice(0, -1).join(', ')} or ${names.at(-1)}.`,
  ]
    .filter(Boolean)
    .join(' ');
  const escaped = description.replace(/[&<>"]/g, character => `&#${character.charCodeAt(0)};`);
  return head.replace(
    '</title>',
    () => `</title>\n    <meta name="claude:search" content="${escaped}" />`
  );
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
  const text = claude
    ? withSearchDescription(page[0], dashboard) + page[1] + page[2]
    : buildDashboardSiteWorker(page);
  const filename = claude ? 'dashboard.html' : 'dashboard-worker.mjs';
  const tools = ['get_project_context', 'query_data_mart'];
  const components = dashboard.pages.flatMap(page => page.components);
  const exports =
    dashboard.export !== false &&
    components.some(c => c.export !== false && c.type !== 'notes' && c.type !== 'data');
  const host = claude
    ? {
        capabilities: {
          mcp: {
            servers: [{ server: connector, tools: exports ? [...tools, ...REPORT_TOOLS] : tools }],
          },
          db: {
            rules: (dashboard.forecast ? ['runs', 'scenarios'] : ['runs']).flatMap(
              ownDocumentRules
            ),
          },
          user: { scopes: ['profile'] },
          ...(dashboard.forecast && { downloads: true }),
          ...(dashboard.ask_agent !== false &&
            components.some(c => c.type === 'drivers' && c.ask_agent !== false) && { sample: {} }),
        },
      }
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
