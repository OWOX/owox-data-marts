import { z } from 'zod';
import {
  dashboardConfigSchema,
  DashboardValidationError,
  forecastProseWarnings,
  validateDashboard,
  type DashboardConfig,
} from './dashboard-config';

const project = { id: 'project-a', title: 'Operations' };
const input = {
  fields: ['queue', 'ticket.id'],
  aggregations: [{ field: 'ticket.id', function: 'COUNT_DISTINCT' as const }],
  sort: [{ field: 'ticket.id', direction: 'desc' as const }],
};
const query = { data_mart_id: 'tickets', input };
const sources = [{ data_mart_id: 'tickets', fields: [{ name: 'ticket.id' }] }];
const value = 'ticket_id | COUNTUNIQUE';
const metric = { label: 'Tickets', static: { query: 'queues', value }, sources };
const breakdown = {
  type: 'breakdown' as const,
  id: 'by-queue',
  query: 'queues',
  metric: 'tickets',
  dimension: 'queue',
  value,
  sources,
};
const config = {
  version: 1,
  project,
  title: 'Service desk · Операції',
  queries: { queues: query },
  metrics: { tickets: metric },
  pages: [{ title: 'Overview', components: [breakdown] }],
} satisfies DashboardConfig;

const dated = {
  ...config,
  anchor: { query: 'anchor', value: 'day | MAX' },
  queries: {
    ...config.queries,
    anchor: {
      data_mart_id: 'events',
      input: { fields: ['day'], aggregations: [{ field: 'day', function: 'MAX' }] },
    },
    daily: {
      data_mart_id: 'events',
      scope: 'range',
      date_field: 'day',
      input: {
        fields: ['day', 'count'],
        date_buckets: [{ field: 'day', unit: 'DAY' }],
        limit: 366,
      },
    },
    period: { ...query, scope: 'window', date_field: 'created_at' },
    plan: { data_mart_id: 'targets', input: { fields: ['day', 'count'], limit: 1000 } },
  },
  metrics: {
    tickets: {
      ...metric,
      window: { query: 'period', value },
      series: { query: 'daily', date: 'day', value: 'count' },
      plan: { query: 'plan', date: 'day', value: 'count', grain: 'day', cumulative: true },
    },
  },
} satisfies DashboardConfig;

const validate = (input: unknown) => validateDashboard(input, project.id);
const withInput = (changes: Record<string, unknown>) => ({
  ...config,
  queries: { queues: { ...query, input: { ...input, ...changes } } },
});
const withComponent = (component: unknown) => ({
  ...config,
  pages: [{ title: 'Overview', components: [breakdown, component] }],
});

describe('dashboard v1', () => {
  it('supports all nine block types, forward references and the same breakdown at two widths', () => {
    const byQueue = { ...breakdown, query: 'period' };
    const dashboard = {
      ...dated,
      app_url: 'https://app.owox.com',
      locale: 'uk-UA',
      time_zone: 'Europe/Kyiv',
      periods: { default: 'last_week', options: ['last_week', 'last_month'] },
      primary_metric: 'tickets',
      summary_metrics: ['tickets'],
      pages: [
        {
          title: 'Main',
          components: [
            { type: 'scorecards', metrics: ['tickets'] },
            { type: 'plan_vs_fact', metric: 'tickets' },
            { type: 'trend', metric: 'tickets' },
            { type: 'waterfall', from: 'by-queue' },
            {
              type: 'drivers',
              from: ['by-queue'],
              playbook: { 'by-queue': { up: { check: ['Check volume'] } } },
            },
            { type: 'table', from: 'by-queue' },
            { type: 'notes', items: ['Tickets opened this week'] },
            { type: 'data' },
            { ...byQueue, span: 3 },
          ],
        },
        { title: 'Queues', components: [{ ...byQueue, span: 6 }] },
      ],
    };
    expect(validate(dashboard)).toEqual(dashboard);
    expect(validate(config)).toEqual(config);
  });

  it('advertises strict objects, concrete query operators and all block variants in the input schema', () => {
    const schema = z.toJSONSchema(z.strictObject({ config: dashboardConfigSchema }), {
      io: 'input',
    });
    const definition = schema.properties?.config;
    expect(schema.additionalProperties).toBe(false);
    expect(definition).toMatchObject({
      type: 'object',
      additionalProperties: false,
      properties: {
        queries: {
          minProperties: 1,
          additionalProperties: {
            additionalProperties: false,
            properties: {
              input: {
                additionalProperties: false,
                properties: {
                  filters: {
                    items: {
                      additionalProperties: false,
                      properties: {
                        operator: { enum: expect.arrayContaining(['between', 'is_blank']) },
                      },
                    },
                  },
                  slices: {
                    items: {
                      additionalProperties: false,
                      properties: { operator: { enum: expect.arrayContaining(['eq']) } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const wire = JSON.stringify(schema);
    expect(wire).not.toContain('"$ref"');
    expect(wire).not.toContain('"is_null"');
    expect(wire).not.toContain('\\p{');
    for (const type of [
      'scorecards',
      'plan_vs_fact',
      'trend',
      'breakdown',
      'waterfall',
      'drivers',
      'table',
      'notes',
      'data',
    ]) {
      expect(wire).toContain('"const":"' + type + '"');
    }
  });

  it('binds the supplied project to the authenticated project', () => {
    expect(() => validateDashboard(config, 'other-project')).toThrow(/project/i);
    expect(() => validateDashboard(config, '')).toThrow(/project/i);
  });

  it('covers all 36 possible monthly buckets in a single range query', () => {
    const daily = dated.queries.daily;
    const dashboard = (rows: { limit?: number } = {}) => ({
      ...dated,
      queries: {
        ...dated.queries,
        daily: {
          ...daily,
          input: {
            fields: daily.input.fields,
            date_buckets: [{ field: 'day', unit: 'MONTH' }],
            ...rows,
          },
        },
      },
    });
    expect(validate(dashboard()).queries.daily.input.limit).toBe(36);
    expect(() => validate(dashboard({ limit: 35 }))).toThrow(/36/);
    expect(validate(dashboard({ limit: 48 })).queries.daily.input.limit).toBe(48);
  });

  it.each([undefined, 365])(
    'requires a full calendar year for a daily range with limit %s',
    limit => {
      const daily = dated.queries.daily;
      const dashboard = {
        ...dated,
        queries: { ...dated.queries, daily: { ...daily, input: { ...daily.input, limit } } },
      };
      expect(() => validate(dashboard)).toThrow(/366/);
    }
  );

  it('requests the full plan by default and preserves a limit for a known short plan', () => {
    const plan = dated.queries.plan;
    const dashboard = (rows: { limit?: number } = {}) => ({
      ...dated,
      queries: {
        ...dated.queries,
        plan: { ...plan, input: { fields: plan.input.fields, ...rows } },
      },
    });
    expect(validate(dashboard()).queries.plan.input.limit).toBe(1000);
    expect(validate(dashboard({ limit: 12 })).queries.plan.input.limit).toBe(12);
  });

  it('requires an anchor only when the dashboard requests a live summary', () => {
    expect(() => validate({ ...config, summary_metrics: ['tickets'] })).toThrow(
      /summary_metrics.*anchor/
    );
    expect(validate({ ...config, summary_metrics: [] }).summary_metrics).toEqual([]);
  });

  it('requires an exact period source for a monthly KPI even when another field uses DAY', () => {
    const series = dated.metrics.tickets.series;
    const chart = {
      ...dated,
      queries: {
        ...dated.queries,
        daily: {
          ...dated.queries.daily,
          input: {
            ...dated.queries.daily.input,
            fields: ['day', 'other_date', 'count'],
            date_buckets: [
              { field: 'day', unit: 'MONTH' },
              { field: 'other_date', unit: 'DAY' },
            ],
          },
        },
      },
      metrics: { tickets: { label: 'Tickets', sources, series } },
      pages: [{ title: 'Trend', components: [{ type: 'trend', metric: 'tickets' }] }],
    };
    expect(validate(chart)).toEqual(chart);
    const cards = {
      ...chart,
      pages: [{ title: 'KPI', components: [{ type: 'scorecards', metrics: ['tickets'] }] }],
    };
    expect(() => validate(cards)).toThrow(/DAY.*window/);
    expect(() => validate({ ...chart, summary_metrics: ['tickets'] })).toThrow(/DAY.*window/);
    expect(() =>
      validate({
        ...cards,
        metrics: { tickets: { ...chart.metrics.tickets, kind: 'snapshot' } },
      })
    ).toThrow(/DAY.*window/);
    const exact = {
      ...cards,
      metrics: { tickets: { ...chart.metrics.tickets, window: dated.metrics.tickets.window } },
    };
    expect(validate(exact)).toEqual(exact);
  });

  it.each([
    ['ratio', 'DAY'],
    ['ratio', 'WEEK'],
    ['additive', 'WEEK'],
    ['additive', 'QUARTER'],
    ['snapshot', 'YEAR'],
  ])('rejects a %s trend with a %s bucket even with an exact window', (kind, unit) => {
    const daily = dated.queries.daily;
    const chart = {
      ...dated,
      queries: {
        ...dated.queries,
        period: { ...dated.queries.period, as_of: kind === 'snapshot' },
        daily: { ...daily, input: { ...daily.input, date_buckets: [{ field: 'day', unit }] } },
      },
      metrics: {
        tickets: {
          label: 'Tickets',
          sources,
          kind,
          series: dated.metrics.tickets.series,
          window: dated.metrics.tickets.window,
        },
      },
      pages: [{ title: 'Trend', components: [{ type: 'trend', metric: 'tickets' }] }],
    };
    expect(() => validate(chart)).toThrow(/MONTH/);
    chart.queries.daily.input.date_buckets[0].unit = 'MONTH';
    expect(validate(chart)).toEqual(chart);
  });

  it('accepts Unicode identifiers and font names', () => {
    const page = { ...config.pages[0], id: 'Звіт 東京 2' };
    const theme = { font_body: 'Київ Sans', font_mono: '東京 Mono' };
    expect(validate({ ...config, pages: [page], theme })).toMatchObject({ pages: [page], theme });
  });

  it.each([
    'Plan file: FY26 budget',
    'Contact mailto: billing team',
    'Data:Orders',
    'Data:Orders, returns',
  ])('accepts the plain label %s', title => {
    expect(validate({ ...config, title }).title).toBe(title);
  });

  it('preserves exact field names in queries, output references and source links', () => {
    const dimension = 'file:source';
    const amount = 'Revenue <USD>';
    const value = 'Revenue <USD> | SUM';
    const sources = [{ data_mart_id: 'tickets', fields: [{ name: amount }] }];
    const dashboard = {
      ...config,
      queries: {
        queues: {
          ...query,
          input: {
            fields: [dimension, amount],
            filters: [{ field: dimension, operator: 'eq', value: 'orders' }],
            aggregations: [{ field: amount, function: 'SUM' }],
            sort: [{ field: amount, direction: 'desc' }],
          },
        },
      },
      metrics: { tickets: { ...metric, static: { query: 'queues', value }, sources } },
      pages: [{ title: 'Overview', components: [{ ...breakdown, dimension, value, sources }] }],
      improvements: [{ text: 'Document the currency', data_mart_id: 'tickets', field: amount }],
    };
    expect(validate(dashboard)).toEqual(dashboard);
  });

  it('uses a monthly additive series for a KPI restricted to whole calendar periods', () => {
    const monthly = {
      ...dated.queries.daily,
      input: { ...dated.queries.daily.input, date_buckets: [{ field: 'day', unit: 'MONTH' }] },
    };
    const dashboard = {
      ...dated,
      queries: { ...dated.queries, daily: monthly },
      metrics: { tickets: { label: 'Tickets', sources, series: dated.metrics.tickets.series } },
      periods: { options: ['last_month', 'last_quarter', 'last_year'] },
      summary_metrics: ['tickets'],
    };
    expect(validate(dashboard)).toEqual(dashboard);
    expect(() => validate({ ...dashboard, periods: { options: ['last_month', 'mtd'] } })).toThrow(
      /window/
    );
  });

  it('rejects conflicting date buckets on the field used to calculate a period value', () => {
    const daily = dated.queries.daily;
    const dashboard = {
      ...dated,
      queries: {
        ...dated.queries,
        daily: {
          ...daily,
          input: {
            ...daily.input,
            date_buckets: [
              { field: 'day', unit: 'DAY' },
              { field: 'day', unit: 'MONTH' },
            ],
          },
        },
      },
      metrics: { tickets: { label: 'Tickets', sources, series: dated.metrics.tickets.series } },
      summary_metrics: ['tickets'],
    };
    expect(() => validate(dashboard)).toThrow(/bucket/);
  });

  it('accepts an editable brand theme and keeps existing definitions valid', () => {
    const theme = {
      logo: { src: 'https://brand.example/logo.svg', alt: 'Atlas', scale: 1.2 },
      font_body: 'Inter',
      font_mono: 'Atlas Mono',
      fonts_css: 'https://fonts.googleapis.com/css2?family=Inter:wght@400;700&display=swap',
      tokens: { dark: { '--metric': '#86b4ff' }, light: { '--bg-page': 'rgb(245, 246, 249)' } },
      follow_viewer: true,
      color_scheme: 'dark',
      grid: false,
      radius: 8,
    };
    expect(validate({ ...config, theme }).theme).toEqual(theme);
    expect(validate({ ...config, theme: { logo: false } }).theme).toEqual({ logo: false });
    expect(validate(config)).toEqual(config);
  });

  it.each([
    { tokens: { dark: { '--font-body': '#112233' } } },
    { tokens: { dark: { '--bg-page': 'url(https://brand.example/pixel)' } } },
    { font_body: 'Inter"; color:red' },
    { fonts_css: 'https://brand.example/fonts.css' },
    { fonts_css: 'https://fonts.googleapis.com/other' },
    { fonts_css: 'https://fonts.googleapis.com/css2?family=Inter&text=secret' },
    { logo: { file: '/tmp/brand-logo.svg' } },
    { logo: { src: 'https://user:password@brand.example/logo.svg' } },
    { logo: { src: 'data:text/html;base64,SGVsbG8=' } },
    { font_mono: { family: 'Atlas Mono', src: 'data:font/woff2;base64,AAAA' } },
  ])('rejects invalid brand assets and theme values %#', theme => {
    expect(() => validate({ ...config, theme })).toThrow();
  });

  it.each([
    ['rows', { ...config, rows: [[42]] }],
    ['credentials', { ...config, credentials: { token: 'fixture' } }],
    ['a remote URL', { ...config, app_url: 'https://example.invalid' }],
    ['a network URL in plain text', { ...config, title: 'Open https://example.invalid' }],
    ['a mailto URL in plain text', { ...config, title: 'Contact mailto:billing@example.invalid' }],
    ['a file URL in plain text', { ...config, title: 'Plan file:/reports/budget.csv' }],
    ['a data URL in plain text', { ...config, title: 'Plan data:text/plain,FY26' }],
    ['markup', { ...config, title: '<b>Tickets</b>' }],
    ['executable content', { ...config, lede: 'javascript:alert(1)' }],
    ['custom CSS', { ...config, theme: { css: 'body {}' } }],
    ['export', { ...config, export: true }],
    ['sampling', { ...config, ask_agent: true }],
    ['a negative browser cache age', { ...config, cache_hours: -1 }],
    ['a browser cache age above a day', { ...config, cache_hours: 25 }],
    ['no parallel queries', { ...config, max_parallel_queries: 0 }],
    ['more than four parallel queries', { ...config, max_parallel_queries: 5 }],
    ['a fractional number of parallel queries', { ...config, max_parallel_queries: 1.5 }],
    ['a query tool override', withInput({ tool: 'write_something' })],
    ['a Data Mart override inside input', withInput({ data_mart_id: 'another-mart' })],
    [
      'a nested extra query field',
      withInput({ sort: [{ field: 'queue', direction: 'asc', extra: true }] }),
    ],
    ['a component payload', withComponent({ type: 'data', result: 'anything' })],
    [
      'a source without a reference',
      { ...config, metrics: { tickets: { ...metric, sources: [{ title: 'Unknown' }] } } },
    ],
    [
      'a prototype key before Zod can discard it',
      { ...config, queries: { ...config.queries, ['__proto__']: query } },
    ],
    [
      'a reserved component identifier',
      withComponent({ type: 'notes', id: 'constructor', items: ['Note'] }),
    ],
    [
      'an invalid identifier character',
      withComponent({ type: 'notes', id: 'page/2', items: ['Note'] }),
    ],
    ['an unknown time zone', { ...config, time_zone: 'Unknown/City' }],
    ['an invalid locale', { ...config, locale: 'bad_locale' }],
    [
      'more than 128 named queries',
      {
        ...config,
        queries: Object.fromEntries(Array.from({ length: 129 }, (_, i) => [String(i), query])),
      },
    ],
    ['more than 32 pages', { ...config, pages: Array(33).fill(config.pages[0]) }],
  ])('rejects %s', (_name, invalid) => {
    expect(() => validate(invalid)).toThrow();
  });

  it.each([0, 4, 24, 0.5])('accepts a browser cache age of %s hours', cache_hours => {
    expect(validate({ ...config, cache_hours }).cache_hours).toBe(cache_hours);
  });

  it.each([1, 2, 3, 4])('accepts %s parallel queries', max_parallel_queries => {
    expect(validate({ ...config, max_parallel_queries }).max_parallel_queries).toBe(
      max_parallel_queries
    );
  });

  it('accepts the Assumption and Your input tags on a block', () => {
    const dashboard = withComponent({
      type: 'notes',
      items: ['Note'],
      tags: ['Assumption', 'Your input'],
    });
    expect(validate(dashboard)).toEqual(dashboard);
  });

  it('accepts the query filter forms, including filters on other fields, and the real median output name', () => {
    const dashboard = {
      ...config,
      queries: {
        queues: {
          ...query,
          input: {
            ...input,
            filters: [
              { field: 'state', operator: 'in', value: ['closed', 'resolved'] },
              {
                field: 'resolved_at',
                operator: 'between',
                value: { from: '2026-01-01', to: '2026-02-01' },
              },
              { field: 'verified', operator: 'eq', value: false },
              { field: 'note', operator: 'is_blank' },
              { field: 'created', operator: 'in_last_n_days', value: 7 },
            ],
            slices: [{ field: 'joined_category', operator: 'neq', value: 'other' }],
          },
        },
        median: {
          data_mart_id: 'waits',
          input: { fields: ['age.days'], aggregations: [{ field: 'age.days', function: 'P50' }] },
        },
      },
      metrics: {
        ...config.metrics,
        median: { ...metric, static: { query: 'median', value: 'age_days | MEDIAN' } },
      },
    };
    expect(validate(dashboard)).toEqual(dashboard);
  });

  it('preserves literal URL and markup values in filters and slices', () => {
    const url = 'https://shop.example/checkout?step=1&lang=en';
    const dashboard = withInput({
      filters: [
        { field: 'landing_page', operator: 'eq', value: url },
        { field: 'campaign', operator: 'in', value: ['<em>Sale</em>', url, ''] },
      ],
      slices: [{ field: 'page', operator: 'between', value: { from: url, to: url + '/next' } }],
    });
    expect(validate(dashboard)).toEqual(dashboard);
  });

  it.each([
    ['empty fields', { fields: [] }],
    [
      'an oversized literal',
      { filters: [{ field: 'page', operator: 'eq', value: 'a'.repeat(4097) }] },
    ],
    ['excessive limit', { limit: 1001 }],
    [
      'a scalar on an operandless operator',
      { filters: [{ field: 'state', operator: 'is_blank', value: 'closed' }] },
    ],
    ['a missing comparison operand', { filters: [{ field: 'state', operator: 'eq' }] }],
    [
      'a range object for a comparison',
      { filters: [{ field: 'count', operator: 'gt', value: { from: 1, to: 2 } }] },
    ],
    ['a mixed list', { slices: [{ field: 'state', operator: 'in', value: [3, 'closed'] }] }],
    [
      'mixed bounds',
      { filters: [{ field: 'opened', operator: 'between', value: { from: 'yesterday', to: 3 } }] },
    ],
    ['an unselected sort', { sort: [{ field: value, direction: 'asc' }] }],
    ['an unselected aggregation', { aggregations: [{ field: 'other', function: 'COUNT' }] }],
    ['an unselected bucket', { date_buckets: [{ field: 'other', unit: 'WEEK' }] }],
    ['a bucket on an aggregated field', { date_buckets: [{ field: 'ticket.id', unit: 'DAY' }] }],
    ['duplicate output names', { aggregations: [...input.aggregations, ...input.aggregations] }],
  ])('rejects a query with %s', (_name, changes) => {
    expect(() => validate(withInput(changes as Record<string, unknown>))).toThrow();
  });

  it.each([
    [
      'a missing named query',
      { ...config, metrics: { tickets: { ...metric, static: { query: 'other', value } } } },
    ],
    [
      'a raw aggregated input field',
      {
        ...config,
        metrics: { tickets: { ...metric, static: { query: 'queues', value: 'ticket.id' } } },
      },
    ],
    ['a missing anchor', { ...dated, anchor: undefined }],
    [
      'a missing date field',
      {
        ...dated,
        queries: { ...dated.queries, period: { ...dated.queries.period, date_field: undefined } },
      },
    ],
    ['a wrong anchor scope', { ...dated, anchor: { query: 'period', value } }],
    ['a static as_of', { ...config, queries: { queues: { ...query, as_of: true } } }],
    ['an unavailable period', { ...dated, periods: { default: 'ytd', options: ['last_week'] } }],
    ['a missing primary metric', { ...config, primary_metric: 'other' }],
    ['a missing summary metric', { ...dated, summary_metrics: ['other'] }],
    [
      'a missing multiplier',
      { ...config, metrics: { tickets: { ...metric, to_primary: { multiply: ['missing'] } } } },
    ],
    [
      'a dependency cycle',
      {
        ...config,
        metrics: {
          tickets: { ...metric, to_primary: { multiply: ['other'] } },
          other: { ...metric, to_primary: { multiply: ['tickets'] } },
        },
      },
    ],
    ['a time chart without a series', withComponent({ type: 'trend', metric: 'tickets' })],
    ['an ambiguous ID on a page', withComponent(breakdown)],
    [
      'inconsistent definitions across pages',
      {
        ...config,
        pages: [
          ...config.pages,
          { title: 'Other', components: [{ ...breakdown, value: 'queue' }] },
        ],
      },
    ],
    ['a table without a breakdown', withComponent({ type: 'table', from: 'other' })],
    [
      'a driver playbook without its breakdown',
      {
        ...dated,
        pages: [
          {
            title: 'Changes',
            components: [
              { ...breakdown, query: 'period' },
              { type: 'drivers', from: ['by-queue'], playbook: { other: {} } },
            ],
          },
        ],
      },
    ],
  ])('rejects %s', (_name, invalid) => {
    expect(() => validate(invalid)).toThrow();
  });

  it('enforces snapshot, ratio and cumulative plan semantics', () => {
    const { tickets } = dated.metrics;
    const withMetric = (changes: Record<string, unknown>) => ({
      ...dated,
      metrics: { tickets: { ...tickets, ...changes } },
    });
    expect(() => validate(withMetric({ kind: 'snapshot' }))).toThrow(/as_of/);
    expect(() => validate(withMetric({ kind: 'ratio' }))).toThrow(/numerator/);
    expect(() => validate(withMetric({ plan: { ...tickets.plan, query: 'daily' } }))).toThrow(
      /static/
    );
    expect(() => validate(withMetric({ plan: { ...tickets.plan, grain: 'month' } }))).toThrow(
      /daily/
    );
    expect(() => validate(withMetric({ plan: { ...tickets.plan, numerator: ['count'] } }))).toThrow(
      /denominator/
    );
    expect(() =>
      validate(
        withMetric({
          plan: { query: 'plan', date: 'day', numerator: ['count'], denominator: ['-absent'] },
        })
      )
    ).toThrow(/projection/);
  });

  it.each(['drivers', 'waterfall'])('requires comparable additive groups for %s', type => {
    const consumer = { type, from: type === 'drivers' ? [breakdown.id] : breakdown.id };
    const build = (query: string, ratio = false, snapshot = false) => ({
      ...dated,
      queries: {
        ...dated.queries,
        period: { ...dated.queries.period, as_of: snapshot },
      },
      metrics: {
        tickets: {
          ...dated.metrics.tickets,
          kind: snapshot ? 'snapshot' : 'additive',
          plan: undefined,
        },
      },
      pages: [{ title: 'Changes', components: [{ ...breakdown, query, ratio }, consumer] }],
    });
    expect(() => validate(build('period'))).not.toThrow();
    expect(() => validate(build('queues'))).toThrow(/window/);
    expect(() => validate(build('period', true))).toThrow(/additive/);
    expect(() => validate(build('period', false, true))).toThrow(/additive/);
  });

  describe('validation report', () => {
    const issuesOf = (candidate: unknown, projectId = project.id) => {
      try {
        validateDashboard(candidate, projectId);
      } catch (error) {
        if (error instanceof DashboardValidationError) return error.issues;
        throw error;
      }
      throw new Error('Expected the dashboard to be rejected.');
    };

    it('reports every semantic problem in one error', () => {
      const invalid = {
        ...withInput({
          aggregations: [...input.aggregations, { field: 'missing', function: 'COUNT' }],
        }),
        periods: { default: 'mtd', options: ['ytd'] },
        pages: [
          {
            title: 'Overview',
            components: [breakdown, { type: 'scorecards', metrics: ['absent'] }],
          },
        ],
      };
      const issues = issuesOf(invalid);
      expect(issues).toHaveLength(3);
      expect(issues).toEqual(
        expect.arrayContaining([
          'queries.queues: select the field "missing" used in an aggregation, date bucket or sort.',
          'The opening period must be one of the period options.',
          'Unknown metric "absent".',
        ])
      );
    });

    it('reports a wrong query scope and an absent column together', () => {
      const issues = issuesOf({ ...dated, anchor: { query: 'period', value: 'absent' } });
      expect(issues).toEqual(
        expect.arrayContaining([
          'anchor: expected an existing static query.',
          'anchor: column "absent" is absent from the query projection.',
        ])
      );
    });

    it('joins the issues into the message', () => {
      const error = new DashboardValidationError(['first', 'second']);
      expect(error.message).toBe('first\nsecond');
      expect(error.name).toBe('DashboardValidationError');
    });

    it('reports schema problems with their paths', () => {
      const issues = issuesOf({ version: 2, title: '' });
      expect(issues.some(issue => issue.startsWith('version:'))).toBe(true);
    });

    it('does not cascade after an unknown reference', () => {
      const trend = { type: 'trend', metric: 'missing' };
      expect(issuesOf(withComponent(trend))).toEqual(['Unknown metric "missing".']);
    });

    it('rejects another project with the existing message', () => {
      expect(issuesOf(config, 'other-project')).toEqual([
        'The dashboard project must match the authenticated OWOX project.',
      ]);
    });
  });
});

describe('forecast dashboard', () => {
  type ForecastDashboard = DashboardConfig & { forecast: NonNullable<DashboardConfig['forecast']> };
  type Query = DashboardConfig['queries'][string];
  const suggest = { data_mart_id: 'orders', name: 'field', formula: 'a ÷ b', description: 'Why' };
  const trailing = (field: string, function_: 'SUM' | 'COUNT', months?: 12 | 24): Query => ({
    data_mart_id: 'orders',
    scope: 'trailing',
    date_field: 'order_date',
    ...(months && { months }),
    input: {
      fields: ['order_date', field],
      aggregations: [{ field, function: function_ }],
      date_buckets: [{ field: 'order_date', unit: 'MONTH' }],
    },
  });
  const cohortQuery = (acquired = 'customers__first_order_date'): Query => ({
    data_mart_id: 'orders',
    scope: 'cohort',
    acquired_field: acquired,
    ordered_field: 'order_date',
    input: {
      fields: [acquired, 'order_date', 'amount'],
      aggregations: [{ field: 'amount', function: 'SUM' }],
      date_buckets: [
        { field: acquired, unit: 'MONTH' },
        { field: 'order_date', unit: 'MONTH' },
      ],
      limit: 1000,
    },
  });
  const forecastFixture: ForecastDashboard = {
    version: 1,
    title: 'Unit economics',
    project,
    anchor: { query: 'anchor', value: 'order_date | MAX' },
    queries: {
      anchor: {
        data_mart_id: 'orders',
        input: { fields: ['order_date'], aggregations: [{ field: 'order_date', function: 'MAX' }] },
      },
      spend_last: {
        data_mart_id: 'spend',
        input: { fields: ['day'], aggregations: [{ field: 'day', function: 'MAX' }] },
      },
      revenue_monthly: trailing('amount', 'SUM'),
      spend_monthly: trailing('cost', 'SUM'),
      customers_monthly: {
        ...trailing('customer_key', 'COUNT'),
        date_field: 'first_order_date',
        input: {
          fields: ['first_order_date', 'customer_key'],
          aggregations: [{ field: 'customer_key', function: 'COUNT' }],
          date_buckets: [{ field: 'first_order_date', unit: 'MONTH' }],
        },
      },
      cohort_revenue: cohortQuery(),
      window: {
        data_mart_id: 'orders',
        scope: 'trailing',
        months: 12,
        date_field: 'order_date',
        input: {
          fields: ['profit', 'amount', 'order_id', 'customer_base'],
          aggregations: [
            { field: 'profit', function: 'SUM' },
            { field: 'amount', function: 'SUM' },
            { field: 'order_id', function: 'COUNT_DISTINCT' },
          ],
          limit: 1,
        },
      },
    },
    metrics: {},
    forecast: {
      horizon: 'next_12_months',
      source_dates: [{ query: 'spend_last', value: 'day | MAX' }],
      baselines: {
        revenue: {
          op: 'series',
          label: 'Revenue',
          query: 'revenue_monthly',
          date: 'order_date',
          value: 'amount | SUM',
        },
        spend: {
          op: 'series',
          label: 'Ad spend',
          query: 'spend_monthly',
          date: 'order_date',
          value: 'cost | SUM',
        },
        new_customers: {
          op: 'series',
          label: 'New customers',
          query: 'customers_monthly',
          date: 'first_order_date',
          value: 'customer_key | COUNT',
        },
        cac: {
          op: 'ratio',
          label: 'CAC',
          numerator: 'spend',
          denominator: 'new_customers',
          suggest,
        },
        curve: {
          op: 'cohort_curve',
          label: 'Revenue per customer',
          query: 'cohort_revenue',
          sizes: 'new_customers',
          suggest,
        },
        season_spend: { op: 'seasonality', label: 'Spend seasonality', of: 'spend' },
        profit: { op: 'field', label: 'Profit', query: 'window', value: 'profit | SUM' },
        revenue_window: {
          op: 'field',
          label: 'Revenue over the window',
          query: 'window',
          value: 'amount | SUM',
        },
        orders_window: {
          op: 'field',
          label: 'Orders over the window',
          query: 'window',
          value: 'order_id | COUNTUNIQUE',
        },
        aov: {
          op: 'ratio',
          label: 'Average order value',
          numerator: 'revenue_window',
          denominator: 'orders_window',
          suggest,
        },
        customer_base: {
          op: 'field',
          label: 'Customers with an order',
          query: 'window',
          value: 'customer_base',
        },
        margin: {
          op: 'ratio',
          label: 'Margin',
          numerator: 'profit',
          denominator: 'revenue_window',
          suggest,
        },
        fixed_costs: {
          op: 'input',
          label: 'Fixed costs',
          value: null,
          source: 'user answer',
          quote: '',
        },
      },
      levers: [
        'budget',
        'cac',
        'first_month_revenue',
        'repeat',
        'existing',
        'margin',
        'fixed_costs',
      ],
    },
    pages: [
      {
        title: 'Forecast',
        components: [
          { type: 'forecast_levers', tags: ['Your input'] },
          { type: 'forecast_cards' },
          { type: 'forecast_chart' },
          { type: 'forecast_assumptions', tags: ['Assumption'] },
        ],
      },
      { title: 'Data', components: [{ type: 'data' }] },
    ],
  };
  const fresh = () => structuredClone(forecastFixture);

  it('warns about text of a forecast that quotes a figure', () => {
    const quiet = fresh();
    quiet.lede = 'Next year by month, with the levers of the plan.';
    expect(forecastProseWarnings(quiet)).toEqual([]);

    const loud = fresh();
    loud.lede = 'Revenue grows 12% next year.';
    loud.improvements = ['Keep CAC under $40.', { text: 'Add a margin field.' }];
    loud.pages[0].components.push(
      {
        type: 'notes',
        title: 'How to read',
        items: ['Margin is 31.5 %.', 'Spend follows season.'],
      },
      { type: 'forecast_cards', description: 'About €2 million.' }
    );
    expect(forecastProseWarnings(loud)).toEqual([
      'lede quotes a figure (“Revenue grows 12% next year.”). Let the page show the numbers.',
      'component How to read.items quotes a figure (“Margin is 31.5 %.”). Let the page show the numbers.',
      'component forecast_cards.description quotes a figure (“About €2 million.”). Let the page show the numbers.',
      'improvements quotes a figure (“Keep CAC under $40.”). Let the page show the numbers.',
    ]);
  });

  it('checks only the forecast blocks when the dashboard also has review blocks', () => {
    const mixed = fresh();
    mixed.lede = 'Gross margin against the 50% target, then the forecast.';
    mixed.improvements = ['Keep CAC under $40.'];
    mixed.pages.unshift({
      title: 'Overview',
      components: [
        { type: 'trend', metric: 'margin', description: 'Shown against the 50% target.' },
        { type: 'notes', items: ['The target is at least 50% in each period.'] },
      ],
    });
    mixed.pages[1].components.push({ type: 'forecast_cards', description: 'About €2 million.' });
    expect(forecastProseWarnings(mixed)).toEqual([
      'component forecast_cards.description quotes a figure (“About €2 million.”). Let the page show the numbers.',
    ]);
  });

  it('gives no warning for a dashboard without a forecast', () => {
    expect(forecastProseWarnings({ ...config, lede: 'Close 95% of tickets in a day.' })).toEqual(
      []
    );
  });
  const validate = (dashboard: unknown) => validateDashboard(dashboard, project.id);
  const issuesOf = (dashboard: unknown) => {
    try {
      validate(dashboard);
    } catch (error) {
      if (error instanceof DashboardValidationError) return error.issues;
      throw error;
    }
    throw new Error('Expected the dashboard to be rejected.');
  };

  it('accepts a full forecast definition and gives a 24-month query the monthly row limit', () => {
    const result = validate(fresh());
    expect(result.forecast).toEqual(forecastFixture.forecast);
    expect(result.queries.revenue_monthly.input.limit).toBe(49);
    expect(result.queries.cohort_revenue.input.limit).toBe(1000);
  });

  it('accepts the smallest forecast: revenue, aov, margin and one forecast block', () => {
    const dashboard: ForecastDashboard = {
      ...fresh(),
      queries: {
        anchor: forecastFixture.queries.anchor,
        revenue_monthly: forecastFixture.queries.revenue_monthly,
        window: forecastFixture.queries.window,
      },
      forecast: {
        horizon: 'through_next_december',
        baselines: {
          revenue: forecastFixture.forecast.baselines.revenue,
          aov: { op: 'field', label: 'AOV', query: 'window', value: 'amount | SUM' },
          margin: {
            op: 'input',
            label: 'Margin',
            value: 0.4,
            source: 'user answer',
            quote: 'About forty percent',
          },
        },
      },
      pages: [{ title: 'Forecast', components: [{ type: 'forecast_cards' }] }],
    };
    expect(validate(dashboard).forecast).toEqual(dashboard.forecast);
  });

  it.each(['field', 'ratio'] as const)('accepts a %s as the margin and the aov', op => {
    const dashboard = fresh();
    dashboard.forecast.baselines.margin =
      op === 'field'
        ? { op, label: 'Margin', query: 'window', value: 'profit | SUM' }
        : forecastFixture.forecast.baselines.margin;
    dashboard.forecast.baselines.aov =
      op === 'field'
        ? { op, label: 'AOV', query: 'window', value: 'amount | SUM' }
        : forecastFixture.forecast.baselines.aov;
    expect(validate(dashboard).forecast?.baselines.margin.op).toBe(op);
  });

  it('accepts a 12-month window query and a field read from it', () => {
    expect(validate(fresh()).queries.window.months).toBe(12);
  });

  it('accepts an input with a value when it quotes the user', () => {
    const dashboard = fresh();
    dashboard.forecast.baselines.fixed_costs = {
      op: 'input',
      label: 'Fixed costs',
      value: 5000,
      source: 'user answer',
      quote: 'About five thousand a month',
    };
    expect(validate(dashboard).forecast?.baselines.fixed_costs).toMatchObject({ value: 5000 });
  });

  it.each([
    [
      'a forecast block without a forecast section',
      (d: ForecastDashboard) => {
        const { forecast: _forecast, ...rest } = d;
        return rest;
      },
      'Forecast blocks need a forecast section.',
    ],
    [
      'a forecast section without a forecast block',
      (d: ForecastDashboard) => ({
        ...d,
        pages: [{ title: 'Notes', components: [{ type: 'notes', items: ['Note'] }] }],
      }),
      'forecast: add at least one forecast block.',
    ],
    [
      'a series on a query that is not trailing',
      (d: ForecastDashboard) => {
        d.forecast.baselines.revenue = {
          op: 'series',
          label: 'Revenue',
          query: 'spend_last',
          date: 'day',
          value: 'day | MAX',
        };
        return d;
      },
      'forecast.baselines.revenue: expected an existing trailing query.',
    ],
    [
      'a series on a 12-month query',
      (d: ForecastDashboard) => {
        d.queries.revenue_monthly.months = 12;
        return d;
      },
      'forecast.baselines.revenue: a series needs a trailing query of 24 months.',
    ],
    [
      'a field on a query without months set to 12',
      (d: ForecastDashboard) => {
        d.forecast.baselines.profit = {
          op: 'field',
          label: 'Profit',
          query: 'revenue_monthly',
          value: 'amount | SUM',
        };
        return d;
      },
      'forecast.baselines.profit: a field needs a trailing query with months set to 12.',
    ],
    [
      'a ratio numerator that is not a series or field',
      (d: ForecastDashboard) => {
        d.forecast.baselines.cac = {
          op: 'ratio',
          label: 'CAC',
          numerator: 'season_spend',
          denominator: 'new_customers',
          suggest,
        };
        return d;
      },
      'forecast.baselines.cac.numerator: name a series or field baseline.',
    ],
    [
      'a ratio denominator that does not exist',
      (d: ForecastDashboard) => {
        d.forecast.baselines.cac = {
          op: 'ratio',
          label: 'CAC',
          numerator: 'spend',
          denominator: 'nobody',
          suggest,
        };
        return d;
      },
      'forecast.baselines.cac.denominator: name a series or field baseline.',
    ],
    [
      'a cohort_curve without an aov baseline',
      (d: ForecastDashboard) => {
        delete d.forecast.baselines.aov;
        return d;
      },
      'forecast.baselines.aov: add the average order value as a field or ratio baseline. The page uses it for the first month of a new customer.',
    ],
    [
      'a spend baseline without a cac baseline',
      (d: ForecastDashboard) => {
        delete d.forecast.baselines.cac;
        return d;
      },
      'forecast.baselines.cac: with a spend baseline, add the blended CAC as a field or ratio baseline. The page uses it to forecast new customers.',
    ],
    [
      'a cohort_curve without a customer_base baseline',
      (d: ForecastDashboard) => {
        delete d.forecast.baselines.customer_base;
        return d;
      },
      'forecast.baselines.customer_base: a cohort_curve needs the customer_base field baseline. The page uses it when the acquisition date is not valid.',
    ],
    [
      'an aov that is an input',
      (d: ForecastDashboard) => {
        d.forecast.baselines.aov = {
          op: 'input',
          label: 'AOV',
          value: null,
          source: 'user answer',
        };
        return d;
      },
      'forecast.baselines.aov: add the average order value as a field or ratio baseline. The page uses it for the first month of a new customer.',
    ],
    [
      'an aov that is a series',
      (d: ForecastDashboard) => {
        d.forecast.baselines.aov = {
          op: 'series',
          label: 'AOV',
          query: 'revenue_monthly',
          date: 'order_date',
          value: 'amount | SUM',
        };
        return d;
      },
      'forecast.baselines.aov: add the average order value as a field or ratio baseline. The page uses it for the first month of a new customer.',
    ],
    [
      'no margin baseline',
      (d: ForecastDashboard) => {
        delete d.forecast.baselines.margin;
        return d;
      },
      "forecast.baselines.margin: add the gross margin as a field, a ratio or the user's number.",
    ],
    [
      'a margin input without a number',
      (d: ForecastDashboard) => {
        d.forecast.baselines.margin = {
          op: 'input',
          label: 'Margin',
          value: null,
          source: 'user answer',
        };
        return d;
      },
      "forecast.baselines.margin: add the gross margin as a field, a ratio or the user's number.",
    ],
    [
      'a margin that is a seasonality',
      (d: ForecastDashboard) => {
        d.forecast.baselines.margin = { op: 'seasonality', label: 'Margin', of: 'revenue' };
        return d;
      },
      "forecast.baselines.margin: add the gross margin as a field, a ratio or the user's number.",
    ],
    [
      'fixed costs that are a seasonality',
      (d: ForecastDashboard) => {
        d.forecast.baselines.fixed_costs = { op: 'seasonality', label: 'Fixed', of: 'revenue' };
        return d;
      },
      "forecast.baselines.fixed_costs: use a field, a ratio or the user's number.",
    ],
    [
      'a cohort_curve whose sizes are not a series',
      (d: ForecastDashboard) => {
        d.forecast.baselines.curve = {
          op: 'cohort_curve',
          label: 'Curve',
          query: 'cohort_revenue',
          sizes: 'profit',
          suggest,
        };
        return d;
      },
      'forecast.baselines.curve.sizes: name the new-customers series baseline.',
    ],
    [
      'a cohort and a series with different acquisition fields',
      (d: ForecastDashboard) => {
        d.queries.cohort_revenue = cohortQuery('customers__signup_date');
        return d;
      },
      'forecast.baselines.curve: the cohort query and the new-customers series must use the same acquisition date field.',
    ],
    [
      'a cohort_curve on a query that is not a cohort',
      (d: ForecastDashboard) => {
        d.forecast.baselines.curve = {
          op: 'cohort_curve',
          label: 'Curve',
          query: 'revenue_monthly',
          sizes: 'new_customers',
          suggest,
        };
        return d;
      },
      'forecast.baselines.curve: expected an existing cohort query.',
    ],
    [
      'a seasonality of a baseline that is not a series',
      (d: ForecastDashboard) => {
        d.forecast.baselines.season_spend = { op: 'seasonality', label: 'Season', of: 'cac' };
        return d;
      },
      'forecast.baselines.season_spend.of: name a series baseline.',
    ],
    [
      'an input with a value and no quote',
      (d: ForecastDashboard) => {
        d.forecast.baselines.fixed_costs = {
          op: 'input',
          label: 'Fixed costs',
          value: 5000,
          source: 'user answer',
        };
        return d;
      },
      "forecast.baselines.fixed_costs: an input with a value needs the user's words in quote.",
    ],
    [
      'an input with a value and a blank quote',
      (d: ForecastDashboard) => {
        d.forecast.baselines.fixed_costs = {
          op: 'input',
          label: 'Fixed costs',
          value: 5000,
          source: 'user answer',
          quote: '   ',
        };
        return d;
      },
      "forecast.baselines.fixed_costs: an input with a value needs the user's words in quote.",
    ],
    [
      'no revenue series',
      (d: ForecastDashboard) => {
        delete d.forecast.baselines.revenue;
        return d;
      },
      'forecast.baselines.revenue: a revenue series is required.',
    ],
    [
      'a revenue baseline that is not a series',
      (d: ForecastDashboard) => {
        d.forecast.baselines.revenue = {
          op: 'field',
          label: 'Revenue',
          query: 'window',
          value: 'amount | SUM',
        };
        return d;
      },
      'forecast.baselines.revenue: a revenue series is required.',
    ],
    [
      'a source date on a query that is not static',
      (d: ForecastDashboard) => {
        d.forecast.source_dates = [{ query: 'revenue_monthly', value: 'order_date' }];
        return d;
      },
      'forecast.source_dates.0: expected an existing static query.',
    ],
    [
      'a cohort query without MONTH buckets',
      (d: ForecastDashboard) => {
        d.queries.cohort_revenue.input.date_buckets = [{ field: 'order_date', unit: 'MONTH' }];
        return d;
      },
      'queries.cohort_revenue: a cohort query needs acquired_field and ordered_field, each with a MONTH bucket.',
    ],
    [
      'a cohort query with a DAY bucket',
      (d: ForecastDashboard) => {
        d.queries.cohort_revenue.input.date_buckets = [
          { field: 'customers__first_order_date', unit: 'MONTH' },
          { field: 'order_date', unit: 'DAY' },
        ];
        return d;
      },
      'queries.cohort_revenue: a cohort query needs acquired_field and ordered_field, each with a MONTH bucket.',
    ],
    [
      'a cohort query with a limit below 1000',
      (d: ForecastDashboard) => {
        d.queries.cohort_revenue.input.limit = 500;
        return d;
      },
      'queries.cohort_revenue: a cohort query needs a limit of 1000.',
    ],
    [
      'a cohort query without a limit',
      (d: ForecastDashboard) => {
        delete d.queries.cohort_revenue.input.limit;
        return d;
      },
      'queries.cohort_revenue: a cohort query needs a limit of 1000.',
    ],
    [
      'a cohort query with two aggregated values',
      (d: ForecastDashboard) => {
        d.queries.cohort_revenue.input.fields.push('profit');
        d.queries.cohort_revenue.input.aggregations?.push({ field: 'profit', function: 'SUM' });
        return d;
      },
      'queries.cohort_revenue: a cohort query selects its two dates and one aggregated value.',
    ],
    [
      'a 24-month trailing query without a MONTH bucket',
      (d: ForecastDashboard) => {
        d.queries.revenue_monthly.input.date_buckets = [{ field: 'order_date', unit: 'DAY' }];
        return d;
      },
      'queries.revenue_monthly: a 24-month trailing query needs a MONTH bucket on date_field.',
    ],
    [
      'a 24-month trailing query with a limit below 49',
      (d: ForecastDashboard) => {
        d.queries.revenue_monthly.input.limit = 48;
        return d;
      },
      'queries.revenue_monthly: a 24-month trailing query needs a limit of at least 49.',
    ],
    [
      'a 12-month trailing query with a date bucket',
      (d: ForecastDashboard) => {
        d.queries.window.input.date_buckets = [{ field: 'order_date', unit: 'MONTH' }];
        return d;
      },
      'queries.window: a 12-month trailing query returns one total. Remove its date buckets.',
    ],
    [
      'months on a query that is not trailing',
      (d: ForecastDashboard) => {
        d.queries.anchor.months = 12;
        return d;
      },
      'queries.anchor: months needs trailing scope.',
    ],
    [
      'acquired_field on a query that is not a cohort',
      (d: ForecastDashboard) => {
        d.queries.revenue_monthly.acquired_field = 'order_date';
        return d;
      },
      'queries.revenue_monthly: acquired_field and ordered_field need cohort scope.',
    ],
    [
      'a trailing query without a date field',
      (d: ForecastDashboard) => {
        delete d.queries.revenue_monthly.date_field;
        return d;
      },
      'queries.revenue_monthly: a dated query needs date_field.',
    ],
  ])('rejects %s', (_name, change, message) => {
    expect(issuesOf(change(fresh()))).toContain(message);
  });

  type Filter = NonNullable<Query['input']['filters']>[number];
  const typedFilters: [string, Filter][] = [
    ['a number', { field: 'status', operator: 'eq', value: 5 }],
    ['a date', { field: 'status', operator: 'gte', value: '2026-01-01' }],
    ['a month', { field: 'status', operator: 'eq', value: '2026-01' }],
    ['a list of dates', { field: 'status', operator: 'in', value: ['2026-01-01', '2026-02-01'] }],
    ['a list of numbers', { field: 'status', operator: 'in', value: [7, 8] }],
    [
      'a range of dates',
      { field: 'status', operator: 'between', value: { from: '2026-01-01', to: '2026-02-01' } },
    ],
  ];

  it.each(typedFilters)('keeps %s out of the filter of a forecast query', (_name, filter) => {
    const dashboard = fresh();
    dashboard.queries.revenue_monthly.input.filters = [filter];
    expect(issuesOf(dashboard)).toContain(
      'queries.revenue_monthly: keep numbers and dates out of forecast filters. The viewer sets the window.'
    );
  });

  it('checks the filters of the source date and cohort queries too', () => {
    const dashboard = fresh();
    dashboard.queries.spend_last.input.slices = [{ field: 'day', operator: 'eq', value: 3 }];
    dashboard.queries.cohort_revenue.input.filters = [
      { field: 'day', operator: 'eq', value: '2026-01-01' },
    ];
    expect(issuesOf(dashboard)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('queries.spend_last: keep numbers and dates out'),
        expect.stringContaining('queries.cohort_revenue: keep numbers and dates out'),
      ])
    );
  });

  it('accepts a text filter on a forecast query', () => {
    const dashboard = fresh();
    dashboard.queries.revenue_monthly.input.filters = [
      { field: 'status', operator: 'eq', value: 'Completed' },
      { field: 'country', operator: 'in', value: ['US', 'GB'] },
    ];
    expect(validate(dashboard).queries.revenue_monthly.input.filters).toHaveLength(2);
  });

  it('does not check the filters of a query that no baseline reads', () => {
    const dashboard = fresh();
    dashboard.queries.other = {
      data_mart_id: 'orders',
      input: { fields: ['x'], filters: [{ field: 'status', operator: 'eq', value: 7 }] },
    };
    expect(validate(dashboard).queries.other.input.filters).toHaveLength(1);
  });

  it('asks for an anchor once a dashboard has a trailing or cohort query', () => {
    const { anchor: _anchor, ...withoutAnchor } = fresh();
    expect(issuesOf(withoutAnchor)).toContain('Dated queries need an anchor.');
  });

  it.each([
    [
      'an unknown horizon',
      (d: ForecastDashboard) => Object.assign(d.forecast, { horizon: 'next_year' }),
    ],
    ['no baselines', (d: ForecastDashboard) => Object.assign(d.forecast, { baselines: {} })],
    ['an unknown lever', (d: ForecastDashboard) => Object.assign(d.forecast, { levers: ['tax'] })],
    [
      'an input from another source',
      (d: ForecastDashboard) =>
        Object.assign(d.forecast.baselines.fixed_costs, { source: 'a guess' }),
    ],
    [
      'a quote with a URL',
      (d: ForecastDashboard) =>
        Object.assign(d.forecast.baselines.fixed_costs, { quote: 'see https://example.invalid' }),
    ],
    [
      'an unknown baseline operation',
      (d: ForecastDashboard) =>
        Object.assign(d.forecast.baselines, { odd: { op: 'average', label: 'Odd' } }),
    ],
    [
      'a months value of 6',
      (d: ForecastDashboard) => Object.assign(d.queries.window, { months: 6 }),
    ],
    [
      'an unknown scope',
      (d: ForecastDashboard) => Object.assign(d.queries.window, { scope: 'rolling' }),
    ],
    [
      'a payload on a forecast block',
      (d: ForecastDashboard) => Object.assign(d.pages[0].components[0], { result: 1 }),
    ],
  ])('rejects %s in the schema', (_name, change) => {
    const dashboard = fresh();
    change(dashboard);
    expect(() => validate(dashboard)).toThrow();
  });
});
