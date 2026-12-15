import { castError } from '@owox/internal-helpers';
import { z } from 'zod';
import { dashboardThemeSchema } from './dashboard-theme.schema';
import {
  FilterConfigSchema,
  IN_LIST_MAX_VALUES,
} from '../../../data-marts/dto/schemas/filter-config.schema';
import {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  makeMcpAggregationSchema,
  makeMcpDateBucketSchema,
  makeMcpFilterSchema,
  makeMcpSortSchema,
  mapMcpFiltersToRules,
  queryDataMartInputSchema,
} from '../tools/query-data-mart.input';

export const MAX_RANGE_MONTHS = 36;
export const MAX_TRAILING_MONTHS = 49;

const markupOrUrl =
  /<\/?[a-z][^<>]*>|<!--|<!doctype|:\/\/|\b(?:javascript|vbscript):|\b(?:file|mailto):\S/i;
// A data URL includes a comma after its optional media type and parameters.
const dataUrl = /\bdata:(?:[^/;,\s]+\/[^/;,\s]+)?(?:;[^,\s]*)?,/i;
const fieldName = z
  .string()
  .min(1)
  .max(4096)
  .refine(value => Boolean(value.trim()), 'Enter at least one non-space character.');
const text = fieldName.refine(
  value => !markupOrUrl.test(value) && !dataUrl.test(value),
  'Use plain text without markup or URLs.'
);
const reservedKey = (key: string) => key === 'prototype' || Object.hasOwn(Object.prototype, key);
// Python JSON Schema validators cannot compile Unicode property escapes in a published pattern.
const identifierCharacters = /^[\p{L}\p{M}\p{N}_. -]+$/u;
const id = z
  .string()
  .min(1)
  .max(255)
  .refine(
    value => identifierCharacters.test(value),
    'Use letters, marks, numbers, spaces, dots, underscores or hyphens.'
  )
  .refine(
    value => Boolean(value.trim()) && value !== '.' && value !== '..' && !reservedKey(value),
    'Use a non-reserved identifier.'
  );
const list = <T extends z.ZodType>(item: T) => z.array(item).min(1).max(128);

function namedEntries<T extends z.ZodType>(item: T, minimum = 0) {
  const maximum = 128;
  return z
    .preprocess(
      (input, ctx) => {
        if (input && typeof input === 'object') {
          const keys = Object.keys(input);
          // Zod drops __proto__ while parsing records. Inspect the original keys first.
          if (keys.some(reservedKey) || keys.length < minimum || keys.length > maximum) {
            ctx.addIssue({
              code: 'custom',
              message: `Provide ${minimum} to ${maximum} entries with non-reserved names.`,
            });
            return z.NEVER;
          }
        }
        return input;
      },
      z.record(id, item)
    )
    .meta({ minProperties: minimum, maxProperties: maximum });
}

const scalar = z.union([z.string().max(4096), z.number()]);
const filter = makeMcpFilterSchema()
  .strict()
  .extend({
    field: fieldName,
    value: z
      .union([
        scalar,
        z.boolean(),
        z.array(scalar).min(1).max(IN_LIST_MAX_VALUES),
        z.strictObject({ from: scalar, to: scalar }),
        z.null(),
      ])
      .optional(),
  })
  .superRefine((rule, ctx) => {
    if (/^(?:is_|this_|last_)/.test(rule.operator) && rule.value != null) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'Omit the value for this filter.' });
      return;
    }
    try {
      const mapped = mapMcpFiltersToRules([], [rule]);
      if (!FilterConfigSchema.safeParse(mapped).success) {
        ctx.addIssue({
          code: 'custom',
          path: ['value'],
          message: 'Provide a scalar value for this comparison.',
        });
      }
    } catch (error) {
      ctx.addIssue({
        code: 'custom',
        path: ['value'],
        message: castError(error).message,
      });
    }
  });

const query = z.strictObject({
  label: text.optional(),
  data_mart_id: id,
  scope: z.enum(['static', 'range', 'window', 'trailing', 'cohort']).optional(),
  date_field: fieldName.optional(),
  as_of: z.boolean().optional(),
  months: z.union([z.literal(12), z.literal(24)]).optional(),
  acquired_field: fieldName.optional(),
  ordered_field: fieldName.optional(),
  input: z.strictObject({
    fields: list(fieldName),
    filters: z.array(filter).max(128).optional(),
    slices: z.array(filter).max(128).optional(),
    aggregations: z
      .array(makeMcpAggregationSchema().strict().extend({ field: fieldName }))
      .max(128)
      .optional(),
    date_buckets: z
      .array(makeMcpDateBucketSchema().strict().extend({ field: fieldName }))
      .max(128)
      .optional(),
    sort: z
      .array(makeMcpSortSchema().strict().extend({ field: fieldName }))
      .max(128)
      .optional(),
    limit: queryDataMartInputSchema.shape.limit.describe(
      `Maximum rows to return. Specify at least 366 for a daily range. A monthly range defaults to its minimum of ${MAX_RANGE_MONTHS}. A 24-month trailing query defaults to its minimum of ${MAX_TRAILING_MONTHS}. Plan queries default to ${MAX_LIMIT}. Other queries default to ${DEFAULT_LIMIT}. Pagination is unavailable.`
    ),
  }),
});

const source = z
  .strictObject({
    role: text.optional(),
    data_mart_id: id.optional(),
    title: text.optional(),
    via: text.optional(),
    fields: z
      .array(z.strictObject({ name: fieldName, label: text.optional() }))
      .max(128)
      .optional(),
    text: text.optional(),
  })
  .refine(
    value => Boolean(value.data_mart_id || value.text),
    'Provide a Data Mart ID or a source note.'
  );

const format = z.enum(['currency', 'number', 'percent', 'ratio', 'decimal']);
const valueRef = z.strictObject({ query: id, value: fieldName });
const metric = z.strictObject({
  label: text,
  short: text.optional(),
  about: text.optional(),
  format: format.optional(),
  kind: z.enum(['additive', 'ratio', 'snapshot']).optional(),
  direction: z.enum(['up', 'down']).optional(),
  static: valueRef.optional(),
  window: valueRef.optional(),
  series: valueRef.extend({ date: fieldName }).optional(),
  plan: z
    .strictObject({
      query: id,
      date: fieldName,
      value: fieldName.optional(),
      numerator: list(fieldName).optional(),
      denominator: list(fieldName).optional(),
      grain: z.enum(['day', 'month']).optional(),
      cumulative: z.boolean().optional(),
    })
    .optional(),
  target: z
    .strictObject({
      value: z.number(),
      horizon: z.enum(['period', 'year']).optional(),
      label: text.optional(),
    })
    .optional(),
  to_primary: z.strictObject({ multiply: list(id) }).optional(),
  sources: list(source),
});

const block = z.strictObject({
  id: id.optional(),
  title: text.optional(),
  description: text.optional(),
  span: z.union([z.literal(2), z.literal(3), z.literal(4), z.literal(6)]).optional(),
  tags: z
    .array(z.enum(['Fact', 'Estimate', 'AI calc', 'Hypothesis', 'Assumption', 'Your input']))
    .max(6)
    .optional(),
  export: z.literal(false).optional(),
});
const top = z.number().int().positive().max(MAX_LIMIT).optional();
const advice = z.strictObject({
  do: z.array(text).max(128).optional(),
  check: z.array(text).max(128).optional(),
});
const component = z.discriminatedUnion('type', [
  block.extend({ type: z.literal('scorecards'), metrics: list(id) }),
  block.extend({
    type: z.literal('plan_vs_fact'),
    metric: id,
    mode: z.enum(['monthly', 'cumulative']).optional(),
  }),
  block.extend({ type: z.literal('trend'), metric: id }),
  block.extend({
    type: z.literal('breakdown'),
    query: id,
    dimension: fieldName,
    dimension_label: text.optional(),
    value: fieldName,
    metric: id.optional(),
    format: format.optional(),
    top,
    ratio: z.boolean().optional(),
    target_value: fieldName.optional(),
    sources: list(source),
  }),
  block.extend({ type: z.literal('waterfall'), from: id, top }),
  block.extend({
    type: z.literal('drivers'),
    from: list(id),
    top,
    code: id.optional(),
    ask_agent: z.literal(false).optional(),
    playbook: namedEntries(
      z.strictObject({ up: advice.optional(), down: advice.optional() })
    ).optional(),
  }),
  block.extend({ type: z.literal('table'), from: id }),
  block.extend({ type: z.literal('notes'), items: list(text) }),
  block.extend({ type: z.literal('data') }),
  block.extend({ type: z.literal('forecast_levers') }),
  block.extend({ type: z.literal('forecast_cards') }),
  block.extend({ type: z.literal('forecast_chart') }),
  block.extend({ type: z.literal('forecast_assumptions') }),
]);

export const FORECAST_COMPONENT_TYPES = [
  'forecast_levers',
  'forecast_cards',
  'forecast_chart',
  'forecast_assumptions',
] as const;

const baseline = { label: text, format: format.optional() };
// The calculated field that replaces an Assumption with a Fact.
const suggest = z.strictObject({ data_mart_id: id, name: text, formula: text, description: text });
const forecast = z.strictObject({
  horizon: z.enum(['next_12_months', 'through_next_december']),
  source_dates: z.array(valueRef).max(16).optional(),
  baselines: namedEntries(
    z.discriminatedUnion('op', [
      z.strictObject({
        ...baseline,
        op: z.literal('series'),
        query: id,
        date: fieldName,
        value: fieldName,
      }),
      z.strictObject({ ...baseline, op: z.literal('field'), query: id, value: fieldName }),
      z.strictObject({
        ...baseline,
        op: z.literal('ratio'),
        numerator: id,
        denominator: id,
        suggest,
      }),
      z.strictObject({ ...baseline, op: z.literal('cohort_curve'), query: id, sizes: id, suggest }),
      z.strictObject({ ...baseline, op: z.literal('seasonality'), of: id }),
      z.strictObject({
        ...baseline,
        op: z.literal('input'),
        value: z.number().nullable(),
        source: z.literal('user answer'),
        quote: z
          .string()
          .max(4096)
          .refine(
            value => !markupOrUrl.test(value) && !dataUrl.test(value),
            'Use plain text without markup or URLs.'
          )
          .optional(),
      }),
    ]),
    1
  ),
  levers: z
    .array(
      z.enum([
        'budget',
        'cac',
        'first_month_revenue',
        'repeat',
        'existing',
        'margin',
        'fixed_costs',
      ])
    )
    .max(7)
    .optional(),
});

const period = z.enum([
  'ytd',
  'mtd',
  'last_7_days',
  'last_28_days',
  'last_365_days',
  'last_week',
  'last_month',
  'last_quarter',
  'last_year',
]);
function validIntl(validate: (value: string) => unknown) {
  return (value: string) => {
    try {
      validate(value);
      return true;
    } catch {
      return false;
    }
  };
}

// OWOX 0.48.0 named this key ask_claude. Saved and stored definitions can still have it. The
// schema that the hosts read shows only ask_agent.
export function renameAskClaude(definition: unknown): unknown {
  if (!definition || typeof definition !== 'object' || !('ask_claude' in definition))
    return definition;
  const { ask_claude, ...rest } = definition;
  return { ask_agent: ask_claude, ...rest };
}

const dashboardConfig = z.strictObject({
  theme: dashboardThemeSchema.optional(),
  version: z.literal(1),
  title: text,
  connector: text.optional(),
  project: z.strictObject({ id, title: text }),
  kicker: text.optional(),
  lede: text.optional(),
  context: text.optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  locale: text
    .refine(
      validIntl(value => Intl.getCanonicalLocales(value)),
      'Invalid locale.'
    )
    .optional(),
  time_zone: text
    .refine(
      validIntl(value => new Intl.DateTimeFormat('en', { timeZone: value })),
      'Invalid time zone.'
    )
    .optional(),
  app_url: z.literal('https://app.owox.com').optional(),
  anchor: valueRef.optional(),
  queries: namedEntries(query, 1),
  metrics: namedEntries(metric),
  pages: z
    .array(
      z.strictObject({
        id: id.optional(),
        title: text,
        components: z.array(component).min(1).max(64),
      })
    )
    .min(1)
    .max(32),
  primary_metric: id.optional(),
  summary_metrics: z.array(id).max(128).optional(),
  periods: z
    .strictObject({
      default: period.optional(),
      options: list(period).optional(),
      compare: z.enum(['previous', 'last_year']).optional(),
    })
    .optional(),
  improvements: z
    .array(
      z.union([
        text,
        z.strictObject({ text, data_mart_id: id.optional(), field: fieldName.optional() }),
      ])
    )
    .max(128)
    .optional(),
  forecast: forecast.optional(),
  export: z.literal(false).optional(),
  ask_agent: z.literal(false).optional(),
  cache_hours: z.number().min(0).max(24).optional(),
  max_parallel_queries: z.number().int().min(1).max(4).optional(),
});

export const dashboardConfigSchema = z.preprocess(renameAskClaude, dashboardConfig);
export type DashboardConfig = z.infer<typeof dashboardConfig>;
