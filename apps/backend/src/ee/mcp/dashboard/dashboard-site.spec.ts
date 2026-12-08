import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  dashboardTestDate,
  dashboardTestTable,
  createTestDashboard,
} from '../../../../test/utils/dashboard-reader';
import { validateDashboard, type DashboardConfig } from './dashboard-config';
import { getExportDashboardPage } from './dashboard-resource';
import { buildDashboardSiteWorker } from './dashboard-site';

const origin = 'https://dashboard.example';
const publicOrigin = 'https://owox.example';
const identity = { 'oai-authenticated-user-id': 'alice', 'oai-authenticated-user-email': 'a@site' };
const headers = { ...identity, Origin: origin, 'Content-Type': 'application/json' };
const connector = 'owox-connection';
const query = {
  data_mart_id: 'sales',
  input: {
    fields: ['revenue'],
    filters: [{ field: 'country', operator: 'eq' as const, value: 'US' }],
    slices: [{ field: 'region', operator: 'eq' as const, value: 'A " ` ${never()}' }],
    limit: 8,
  },
};
const config: DashboardConfig = {
  version: 1,
  title: 'Sales ` ${notCode} </script> " \\ \u2028',
  project: { id: 'project', title: 'Project' },
  queries: {
    total: query,
    weekly: {
      ...query,
      data_mart_id: 'weekly',
      scope: 'window',
      date_field: 'fixture_weekly_order_date',
    },
    snapshot: {
      ...query,
      data_mart_id: 'snapshot',
      scope: 'window',
      date_field: 'as_of',
      as_of: true,
    },
    daily: {
      data_mart_id: 'daily',
      scope: 'range',
      date_field: 'day',
      input: { fields: ['day'], date_buckets: [{ field: 'day', unit: 'DAY' }], limit: 366 },
    },
    monthly: {
      data_mart_id: 'monthly',
      scope: 'range',
      date_field: 'month',
      input: { fields: ['month'], date_buckets: [{ field: 'month', unit: 'MONTH' }] },
    },
  },
  metrics: {},
  periods: { options: ['last_7_days'] },
  pages: [{ title: 'Source', components: [{ type: 'data' }] }],
};
const args = { ...query.input, data_mart_id: 'sales' };
const payload = (value: unknown) => ({
  content: [{ type: 'text', text: JSON.stringify(value) }],
  structuredContent: value,
});
const success = (value: unknown) => ({ status: 'success', result: payload(value) });
const project = success({ current_project: { id: 'project' } });
const viewer = (context: unknown, ...results: unknown[]) => {
  const invoke = jest.fn(async (_id: string, action: string, _args: unknown) =>
    action === 'get_project_context' ? context : results.shift()
  );
  return { props: { CONNECTORS: { invoke } } };
};
const post = (input: unknown, requestHeaders: HeadersInit = headers) =>
  new Request(origin + '/api/dashboard/query', {
    method: 'POST',
    headers: requestHeaders,
    body: JSON.stringify(input),
  });
function dated(id: string, from: string, until: string) {
  const q = config.queries[id];
  return {
    ...q.input,
    data_mart_id: q.data_mart_id,
    filters: [
      ...(q.input.filters ?? []),
      { field: q.date_field, operator: 'gte', value: from },
      { field: q.date_field, operator: 'lt', value: until },
    ],
  };
}

type Periods = NonNullable<DashboardConfig['periods']>;
type QueryInput = DashboardConfig['queries'][string]['input'] & { data_mart_id: string };

function calendarConfig(periods: Periods, timeZone?: string): DashboardConfig {
  return validateDashboard(
    {
      ...config,
      title: 'Sales calendar',
      periods,
      time_zone: timeZone,
      anchor: { query: 'latest', value: 'day | MAX' },
      queries: {
        latest: {
          data_mart_id: 'dates',
          input: { fields: ['day'], aggregations: [{ field: 'day', function: 'MAX' }] },
        },
        weekly: config.queries.weekly,
        snapshot: config.queries.snapshot,
      },
      metrics: {
        revenue: {
          label: 'Revenue',
          window: { query: 'weekly', value: 'revenue' },
          sources: [{ data_mart_id: 'weekly', fields: [{ name: 'revenue' }] }],
        },
        balance: {
          label: 'Balance',
          kind: 'snapshot',
          window: { query: 'snapshot', value: 'revenue' },
          sources: [{ data_mart_id: 'snapshot', fields: [{ name: 'revenue' }] }],
        },
      },
      pages: [
        { title: 'Sales', components: [{ type: 'scorecards', metrics: ['revenue', 'balance'] }] },
      ],
    },
    config.project.id
  );
}

async function viewerWindows(definition: DashboardConfig, anchor: string, now: string) {
  const inputs: QueryInput[] = [];
  const { reader } = createTestDashboard(
    definition,
    input => {
      if (input.data_mart_id === 'dates')
        return dashboardTestTable('dates', 'day | MAX', anchor, 'DATE');
      inputs.push(input);
      return dashboardTestTable(input.data_mart_id, 'revenue', '10');
    },
    { now }
  );
  await reader.select();
  return inputs;
}

function addDays(isoDay: string, days: number) {
  return new Date(Date.parse(isoDay) + days * 86_400_000).toISOString().slice(0, 10);
}

describe('exported ChatGPT Sites Worker', () => {
  let directory: string;
  let worker: { fetch(request: Request, env: unknown, ctx: unknown): Promise<Response> };

  function loadWorker(filename: string, definition: DashboardConfig, now?: string) {
    const entry = join(directory, 'dist/server', filename);
    const page = getExportDashboardPage(definition, 'chatgpt_site', connector, publicOrigin);
    const clock = now ? 'const Date = ' + dashboardTestDate(now) + ';\n' : '';
    writeFileSync(entry, clock + buildDashboardSiteWorker(page));
    return createRequire(__filename)(entry).default as typeof worker;
  }

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'owox-dashboard-site-'));
    mkdirSync(join(directory, 'dist/server'), { recursive: true });
    writeFileSync(join(directory, 'package.json'), '{"type":"module"}');
    worker = loadWorker('index.js', config);
  });
  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  it('serves the original HTML privately without contacting OWOX on open', async () => {
    const account = viewer(project);
    const result = await worker.fetch(new Request(origin, { headers: identity }), {}, account);
    expect(result.status).toBe(200);
    expect(result.headers.get('Content-Type')).toContain('text/html');
    expect(result.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await result.text()).toBe(
      getExportDashboardPage(config, 'chatgpt_site', connector, publicOrigin).join('')
    );
    const source = readFileSync(join(directory, 'dist/server/index.js'), 'utf8');
    expect(source.match(/fixture_weekly_order_date/g)).toHaveLength(1);
    const anonymous = await worker.fetch(new Request(origin + '/?page=sales'), {}, account);
    expect(anonymous.status).toBe(302);
    expect(anonymous.headers.get('Location')).toBe(
      '/signin-with-chatgpt?return_to=%2F%3Fpage%3Dsales'
    );
    expect(account.props.CONNECTORS.invoke).not.toHaveBeenCalled();
  });

  it('runs as native ESM and checks the visitor’s project before each fresh read', () => {
    const output = execFileSync(process.execPath, ['--input-type=module', '-'], {
      cwd: directory,
      encoding: 'utf8',
      input: `
        import worker from './dist/server/index.js';
        const calls = [];
        let revenue = 17;
        async function load(projectId) {
          const request = new Request(${JSON.stringify(origin + '/api/dashboard/query')}, {
            method: 'POST', headers: ${JSON.stringify(headers)}, body: ${JSON.stringify(JSON.stringify(args))},
          });
          const CONNECTORS = { async invoke(connector, action, args) {
            calls.push([projectId, connector, action, args]);
            const value = action === 'get_project_context'
              ? { current_project: { id: projectId } }
              : { source: { data_mart: { id: 'sales' } }, truncated: false, returned_rows: 1,
                  column_metadata: [{ name: 'revenue', type: 'INT64' }], rows: 'revenue\\n' + revenue };
            return { status: 'success', result: { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value } };
          } };
          const response = await worker.fetch(request, {}, { props: { CONNECTORS } });
          return { http: response.status, cache: response.headers.get('Cache-Control'), body: await response.json() };
        }
        const initial = await load('project');
        revenue = 29;
        const refreshed = await load('project');
        const denied = await load('other');
        console.log(JSON.stringify({ calls, initial, refreshed, denied }));
      `,
    });
    const { calls, initial, refreshed, denied } = JSON.parse(output);
    expect(initial).toMatchObject({
      http: 200,
      cache: 'private, no-store',
      body: { status: 'success', result: { structuredContent: { rows: 'revenue\n17' } } },
    });
    expect(refreshed.body.result.structuredContent.rows).toBe('revenue\n29');
    expect(denied.http).toBe(403);
    expect(JSON.stringify(denied.body)).not.toContain('other');
    expect(calls).toEqual([
      ['project', connector, 'get_project_context', {}],
      ['project', connector, 'query_data_mart', args],
      ['project', connector, 'get_project_context', {}],
      ['project', connector, 'query_data_mart', args],
      ['other', connector, 'get_project_context', {}],
    ]);
  });

  it.each([
    ['America/Los_Angeles', '2024-03-10T07:30:00Z', '2024-03-09', '2024-03-10'],
    ['America/Los_Angeles', '2024-03-11T07:30:00Z', '2024-03-11', '2024-03-12'],
    ['Asia/Tokyo', '2024-02-29T15:30:00Z', '2024-03-01', '2024-03-02'],
    [undefined, '2024-02-29T15:30:00Z', '2024-02-29', '2024-03-01'],
  ] as const)('excludes the unfinished day in %s at %s', async (zone, now, today, tomorrow) => {
    const definition = calendarConfig({ options: ['ytd'] }, zone);
    const filename = (zone?.replaceAll('/', '-') ?? 'UTC') + '-' + Date.parse(now) + '.js';
    const instance = loadWorker(filename, definition, now);
    const [current] = await viewerWindows(definition, '2024-12-31', now);
    const account = viewer(project, success(0), success(0));
    expect(current).toEqual(dated('weekly', '2024-01-01', today));
    expect((await instance.fetch(post(current), {}, account)).status).toBe(200);
    expect(
      (await instance.fetch(post(dated('weekly', '2024-01-01', tomorrow)), {}, account)).status
    ).toBe(400);
    expect(account.props.CONNECTORS.invoke).toHaveBeenCalledTimes(2);
  });

  // Each pair contains the inclusive start and exclusive end sent to query_data_mart.
  it.each([
    [
      'ytd',
      '2024-02-29',
      'last_year',
      ['2024-01-01', '2024-03-01'],
      ['2023-01-01', '2023-03-01'],
      ['2023-01-01', '2023-03-01'],
    ],
    [
      'mtd',
      '2024-03-31',
      'last_year',
      ['2024-03-01', '2024-04-01'],
      ['2024-02-01', '2024-03-01'],
      ['2023-03-01', '2023-04-01'],
    ],
    [
      'last_7_days',
      '2024-03-03',
      'previous',
      ['2024-02-26', '2024-03-04'],
      ['2024-02-19', '2024-02-26'],
      ['2023-02-26', '2023-03-04'],
    ],
    [
      'last_28_days',
      '2025-03-02',
      'previous',
      ['2025-02-03', '2025-03-03'],
      ['2025-01-06', '2025-02-03'],
      ['2024-02-03', '2024-03-03'],
    ],
    [
      'last_365_days',
      '2024-03-03',
      'previous',
      ['2023-03-05', '2024-03-04'],
      ['2022-03-05', '2023-03-05'],
      ['2022-03-05', '2023-03-04'],
    ],
    // Sunday, February 29 maps to Friday, February 28 in the prior year.
    [
      'last_week',
      '2004-02-29',
      'previous',
      ['2004-02-23', '2004-03-01'],
      ['2004-02-16', '2004-02-23'],
      ['2003-02-23', '2003-03-01'],
    ],
    [
      'last_month',
      '2024-02-29',
      'last_year',
      ['2024-02-01', '2024-03-01'],
      ['2024-01-01', '2024-02-01'],
      ['2023-02-01', '2023-03-01'],
    ],
    [
      'last_quarter',
      '2024-03-31',
      'last_year',
      ['2024-01-01', '2024-04-01'],
      ['2023-10-01', '2024-01-01'],
      ['2023-01-01', '2023-04-01'],
    ],
    [
      'last_year',
      '2024-12-31',
      'previous',
      ['2024-01-01', '2025-01-01'],
      ['2023-01-01', '2024-01-01'],
      ['2023-01-01', '2024-01-01'],
    ],
  ] as const)(
    'allows the viewer’s %s windows for each comparison',
    async (period, anchor, defaultCompare, current, previous, lastYear) => {
      const definition = calendarConfig({ options: [period] });
      const now = '2025-03-03T12:00:00Z';
      const instance = loadWorker(period + '.js', definition, now);
      for (const compare of [undefined, 'previous', 'last_year'] as const) {
        const comparison = (compare ?? defaultCompare) === 'previous' ? previous : lastYear;
        const inputs = await viewerWindows(
          { ...definition, periods: { options: [period], compare } },
          anchor,
          now
        );
        const windows = [current, comparison];
        const expected = windows.flatMap(([from, until]) => [
          dated('weekly', from, until),
          dated('snapshot', addDays(until, -1), until),
        ]);
        expect(inputs).toHaveLength(expected.length);
        expect(inputs).toEqual(expect.arrayContaining(expected));
        const account = viewer(project, ...inputs.map(() => success(0)));
        for (const input of inputs) {
          expect((await instance.fetch(post(input), {}, account)).status).toBe(200);
        }
        for (const [from, until] of windows) {
          const shortened = dated('weekly', addDays(from, 2), until);
          expect((await instance.fetch(post(shortened), {}, account)).status).toBe(400);
        }
        expect(account.props.CONNECTORS.invoke).toHaveBeenCalledTimes(inputs.length * 2);
      }
    }
  );

  it('forwards only the authored query and the date clauses its periods can produce', async () => {
    const allowed = [
      dated('daily', '2024-01-01', '2025-01-01'),
      dated('monthly', '2022-01-01', '2024-08-16'),
      dated('weekly', '2024-02-24', '2024-03-02'),
      // Last year's equivalent of 2024-02-24 through 2024-03-01 spans just six days.
      dated('weekly', '2023-02-24', '2023-03-02'),
      dated('snapshot', '2024-01-11', '2024-01-12'),
    ];
    for (const input of allowed) {
      const account = viewer(project, success(0));
      const response = await worker.fetch(post(input), {}, account);
      expect(response.status).toBe(200);
      expect(account.props.CONNECTORS.invoke).toHaveBeenLastCalledWith(
        connector,
        'query_data_mart',
        input
      );
    }
    const weekly = dated('weekly', '2024-01-01', '2024-01-08');
    const blocked = [
      { ...args, data_mart_id: 'other' },
      { ...args, fields: ['cost'] },
      { ...args, filters: [] },
      { ...args, slices: [] },
      { ...args, limit: 1000 },
      { ...args, tool: 'list_data_marts' },
      { ...args, sort: [] },
      { ...args, filters: [{ field: 'country', operator: 'eq', value: 'GB' }] },
      { ...args, data_mart_id: 'weekly' },
      { ...weekly, filters: weekly.filters.slice(-2) },
      {
        ...weekly,
        filters: [
          ...query.input.filters,
          {
            field: 'fixture_weekly_order_date',
            operator: 'between',
            value: { from: '2024-01-01', to: '2024-01-07' },
          },
        ],
      },
      dated('weekly', '2024-01-01', '2024-01-28'),
      dated('weekly', '2024-02-30', '2024-03-07'),
      dated('weekly', '2099-01-01', '2099-01-07'),
      dated('snapshot', '2024-01-11', '2024-01-13'),
      dated('snapshot', '2024-01-11', '2024-01-11'),
      dated('daily', '2023-01-01', '2024-01-02'),
      dated('monthly', '2020-01-01', '2024-11-12'),
    ];
    const account = viewer(project);
    for (const input of blocked) {
      expect((await worker.fetch(post(input), {}, account)).status).toBe(400);
    }
    expect(account.props.CONNECTORS.invoke).not.toHaveBeenCalled();
  });

  it('scopes only a query tool denial to the requested Data Mart', async () => {
    const denied = {
      status: 'tool_error',
      message: 'Access denied',
      result: {
        ...payload({ error_code: 'permission_denied', error_scope: 'data_mart' }),
        isError: true,
      },
    };
    const queryFailure = await worker.fetch(post(args), {}, viewer(project, denied));
    expect(queryFailure.status).toBe(403);
    expect(await queryFailure.json()).toMatchObject({
      status: 'tool_error',
      data_mart_id: 'sales',
    });
    const connectionFailure = await worker.fetch(post(args), {}, viewer(denied));
    expect(connectionFailure.status).toBe(403);
    expect(await connectionFailure.json()).not.toHaveProperty('data_mart_id');
  });

  it('rejects unauthenticated, cross-origin, oversized and unsupported requests before any call', async () => {
    const account = viewer(project);
    const anonymous = await worker.fetch(
      post(args, { Origin: origin, 'Content-Type': 'application/json' }),
      {},
      account
    );
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toMatchObject({
      status: 'reauthentication_required',
      chatGPTSignInPath: '/signin-with-chatgpt?return_to=%2F',
    });
    expect(
      (await worker.fetch(post(args, { ...headers, Origin: 'https://other.example' }), {}, account))
        .status
    ).toBe(403);
    expect(
      (
        await worker.fetch(
          post(args, { ...identity, 'Content-Type': 'application/json' }),
          {},
          account
        )
      ).status
    ).toBe(403);
    expect(
      (await worker.fetch(post(args, { ...headers, 'Content-Type': 'text/plain' }), {}, account))
        .status
    ).toBe(415);
    expect((await worker.fetch(post('x'.repeat(20000)), {}, account)).status).toBe(413);
    expect(
      (await worker.fetch(new Request(origin + '/api/dashboard/query', { headers }), {}, account))
        .status
    ).toBe(405);
    expect(account.props.CONNECTORS.invoke).not.toHaveBeenCalled();
  });

  it('surfaces only confirmed results, including diagnostics and explicit reauthentication', async () => {
    const retry = {
      status: 'rate_limited',
      message: 'Try again later',
      retryAfterMs: 3200,
      requestId: 'req-42',
      result: payload(false),
    };
    const reconnect = { status: 'reauthentication_required', message: 'Reconnect OWOX' };
    const cases: [unknown, number, Record<string, unknown>][] = [
      [retry, 429, retry],
      [
        reconnect,
        401,
        { ...reconnect, chatGPTSignInPath: '/signin-with-chatgpt?return_to=%2F%3Fp%3D1' },
      ],
      [
        { status: 'tool_not_allowed', message: 'Consent denied' },
        403,
        { status: 'tool_not_allowed' },
      ],
      [
        {
          status: 'tool_error',
          message: 'Access denied',
          result: payload({ error_code: 'permission_denied' }),
        },
        403,
        { status: 'tool_error' },
      ],
      [{ isError: false, result: payload(12) }, 502, { status: 'upstream_error' }],
      [
        { status: 'success', result: { ...payload(999), isError: true } },
        502,
        { status: 'upstream_error' },
      ],
    ];
    for (const [outcome, status, body] of cases) {
      const response = await worker.fetch(
        post(args, { ...headers, Referer: origin + '/?p=1' }),
        {},
        viewer(project, outcome)
      );
      expect(response.status).toBe(status);
      const data = await response.json();
      expect(data).toMatchObject(body);
      if (status !== 401) expect(data).not.toHaveProperty('chatGPTSignInPath');
    }
    const expired = viewer({ status: 'connector_access_disabled', message: 'Disabled' });
    expect((await worker.fetch(post(args), {}, expired)).status).toBe(403);
    expect(expired.props.CONNECTORS.invoke).toHaveBeenCalledTimes(1);
    const noBinding = await worker.fetch(post(args), { CONNECTORS: viewer(project) }, {});
    expect(noBinding.status).toBe(503);
    expect(await noBinding.json()).toMatchObject({ status: 'binding_unavailable' });
  });
});
