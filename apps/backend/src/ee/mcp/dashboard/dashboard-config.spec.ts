import { z } from 'zod';
import {
  dashboardConfigSchema,
  DashboardValidationError,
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
    ['sampling', { ...config, ask_claude: true }],
    ['persistent data', { ...config, cache_hours: 4 }],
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
