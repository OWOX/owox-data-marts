import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';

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
