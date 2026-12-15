import type { DashboardConfig } from './dashboard-config';
import { dashboardForecast, type ForecastModelInput } from './dashboard-forecast';

type Forecast = NonNullable<DashboardConfig['forecast']>;
type Query = DashboardConfig['queries'][string];

const forecast = dashboardForecast(value =>
  typeof value === 'string' ? value.slice(0, 10) : null
);
const {
  addMonths,
  monthSpan,
  forecastWindow,
  horizon,
  seasonality,
  forecastModel,
  cohortMatrix,
  acquisitionValid,
  cohortCurve,
  evaluate,
  leverBase,
  leverRange,
  leverStep,
  restoreLevers,
  storedLevers,
  toModelLevers,
  forecastCsv,
} = forecast;

const flatSeason = Array<number>(12).fill(1);
const modelInput = (changes: Partial<ForecastModelInput> = {}): ForecastModelInput => ({
  budget: 1200,
  cac: 10,
  curve: age => (age === 0 ? 50 : 0),
  seasonSpend: flatSeason,
  startCal: 0,
  baseRev: null,
  margin: 0.5,
  fixed: null,
  ...changes,
});

function runModel(input: ForecastModelInput, levers: Parameters<typeof forecastModel>[1] = null) {
  const result = forecastModel(input, levers, 12);
  if ('error' in result) throw new Error(result.error);
  return result;
}

describe('forecastWindow and horizon', () => {
  it.each([
    ['the anchor month is not complete', '2026-12-08', [], '2025-12', '2026-11'],
    ['the earliest source ends mid-month', '2026-12-08', ['2026-10-30'], '2025-10', '2026-09'],
    [
      'a source ends on the last day of its month',
      '2026-12-08',
      ['2026-10-31'],
      '2025-11',
      '2026-10',
    ],
    ['the anchor ends on the last day of its month', '2026-12-31', [], '2026-01', '2026-12'],
    ['a leap-day source closes February', '2026-12-08', ['2024-02-29'], '2023-03', '2024-02'],
    ['the anchor is the earliest of all', '2026-03-10', ['2026-06-30'], '2025-03', '2026-02'],
  ])('reads 12 full months when %s', (_name, anchor, sources, from, to) => {
    const window = forecastWindow(anchor, sources);
    expect(window).toMatchObject({ from, to });
    expect(window.months).toHaveLength(12);
    expect(window.months[0]).toBe(from);
    expect(window.months.at(-1)).toBe(to);
  });

  it('covers the 12 months after the anchor month for next_12_months', () => {
    const months = horizon('2026-05-15', 'next_12_months');
    expect(months).toHaveLength(12);
    expect(months[0]).toBe('2026-06');
    expect(months.at(-1)).toBe('2027-05');
  });

  it('runs to the December of the next year for through_next_december', () => {
    const months = horizon('2026-05-15', 'through_next_december');
    expect(months).toHaveLength(19);
    expect(months[0]).toBe('2026-06');
    expect(months.at(-1)).toBe('2027-12');
    expect(horizon('2026-12-08', 'through_next_december')).toEqual(
      horizon('2026-12-08', 'next_12_months')
    );
  });
});

describe('seasonality', () => {
  const series = (end: string, months: number, value: (key: string) => number) =>
    Object.fromEntries(monthSpan(addMonths(end, 1 - months), end).map(key => [key, value(key)]));

  it('gives every calendar month the weight 1 for a flat series', () => {
    const result = seasonality(
      series('2026-12', 24, () => 100),
      '2026-12'
    );
    expect(result).toHaveLength(12);
    for (const weight of result ?? []) expect(weight).toBeCloseTo(1, 10);
  });

  it.each([23, 12, 0])('returns null for %s months of history', months => {
    expect(
      seasonality(
        series('2026-12', months, () => 100),
        '2026-12'
      )
    ).toBeNull();
  });

  it('returns null when one of the 24 months is missing', () => {
    const history = series('2026-12', 24, () => 100);
    delete history['2026-03'];
    expect(seasonality(history, '2026-12')).toBeNull();
  });

  it('lifts a doubled March above 1 and keeps the mean at 1', () => {
    const result = seasonality(
      series('2026-12', 24, key => (key.endsWith('-03') ? 200 : 100)),
      '2026-12'
    );
    expect(result).not.toBeNull();
    const weights = result as number[];
    expect(weights[2]).toBeCloseTo(24 / 13, 10);
    weights.forEach((weight, index) => {
      if (index !== 2) expect(weight).toBeCloseTo(12 / 13, 10);
    });
    expect(weights.reduce((a, weight) => a + weight, 0) / 12).toBeCloseTo(1, 10);
  });
});

describe('forecastModel', () => {
  it('spreads the budget evenly and prices each month by hand', () => {
    const { rows, totals } = runModel(modelInput());
    expect(rows).toHaveLength(12);
    for (const row of rows) {
      expect(row).toMatchObject({
        budget: 100,
        cac: 10,
        newCustomers: 10,
        newRev: 500,
        baseRev: 0,
        revenue: 500,
        grossProfit: 250,
        fixed: 0,
        operatingProfit: 150,
      });
    }
    expect(rows[11].cumCash).toBe(1800);
    expect(totals).toEqual({
      revenue: 6000,
      newCustomers: 120,
      budget: 1200,
      cac: 10,
      operatingProfit: 1800,
      peakCash: 0,
      peakIndex: null,
      contributionOnly: true,
    });
  });

  it('weights the budget by the spend seasonality of the calendar month', () => {
    const { rows } = runModel(modelInput({ seasonSpend: [3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1] }));
    expect(rows[0].budget).toBeCloseTo((1200 * 3) / 14, 10);
    expect(rows[1].budget).toBeCloseTo(1200 / 14, 10);
    expect(rows.reduce((a, row) => a + row.budget, 0)).toBeCloseTo(1200, 10);
  });

  it('starts the seasonality at the first month of the horizon', () => {
    const { rows } = runModel(
      modelInput({ seasonSpend: [3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], startCal: 11 })
    );
    expect(rows[1].budget).toBeCloseTo((1200 * 3) / 14, 10);
    expect(rows[0].budget).toBeCloseTo(1200 / 14, 10);
  });

  it('moves the cac lever in a straight line from the baseline to its target', () => {
    const { rows } = runModel(modelInput(), { cac: 20 });
    expect(rows[0].cac).toBe(10);
    expect(rows[11].cac).toBe(20);
    expect(rows[5].cac).toBeCloseTo(10 + (10 * 5) / 11, 10);
    expect(rows[11].newCustomers).toBeCloseTo(5, 10);
  });

  it('sets the horizon budget with the budget lever', () => {
    const { rows, totals } = runModel(modelInput(), { budget: 2400 });
    expect(rows[0]).toMatchObject({ budget: 200, newCustomers: 20, revenue: 1000 });
    expect(totals.budget).toBe(2400);
  });

  it('moves the margin, first month revenue and fixed costs towards their targets', () => {
    const { rows, totals } = runModel(modelInput(), {
      margin: 0.7,
      first_month_revenue: 100,
      fixed_costs: 60,
    });
    expect(rows[0]).toMatchObject({ revenue: 500, grossProfit: 250, fixed: 0 });
    expect(rows[11]).toMatchObject({ revenue: 1000, fixed: 60 });
    expect(rows[11].grossProfit).toBeCloseTo(700, 10);
    expect(rows[11].operatingProfit).toBeCloseTo(540, 10);
    expect(totals.contributionOnly).toBe(false);
  });

  it('stays contribution only while the fixed costs lever is zero or absent', () => {
    expect(runModel(modelInput(), { fixed_costs: 0 }).totals.contributionOnly).toBe(true);
    expect(runModel(modelInput(), { budget: 2000 }).totals.contributionOnly).toBe(true);
    const { rows } = runModel(modelInput(), { fixed_costs: 0 });
    expect(rows.map(row => row.fixed)).toEqual(Array<number>(12).fill(0));
  });

  it('stops being contribution only once the fixed costs lever is above zero', () => {
    const { rows, totals } = runModel(modelInput(), { fixed_costs: 12 });
    expect(totals.contributionOnly).toBe(false);
    expect(rows[11].fixed).toBe(12);
    expect(rows[0].fixed).toBe(0);
  });

  it('counts fixed costs of the baseline and reports the result as not contribution only', () => {
    const { rows, totals } = runModel(modelInput({ fixed: 30 }));
    expect(rows[0]).toMatchObject({ fixed: 30, operatingProfit: 120 });
    expect(totals).toMatchObject({ operatingProfit: 1440, contributionOnly: false });
  });

  it('adds repeat revenue of earlier months and the revenue of existing customers', () => {
    const { rows } = runModel(
      modelInput({ curve: age => (age === 0 ? 50 : 2), baseRev: Array<number>(12).fill(300) })
    );
    expect(rows[0]).toMatchObject({ newRev: 500, baseRev: 300, revenue: 800 });
    expect(rows[2].newRev).toBe(10 * 50 + 10 * 2 + 10 * 2);
    expect(rows[2].revenue).toBe(300 + 540);
  });

  it('applies the existing lever as a multiplier that ramps up to its target', () => {
    const { rows } = runModel(modelInput({ baseRev: Array<number>(12).fill(300) }), {
      existing: 2,
    });
    expect(rows[0].baseRev).toBe(300);
    expect(rows[11].baseRev).toBe(600);
  });

  it('reports the lowest cumulative cash and the month index where it happens', () => {
    const baseRev = [0, 0, 0, ...Array<number>(9).fill(300)];
    const { rows, totals } = runModel(modelInput({ curve: age => (age === 0 ? 5 : 0), baseRev }));
    expect(rows.slice(0, 3).map(row => row.operatingProfit)).toEqual([-75, -75, -75]);
    expect(rows[3].operatingProfit).toBe(75);
    expect(rows[2].cumCash).toBe(-225);
    expect(totals).toMatchObject({ peakCash: 225, peakIndex: 2 });
  });

  it.each([
    ['no cac', modelInput({ cac: null }), 'cac'],
    ['a cac of zero', modelInput({ cac: 0 }), 'cac'],
    ['no curve', modelInput({ curve: null }), 'curve'],
    ['no margin', modelInput({ margin: null }), 'margin'],
  ])('returns an error for %s', (_name, input, error) => {
    expect(forecastModel(input, null, 12)).toEqual({ error });
  });

  it('rejects a cac lever target that is not positive', () => {
    expect(forecastModel(modelInput(), { cac: 0 }, 12)).toEqual({ error: 'cac' });
  });

  it('returns no customers and a null cac when the budget is zero', () => {
    const { totals } = runModel(modelInput(), { budget: 0 });
    expect(totals).toMatchObject({ newCustomers: 0, cac: null, revenue: 0 });
  });
});

describe('cohorts', () => {
  const cohortKeys = (count: number) => monthSpan('2026-01', addMonths('2026-01', count - 1));
  const build = (count: number, perCustomer: number[], size = 10) => {
    const keys = cohortKeys(count);
    const matrix: Record<string, Record<string, number>> = {};
    const sizes: Record<string, number> = {};
    keys.forEach((key, index) => {
      sizes[key] = size;
      matrix[key] = {};
      for (let age = 0; age < count - index && age < perCustomer.length; age++)
        matrix[key][addMonths(key, age)] = size * perCustomer[age];
    });
    return { matrix, sizes, endKey: keys[count - 1] };
  };

  it('sums revenue by acquisition month and order month and skips unusable rows', () => {
    const rows = [
      { acq: '2026-01-05', ord: '2026-01-20', value: '10' },
      { acq: '2026-01-30', ord: '2026-01-31', value: 2 },
      { acq: '2026-01-05', ord: '2026-02-03', value: 5 },
      { acq: '2026-02-01', ord: '2026-02-09', value: 7 },
      { acq: null, ord: '2026-02-09', value: 100 },
      { acq: '2026-02-01', ord: null, value: 100 },
      { acq: '2026-02-01', ord: '2026-02-09', value: 'n/a' },
    ];
    expect(cohortMatrix(rows, 'acq', 'ord', 'value')).toEqual({
      '2026-01': { '2026-01': 12, '2026-02': 5 },
      '2026-02': { '2026-02': 7 },
    });
    expect(cohortMatrix([], 'acq', 'ord', 'value')).toEqual({});
  });

  it.each([
    [
      'orders on or after the acquisition month',
      { '2026-02': { '2026-02': 5, '2026-03': 1 } },
      true,
    ],
    ['an order month before its acquisition month', { '2026-02': { '2026-01': 5 } }, false],
    ['a zero before the acquisition month', { '2026-02': { '2026-01': 0 } }, true],
  ])('judges %s', (_name, matrix, valid) => {
    expect(acquisitionValid(matrix)).toBe(valid);
  });

  it('measures the age that three cohorts reach and repeats it after the last one', () => {
    const { matrix, sizes, endKey } = build(4, [100, 20, 10, 5]);
    const { curve, measured, tail, r } = cohortCurve(matrix, sizes, endKey);
    expect(measured).toBe(1);
    expect(r).toEqual([100, 20, 10, 5]);
    expect(tail).toBe(20);
    expect([0, 1, 2, 3, 9].map(age => curve(age))).toEqual([100, 20, 20, 20, 20]);
  });

  it('uses the mean of the last three measured ages as the tail, from age 1', () => {
    const { matrix, sizes, endKey } = build(7, [100, 20, 10, 6, 4, 3, 2]);
    const { curve, measured, tail } = cohortCurve(matrix, sizes, endKey);
    expect(measured).toBe(4);
    expect(tail).toBeCloseTo(20 / 3, 10);
    expect([0, 1, 2, 3, 4].map(age => curve(age))).toEqual([100, 20, 10, 6, 4]);
    expect(curve(5)).toBeCloseTo(20 / 3, 10);
    expect(curve(11)).toBeCloseTo(20 / 3, 10);
  });

  it('averages only the measured ages that exist when fewer than three are measured', () => {
    const { matrix, sizes, endKey } = build(5, [100, 20, 10, 6, 4]);
    const { curve, measured, tail } = cohortCurve(matrix, sizes, endKey);
    expect(measured).toBe(2);
    expect(tail).toBe(15);
    expect(curve(2)).toBe(10);
    expect(curve(3)).toBe(15);
  });

  it('weights cohorts by size and ignores cohorts without customers or after the end month', () => {
    const { matrix, sizes, endKey } = build(5, [100, 20, 10, 6, 4]);
    sizes['2026-06'] = 50;
    matrix['2026-06'] = { '2026-06': 99999 };
    sizes['2025-12'] = 0;
    const { curve } = cohortCurve(matrix, sizes, endKey);
    expect(curve(0)).toBe(100);
    expect(curve(1)).toBe(20);
  });

  it('cannot measure a curve when fewer than three cohorts reach their second month', () => {
    const { matrix, sizes, endKey } = build(2, [100, 20]);
    expect(cohortCurve(matrix, sizes, endKey).measured).toBeLessThan(1);
  });
});

describe('evaluate', () => {
  const suggest = { data_mart_id: 'dm', name: 'field', formula: 'a ÷ b', description: 'Why' };
  const query = (extra: Partial<Query> = {}): Query => ({
    data_mart_id: 'dm',
    input: { fields: ['x'] },
    ...extra,
  });
  const queries: DashboardConfig['queries'] = {
    rev: query(),
    spend: query(),
    nc: query(),
    win: query(),
    cohort: query({ scope: 'cohort', acquired_field: 'acq', ordered_field: 'ord' }),
  };
  const baselines: Forecast['baselines'] = {
    revenue: { op: 'series', label: 'Revenue', query: 'rev', date: 'm', value: 'v' },
    spend: { op: 'series', label: 'Ad spend', query: 'spend', date: 'm', value: 'v' },
    new_customers: { op: 'series', label: 'New customers', query: 'nc', date: 'm', value: 'v' },
    cac: {
      op: 'ratio',
      label: 'CAC',
      numerator: 'spend',
      denominator: 'new_customers',
      suggest,
    },
    aov: { op: 'field', label: 'AOV', query: 'win', value: 'aov_col' },
    customer_base: { op: 'field', label: 'Customer base', query: 'win', value: 'base_col' },
    margin: {
      op: 'input',
      label: 'Margin',
      value: 0.4,
      source: 'user answer',
      quote: 'about forty percent',
    },
  };
  const curveBaseline: Forecast['baselines'][string] = {
    op: 'cohort_curve',
    label: 'Revenue per customer',
    query: 'cohort',
    sizes: 'new_customers',
    suggest,
  };
  const year = monthSpan('2026-01', '2026-12');
  const monthly = (value: number) => ({
    rows: year.map(key => ({ m: key + '-01', v: value })),
    totals: null,
  });
  type Table = {
    rows: Record<string, unknown>[];
    totals: Record<string, unknown> | null;
    truncated?: boolean;
  };
  const tables = (): Record<string, Table> => ({
    rev: monthly(1000),
    spend: monthly(200),
    nc: monthly(10),
    win: { rows: [{ aov_col: 50, base_col: 100, margin_col: 40 }], totals: null },
  });
  const context = { anchor: '2026-12-31', sourceMaxDays: [], cohortValue: () => 'cv' };
  const definition = (override: Forecast['baselines'] = baselines): Forecast => ({
    horizon: 'next_12_months',
    baselines: override,
  });
  function run(
    override: Forecast['baselines'] = baselines,
    given: Record<
      string,
      {
        rows: Record<string, unknown>[];
        totals: Record<string, unknown> | null;
        truncated?: boolean;
      }
    > = tables()
  ) {
    const result = evaluate(definition(override), queries, given, context);
    if ('missing' in result) throw new Error('missing tables');
    return result;
  }
  const cohortRows = (perCustomer: number[]) =>
    year.flatMap((key, index) =>
      perCustomer.slice(0, 12 - index).map((value, age) => ({
        acq: key + '-01',
        ord: addMonths(key, age) + '-01',
        cv: 10 * value,
      }))
    );

  it('prices a first month from the average order value when the curve is absent', () => {
    const result = run();
    expect(result.mode).toBe('no_curve');
    expect(result.notes).toEqual([]);
    expect(result.baselines.revenue).toMatchObject({ kind: 'Fact', value: 12000 });
    expect(result.baselines.spend).toMatchObject({ kind: 'Fact', value: 2400 });
    expect(result.baselines.cac).toMatchObject({ kind: 'Assumption', value: 20 });
    expect(result.baselines.cac.inputs.map(input => input.value)).toEqual([2400, 120]);
    expect(result.baselines.aov).toMatchObject({ kind: 'Fact', value: 50 });
    expect(result.baselines.margin).toMatchObject({
      kind: 'Your input',
      value: 0.4,
      window: null,
      formula: '“about forty percent”',
    });
    expect(result.model.horizonKeys[0]).toBe('2027-01');
    expect(result.model.windowKeys).toEqual(year);
    const { b } = result.model;
    expect(b).toMatchObject({ budget: 2400, cac: 20, margin: 0.4, fixed: null, startCal: 0 });
    expect(b.curve?.(0)).toBe(50);
    expect(b.curve?.(7)).toBe(5);
    expect(b.baseRev).toEqual(Array<number>(12).fill(500));
  });

  it('feeds the model with the evaluated baselines', () => {
    const { model } = run();
    const result = forecastModel(model.b, null, model.H);
    if ('error' in result) throw new Error(result.error);
    expect(result.rows[0]).toMatchObject({
      budget: 200,
      newCustomers: 10,
      newRev: 500,
      baseRev: 500,
      revenue: 1000,
    });
    expect(result.rows[0].operatingProfit).toBeCloseTo(200, 10);
    expect(result.totals.revenue).toBeCloseTo(15300, 8);
  });

  it('reports the query tables it still needs', () => {
    expect(evaluate(definition(), queries, {}, context)).toEqual({
      missing: ['rev', 'spend', 'nc', 'win'],
    });
    const { spend: _spend, win: _window, ...partial } = tables();
    expect(evaluate(definition(), queries, partial, context)).toEqual({
      missing: ['spend', 'win'],
    });
  });

  it('also waits for the tables of the source date queries', () => {
    const withSources: Forecast = {
      ...definition(),
      source_dates: [{ query: 'src', value: 'last_day' }],
    };
    expect(evaluate(withSources, queries, tables(), context)).toEqual({ missing: ['src'] });
  });

  it('reads the revenue curve from the cohorts when the acquisition date holds', () => {
    const rows = cohortRows([100, 20, 10]);
    const result = run(
      { ...baselines, curve: curveBaseline },
      { ...tables(), cohort: { rows, totals: null }, rev: monthly(5000) }
    );
    expect(result.mode).toBe('cohort_curve');
    expect(result.notes).toEqual([]);
    expect(result.baselines.curve).toMatchObject({ kind: 'Assumption', value: 100, measured: 9 });
    const { curve, baseRev } = result.model.b;
    expect([0, 1, 2, 3, 9].map(age => curve?.(age))).toEqual([100, 20, 10, 0, 0]);
    expect(baseRev?.[0]).toBeCloseTo(300 + 44800 / 12, 8);
    expect(baseRev?.[1]).toBeCloseTo(100 + 44800 / 12, 8);
    expect(baseRev?.[2]).toBeCloseTo(44800 / 12, 8);
    expect(result.fit).toBeNull();
  });

  it('leaves out the cohorts that are older than the 36 months of the cohort query', () => {
    const months = monthSpan('2023-09', '2025-08');
    const series = (value: number) => ({
      rows: months.map(key => ({ m: key + '-01', v: value })),
      totals: null,
    });
    const rows = monthSpan('2024-01', '2025-08').flatMap(key =>
      monthSpan(key, '2026-12').map((ordered, age) => ({
        acq: key + '-01',
        ord: ordered + '-01',
        cv: age ? 100 : 500,
      }))
    );
    const result = evaluate(
      definition({ ...baselines, curve: curveBaseline }),
      queries,
      {
        ...tables(),
        rev: series(5000),
        spend: series(200),
        nc: series(10),
        cohort: { rows, totals: null },
      },
      { anchor: '2026-12-14', sourceMaxDays: ['2025-08-31'], cohortValue: () => 'cv' }
    );
    if ('missing' in result) throw new Error('missing tables');
    expect(result.mode).toBe('cohort_curve');
    const { curve } = result.model.b;
    expect([0, 1, 17, 18, 30].map(age => curve?.(age))).toEqual(
      [50, 10, 10, 10, 10].map(value => expect.closeTo(value, 8))
    );
  });

  it('falls back to the average order value when the cohort result is truncated', () => {
    const rows = cohortRows([100, 20, 10]);
    const result = run(
      { ...baselines, curve: curveBaseline },
      { ...tables(), cohort: { rows, totals: null, truncated: true } }
    );
    expect(result.mode).toBe('no_curve');
    expect(result.notes).toEqual([
      expect.stringContaining('OWOX truncated the result of the cohort query'),
    ]);
    expect(result.baselines.curve).toMatchObject({ kind: 'Assumption', value: 50 });
    expect(result.model.b.curve?.(1)).toBe(5);
  });

  it('falls back when a cohort has revenue before its acquisition month', () => {
    const rows = [{ acq: '2026-03-01', ord: '2026-02-01', cv: 100 }];
    const result = run(
      { ...baselines, curve: curveBaseline },
      { ...tables(), cohort: { rows, totals: null } }
    );
    expect(result.mode).toBe('no_curve');
    expect(result.notes).toEqual([
      expect.stringContaining('The acquisition date (acq) has orders before it'),
    ]);
  });

  it('falls back when fewer than three cohorts reach their second month', () => {
    const rows = [
      { acq: '2026-11-01', ord: '2026-11-01', cv: 100 },
      { acq: '2026-11-01', ord: '2026-12-01', cv: 20 },
      { acq: '2026-12-01', ord: '2026-12-01', cv: 100 },
    ];
    const result = run(
      { ...baselines, curve: curveBaseline },
      {
        ...tables(),
        nc: { rows: monthly(10).rows.slice(10), totals: null },
        cohort: { rows, totals: null },
      }
    );
    expect(result.mode).toBe('no_curve');
    expect(result.notes).toEqual([expect.stringContaining('Fewer than 3 cohorts reach')]);
  });

  it('reads a field from the only row of its table', () => {
    const result = run();
    expect(result.baselines.aov.value).toBe(50);
    expect(result.baselines.customer_base.value).toBe(100);
  });

  it('reads a field from the totals when its table has more than one row', () => {
    const given = tables();
    given.win = {
      rows: [
        { aov_col: 1, base_col: 2 },
        { aov_col: 3, base_col: 4 },
      ],
      totals: { aov_col: 50, base_col: 100 },
    };
    const result = run(baselines, given);
    expect(result.baselines.aov).toMatchObject({ kind: 'Fact', value: 50 });
    expect(result.baselines.customer_base.value).toBe(100);
  });

  it('leaves a field empty when its table has more than one row and no totals', () => {
    const given = tables();
    given.win = {
      rows: [
        { aov_col: 1, base_col: 2 },
        { aov_col: 3, base_col: 4 },
      ],
      totals: null,
    };
    const result = run(baselines, given);
    expect(result.baselines.aov.value).toBeNull();
    expect(result.baselines.customer_base.value).toBeNull();
    expect(result.notes).toEqual(
      expect.arrayContaining([expect.stringContaining('No average order value baseline')])
    );
    expect(result.model.b.curve).toBeNull();
  });

  it('falls back to the average order value when the cohort table is empty', () => {
    const result = run(
      { ...baselines, curve: curveBaseline },
      { ...tables(), cohort: { rows: [], totals: null } }
    );
    expect(result.mode).toBe('no_curve');
    expect(result.notes).toEqual([
      expect.stringContaining('The cohort query returned no revenue for the months'),
    ]);
    expect(result.baselines.curve).toMatchObject({ kind: 'Assumption', value: 50 });
  });

  it('falls back when the cohort table has no cohort that the new-customers series counts', () => {
    const rows = [{ acq: '2020-01-01', ord: '2020-01-01', cv: 100 }];
    const result = run(
      { ...baselines, curve: curveBaseline },
      { ...tables(), cohort: { rows, totals: null } }
    );
    expect(result.mode).toBe('no_curve');
    expect(result.notes).toEqual([
      expect.stringContaining('The cohort query returned no revenue for the months'),
    ]);
    expect(result.baselines.curve).toMatchObject({ kind: 'Assumption', value: 50 });
  });

  it('reads a Fact margin above 1 as a percent', () => {
    const result = run({
      ...baselines,
      margin: { op: 'field', label: 'Margin', query: 'win', value: 'margin_col' },
    });
    expect(result.baselines.margin.kind).toBe('Fact');
    expect(result.baselines.margin.value).toBeCloseTo(0.4, 10);
    expect(result.baselines.margin.formula).toContain('(a percent, read as a fraction)');
    expect(result.model.b.margin).toBeCloseTo(0.4, 10);
  });

  it('reads a margin input above 1 as a percent in the baselines and in the model', () => {
    const result = run({
      ...baselines,
      margin: { op: 'input', label: 'Margin', value: 40, source: 'user answer', quote: '40%' },
    });
    expect(result.baselines.margin).toMatchObject({ kind: 'Your input', value: 0.4 });
    expect(result.baselines.margin.formula).toBe('“40%” (a percent, read as a fraction)');
    expect(result.model.b.margin).toBe(0.4);
  });

  it('keeps a Fact margin of at most 1 as a fraction', () => {
    const given = tables();
    given.win = { rows: [{ aov_col: 50, base_col: 100, margin_col: 0.35 }], totals: null };
    const result = run(
      { ...baselines, margin: { op: 'field', label: 'Margin', query: 'win', value: 'margin_col' } },
      given
    );
    expect(result.baselines.margin.value).toBe(0.35);
    expect(result.baselines.margin.formula).not.toContain('percent');
  });

  it('explains a ratio whose denominator is zero and leaves the cac empty', () => {
    const result = run(baselines, { ...tables(), nc: monthly(0) });
    expect(result.baselines.cac.value).toBeNull();
    expect(result.notes).toEqual([
      expect.stringContaining('Without a CAC the page cannot forecast new customers.'),
    ]);
    expect(forecastModel(result.model.b, null, 12)).toEqual({ error: 'cac' });
  });

  it('averages the revenue of existing customers over the months that have data', () => {
    const rows = year.slice(6).map(key => ({ m: key + '-01', v: 2000 }));
    const result = run(baselines, { ...tables(), rev: { rows, totals: null } });
    expect(result.notes).toEqual([expect.stringContaining('Only 6 months of data')]);
    expect(result.baselines.revenue.value).toBe(12000);
    expect(result.model.b.budget).toBe(2400);
    expect(result.model.b.baseRev).toEqual(Array<number>(12).fill(1000));
    expect(result.model.b.curve?.(1)).toBe(10);
  });
});

describe('lever ranges', () => {
  const b = modelInput({ curve: age => (age === 0 ? 50 : 3), baseRev: [100, 200] });

  it.each([
    ['cac', 10, [5, 20]],
    ['budget', 1200, [600, 2400]],
    ['margin', 0.4, [0, 1]],
    ['margin', null, [0, 1]],
    ['fixed_costs', 40, [0, 80]],
    ['fixed_costs', 0, [0, 75]],
    ['cac', 0, null],
    ['cac', null, null],
  ] as const)('ranges %s at %s as %j', (key, base, range) => {
    expect(leverRange(key, base, b)).toEqual(range);
  });

  it.each([
    [[5, 20], 10],
    [[0, 1], 0.4237],
    [[0, 80], 40],
    [[0, 1], 0],
  ] as const)('puts the baseline on a step of the %j range at %s', (range, base) => {
    const step = leverStep([...range], base);
    const steps = (base - range[0]) / step;
    expect(Math.abs(steps - Math.round(steps))).toBeLessThan(1e-9);
    expect((range[1] - range[0]) / step).toBeCloseTo(200, -1);
  });

  it('has no fixed costs range when they are left out and existing customers bring no revenue', () => {
    expect(leverRange('fixed_costs', 0, modelInput({ baseRev: null }))).toBeNull();
  });

  it('reads the base of each lever from the model input', () => {
    expect(leverBase('repeat', b)).toBe(33);
    expect(leverBase('existing', b)).toBe(150);
    expect(leverBase('fixed_costs', b)).toBe(0);
    expect(leverBase('fixed_costs', modelInput({ fixed: 25 }))).toBe(25);
    expect(leverBase('first_month_revenue', b)).toBe(50);
    expect(leverBase('budget', b)).toBe(1200);
    expect(leverBase('cac', b)).toBe(10);
    expect(leverBase('margin', b)).toBe(0.5);
    expect(leverBase('repeat', modelInput({ curve: null }))).toBeNull();
  });

  it('stores each lever as a share of its baseline and leaves out what has no scale', () => {
    expect(
      storedLevers({ cac: 15, margin: 0.25, budget: 2400, repeat: 66, existing: 75 }, b)
    ).toEqual({ cac: 1.5, margin: 0.5, budget: 2, repeat: 2, existing: 0.5 });
    expect(storedLevers({ budget: 5 }, modelInput({ budget: 0 }))).toEqual({});
    expect(storedLevers({ fixed_costs: Number.NaN }, b)).toEqual({});
  });

  it('stores fixed costs that the user left out as a share of the top of their range', () => {
    expect(storedLevers({ fixed_costs: 30 }, b)).toEqual({ fixed_costs: 0.4 });
    expect(storedLevers({ fixed_costs: 30 }, modelInput({ fixed: 60 }))).toEqual({
      fixed_costs: 0.5,
    });
  });

  it('restores what it stored', () => {
    const levers = {
      cac: 15,
      margin: 0.25,
      budget: 2400,
      repeat: 66,
      existing: 200,
      fixed_costs: 30,
      first_month_revenue: 80,
    };
    const restored = restoreLevers(
      storedLevers(levers, b),
      b,
      Object.keys(levers) as (keyof typeof levers)[]
    );
    for (const [key, value] of Object.entries(levers))
      expect(restored[key as keyof typeof levers]).toBeCloseTo(value, 10);
  });

  it('keeps a stored share inside the range and falls back to the base for anything else', () => {
    const keys = ['cac', 'margin', 'budget', 'existing', 'fixed_costs', 'repeat'] as const;
    expect(
      restoreLevers({ cac: 100, margin: 5, budget: 'many', existing: 0.1, fixed_costs: 10 }, b, [
        ...keys,
      ])
    ).toEqual({ cac: 20, margin: 1, budget: 1200, existing: 75, fixed_costs: 75, repeat: 33 });
    expect(
      restoreLevers({ cac: 0.1, margin: -1, fixed_costs: -3 }, b, ['cac', 'margin', 'fixed_costs'])
    ).toEqual({
      cac: 5,
      margin: 0,
      fixed_costs: 0,
    });
  });

  it('restores a share of 1 as the baseline and a share of the range top for fixed costs left out', () => {
    expect(restoreLevers({ cac: 1, margin: 1 }, b, ['cac', 'margin'])).toEqual({
      cac: 10,
      margin: 0.5,
    });
    expect(restoreLevers({ fixed_costs: 0.4 }, b, ['fixed_costs'])).toEqual({ fixed_costs: 30 });
    expect(restoreLevers({ fixed_costs: 1 }, modelInput({ fixed: 40 }), ['fixed_costs'])).toEqual({
      fixed_costs: 40,
    });
  });

  it('restores nothing from a missing or malformed save', () => {
    expect(restoreLevers(null, b, ['cac'])).toEqual({ cac: 10 });
    expect(restoreLevers('text', b, ['cac'])).toEqual({ cac: 10 });
  });

  it('skips a lever without a base and keeps a zero base without a range', () => {
    expect(restoreLevers({ cac: 8 }, modelInput({ cac: null }), ['cac'])).toEqual({});
    expect(restoreLevers({ budget: 5 }, modelInput({ budget: 0 }), ['budget'])).toEqual({
      budget: 0,
    });
  });

  it('converts the money levers repeat and existing to multipliers', () => {
    expect(toModelLevers({ repeat: 66, existing: 300, cac: 15, budget: 2000 }, b)).toEqual({
      repeat: 2,
      existing: 2,
      cac: 15,
      budget: 2000,
    });
  });

  it('uses the multiplier 1 when the base of a money lever is unknown', () => {
    expect(
      toModelLevers({ repeat: 5, existing: 5 }, modelInput({ curve: null, baseRev: null }))
    ).toEqual({
      repeat: 1,
      existing: 1,
    });
  });

  it('leaves a lever that is not set out of the result', () => {
    expect(toModelLevers({ cac: 12 }, b)).toEqual({ cac: 12 });
  });
});

describe('forecastCsv', () => {
  const month = {
    budget: 100,
    cac: 10,
    newCustomers: 10,
    newRev: 500.456,
    baseRev: 300,
    revenue: 800.456,
    grossProfit: 400.228,
    fixed: 0,
    operatingProfit: 300.228,
    cumCash: -50.006,
  };
  const csv = (changes: Partial<Parameters<typeof forecastCsv>[0]> = {}) =>
    forecastCsv({
      title: 'Forecast',
      project: 'Shop',
      generatedAt: '2026-12-11',
      levers: [{ label: 'CAC', now: 10, target: 12.3456, kind: 'Your input' }],
      months: ['2027-01'],
      rows: [month],
      baselines: [],
      ...changes,
    });

  it.each(['=SUM(A1)', '+1', '-1', '@user'])(
    'prefixes the text cell %s with an apostrophe',
    text => {
      const [title, project] = csv({ title: text, project: text }).split('\n');
      expect(title).toBe("'" + text);
      expect(project).toBe("Project,'" + text);
    }
  );

  it('does not change a number that is negative', () => {
    const lines = csv({ levers: [{ label: 'Delta', now: -5, target: -0.5, kind: 'Fact' }] }).split(
      '\n'
    );
    expect(lines).toContain('Delta,-5,-0.5,Fact');
  });

  it('quotes cells with commas, quotes and line breaks and doubles inner quotes', () => {
    const lines = csv({
      title: 'Say "hi", ok',
      project: '=a,b',
      scenario: 'one\ntwo',
    }).split('\n');
    expect(lines[0]).toBe('"Say ""hi"", ok"');
    expect(lines[1]).toBe('Project,"\'=a,b"');
    expect(csv({ scenario: 'one\ntwo' })).toContain('Scenario,"one\ntwo"\n');
  });

  it('rounds numbers to 2 decimals and leaves empty cells for null and undefined', () => {
    const lines = csv({
      levers: [{ label: 'Margin', now: null, target: undefined, kind: 'Assumption' }],
    }).split('\n');
    expect(lines).toContain('Margin,,,Assumption');
    expect(csv()).toContain('CAC,10,12.35,Your input\n');
    expect(csv()).toContain('2027-01,300,500.46,800.46,100,10,10,400.23,0,300.23,-50.01\n');
  });

  it('writes the header blocks in order and ends with a new line', () => {
    const lines = csv({ scenario: 'Base' }).split('\n');
    expect(lines.slice(0, 5)).toEqual([
      'Forecast',
      'Project,Shop',
      'Generated,2026-12-11',
      'Scenario,Base',
      '',
    ]);
    expect(lines[5]).toBe('Lever,Now,Target,Kind');
    expect(lines).toContain(
      'Month,Existing customers revenue,New customers revenue,Revenue,Ad spend,New customers,CAC,Gross profit,Fixed costs,Operating profit,Cumulative cash'
    );
    expect(csv()).not.toContain('Scenario');
    expect(csv().endsWith('\n')).toBe(true);
  });

  it('lists each baseline with its rounded series and its window', () => {
    const lines = csv({
      baselines: [
        {
          key: 'season',
          label: 'Spend seasonality',
          kind: 'Assumption',
          value: [1, 0.5, 1.256],
          formula: 'each calendar month',
          window: ['2025-01', '2026-12'],
          suggest: null,
          inputs: [],
        },
        {
          key: 'fixed',
          label: 'Fixed costs',
          kind: 'Your input',
          value: null,
          formula: 'left out',
          window: null,
          suggest: null,
          inputs: [],
        },
      ],
    }).split('\n');
    expect(lines).toContain('Baseline,Value,Kind,How it is read,Window');
    expect(lines).toContain(
      'Spend seasonality,1 0.5 1.26,Assumption,each calendar month,2025-01 – 2026-12'
    );
    expect(lines).toContain('Fixed costs,,Your input,left out,');
  });
});
