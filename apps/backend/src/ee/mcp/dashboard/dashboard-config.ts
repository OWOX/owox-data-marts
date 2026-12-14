import { isDeepStrictEqual } from 'node:util';
import { aggregatedColumnLabel } from '../../../data-marts/dto/schemas/aggregation-labels';
import { MAX_LIMIT } from '../tools/query-data-mart.input';
import {
  dashboardConfigSchema,
  FORECAST_COMPONENT_TYPES,
  MAX_RANGE_MONTHS,
  MAX_TRAILING_MONTHS,
  type DashboardConfig,
} from './dashboard-config.schema';
import { monthlySeriesError, seriesDateUnit } from './dashboard-rules';

export { dashboardConfigSchema, type DashboardConfig };

type Query = DashboardConfig['queries'][string];
type Scope = NonNullable<Query['scope']>;
type Metric = DashboardConfig['metrics'][string];
type Component = DashboardConfig['pages'][number]['components'][number];
type QueryReference = (
  id: string,
  scopes: Scope[],
  columns: string[],
  location: string
) => Query | undefined;

export class DashboardValidationError extends Error {
  constructor(readonly issues: string[]) {
    super(issues.join('\n'));
    this.name = 'DashboardValidationError';
  }
}

function report(issues: string[], message: string) {
  if (!issues.includes(message)) issues.push(message);
}

function requireValue(issues: string[], condition: unknown, message: string) {
  if (!condition) report(issues, message);
}

function queryColumns(issues: string[], id: string, query: Query): Set<string> {
  const { fields, aggregations = [], date_buckets = [], sort = [], limit } = query.input;
  const selected = new Set(fields);
  const aggregated = new Set(aggregations.map(rule => rule.field));
  const location = `queries.${id}`;
  for (const { field } of [...aggregations, ...date_buckets, ...sort]) {
    requireValue(
      issues,
      selected.has(field),
      `${location}: select the field "${field}" used in an aggregation, date bucket or sort.`
    );
  }
  requireValue(
    issues,
    !date_buckets.some(rule => aggregated.has(rule.field)),
    `${location}: a field cannot be both bucketed and aggregated.`
  );
  const names = [
    ...fields.filter(field => !aggregated.has(field)),
    ...aggregations.map(rule => aggregatedColumnLabel(rule.field, rule.function)),
  ];
  const columns = new Set(names);
  requireValue(
    issues,
    selected.size === fields.length && columns.size === names.length,
    `${location}: each output column needs a unique name.`
  );

  const scope = query.scope ?? 'static';
  requireValue(
    issues,
    scope === 'static' || scope === 'cohort' || query.date_field,
    `${location}: a dated query needs date_field.`
  );
  requireValue(
    issues,
    query.months === undefined || scope === 'trailing',
    `${location}: months needs trailing scope.`
  );
  requireValue(
    issues,
    scope === 'cohort' || (!query.acquired_field && !query.ordered_field),
    `${location}: acquired_field and ordered_field need cohort scope.`
  );
  const monthly = (field?: string) =>
    date_buckets.some(rule => rule.field === field && rule.unit === 'MONTH');
  if (scope === 'trailing' && (query.months ?? 24) === 24) {
    requireValue(
      issues,
      monthly(query.date_field),
      `${location}: a 24-month trailing query needs a MONTH bucket on date_field.`
    );
    query.input.limit ??= MAX_TRAILING_MONTHS;
    requireValue(
      issues,
      query.input.limit >= MAX_TRAILING_MONTHS,
      `${location}: a 24-month trailing query needs a limit of at least ${MAX_TRAILING_MONTHS}.`
    );
  }
  if (scope === 'trailing' && query.months === 12) {
    requireValue(
      issues,
      !date_buckets.length,
      `${location}: a 12-month trailing query returns one total. Remove its date buckets.`
    );
  }
  if (scope === 'cohort') {
    requireValue(
      issues,
      monthly(query.acquired_field) && monthly(query.ordered_field),
      `${location}: a cohort query needs acquired_field and ordered_field, each with a MONTH bucket.`
    );
    requireValue(
      issues,
      aggregations.length === 1 && columns.size === 3,
      `${location}: a cohort query selects its two dates and one aggregated value.`
    );
    requireValue(
      issues,
      limit === MAX_LIMIT,
      `${location}: a cohort query needs a limit of ${MAX_LIMIT}.`
    );
  }
  requireValue(
    issues,
    !query.as_of || scope === 'window',
    `${location}: as_of needs window scope.`
  );
  if (scope === 'range') {
    requireValue(issues, date_buckets.length, `${location}: a range query needs a date bucket.`);
    if (date_buckets.some(rule => rule.unit === 'DAY')) {
      requireValue(
        issues,
        limit !== undefined && limit >= 366,
        `${location}: a daily range needs a limit of at least 366.`
      );
    } else if (date_buckets.some(rule => rule.unit === 'MONTH')) {
      query.input.limit ??= MAX_RANGE_MONTHS;
      requireValue(
        issues,
        query.input.limit >= MAX_RANGE_MONTHS,
        `${location}: a monthly range needs a limit of at least ${MAX_RANGE_MONTHS}.`
      );
    }
  }
  return columns;
}

function metricById(issues: string[], config: DashboardConfig, id: string): Metric | undefined {
  if (Object.hasOwn(config.metrics, id)) return config.metrics[id];
  report(issues, `Unknown metric "${id}".`);
}

function requirePeriodValue(issues: string[], config: DashboardConfig, id: string) {
  const metric = metricById(issues, config, id);
  if (!metric || metric.static || metric.window) return;
  if (metric.series && !Object.hasOwn(config.queries, metric.series.query)) return;
  const unit = seriesDateUnit(config.queries, metric.series);
  const wholeMonths =
    unit === 'MONTH' &&
    metric.kind !== 'snapshot' &&
    config.periods?.options?.every(period =>
      ['last_month', 'last_quarter', 'last_year'].includes(period)
    );
  requireValue(
    issues,
    unit === 'DAY' || wholeMonths,
    `metrics.${id}: use a DAY bucket on the series date field or add a window query for the selected periods.`
  );
}

function validatePlan(
  issues: string[],
  metric: Metric,
  readQuery: QueryReference,
  location: string
) {
  const plan = metric.plan;
  if (!plan) return;
  const divided = Boolean(plan.numerator && plan.denominator);
  requireValue(
    issues,
    Boolean(plan.numerator) === Boolean(plan.denominator) && Boolean(plan.value) !== divided,
    `${location}: give the plan one value or both a numerator and a denominator.`
  );
  requireValue(
    issues,
    metric.kind !== 'ratio' || divided,
    `${location}: a ratio plan needs its numerator and denominator.`
  );
  requireValue(
    issues,
    metric.kind !== 'snapshot' || plan.value,
    `${location}: a snapshot plan needs one level.`
  );
  requireValue(
    issues,
    !plan.cumulative ||
      ((metric.kind ?? 'additive') === 'additive' && (plan.grain ?? 'day') === 'day' && plan.value),
    `${location}: cumulative plans need additive daily values.`
  );
  const terms = [...(plan.numerator ?? []), ...(plan.denominator ?? [])].map(term =>
    term.replace(/^-/, '')
  );
  const query = readQuery(
    plan.query,
    ['static'],
    [plan.date, ...(plan.value ? [plan.value] : []), ...terms],
    location
  );
  if (query) query.input.limit ??= MAX_LIMIT;
}

function validateMetrics(issues: string[], config: DashboardConfig, readQuery: QueryReference) {
  if (config.primary_metric) metricById(issues, config, config.primary_metric);
  for (const id of config.summary_metrics ?? []) requirePeriodValue(issues, config, id);

  const visited = new Set<string>();
  const visiting = new Set<string>();
  function visit(id: string) {
    if (visited.has(id)) return;
    const metric = metricById(issues, config, id);
    if (!metric) return;
    if (visiting.has(id)) {
      report(issues, `Cyclic to_primary metric reference at "${id}".`);
      return;
    }
    visiting.add(id);
    for (const dependency of metric.to_primary?.multiply ?? []) {
      requirePeriodValue(issues, config, dependency);
      visit(dependency);
    }
    visiting.delete(id);
    visited.add(id);
  }

  for (const [id, metric] of Object.entries(config.metrics)) {
    visit(id);
    const location = `metrics.${id}`;
    requireValue(
      issues,
      metric.static || metric.window || metric.series,
      `${location}: provide a static, window or series value.`
    );
    if (metric.static) {
      readQuery(metric.static.query, ['static'], [metric.static.value], location);
    }
    const series =
      metric.series &&
      readQuery(
        metric.series.query,
        ['range'],
        [metric.series.date, metric.series.value],
        location
      );
    if (metric.window) {
      const query = readQuery(metric.window.query, ['window'], [metric.window.value], location);
      if (query) {
        requireValue(
          issues,
          metric.kind !== 'snapshot' || query.as_of,
          `${location}: a snapshot needs an as_of window.`
        );
      }
    }
    requireValue(
      issues,
      metric.kind !== 'ratio' || metric.static || metric.window,
      `${location}: a dated ratio needs a window.`
    );
    validatePlan(issues, metric, readQuery, location);
    const seriesError = series && monthlySeriesError(config.queries, metric);
    if (seriesError) report(issues, `${location}.series: ${seriesError}`);
  }
}

function collectComponents(issues: string[], config: DashboardConfig) {
  const components = new Map<string, Component>();
  for (const page of config.pages) {
    const onPage = new Set<string>();
    for (const [index, block] of page.components.entries()) {
      const id = block.id ?? `${page.id ?? page.title}-${index}`;
      const previous = components.get(id);
      if (previous) {
        // A breakdown can appear on two pages at different grid widths.
        const { span: _previousWidth, ...first } = previous;
        const { span: _width, ...next } = block;
        requireValue(
          issues,
          !onPage.has(id) && isDeepStrictEqual(first, next),
          `Ambiguous component ID "${id}".`
        );
      }
      onPage.add(id);
      components.set(id, block);
    }
  }
  return components;
}

const isForecastBlock = (block: Component) =>
  (FORECAST_COMPONENT_TYPES as readonly string[]).includes(block.type);
// A joined field keeps the name of its own Data Mart after the last "__".
const nativeName = (field?: string) => field?.split('__').at(-1);
const literal = /^\d{4}-\d{2}(?:-\d{2})?/;

function validateForecast(
  issues: string[],
  config: DashboardConfig,
  readQuery: QueryReference,
  components: Map<string, Component>
) {
  const blocks = [...components].filter(([, block]) => isForecastBlock(block));
  const forecast = config.forecast;
  if (!forecast) {
    requireValue(issues, !blocks.length, 'Forecast blocks need a forecast section.');
    return;
  }
  requireValue(issues, blocks.length, 'forecast: add at least one forecast block.');
  const queries = new Set<string>();
  for (const [index, source] of (forecast.source_dates ?? []).entries()) {
    readQuery(source.query, ['static'], [source.value], `forecast.source_dates.${index}`);
    queries.add(source.query);
  }
  const baselines = forecast.baselines;
  const op = (key: string) => (Object.hasOwn(baselines, key) ? baselines[key].op : undefined);
  for (const [key, baseline] of Object.entries(baselines)) {
    const location = `forecast.baselines.${key}`;
    if ('query' in baseline) queries.add(baseline.query);
    switch (baseline.op) {
      case 'series': {
        const query = readQuery(
          baseline.query,
          ['trailing'],
          [baseline.date, baseline.value],
          location
        );
        requireValue(
          issues,
          !query || (query.months ?? 24) === 24,
          `${location}: a series needs a trailing query of 24 months.`
        );
        break;
      }
      case 'field': {
        const query = readQuery(baseline.query, ['trailing'], [baseline.value], location);
        requireValue(
          issues,
          !query || query.months === 12,
          `${location}: a field needs a trailing query with months set to 12.`
        );
        break;
      }
      case 'ratio':
        for (const part of ['numerator', 'denominator'] as const) {
          const source = op(baseline[part]);
          requireValue(
            issues,
            source === 'series' || source === 'field',
            `${location}.${part}: name a series or field baseline.`
          );
        }
        break;
      case 'cohort_curve': {
        const query = readQuery(baseline.query, ['cohort'], [], location);
        const sizes = Object.hasOwn(baselines, baseline.sizes)
          ? baselines[baseline.sizes]
          : undefined;
        if (sizes?.op !== 'series') {
          report(issues, `${location}.sizes: name the new-customers series baseline.`);
        } else if (query) {
          requireValue(
            issues,
            nativeName(query.acquired_field) === nativeName(sizes.date),
            `${location}: the cohort query and the new-customers series must use the same acquisition date field.`
          );
        }
        break;
      }
      case 'seasonality':
        requireValue(
          issues,
          op(baseline.of) === 'series',
          `${location}.of: name a series baseline.`
        );
        break;
      case 'input':
        requireValue(
          issues,
          baseline.value === null || baseline.quote?.trim(),
          `${location}: an input with a value needs the user's words in quote.`
        );
        break;
    }
  }
  requireValue(
    issues,
    op('revenue') === 'series',
    'forecast.baselines.revenue: a revenue series is required.'
  );
  const aov = op('aov');
  requireValue(
    issues,
    aov === 'field' || aov === 'ratio',
    'forecast.baselines.aov: add the average order value as a field or ratio baseline. The page uses it for the first month of a new customer.'
  );
  const cac = op('cac');
  requireValue(
    issues,
    !op('spend') || cac === 'field' || cac === 'ratio',
    'forecast.baselines.cac: with a spend baseline, add the blended CAC as a field or ratio baseline. The page uses it to forecast new customers.'
  );
  const margin = Object.hasOwn(baselines, 'margin') ? baselines.margin : undefined;
  requireValue(
    issues,
    margin &&
      (margin.op === 'field' ||
        margin.op === 'ratio' ||
        (margin.op === 'input' && margin.value !== null)),
    "forecast.baselines.margin: add the gross margin as a field, a ratio or the user's number."
  );
  const fixedCosts = op('fixed_costs');
  requireValue(
    issues,
    !fixedCosts || ['field', 'ratio', 'input'].includes(fixedCosts),
    "forecast.baselines.fixed_costs: use a field, a ratio or the user's number."
  );
  if (Object.values(baselines).some(baseline => baseline.op === 'cohort_curve')) {
    requireValue(
      issues,
      op('customer_base') === 'field',
      'forecast.baselines.customer_base: a cohort_curve needs the customer_base field baseline. The page uses it when the acquisition date is not valid.'
    );
  }
  for (const id of queries) {
    if (!Object.hasOwn(config.queries, id)) continue;
    const { filters = [], slices = [] } = config.queries[id].input;
    const typed = [...filters, ...slices].flatMap(({ value }) =>
      Array.isArray(value)
        ? value
        : value && typeof value === 'object'
          ? Object.values(value)
          : [value]
    );
    requireValue(
      issues,
      !typed.some(value => typeof value === 'number' || literal.test(String(value))),
      `queries.${id}: keep numbers and dates out of forecast filters. The viewer sets the window.`
    );
  }
}

function validateComponents(
  issues: string[],
  config: DashboardConfig,
  readQuery: QueryReference,
  components: Map<string, Component>
) {
  for (const [id, block] of components) {
    const location = `components.${id}`;
    switch (block.type) {
      case 'scorecards':
        for (const metric of block.metrics) requirePeriodValue(issues, config, metric);
        break;
      case 'trend':
      case 'plan_vs_fact': {
        const metric = metricById(issues, config, block.metric);
        if (metric) {
          requireValue(
            issues,
            metric.series,
            `${location}: a time chart needs a metric with a series.`
          );
        }
        break;
      }
      case 'breakdown': {
        const metric = block.metric ? metricById(issues, config, block.metric) : undefined;
        const columns = [block.dimension, block.value];
        if (block.target_value) columns.push(block.target_value);
        const query = readQuery(block.query, ['static', 'window'], columns, location);
        requireValue(
          issues,
          block.metric || block.format,
          `${location}: provide a metric or format.`
        );
        requireValue(
          issues,
          metric?.kind !== 'ratio' || block.ratio,
          `${location}: mark a rate breakdown as ratio.`
        );
        requireValue(
          issues,
          metric?.kind !== 'snapshot' || query?.scope !== 'window' || query.as_of,
          `${location}: a snapshot breakdown needs an as_of window.`
        );
        break;
      }
      case 'table':
      case 'waterfall':
      case 'drivers': {
        const refs = block.type === 'drivers' ? block.from : [block.from];
        for (const ref of refs) {
          const source = components.get(ref);
          if (source?.type !== 'breakdown') {
            report(issues, `${location}: "${ref}" must identify a breakdown.`);
            continue;
          }
          if (block.type !== 'table' && Object.hasOwn(config.queries, source.query)) {
            const kind = source.metric && config.metrics[source.metric]?.kind;
            requireValue(
              issues,
              config.queries[source.query].scope === 'window' &&
                !source.ratio &&
                kind !== 'ratio' &&
                kind !== 'snapshot',
              `${location}: ${block.type} needs an additive breakdown with a window query.`
            );
          }
        }
        if (block.type === 'drivers') {
          for (const key of Object.keys(block.playbook ?? {})) {
            requireValue(
              issues,
              refs.includes(key),
              `${location}: playbook entry "${key}" must name one of its breakdowns.`
            );
          }
        }
        break;
      }
    }
  }
}

const PROSE_FIGURE = /[$€£]\s?\d|\d+(\.\d+)?\s?%/;

// The numbers of a forecast come from OWOX, so the text of a forecast dashboard must not repeat
// them. Next to review blocks, only the forecast blocks follow this rule. The other text can quote
// a documented target.
export function forecastProseWarnings(config: DashboardConfig): string[] {
  if (!config.forecast) return [];
  const components = config.pages.flatMap(page => page.components);
  const hasReview = components.some(
    component =>
      !isForecastBlock(component) && component.type !== 'notes' && component.type !== 'data'
  );
  const texts: [string, string | undefined][] = hasReview ? [] : [['lede', config.lede]];
  for (const component of components) {
    if (hasReview && !isForecastBlock(component)) continue;
    const name = `component ${component.title ?? component.type}`;
    texts.push([`${name}.description`, component.description]);
    if (component.type === 'notes')
      for (const item of component.items) texts.push([`${name}.items`, item]);
  }
  if (!hasReview)
    for (const item of config.improvements ?? [])
      texts.push(['improvements', typeof item === 'string' ? item : item.text]);
  return texts.flatMap(([where, text]) =>
    text && PROSE_FIGURE.test(text)
      ? `${where} quotes a figure (“${text}”). Let the page show the numbers.`
      : []
  );
}

export function validateDashboard(input: unknown, projectId: string): DashboardConfig {
  const parsed = dashboardConfigSchema.safeParse(input);
  if (!parsed.success) {
    throw new DashboardValidationError(
      parsed.error.issues.map(
        issue => `${issue.path.map(String).join('.') || 'config'}: ${issue.message}`
      )
    );
  }
  const config = parsed.data;
  const issues: string[] = [];
  requireValue(
    issues,
    config.project.id === projectId,
    'The dashboard project must match the authenticated OWOX project.'
  );
  const outputs = new Map(
    Object.entries(config.queries).map(([id, query]) => [id, queryColumns(issues, id, query)])
  );
  const readQuery: QueryReference = (id, scopes, columns, location) => {
    const names = outputs.get(id);
    const scoped = !!names && scopes.includes(config.queries[id].scope ?? 'static');
    if (!scoped) report(issues, `${location}: expected an existing ${scopes.join(' or ')} query.`);
    if (!names) return undefined;
    for (const column of columns) {
      requireValue(
        issues,
        names.has(column),
        `${location}: column "${column}" is absent from the query projection.`
      );
    }
    return scoped ? config.queries[id] : undefined;
  };

  if (config.anchor) {
    readQuery(config.anchor.query, ['static'], [config.anchor.value], 'anchor');
  } else {
    requireValue(
      issues,
      !config.summary_metrics?.length,
      'summary_metrics needs an anchor. Use a scorecards component for undated metrics.'
    );
    requireValue(
      issues,
      Object.values(config.queries).every(q => (q.scope ?? 'static') === 'static'),
      'Dated queries need an anchor.'
    );
  }
  const periods = config.periods;
  requireValue(
    issues,
    !periods?.default || !periods.options || periods.options.includes(periods.default),
    'The opening period must be one of the period options.'
  );
  validateMetrics(issues, config, readQuery);
  const components = collectComponents(issues, config);
  validateComponents(issues, config, readQuery, components);
  validateForecast(issues, config, readQuery, components);
  if (issues.length) throw new DashboardValidationError(issues);
  return config;
}
