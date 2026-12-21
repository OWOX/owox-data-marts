import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { dashboardForecast } from './dashboard-forecast';

type Source = { data_mart_id: string; title: string; fields: { name: string }[] };

const script = readFileSync(join(__dirname, 'ui/forecast.js'), 'utf8');
const query = (data_mart_id: string, label: string, fields: string[]) => ({
  data_mart_id,
  label,
  input: { fields },
});

function forecastSources(cachedReads: object[]): Source[] {
  const context = createContext({
    dashboardUi: { browserStore: () => ({ read: () => null, write: () => false }) },
  });
  runInContext(script, context);
  const ui = {
    CFG: { forecast: { baselines: {} } },
    PROJECT: { id: 'shop' },
    PAGES: [],
    QUERIES: {
      revenue: query('orders', 'Net revenue by month from Orders', ['day', 'revenue']),
      totals: query('orders', 'Totals over the window', ['revenue', 'profit']),
      spend: query('ads', 'Ad spend by month · Unified Ad Spend', ['date', 'spend']),
    },
    reader: {
      forecast: { core: {}, types: new Set(), queryIds: ['revenue', 'totals', 'spend'] },
      cachedReads,
    },
  };
  return context.dashboardUi.createForecast(ui).sources();
}

describe('sources of a forecast', () => {
  it('names a Data Mart by the end of its query label before OWOX answers', () => {
    expect(forecastSources([])).toEqual([
      {
        role: 'Fact',
        data_mart_id: 'orders',
        title: 'Net revenue by month from Orders',
        fields: [{ name: 'day' }, { name: 'revenue' }, { name: 'profit' }],
      },
      {
        role: 'Fact',
        data_mart_id: 'ads',
        title: 'Unified Ad Spend',
        fields: [{ name: 'date' }, { name: 'spend' }],
      },
    ]);
  });

  it('uses the Data Mart title that OWOX returned with the rows', () => {
    const titles = forecastSources([
      { table: { mart: { id: 'orders', title: 'Shop · Orders' } } },
      { error: 'No answer' },
      { table: { mart: { id: 'ads', title: 'Shop · Ad Spend' } } },
    ]).map(source => source.title);
    expect(titles).toEqual(['Shop · Orders', 'Shop · Ad Spend']);
  });
});

class FakeNode {
  children: (FakeNode | string)[] = [];
  attributes: Record<string, unknown> = {};
  handlers: Record<string, (event: object) => void> = {};
  classList = { add: () => {} };
  constructor(
    readonly tag: string,
    public className = '',
    public textContent = ''
  ) {}
  append(...nodes: (FakeNode | string)[]) {
    this.children.push(...nodes);
  }
  setAttribute(name: string, value: unknown) {
    this.attributes[name] = value;
  }
  addEventListener(type: string, handler: (event: object) => void) {
    this.handlers[type] = handler;
  }
  getBoundingClientRect() {
    return { left: 0, width: CHART_WIDTH };
  }
  all(predicate: (node: FakeNode) => boolean): FakeNode[] {
    const nested = this.children.flatMap(child =>
      typeof child === 'string' ? [] : child.all(predicate)
    );
    return predicate(this) ? [this, ...nested] : nested;
  }
}

const CHART_WIDTH = 1000;
const LAST_MONTH = '2026-05';
const core = dashboardForecast(value => String(value));
const lastMonths = (count: number) =>
  core.monthSpan(core.addMonths(LAST_MONTH, 1 - count), LAST_MONTH);

// Each month has a revenue of 1000, an ad spend of 200 and 10 new customers with a first order of 50.
// Without a customer base, the forecast repeats these months. The horizon is 19 months.
function renderForecast(
  type: 'forecast_cards' | 'forecast_chart',
  { months = 12, noRevenueIn = '', levers = {} }
) {
  const monthly = (value: number, skip = '') => ({
    table: {
      rows: lastMonths(months)
        .filter(month => month !== skip)
        .map(month => ({ month: month + '-01', value })),
      totals: null,
    },
  });
  const series = (label: string, id: string) => ({
    op: 'series',
    label,
    query: id,
    date: 'month',
    value: 'value',
  });
  const component = { id: 'c1', type };
  const context = createContext({
    dashboardUi: {
      browserStore: (key: string) => ({
        read: () => (key.endsWith(':levers') ? levers : null),
        write: () => false,
      }),
    },
  });
  runInContext(script, context);
  const el = (tag: string, className?: string | null, text?: string | null) =>
    new FakeNode(tag, className ?? '', text ?? '');
  const isNum = (value: unknown) => typeof value === 'number' && isFinite(value);
  const number = (value: number) => (isNum(value) ? String(Math.round(value)) : '—');
  const art = el('article');
  let tooltip: string[] = [];
  context.dashboardUi
    .createForecast({
      CFG: {
        forecast: {
          horizon: 'through_next_december',
          levers: ['budget'],
          baselines: {
            revenue: series('Revenue', 'revenue'),
            spend: series('Ad spend', 'spend'),
            new_customers: series('New customers', 'customers'),
            cac: { op: 'ratio', label: 'CAC', numerator: 'spend', denominator: 'new_customers' },
            aov: { op: 'input', label: 'AOV', value: 50 },
            margin: { op: 'input', label: 'Margin', value: 0.5 },
          },
        },
      },
      PROJECT: { id: 'shop' },
      PAGES: [{ components: [component] }],
      QUERIES: {
        revenue: query('orders', 'Orders', ['month', 'value']),
        spend: query('ads', 'Ads', ['month', 'value']),
        customers: query('customers', 'Customers', ['month', 'value']),
      },
      reader: {
        anchor: LAST_MONTH + '-31',
        store: {
          revenue: monthly(1000, noRevenueIn),
          spend: monthly(200),
          customers: monthly(10),
        },
        forecast: {
          core,
          types: new Set([type]),
          queryIds: ['revenue', 'spend', 'customers'],
          window: () => ({ to: LAST_MONTH }),
          sourceDays: () => [],
        },
        cachedReads: [],
      },
      el,
      svgEl: (tag: string, attributes: Record<string, unknown>) =>
        Object.assign(el(tag), { attributes }),
      isNum,
      fmt: number,
      fmtPct: (value: number) => `${Math.round(value * 100)}%`,
      fmtMonth: (day: string) => day.slice(5, 7),
      extras: () => ({}),
      block: () => ({ art, body: art }),
      sourceBlock: () => el('div'),
      placePop: () => {},
      niceMax: (value: number) => value,
      chartHeight: (_c: object, base: number) => base,
      plot: (host: FakeNode, c: object, draw: (host: FakeNode, c: object, width: number) => void) =>
        draw(host, c, CHART_WIDTH),
      tooltip: () => ({
        show: (_event: object, lines: string[]) => (tooltip = [...lines]),
        hide: () => {},
      }),
    })
    .render(component);
  return {
    art,
    hover(clientX: number) {
      const [target] = art.all(node => !!node.handlers.pointermove);
      target.handlers.pointermove({ clientX });
      return tooltip;
    },
  };
}

describe('forecast chart', () => {
  it('shows a past month without revenue as a Fact without a bar', () => {
    const { art, hover } = renderForecast('forecast_chart', { noRevenueIn: '2026-02' });
    const tooltips = new Map<string, string[]>();
    for (let x = 0; x <= CHART_WIDTH; x += 5) {
      const [month, ...lines] = hover(x);
      tooltips.set(month, lines);
    }
    expect(tooltips.size).toBe(12 + 19);
    expect(tooltips.get('01 2026')).toEqual(['Revenue 1000 · Fact', 'Ad spend 200 · Fact']);
    expect(tooltips.get('02 2026')).toEqual(['Revenue — · Fact', 'Ad spend 200 · Fact']);
    expect(tooltips.get('06 2026')).toContain('Ad spend 200 · Estimate');
    expect(art.all(node => node.attributes.fill === 'var(--metric)')).toHaveLength(11);
  });
});

describe('forecast cards', () => {
  const cards = (options: Parameters<typeof renderForecast>[1]) =>
    renderForecast('forecast_cards', options)
      .art.all(node => node.className === 'fstat')
      .slice(0, 4)
      .map(card => {
        const text = (className: string) =>
          card.all(node => node.className === className).map(node => node.textContent);
        return [
          ...text('fstat__name'),
          ...text('fstat__value'),
          ...text('up-good').map(change => change + ' good'),
          ...text('down-bad').map(change => change + ' bad'),
        ];
      });

  it.each([12, 6])('compares monthly averages of 19 months with %s months of data', months => {
    expect(cards({ months })).toEqual([
      ['Revenue', '19000'],
      ['Ad spend', '3800'],
      ['New customers', '190'],
      ['Blended CAC', '20'],
    ]);
    expect(cards({ months, levers: { budget: 2 } })).toEqual([
      ['Revenue', '28500', '50% good'],
      ['Ad spend', '7600', '100% bad'],
      ['New customers', '380', '100% good'],
      ['Blended CAC', '20'],
    ]);
  });
});
