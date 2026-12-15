/* istanbul ignore file -- The viewer runs these functions without Jest's coverage counters. */
/*! Adapted from the OWOX forecast renderer. MIT License. Copyright (c) 2026 OWOX. */
import type { DashboardConfig } from './dashboard-config.schema';

type Forecast = NonNullable<DashboardConfig['forecast']>;
type Queries = DashboardConfig['queries'];
type Row = Record<string, unknown>;
type ByMonth = Record<string, number>;
type Matrix = Record<string, ByMonth>;
type Curve = (age: number) => number;

export interface ForecastTable {
  rows: Row[];
  totals: Record<string, unknown> | null;
  truncated?: boolean;
}

export interface ForecastBaseline {
  key: string;
  label: string;
  kind: 'Fact' | 'Assumption' | 'Your input';
  value: number | number[] | null;
  formula: string;
  rule?: string;
  window: [string, string] | null;
  suggest: { data_mart_id: string; name: string; formula: string; description: string } | null;
  inputs: { key?: string; label: string; value: number | null | undefined }[];
  flat?: boolean;
  measured?: number;
}

export interface ForecastModelInput {
  budget: number;
  cac: number | null;
  curve: Curve | null;
  seasonSpend: number[];
  startCal: number;
  baseRev: number[] | null;
  margin: number | null;
  fixed: number | null;
}

export type ForecastLever =
  | 'budget'
  | 'cac'
  | 'first_month_revenue'
  | 'repeat'
  | 'existing'
  | 'margin'
  | 'fixed_costs';
export type ForecastMonth = Record<
  | 'budget'
  | 'cac'
  | 'newCustomers'
  | 'newRev'
  | 'baseRev'
  | 'revenue'
  | 'grossProfit'
  | 'fixed'
  | 'operatingProfit'
  | 'cumCash',
  number
>;
type Lever = ForecastLever;
type Levers = Partial<Record<Lever, number>>;

// The server embeds this self-contained function in the browser template.
export function dashboardForecast(toDay: (value: unknown) => string | null) {
  const isNum = (v: unknown): v is number => typeof v === 'number' && isFinite(v);
  const ym = (k: string) => [+k.slice(0, 4), +k.slice(5, 7)];
  const monthKey = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`;
  function addMonths(k: string, n: number) {
    const [y, m] = ym(k);
    const t = y * 12 + (m - 1) + n;
    return monthKey(Math.floor(t / 12), (((t % 12) + 12) % 12) + 1);
  }
  function monthSpan(a: string, b: string) {
    const out: string[] = [];
    for (let k = a; k <= b; k = addMonths(k, 1)) out.push(k);
    return out;
  }
  function daysInMonth(k: string) {
    const [y, m] = ym(k);
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
  }
  function lastFullMonth(day: string) {
    const k = day.slice(0, 7);
    return +day.slice(8, 10) === daysInMonth(k) ? k : addMonths(k, -1);
  }
  const monthsBetween = (a: string, b: string) => {
    const [y1, m1] = ym(a);
    const [y2, m2] = ym(b);
    return (y2 - y1) * 12 + (m2 - m1);
  };

  // Every baseline reads the same window: 12 full months to the last full month of the earliest source.
  function forecastWindow(anchor: string, sourceDays: string[] = []) {
    const to = [anchor, ...sourceDays].filter(Boolean).map(lastFullMonth).sort()[0];
    const from = addMonths(to, -11);
    return { from, to, months: monthSpan(from, to) };
  }
  // The cohort query reads 36 months. With 48 months, its rows could pass the limit of 1,000.
  const cohortStart = (anchor: string) => addMonths(anchor.slice(0, 7), -35);
  function horizon(anchor: string, kind: Forecast['horizon']) {
    const start = addMonths(anchor.slice(0, 7), 1);
    const end =
      kind === 'through_next_december' ? `${+anchor.slice(0, 4) + 1}-12` : addMonths(start, 11);
    return monthSpan(start, end);
  }
  const lerp = (base: number, target: number, t: number, H: number) =>
    H <= 1 ? target : base + ((target - base) * (t - 1)) / (H - 1);

  // Each calendar month's value over the 24 months to endKey, divided by its centred 2×12 moving
  // average and normalised to mean 1. Index 0 is January. Null without 24 full months.
  function seasonality(byMonth: ByMonth, endKey: string) {
    const keys = monthSpan(addMonths(endKey, -23), endKey);
    const x = keys.map(k => byMonth[k]);
    if (x.some(v => !isNum(v))) return null;
    const out: number[] = Array(12).fill(0);
    for (let i = 6; i <= 17; i++) {
      let average = 0.5 * x[i - 6] + 0.5 * x[i + 6];
      for (let j = i - 5; j <= i + 5; j++) average += x[j];
      average /= 12;
      if (!(average > 0)) return null;
      out[ym(keys[i])[1] - 1] = x[i] / average;
    }
    const mean = out.reduce((a, v) => a + v, 0) / 12;
    return mean > 0 ? out.map(v => v / mean) : null;
  }

  // The forecast for months 1…H. The budget lever is the total of the horizon, spread by spend
  // seasonality. Each other lever moves in a straight line from its baseline in month 1 to its
  // target in month H. The repeat and existing levers are multipliers that start from 1.
  function forecastModel(b: ForecastModelInput, levers: Levers | null | undefined, H: number) {
    const lv: Levers = levers || {};
    const val = (k: keyof Levers, base: number) => lv[k] ?? base;
    const baseCac = b.cac as number;
    const cacAt = (t: number) => lerp(baseCac, val('cac', baseCac), t, H);
    for (let t = 1; t <= H; t++) {
      const cac = cacAt(t);
      if (!(cac > 0) || !isFinite(cac)) return { error: 'cac' as const };
    }
    const curve = b.curve;
    if (!curve) return { error: 'curve' as const };
    if (b.margin == null || !isFinite(b.margin)) return { error: 'margin' as const };
    const baseMargin = b.margin;
    const cal = (t: number) => (b.startCal + t - 1) % 12;
    const season = b.seasonSpend || Array(12).fill(1);
    let seasonTotal = 0;
    for (let t = 1; t <= H; t++) seasonTotal += season[cal(t)];
    const totalBudget = val('budget', b.budget);
    const contributionOnly = b.fixed == null && !((lv.fixed_costs ?? 0) > 0);
    const fixedBase = b.fixed == null ? 0 : b.fixed;
    const acquired: number[] = [];
    const rows: ForecastMonth[] = [];
    let cumCash = 0;
    let lowest = 0;
    let lowestAt: number | null = null;
    for (let t = 1; t <= H; t++) {
      const budget = seasonTotal > 0 ? (totalBudget * season[cal(t)]) / seasonTotal : 0;
      const cac = cacAt(t);
      acquired.push(budget / cac);
      const firstMonth = lerp(curve(0), val('first_month_revenue', curve(0)), t, H);
      const repeat = lerp(1, val('repeat', 1), t, H);
      let newRev = 0;
      for (let j = 1; j <= t; j++) {
        const age = t - j;
        newRev += acquired[j - 1] * (age === 0 ? firstMonth : curve(age) * repeat);
      }
      const baseRev = ((b.baseRev || [])[t - 1] || 0) * lerp(1, val('existing', 1), t, H);
      const revenue = baseRev + newRev;
      const grossProfit = revenue * lerp(baseMargin, val('margin', baseMargin), t, H);
      const fixed = contributionOnly ? 0 : lerp(fixedBase, val('fixed_costs', fixedBase), t, H);
      const operatingProfit = grossProfit - budget - fixed;
      cumCash += operatingProfit;
      if (cumCash < lowest) {
        lowest = cumCash;
        lowestAt = t - 1;
      }
      rows.push({
        budget,
        cac,
        newCustomers: acquired[t - 1],
        newRev,
        baseRev,
        revenue,
        grossProfit,
        fixed,
        operatingProfit,
        cumCash,
      });
    }
    const sum = (field: keyof ForecastMonth) => rows.reduce((a, r) => a + r[field], 0);
    const newCustomers = sum('newCustomers');
    return {
      rows,
      totals: {
        revenue: sum('revenue'),
        newCustomers,
        budget: sum('budget'),
        cac: newCustomers > 0 ? sum('budget') / newCustomers : null,
        operatingProfit: sum('operatingProfit'),
        peakCash: Math.max(0, -lowest),
        peakIndex: lowestAt,
        contributionOnly,
      },
    };
  }

  // ---- cohorts ----
  function cohortMatrix(rows: Row[], acquiredColumn: string, orderedColumn: string, value: string) {
    const out: Matrix = {};
    for (const r of rows || []) {
      const acquired = toDay(r[acquiredColumn]);
      const ordered = toDay(r[orderedColumn]);
      const v = Number(r[value]);
      if (!acquired || !ordered || !isFinite(v)) continue;
      const row = (out[acquired.slice(0, 7)] ??= {});
      row[ordered.slice(0, 7)] = (row[ordered.slice(0, 7)] || 0) + v;
    }
    return out;
  }
  // A date is an acquisition date only if no customer bought before it.
  function acquisitionValid(matrix: Matrix) {
    return Object.entries(matrix).every(([acquired, row]) =>
      Object.entries(row).every(([ordered, v]) => ordered >= acquired || !v)
    );
  }
  // Revenue per new customer by months since acquisition. Development factors use the cohorts seen
  // at both ages, weighted by cohort size, so ages that only old cohorts reach do not skew the curve.
  // Ages after the last one that 3 or more cohorts reach use the mean of the last three measured ages.
  function cohortCurve(matrix: Matrix, sizes: ByMonth, endKey: string) {
    const cohorts = Object.keys(sizes)
      .filter(c => sizes[c] > 0 && c <= endKey)
      .sort();
    const cum: Record<string, number[]> = {};
    for (const c of cohorts) {
      let total = 0;
      cum[c] = [];
      for (let k = 0; k <= monthsBetween(c, endKey); k++) {
        total += ((matrix[c] || {})[addMonths(c, k)] || 0) / sizes[c];
        cum[c].push(total);
      }
    }
    const seen = (k: number) => cohorts.filter(c => cum[c].length > k);
    const first = seen(0);
    const firstWeight = first.reduce((a, c) => a + sizes[c], 0);
    const C = [firstWeight ? first.reduce((a, c) => a + sizes[c] * cum[c][0], 0) / firstWeight : 0];
    let measured = first.length >= 3 ? 0 : -1;
    for (let k = 0; seen(k + 1).length; k++) {
      const both = seen(k + 1);
      const denominator = both.reduce((a, c) => a + sizes[c] * cum[c][k], 0);
      C.push(
        denominator > 0
          ? (C[k] * both.reduce((a, c) => a + sizes[c] * cum[c][k + 1], 0)) / denominator
          : C[k]
      );
      if (both.length >= 3) measured = k + 1;
    }
    const r = C.map((v, k) => (k ? v - C[k - 1] : v));
    const ages: number[] = [];
    for (let k = Math.max(1, measured - 2); k <= measured; k++) ages.push(r[k]);
    const tail = ages.length ? ages.reduce((a, v) => a + v, 0) / ages.length : 0;
    const curve: Curve = k => (k <= measured ? r[k] : tail);
    return { curve, measured, tail, r };
  }
  function noCurve(o: {
    windowRevenue: number;
    windowNew: number;
    aov: number;
    customerBase: number;
    months: number;
  }) {
    if (!(o.customerBase > 0)) return null;
    return (o.windowRevenue - o.windowNew * o.aov) / (o.months || 12) / o.customerBase;
  }
  // Revenue from customers acquired before the horizon, per horizon month.
  function existingRevenue(o: {
    mode: 'cohort_curve' | 'no_curve';
    months: number;
    horizonKeys: string[];
    seasonRevenue: number[];
    repeatTotal?: number;
    matrix?: Matrix;
    sizes?: ByMonth;
    curve?: Curve;
    windowMonths?: string[];
    prevMonths?: string[];
    totalByMonth?: ByMonth;
    anchor?: string;
  }) {
    const cal = (k: string) => ym(k)[1] - 1;
    const season = o.seasonRevenue || Array(12).fill(1);
    const perMonth = o.months || 12;
    if (o.mode === 'no_curve')
      return o.horizonKeys.map(k => ((o.repeatTotal || 0) / perMonth) * season[cal(k)]);
    const matrix = o.matrix || {};
    const sizes = o.sizes || {};
    const curve = o.curve as Curve;
    const cohorts = Object.keys(sizes);
    const anchorMonth = o.anchor && o.anchor.slice(0, 7);
    // The cohort of the partial anchor month is scaled to a full month.
    const scale = (c: string) => {
      if (c !== anchorMonth || !o.anchor) return 1;
      const day = +o.anchor.slice(8, 10);
      return day > 0 ? daysInMonth(c) / day : 1;
    };
    const inRange = (k: string) => cohorts.reduce((a, c) => a + ((matrix[c] || {})[k] || 0), 0);
    const before = (keys: string[]) =>
      keys.reduce((a, k) => a + Math.max(0, ((o.totalByMonth || {})[k] || 0) - inRange(k)), 0);
    const olderWindow = before(o.windowMonths || []);
    const olderPrevious = before(o.prevMonths || []);
    const trend = olderPrevious > 0 ? olderWindow / olderPrevious : 1;
    return o.horizonKeys.map(
      k =>
        cohorts.reduce((a, c) => a + sizes[c] * scale(c) * curve(monthsBetween(c, k)), 0) +
        (olderWindow / perMonth) * trend * season[cal(k)]
    );
  }
  // Out of sample: rebuild the curve from data up to 12 months before endKey, predict the last
  // 12 months' revenue of the counted cohorts, and compare with the recorded revenue.
  function modelFit(matrix: Matrix, sizes: ByMonth, endKey: string) {
    const cohorts = Object.keys(sizes).filter(c => c <= endKey);
    if (cohorts.filter(c => c > addMonths(endKey, -24)).length < 24) return null;
    const cut = addMonths(endKey, -12);
    const trainMatrix: Matrix = {};
    const trainSizes: ByMonth = {};
    for (const c of cohorts.filter(c => c <= cut)) {
      trainSizes[c] = sizes[c];
      trainMatrix[c] = {};
      for (const [ordered, v] of Object.entries(matrix[c] || {}))
        if (ordered <= cut) trainMatrix[c][ordered] = v;
    }
    const { curve } = cohortCurve(trainMatrix, trainSizes, cut);
    const last = monthSpan(addMonths(cut, 1), endKey);
    let predicted = 0;
    let actual = 0;
    for (const c of cohorts)
      for (const k of last) {
        if (k < c) continue;
        predicted += sizes[c] * curve(monthsBetween(c, k));
        actual += (matrix[c] || {})[k] || 0;
      }
    return actual > 0
      ? { predicted, actual, gapPct: (predicted - actual) / actual, from: last[0], to: endKey }
      : null;
  }

  // ---- baselines from OWOX rows ----
  const fmtKey = (k: string) =>
    new Date(Date.UTC(+k.slice(0, 4), +k.slice(5, 7) - 1, 1)).toLocaleDateString('en-US', {
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
  function monthlyOf(rows: Row[], date: string, value: string) {
    const by: ByMonth = {};
    for (const r of rows || []) {
      const day = toDay(r[date]);
      const v = Number(r[value]);
      if (day && isFinite(v)) by[day.slice(0, 7)] = (by[day.slice(0, 7)] || 0) + v;
    }
    return by;
  }
  function fieldValue(t: ForecastTable | undefined, column: string) {
    if (!t) return null;
    const row = t.rows?.length === 1 ? t.rows[0] : undefined;
    if (row && row[column] != null && isFinite(Number(row[column]))) return Number(row[column]);
    const total = (t.totals || {})[column];
    return total != null && isFinite(Number(total)) ? Number(total) : null;
  }

  function evaluate(
    fc: Forecast,
    queries: Queries,
    tables: Record<string, ForecastTable | undefined>,
    ctx: { anchor: string; sourceMaxDays: string[]; cohortValue: (queryId: string) => string }
  ) {
    const bl = fc.baselines;
    const need = new Set<string>();
    for (const b of Object.values(bl)) if ('query' in b) need.add(b.query);
    for (const s of fc.source_dates || []) need.add(s.query);
    const missing = [...need].filter(q => !tables[q]);
    if (missing.length) return { missing };
    const table = (id: string) => tables[id] as ForecastTable;
    const notes: string[] = [];
    const win = forecastWindow(ctx.anchor, ctx.sourceMaxDays);
    const H = horizon(ctx.anchor, fc.horizon);
    const span = `${fmtKey(win.from)} – ${fmtKey(win.to)}`;
    const sumWindow = (by: ByMonth) => win.months.reduce((a, k) => a + (by[k] || 0), 0);
    const out: Record<string, ForecastBaseline> = {};
    const series: Record<string, ByMonth> = {};
    const put = (
      key: string,
      o: Pick<ForecastBaseline, 'kind' | 'value' | 'formula'> & Partial<ForecastBaseline>
    ) => {
      const b = bl[key];
      out[key] = {
        key,
        label: b.label,
        window: [win.from, win.to],
        suggest: 'suggest' in b ? b.suggest : null,
        inputs: [],
        ...o,
      };
    };
    const scalar = (key: string | undefined) => {
      const value = key === undefined ? null : out[key]?.value;
      return isNum(value) ? value : null;
    };
    for (const [key, b] of Object.entries(bl)) {
      if (b.op === 'series') {
        series[key] = monthlyOf(table(b.query).rows, b.date, b.value);
        put(key, {
          kind: 'Fact',
          value: sumWindow(series[key]),
          formula: `Σ ${b.value} by ${b.date}, ${span}`,
        });
      } else if (b.op === 'field') {
        put(key, {
          kind: 'Fact',
          value: fieldValue(table(b.query), b.value),
          formula: `${b.value}, ${span}`,
        });
      } else if (b.op === 'input') {
        put(key, {
          kind: 'Your input',
          value: isNum(b.value) ? b.value : null,
          formula: b.quote ? `“${b.quote}”` : 'left out',
          window: null,
        });
      }
    }
    for (const [key, b] of Object.entries(bl)) {
      if (b.op === 'ratio') {
        const n = out[b.numerator];
        const d = out[b.denominator];
        const top = scalar(b.numerator);
        const bottom = scalar(b.denominator);
        const value = top !== null && bottom !== null && bottom > 0 ? top / bottom : null;
        const column = (name: string) => {
          const source = bl[name];
          return source && 'value' in source && typeof source.value === 'string'
            ? source.value
            : name;
        };
        put(key, {
          kind: 'Assumption',
          value,
          rule: `${n ? n.label : b.numerator} ÷ ${d ? d.label : b.denominator}`,
          formula: `${column(b.numerator)} ÷ ${column(b.denominator)}, ${span}`,
          inputs: [
            { key: b.numerator, label: n ? n.label : b.numerator, value: top },
            { key: b.denominator, label: d ? d.label : b.denominator, value: bottom },
          ],
        });
        if (value == null)
          notes.push(
            `${b.label} could not be computed: ${d ? d.label : b.denominator} is zero or missing over ${span}.${key === 'cac' ? ' Without a CAC the page cannot forecast new customers.' : ''}`
          );
      } else if (b.op === 'seasonality') {
        const s = seasonality(series[b.of] || {}, win.to);
        if (!s)
          notes.push(
            `${b.label}: fewer than 24 months of ${bl[b.of] ? bl[b.of].label : b.of} up to ${fmtKey(win.to)}, so every month is weighted the same.`
          );
        put(key, {
          kind: 'Assumption',
          value: s,
          flat: !s,
          rule: s
            ? 'Each calendar month ÷ its 12-month moving average, normalised to 1'
            : 'Not enough history: every month weighs the same',
          window: [addMonths(win.to, -23), win.to],
          formula: `each calendar month ÷ its centred 12-month moving average, 24 months to ${fmtKey(win.to)}`,
        });
      }
    }
    // Months of the window that have data: a young project averages over those, not over 12.
    const monthsWith = (by: ByMonth) => win.months.filter(k => isNum(by[k])).length;
    const revenueMonths = series.revenue ? monthsWith(series.revenue) : 12;
    const spendMonths = series.spend ? monthsWith(series.spend) : 12;
    const fewest = Math.min(revenueMonths, spendMonths);
    if (fewest > 0 && fewest < 12)
      notes.push(
        `Only ${fewest} months of data in ${span}: monthly baselines are averaged over those months, not 12.`
      );
    if (isNum(out.margin?.value) && out.margin.value > 1) {
      out.margin.value /= 100;
      out.margin.formula += ' (a percent, read as a fraction)';
    }
    // The revenue curve: cohorts when the acquisition date holds, else first order value plus repeat revenue.
    const anchorMonth = ctx.anchor.slice(0, 7);
    const seasonOf = (of: string) => {
      const k = Object.keys(bl).find(x => {
        const b = bl[x];
        return b.op === 'seasonality' && b.of === of;
      });
      const value = k ? out[k].value : null;
      return Array.isArray(value) ? value : Array(12).fill(1);
    };
    const seasonRevenue = seasonOf('revenue');
    const seasonSpend = seasonOf('spend');
    const revenueBy = series.revenue || {};
    const curveKey = Object.keys(bl).find(x => bl[x].op === 'cohort_curve');
    const curveBaseline = curveKey ? bl[curveKey] : undefined;
    let mode: 'cohort_curve' | 'no_curve' = 'no_curve';
    let curve: Curve | null = null;
    let baseRev: number[] | null = null;
    let fit: ReturnType<typeof modelFit> = null;
    if (curveKey && curveBaseline?.op === 'cohort_curve') {
      const q = queries[curveBaseline.query];
      const t = table(curveBaseline.query);
      const acquiredField = q.acquired_field as string;
      const orderedField = q.ordered_field as string;
      const valueColumn = ctx.cohortValue(curveBaseline.query);
      const matrix = cohortMatrix(t.rows, acquiredField, orderedField, valueColumn);
      const sizes: ByMonth = {};
      const counted = series[curveBaseline.sizes] || {};
      // When a source ends early, the series starts before the cohort query. Without this limit,
      // its oldest cohorts would count as customers without revenue.
      const oldest = cohortStart(ctx.anchor);
      for (const k of Object.keys(counted))
        if (counted[k] > 0 && k >= oldest && k <= anchorMonth) sizes[k] = counted[k];
      const valid = acquisitionValid(matrix);
      if (t.truncated)
        notes.push(
          'OWOX truncated the result of the cohort query, so the revenue curve would be incomplete: the page uses first order value and repeat revenue instead.'
        );
      else if (!valid)
        notes.push(
          `The acquisition date (${acquiredField}) has orders before it, so it is not when customers were won: the page uses first order value and repeat revenue instead.`
        );
      const empty = !Object.keys(matrix).some(cohort => sizes[cohort] > 0);
      if (!t.truncated && valid && empty)
        notes.push(
          'The cohort query returned no revenue for the months that have new customers, so the revenue curve cannot be measured: the page uses first order value and repeat revenue instead.'
        );
      let measuredCurve: ReturnType<typeof cohortCurve> | null = null;
      if (!t.truncated && valid && !empty) {
        measuredCurve = cohortCurve(matrix, sizes, win.to);
        if (measuredCurve.measured < 1) {
          notes.push(
            'Fewer than 3 cohorts reach their second month, so the revenue curve cannot be measured yet: the page uses first order value and repeat revenue instead.'
          );
          measuredCurve = null;
        }
      }
      if (measuredCurve) {
        const c = measuredCurve;
        mode = 'cohort_curve';
        curve = c.curve;
        const shown: ForecastBaseline['inputs'] = [];
        for (let k = 0; k <= Math.min(c.measured, 5); k++)
          shown.push({ label: `Month ${k}`, value: c.curve(k) });
        shown.push({ label: `Month ${c.measured + 1}+`, value: c.tail });
        put(curveKey, {
          kind: 'Assumption',
          value: c.curve(0),
          measured: c.measured,
          rule: 'Revenue per new customer by month since the first order, averaged over the cohorts that reached each month',
          formula: `Σ ${valueColumn} by ${acquiredField} × ${orderedField} ÷ new customers, development factors over the cohorts seen at both ages`,
          inputs: shown,
        });
        fit = modelFit(matrix, sizes, win.to);
        baseRev = existingRevenue({
          mode,
          months: revenueMonths || 12,
          matrix,
          sizes,
          curve: c.curve,
          horizonKeys: H,
          windowMonths: win.months,
          prevMonths: win.months.map(k => addMonths(k, -12)),
          totalByMonth: revenueBy,
          seasonRevenue,
          anchor: ctx.anchor,
        });
      }
    }
    if (mode === 'no_curve') {
      const aov = scalar('aov');
      const base = scalar('customer_base');
      const windowRevenue = scalar('revenue') ?? 0;
      const windowNew = scalar('new_customers') ?? 0;
      if (aov === null)
        notes.push(
          "No average order value baseline: the page cannot price a new customer's first month."
        );
      else {
        const perCustomer =
          base === null
            ? null
            : noCurve({
                windowRevenue,
                windowNew,
                aov,
                customerBase: base,
                months: revenueMonths || 12,
              });
        const repeat = perCustomer === null ? 0 : Math.max(0, perCustomer);
        if (perCustomer === null)
          notes.push(
            'No customer base baseline (customers with an order in the window): new customers are counted for their first month only.'
          );
        curve = k => (k === 0 ? aov : repeat);
        if (curveKey)
          put(curveKey, {
            kind: 'Assumption',
            value: aov,
            rule: "First month = average order value; later months = the window's repeat revenue per customer",
            formula: `first month = average order value; later months = (window revenue − new customers × average order value) ÷ ${revenueMonths || 12} ÷ customer base`,
            inputs: [
              { label: 'Month 0', value: aov },
              { label: 'Month 1+', value: repeat },
            ],
          });
        baseRev = existingRevenue({
          mode,
          months: revenueMonths || 12,
          repeatTotal: Math.max(0, windowRevenue - windowNew * aov),
          horizonKeys: H,
          seasonRevenue,
        });
      }
    }
    const spendWindow = scalar('spend') ?? 0;
    const b: ForecastModelInput = {
      budget: out.spend && spendMonths ? (spendWindow * H.length) / spendMonths : 0,
      cac: out.spend ? scalar('cac') : 1,
      curve,
      seasonSpend,
      startCal: +H[0].slice(5, 7) - 1,
      baseRev,
      margin: scalar('margin'),
      fixed: scalar('fixed_costs'),
    };
    if (!out.spend)
      notes.push(
        'No ad spend baseline: the forecast covers existing customers only, with no budget or CAC.'
      );
    const history: Record<string, { revenue?: number; spend?: number; newCustomers?: number }> = {};
    for (const k of monthSpan(addMonths(win.to, -11), anchorMonth))
      history[k] = {
        revenue: revenueBy[k],
        spend: (series.spend || {})[k],
        newCustomers: (series.new_customers || {})[k],
      };
    return {
      mode,
      baselines: out,
      notes,
      fit,
      model: {
        b,
        H: H.length,
        horizonKeys: H,
        windowKeys: win.months,
        history,
        anchorMonth,
        window: win,
      },
    };
  }

  // Lever ranges come from the baselines: half to double the baseline. Margin is 0–100%. Fixed costs
  // go from 0 to double, or to half of the monthly revenue of existing customers when the user left them out.
  const average = (xs: number[] | null | undefined) =>
    xs && xs.length ? xs.reduce((a, v) => a + (v || 0), 0) / xs.length : null;
  function leverBase(key: Lever, b: ForecastModelInput): number | null {
    const curve = b.curve;
    switch (key) {
      case 'repeat': {
        if (!curve) return null;
        let total = 0;
        for (let k = 1; k <= 11; k++) total += curve(k);
        return total;
      }
      case 'existing':
        return average(b.baseRev);
      case 'fixed_costs':
        return b.fixed == null ? 0 : b.fixed;
      case 'budget':
        return b.budget;
      case 'cac':
        return b.cac;
      case 'first_month_revenue':
        return curve ? curve(0) : null;
      case 'margin':
        return b.margin;
      default:
        return null;
    }
  }
  function leverRange(key: Lever, base: number | null, b: ForecastModelInput) {
    if (key === 'margin') return [0, 1];
    if (key === 'fixed_costs') {
      if (isNum(base) && base > 0) return [0, base * 2];
      const monthly = average(b.baseRev);
      return isNum(monthly) && monthly > 0 ? [0, monthly / 2] : null;
    }
    return isNum(base) && base > 0 ? [base / 2, base * 2] : null;
  }
  // About 200 steps. The baseline is on a step, so the viewer can move a lever back to it.
  function leverStep([min, max]: number[], base: number | null) {
    const step = (max - min) / 200;
    return isNum(base) && base > min && base <= max
      ? (base - min) / Math.max(1, Math.round((base - min) / step))
      : step;
  }
  // The viewer sets repeat revenue and existing-customer revenue in money. The model uses multipliers.
  function toModelLevers(levers: Levers, b: ForecastModelInput) {
    const out = { ...levers };
    for (const k of ['repeat', 'existing'] as const) {
      const value = out[k];
      if (value == null) continue;
      const base = leverBase(k, b);
      out[k] = base !== null && base > 0 ? value / base : 1;
    }
    return out;
  }
  // A stored lever is its value divided by its baseline, so the store holds no amount from OWOX.
  function leverScale(key: Lever, b: ForecastModelInput) {
    const base = leverBase(key, b);
    if (isNum(base) && base > 0) return base;
    const range = leverRange(key, base, b);
    return range ? range[1] : null;
  }
  function storedLevers(levers: Levers, b: ForecastModelInput) {
    const out: Levers = {};
    for (const [k, value] of Object.entries(levers) as [Lever, number][]) {
      const scale = leverScale(k, b);
      if (isNum(value) && scale) out[k] = value / scale;
    }
    return out;
  }
  function restoreLevers(saved: unknown, b: ForecastModelInput, keys: Lever[]) {
    const out: Levers = {};
    const stored = (saved && typeof saved === 'object' ? saved : {}) as Record<string, unknown>;
    for (const k of keys || []) {
      const base = leverBase(k, b);
      const range = leverRange(k, base, b);
      if (!range && base == null) continue;
      const share = stored[k];
      const scale = leverScale(k, b);
      out[k] =
        isNum(share) && range && scale
          ? Math.min(range[1], Math.max(range[0], share * scale))
          : (base as number);
    }
    return out;
  }

  // The forecast as a CSV file: the scenario, the levers, the months and the baselines. Numbers stay raw.
  function forecastCsv(o: {
    title: string;
    project: string;
    generatedAt: string;
    scenario?: string;
    levers: { label: string; now: number | null; target: number | undefined; kind: string }[];
    months: string[];
    rows: ForecastMonth[];
    baselines: ForecastBaseline[];
  }) {
    const cell = (v: unknown) => {
      if (v == null) return '';
      let text = typeof v === 'number' ? String(Math.round(v * 100) / 100) : String(v);
      // A spreadsheet must read a text cell as text, not as a formula.
      if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(text)) text = "'" + text;
      return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const line = (xs: unknown[]) => xs.map(cell).join(',');
    const out = [line([o.title]), line(['Project', o.project]), line(['Generated', o.generatedAt])];
    if (o.scenario) out.push(line(['Scenario', o.scenario]));
    out.push(
      '',
      line(['Lever', 'Now', 'Target', 'Kind']),
      ...o.levers.map(l => line([l.label, l.now, l.target, l.kind]))
    );
    out.push(
      '',
      line([
        'Month',
        'Existing customers revenue',
        'New customers revenue',
        'Revenue',
        'Ad spend',
        'New customers',
        'CAC',
        'Gross profit',
        'Fixed costs',
        'Operating profit',
        'Cumulative cash',
      ])
    );
    o.rows.forEach((r, i) =>
      out.push(
        line([
          o.months[i],
          r.baseRev,
          r.newRev,
          r.revenue,
          r.budget,
          r.newCustomers,
          r.cac,
          r.grossProfit,
          r.fixed,
          r.operatingProfit,
          r.cumCash,
        ])
      )
    );
    out.push(
      '',
      line(['Baseline', 'Value', 'Kind', 'How it is read', 'Window']),
      ...o.baselines.map(b =>
        line([
          b.label,
          Array.isArray(b.value) ? b.value.map(v => Math.round(v * 100) / 100).join(' ') : b.value,
          b.kind,
          b.formula,
          b.window ? `${b.window[0]} – ${b.window[1]}` : '',
        ])
      )
    );
    return out.join('\n') + '\n';
  }

  return {
    addMonths,
    monthSpan,
    monthsBetween,
    lastFullMonth,
    forecastWindow,
    cohortStart,
    horizon,
    lerp,
    seasonality,
    forecastModel,
    cohortMatrix,
    acquisitionValid,
    cohortCurve,
    noCurve,
    existingRevenue,
    modelFit,
    evaluate,
    leverRange,
    leverStep,
    leverBase,
    toModelLevers,
    storedLevers,
    restoreLevers,
    forecastCsv,
  };
}
