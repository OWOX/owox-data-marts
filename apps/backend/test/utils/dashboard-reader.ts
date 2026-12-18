import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { NUMERIC_TYPE_SET } from '../../src/data-marts/data-storage-types/field-type-compatibility';
import type { DashboardConfig } from '../../src/ee/mcp/dashboard/dashboard-config';
import { dashboardForecast } from '../../src/ee/mcp/dashboard/dashboard-forecast';
import { dashboardRules } from '../../src/ee/mcp/dashboard/dashboard-rules';

type Input = DashboardConfig['queries'][string]['input'] & { data_mart_id: string };
type Read = {
  table: { rows: Record<string, string | null>[]; truncated?: boolean } | null;
  error: { message: string; retry?: boolean } | null;
};
type Reader = {
  store: Record<string, Read | undefined>;
  readonly cachedReads: Iterable<Read>;
  readonly anchor: string | null;
  readonly copiedAt: number | null;
  readonly activePage: number;
  readonly forecast: { window(): { from: string; to: string } | null };
  readonly error: { message: string } | undefined;
  readonly activity: {
    busy: boolean;
    total: number;
    answered: number;
    loaded?: { secs: number; runs: number };
  };
  readonly loadedAt: number | null;
  budget(): {
    n: number;
    total: number;
    loaded: number;
    tried: boolean;
    missing: boolean;
    untried: boolean;
    unset: boolean;
  };
  select(selection?: { page?: number; period?: string }): Promise<void>;
  loadPage(refresh?: boolean): Promise<void>;
  connect(): Promise<void>;
};
type BrowserStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};
const uiDir = join(__dirname, '../../src/ee/mcp/dashboard/ui');
const readScript = (name: string) => readFileSync(join(uiDir, name + '.js'), 'utf8');

export function dashboardTestDate(now: string) {
  const epoch = new Date(now).getTime();
  return `class extends globalThis.Date {
    constructor(...args) { super(...(args.length ? args : [${epoch}])); }
    static now() { return ${epoch}; }
  }`;
}

export function dashboardTestTable(id: string, field: string, value: string, type = 'INT64') {
  return {
    source: { data_mart: { id } },
    column_metadata: [{ name: field, type }],
    rows: field + '\n' + value,
    returned_rows: 1,
    truncated: false,
  };
}

export function dashboardTestRow(
  id: string,
  columns: [name: string, type: string][],
  row: string[],
  truncated = false
) {
  return {
    source: { data_mart: { id } },
    column_metadata: columns.map(([name, type]) => ({ name, type })),
    rows: [columns.map(([name]) => name), row].map(cells => cells.join('\t')).join('\n'),
    returned_rows: 1,
    truncated,
  };
}

export function createTestDashboard(
  config: DashboardConfig,
  query: (input: Input) => unknown,
  options: {
    now?: string;
    project?: () => string;
    target?: 'claude_artifact' | 'chatgpt_site';
    localStorage?: BrowserStorage;
    viewer?: string | null | (() => Promise<string>);
    viewerLimitPassed?: boolean;
    startPage?: number;
  } = {}
) {
  const viewer = options.viewer === undefined ? 'viewer-1' : options.viewer;
  const log = { add: jest.fn(), clear: jest.fn() };
  const onChange = jest.fn();
  const session = new AbortController();
  const showDashboard = jest.fn((_config: DashboardConfig, _app: unknown) => {});
  const definition = JSON.stringify({
    config,
    connector: 'test',
    public_origin: 'https://owox.example',
  });
  const context = createContext({
    AbortController,
    setTimeout,
    clearTimeout,
    numericFieldTypes: NUMERIC_TYPE_SET,
    dashboardUi: { showDashboard },
    // The export adapter reads its configuration once before it supplies the connector.
    document: { getElementById: () => ({ textContent: definition }) },
    fetch: (_url: string, init: { body: string }) => query(JSON.parse(init.body)),
    window: {
      location: { protocol: 'https:' },
      localStorage: options.localStorage,
      setTimeout: (callback: () => void) => {
        if (options.viewerLimitPassed) setTimeout(callback, 0);
        return 0;
      },
      claude: {
        use: async (capability: string) =>
          capability === 'user'
            ? viewer === null
              ? null
              : { id: typeof viewer === 'function' ? viewer : async () => viewer }
            : {
                callTool: async (_connector: string, tool: string, args: Input) => ({
                  payload:
                    tool === 'get_project_context'
                      ? { current_project: { id: options.project?.() ?? config.project.id } }
                      : await query(args),
                }),
              },
      },
    },
  });
  // Moves the clock of the page, for example to open another tab hours later.
  const setNow = (now: string) => runInContext('Date = ' + dashboardTestDate(now), context);
  if (options.now) setNow(options.now);
  runInContext('Object.assign(globalThis, (' + dashboardRules.toString() + ')())', context);
  runInContext('globalThis.dashboardForecast = ' + dashboardForecast.toString(), context);
  for (const name of [
    'query-result',
    'dashboard',
    options.target === 'chatgpt_site' ? 'chatgpt-site' : 'claude-artifact',
  ]) {
    runInContext(readScript(name), context, { filename: name + '.js' });
  }
  const [definitionConfig, app] = showDashboard.mock.calls[0];
  const createReader = runInContext('createDashboardReader', context);
  const reader: Reader = createReader(
    definitionConfig,
    app,
    session,
    onChange,
    log,
    options.startPage
  );
  const cleanRuns: (doc: unknown) => unknown[] = runInContext('cleanDashboardRuns', context);
  const progressText: (cost: ReturnType<Reader['budget']>, loadedSecs?: number) => string =
    runInContext('dashboardProgressText', context);
  const links = {
    slug: runInContext('dashboardSlug', context) as (text: unknown) => string,
    anchors: runInContext('dashboardAnchors', context) as (
      pages: DashboardConfig['pages']
    ) => { tab: string; blocks: Record<string, string> }[],
    find: runInContext('dashboardFindAnchor', context) as (
      anchors: { tab: string; blocks: Record<string, string> }[],
      hash: string
    ) => { page: number; block: string | null } | null,
    route: runInContext('dashboardRouteTarget', context) as (
      anchors: { tab: string; blocks: Record<string, string> }[],
      hash: string
    ) => { page: number; block: string | null } | null,
    sortRows: runInContext('dashboardSortRows', context) as <T>(
      rows: T[],
      value: (row: T) => unknown,
      dir: 1 | -1
    ) => T[],
  };
  return { reader, log, session, onChange, cleanRuns, progressText, setNow, links };
}
