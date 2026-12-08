import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { NUMERIC_TYPE_SET } from '../../src/data-marts/data-storage-types/field-type-compatibility';
import type { DashboardConfig } from '../../src/ee/mcp/dashboard/dashboard-config';
import { dashboardRules } from '../../src/ee/mcp/dashboard/dashboard-rules';

type Input = DashboardConfig['queries'][string]['input'] & { data_mart_id: string };
type Read = {
  table: { rows: Record<string, string | null>[] } | null;
  error: { message: string } | null;
};
type Reader = {
  store: Record<string, Read | undefined>;
  readonly cachedReads: Iterable<Read>;
  readonly anchor: string | null;
  readonly error: { message: string } | undefined;
  select(selection?: { page?: number }): Promise<void>;
  loadPage(refresh?: boolean): Promise<void>;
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

export function createTestDashboard(
  config: DashboardConfig,
  query: (input: Input) => unknown,
  options: {
    now?: string;
    project?: () => string;
    target?: 'claude_artifact' | 'chatgpt_site';
  } = {}
) {
  const log = { start: jest.fn(), update: jest.fn(), clear: jest.fn() };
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
      claude: {
        use: async () => ({
          callTool: async (_connector: string, tool: string, args: Input) => ({
            payload:
              tool === 'get_project_context'
                ? { current_project: { id: options.project?.() ?? config.project.id } }
                : await query(args),
          }),
        }),
      },
    },
  });
  if (options.now) runInContext('Date = ' + dashboardTestDate(options.now), context);
  runInContext('Object.assign(globalThis, (' + dashboardRules.toString() + ')())', context);
  for (const name of [
    'query-result',
    'dashboard',
    options.target === 'chatgpt_site' ? 'chatgpt-site' : 'claude-artifact',
  ]) {
    runInContext(readScript(name), context, { filename: name + '.js' });
  }
  const [definitionConfig, app] = showDashboard.mock.calls[0];
  const createReader = runInContext('createDashboardReader', context);
  const reader: Reader = createReader(definitionConfig, app, session, onChange, log);
  return { reader, log, session, onChange };
}
