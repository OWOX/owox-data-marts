import { readFileSync } from 'node:fs';
import { findPackageJSON } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { McpServer } from '@modelcontextprotocol/server';
import { initSync, parse } from 'es-module-lexer';
import { NUMERIC_TYPE_SET } from '../../../data-marts/data-storage-types/field-type-compatibility';
import type { McpCallInstrumentation } from '../observability/mcp-call-instrumentation';
import type { DashboardConfig } from './dashboard-config';
import { dashboardForecast } from './dashboard-forecast';
import { dashboardRules, googleFontsOrigin, googleFontFilesOrigin } from './dashboard-rules';

export const DASHBOARD_RESOURCE_URI = 'ui://owox/dashboard-v1.html';
export type DashboardExportTarget = 'claude_artifact' | 'chatgpt_site';
type Target = 'preview' | DashboardExportTarget;

const templates: Partial<Record<Target, string>> = {};
const packageDir = (file: string) => dirname(findPackageJSON(pathToFileURL(file))!);
const uiDir = join(packageDir(__filename), 'src/ee/mcp/dashboard/ui');
const scriptPolicy: Record<Target, string> = {
  preview: "default-src 'none'; script-src 'unsafe-inline'; ",
  // The Artifact viewer injects its SDK and enforces its own script policy.
  claude_artifact: '',
  // Sites injects its dispatcher script and icon from the Site's origin.
  chatgpt_site: "default-src 'none'; script-src 'self' 'unsafe-inline'; ",
};

// A host keeps a copy of the page and can compare this date with the date of its copy. The page
// cannot change while the process runs, so the start of the process is its date.
const pageLastModified = new Date().toISOString();

function previewModule(dashboard: string): string {
  const entry = require.resolve('@modelcontextprotocol/ext-apps/app-with-deps');
  const sdk = readFileSync(entry, 'utf8');
  const license = readFileSync(join(packageDir(entry), 'LICENSE'), 'utf8');
  // An inline module can use the SDK's App binding without fetching a second script in the host sandbox.
  initSync();
  const [imports, bindings] = parse(sdk);
  const app = bindings.find(binding => binding.n === 'App')?.ln;
  if (imports.length || !app)
    throw new Error('Expected a self-contained MCP Apps module that exports App.');
  return `/*! @modelcontextprotocol/ext-apps\n${license.replaceAll('*/', '* /')} */\n${sdk}\n((App) => {\n${dashboard}\n})(${app});`;
}

export function getDashboardTemplate(target: Target): string {
  if (templates[target]) return templates[target];
  const read = (file: string) => readFileSync(join(uiDir, file), 'utf8');
  const entry = {
    preview: 'app.js',
    claude_artifact: 'claude-artifact.js',
    chatgpt_site: 'chatgpt-site.js',
  }[target];
  const logo =
    'data:image/svg+xml;base64,' + Buffer.from(read('owox-app-icon.svg')).toString('base64');
  const dashboard = [
    `const { dateFilters, makeDashboardToday, dashboardPeriods, scorecardStatus, closingPlanValue, compareBreakdown, stringifySortedJson, seriesDateUnit, monthlySeriesError, colorToken, colorValue, fontFamily, isGoogleFontStylesheet } = (${dashboardRules.toString()})();`,
    `const dashboardForecast = ${dashboardForecast.toString()};`,
    `const numericFieldTypes = new Set(${JSON.stringify([...NUMERIC_TYPE_SET])});`,
    `const dashboardUi = {}; const owoxLogo = ${JSON.stringify(logo)};`,
    ...[
      'query-result.js',
      'theme.js',
      'dashboard.js',
      'forecast.js',
      'export.js',
      'view.js',
      entry,
    ].map(read),
  ].join('\n');
  const preview = target === 'preview';
  const script = preview ? previewModule(dashboard) : `(() => {\n${dashboard}\n})();`;
  const styles = read('dashboard.css');
  return (templates[target] = read('layout.html')
    .replace('__SCRIPT_POLICY__', scriptPolicy[target])
    .replace('__CONNECT_SRC__', target === 'preview' ? "'none'" : "'self'")
    .replace('__IMG_SRC__', target === 'chatgpt_site' ? "'self' data:" : 'data:')
    .replace('</head>', () => `<style>${styles}</style></head>`)
    .replace(
      '</body>',
      () =>
        `<script${preview ? ' type="module"' : ''}>${script.replace(/<\/script/gi, '<\\/script')}</script></body>`
    ));
}

export type DashboardPage = readonly [head: string, definition: string, body: string];

export function getExportDashboardPage(
  config: DashboardConfig,
  target: DashboardExportTarget,
  connector: string,
  publicOrigin: string
): DashboardPage {
  const html = getDashboardTemplate(target);
  const endOfHead = html.indexOf('</head>');
  // A script element uses raw text even for application/json. Escape possible closing tags.
  const definition = JSON.stringify({
    config,
    target,
    connector,
    public_origin: publicOrigin,
  }).replaceAll('<', '\\u003c');
  return [
    html.slice(0, endOfHead) + '<script type="application/json" id="dashboard-definition">',
    definition,
    '</script>' + html.slice(endOfHead),
  ];
}

const mimeType = 'text/html;profile=mcp-app';
const resourceMeta = {
  ui: {
    csp: {
      connectDomains: [],
      resourceDomains: [googleFontsOrigin, googleFontFilesOrigin],
      frameDomains: [],
    },
  },
};

export function registerDashboardResource(
  server: McpServer,
  instrumentation: McpCallInstrumentation
): void {
  server.registerResource(
    'owox_dashboard',
    DASHBOARD_RESOURCE_URI,
    {
      title: 'OWOX dashboard',
      mimeType,
      annotations: { lastModified: pageLastModified },
      _meta: resourceMeta,
    },
    (_uri, ctx) => {
      instrumentation.recordRead('resources/read', DASHBOARD_RESOURCE_URI, ctx);
      return {
        contents: [
          {
            uri: DASHBOARD_RESOURCE_URI,
            mimeType,
            text: getDashboardTemplate('preview'),
            _meta: resourceMeta,
          },
        ],
      };
    }
  );
}
