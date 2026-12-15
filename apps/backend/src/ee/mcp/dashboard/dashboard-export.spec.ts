import { buildDashboardExport } from './dashboard-export';
import type { DashboardConfig } from './dashboard-config';

type Component = DashboardConfig['pages'][number]['components'][number];

const connector = 'owox-connection';
const origin = 'https://owox.example';
const readTools = ['get_project_context', 'query_data_mart'];
const reportTools = [
  'list_destinations',
  'add_destination',
  'get_credential_setup_status',
  'add_report',
  'update_report',
  'run_report',
  'get_report_run_status',
];
const runLog = [
  { path: 'runs', read: 'view', write: 'owner' },
  { path: 'runs/{self}', read: 'view', write: 'interact' },
];
const pageCapabilities = { db: { rules: runLog }, user: { scopes: ['profile'] } };
const forecastCapabilities = {
  db: {
    rules: [
      ...runLog,
      { path: 'scenarios', read: 'view', write: 'owner' },
      { path: 'scenarios/{self}', read: 'view', write: 'interact' },
    ],
  },
  user: { scopes: ['profile'] },
  downloads: true,
};
const forecast: NonNullable<DashboardConfig['forecast']> = {
  horizon: 'next_12_months',
  baselines: {
    revenue: { op: 'series', label: 'Revenue', query: 'orders', date: 'day', value: 'amount' },
  },
};
const table: Component = { type: 'table', from: 'by-queue' };
const notes: Component = { type: 'notes', items: ['Note'] };
const data: Component = { type: 'data' };
const drivers: Component = { type: 'drivers', from: ['by-queue'] };
const forecastCards: Component = { type: 'forecast_cards' };

function dashboard(
  components: Component[],
  changes: Partial<DashboardConfig> = {}
): DashboardConfig {
  return {
    version: 1,
    title: 'Orders',
    project: { id: 'orders', title: 'Shop' },
    queries: { orders: { data_mart_id: 'sales', input: { fields: ['amount'] } } },
    metrics: {},
    pages: [{ title: 'Overview', components }],
    ...changes,
  };
}

const claude = (config: DashboardConfig) =>
  buildDashboardExport(config, 'dashboard-id', 'claude_artifact', connector, origin);
const site = (config: DashboardConfig) =>
  buildDashboardExport(config, 'dashboard-id', 'chatgpt_site', connector, origin);
const mcp = (tools: string[]) => ({ servers: [{ server: connector, tools }] });

describe('Claude Artifact search description', () => {
  const tag = (text: string) =>
    /<title>OWOX dashboard<\/title>\s*<meta name="claude:search" content="([^"]*)" \/>/.exec(
      text
    )?.[1];

  it('follows the title, so the agent publishes the file without changes', () => {
    const file = claude(dashboard([table], { title: 'Sales & "returns" <2026>' }));
    expect(tag(file.text)).toBe(
      "“Sales &#38; &#34;returns&#34; &#60;2026&#62;” is a live OWOX dashboard that reads its numbers from OWOX Data Marts through the viewer's OWOX connection. The viewer opens its pages, refreshes the data and reads the scorecards, charts and tables. It is also called a KPI dashboard or a business review."
    );
    expect(file.receipt.size_bytes).toBe(Buffer.byteLength(file.text));
  });

  it('describes a forecast and stays under the 600 characters of the publisher', () => {
    const description = tag(
      claude(dashboard([forecastCards], { forecast, title: '😀'.repeat(4096 / 2) })).text
    );
    expect(description).toContain('The viewer moves the forecast levers');
    expect(description).toContain(
      'It is also called a revenue forecast or a unit economics model.'
    );
    expect(description).not.toContain('scorecards');
    expect(description).toContain('😀…” is a live OWOX dashboard');
    expect(description!.length).toBeLessThan(600);
  });

  it('describes both parts of a dashboard with a review and a forecast', () => {
    const description = tag(
      claude(dashboard([table, forecastCards], { forecast, title: '😀'.repeat(4096 / 2) })).text
    );
    expect(description).toContain('reads the scorecards, charts and tables. The viewer moves the');
    expect(description).toContain(
      'It is also called a KPI dashboard, a business review, a revenue forecast or a unit economics model.'
    );
    expect(description!.length).toBeLessThan(600);
  });

  it('is not in a ChatGPT Site', () => {
    expect(site(dashboard([table])).text).not.toContain('claude:search');
  });
});

describe('Claude Artifact receipt capabilities', () => {
  it('lets a dashboard with exportable blocks create and run reports', () => {
    expect(claude(dashboard([table, notes])).receipt.capabilities).toEqual({
      mcp: mcp([...readTools, ...reportTools]),
      ...pageCapabilities,
    });
  });

  it.each([
    ['notes and data blocks only', dashboard([notes, data])],
    ['an exportable block that opts out', dashboard([{ ...table, export: false }, notes])],
    ['export: false at the top', dashboard([table], { export: false })],
  ])('has no report tools for %s', (_name, config) => {
    expect(claude(config).receipt.capabilities).toEqual({
      mcp: mcp(readTools),
      ...pageCapabilities,
    });
  });

  it('keeps the report tools when one block opts out and another does not', () => {
    const config = dashboard([
      { ...table, export: false },
      { ...table, id: 'second' },
    ]);
    expect(claude(config).receipt.capabilities).toEqual({
      mcp: mcp([...readTools, ...reportTools]),
      ...pageCapabilities,
    });
  });

  it('always asks for the shared run log and the viewer profile', () => {
    for (const config of [
      dashboard([table]),
      dashboard([table], { cache_hours: 0 }),
      dashboard([notes], { cache_hours: 0, export: false }),
    ])
      expect(claude(config).receipt.capabilities).toMatchObject(pageCapabilities);
  });

  it('asks for the scenario database, the user profile and downloads for a forecast', () => {
    expect(claude(dashboard([forecastCards], { forecast })).receipt.capabilities).toEqual({
      mcp: mcp([...readTools, ...reportTools]),
      ...forecastCapabilities,
    });
  });

  it('leaves out the report tools for a forecast that opts out of export', () => {
    const config = dashboard([forecastCards, notes], { forecast, export: false });
    expect(claude(config).receipt.capabilities).toEqual({
      mcp: mcp(readTools),
      ...forecastCapabilities,
    });
  });

  it('asks for the profile scope of a forecast even when the page keeps no copy', () => {
    const config = dashboard([forecastCards], { forecast, cache_hours: 0, export: false });
    expect(claude(config).receipt.capabilities).toEqual({
      mcp: mcp(readTools),
      ...forecastCapabilities,
    });
  });

  it('does not ask for the scenario storage or downloads without a forecast', () => {
    const { capabilities } = claude(dashboard([table, drivers])).receipt;
    expect(capabilities).toMatchObject(pageCapabilities);
    expect(capabilities).not.toHaveProperty('downloads');
  });

  it('asks for sampling when a drivers block exists', () => {
    expect(claude(dashboard([drivers])).receipt.capabilities).toMatchObject({ sample: {} });
    expect(
      claude(dashboard([drivers], { ask_agent: undefined })).receipt.capabilities
    ).toHaveProperty('sample');
  });

  it('does not ask for sampling when ask_agent is false or there is no drivers block', () => {
    expect(
      claude(dashboard([drivers], { ask_agent: false })).receipt.capabilities
    ).not.toHaveProperty('sample');
    expect(
      claude(dashboard([{ ...drivers, ask_agent: false }])).receipt.capabilities
    ).not.toHaveProperty('sample');
    expect(claude(dashboard([table, notes])).receipt.capabilities).not.toHaveProperty('sample');
  });

  it('combines a forecast, a drivers block and the report tools', () => {
    expect(claude(dashboard([forecastCards, drivers], { forecast })).receipt.capabilities).toEqual({
      mcp: mcp([...readTools, ...reportTools]),
      ...forecastCapabilities,
      sample: {},
    });
  });

  it('describes the file it returns', () => {
    const file = claude(dashboard([table]));
    expect(file.filename).toBe('dashboard.html');
    expect(file.receipt).toMatchObject({
      dashboard_id: 'dashboard-id',
      export_to: 'claude_artifact',
      filename: 'dashboard.html',
      size_bytes: Buffer.byteLength(file.text),
    });
    expect(file.text).toMatch(/^<!doctype html>/i);
  });
});

describe('ChatGPT Site receipt', () => {
  it.each([
    ['a plain dashboard', dashboard([table, notes])],
    ['a forecast', dashboard([forecastCards, table], { forecast })],
    ['a drivers block', dashboard([drivers, table])],
  ])('keeps exactly the two read tools for %s', (_name, config) => {
    const { receipt, filename } = site(config);
    expect(filename).toBe('dashboard-worker.mjs');
    expect(receipt).toMatchObject({
      export_to: 'chatgpt_site',
      connector_id: connector,
      worker_source_path: 'worker/index.js',
      worker_path: 'dist/server/index.js',
      action_selection_mode: 'all',
      tools: ['get_project_context', 'query_data_mart'],
    });
    expect(receipt).not.toHaveProperty('capabilities');
  });

  it('gives the Worker file that serves the dashboard query', () => {
    const { text, receipt } = site(dashboard([forecastCards], { forecast }));
    expect(text).toContain('/api/dashboard/query');
    expect(receipt.size_bytes).toBe(Buffer.byteLength(text));
  });
});
