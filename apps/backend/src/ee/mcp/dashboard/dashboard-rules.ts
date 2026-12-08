/* istanbul ignore file -- The viewer and Site Worker run these functions without Jest's coverage counters. */
import type { DashboardConfig } from './dashboard-config.schema';

type BreakdownTable = { rows: Record<string, unknown>[]; totals: Record<string, unknown> | null };
type BreakdownMember = { key: string; cur?: number | null; cmp?: number | null; target?: number };

// The server embeds this self-contained function in the browser template.
export function dashboardRules() {
  // A reordered object must keep its dashboard fingerprint and its query cache key.
  function stringifySortedJson(value: unknown): string {
    return JSON.stringify(value, (_key, item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
      return Object.fromEntries(
        Object.keys(item)
          .sort()
          .map(key => [key, item[key]])
      );
    });
  }

  function seriesDateUnit(
    queries: DashboardConfig['queries'],
    series: DashboardConfig['metrics'][string]['series']
  ) {
    if (!series) return;
    const query = queries[series.query];
    if (query?.date_field !== series.date) return;
    const buckets = query?.input.date_buckets?.filter(bucket => bucket.field === series.date);
    if (buckets?.length === 1) return buckets[0].unit;
  }

  function dateFilters(field: string, from: string, until: string) {
    return [
      { field, operator: 'gte', value: from },
      { field, operator: 'lt', value: until },
    ];
  }

  function makeDashboardToday(timeZone = 'UTC') {
    const formatter = new Intl.DateTimeFormat('en', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    return () => {
      const { year, month, day } = Object.fromEntries(
        formatter.formatToParts(Date.now()).map(({ type, value }) => [type, value])
      );
      return `${year}-${month}-${day}`;
    };
  }

  function monthlySeriesError(
    queries: DashboardConfig['queries'],
    metric: DashboardConfig['metrics'][string]
  ) {
    if (!metric.series) return;
    const unit = seriesDateUnit(queries, metric.series);
    if (unit === 'MONTH' || (unit === 'DAY' && metric.kind !== 'ratio')) return;
    return metric.kind === 'ratio'
      ? 'Use a MONTH bucket on the series date field for a ratio.'
      : 'Use a DAY or MONTH bucket on the series date field.';
  }

  function dashboardPeriods(periods?: DashboardConfig['periods']) {
    const options = periods?.options ?? [
      'ytd',
      'last_365_days',
      'last_28_days',
      'last_7_days',
      'last_week',
      'last_month',
      'last_quarter',
      'last_year',
    ];
    return periods?.default && !options.includes(periods.default)
      ? [...options, periods.default]
      : options;
  }

  function scorecardStatus(fact: number | null, ref: number | null, up: boolean) {
    if (fact == null || ref == null || !Number.isFinite(fact) || !Number.isFinite(ref))
      return 'idle';
    if (up ? fact >= ref : fact <= ref) return 'ok';
    if (ref > 0) return (up ? fact / ref : ref / fact) >= 0.8 ? 'warn' : 'bad';
    return Math.abs(fact - ref) <= Math.abs(ref) * 0.2 ? 'warn' : 'bad';
  }

  function closingPlanValue(
    rows: { day: string; num: number }[],
    from: string,
    to: string,
    cumulative: boolean
  ) {
    let opening: (typeof rows)[number] | undefined;
    let closing: (typeof rows)[number] | undefined;
    for (const row of rows) {
      if (row.day > to) continue;
      if (!closing || row.day > closing.day) closing = row;
      if (row.day < from && (!opening || row.day > opening.day)) opening = row;
    }
    if (!closing) return null;
    if (!cumulative) return closing.num;
    return closing.day >= from ? closing.num - (opening?.num ?? 0) : null;
  }

  function compareBreakdown(
    fields: { dimension: string; value: string; target_value?: string },
    current: BreakdownTable,
    comparison: BreakdownTable | null,
    additive: boolean
  ) {
    const members = new Map<string, BreakdownMember>();
    function measured(raw: unknown) {
      const value = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
      return typeof value === 'number' && Number.isFinite(value) ? value : null;
    }
    function read(table: BreakdownTable, side: 'cur' | 'cmp') {
      for (const row of table.rows) {
        const key = String(row[fields.dimension] ?? '');
        const member: BreakdownMember = members.get(key) ?? { key };
        const value = measured(row[fields.value]);
        const previous = member[side];
        if (previous === undefined) member[side] = value;
        else if (additive && previous !== null && value !== null) member[side] = previous + value;
        else member[side] = null;
        if (side === 'cur' && fields.target_value) {
          const target = measured(row[fields.target_value]);
          if (target !== null) member.target = target;
        }
        members.set(key, member);
      }
      const serverTotal = table.totals?.[fields.value];
      // SUM can return NULL for a complete period with no matching groups.
      if (additive && table.rows.length === 0 && serverTotal === null) return 0;
      if (!table.totals || !additive || Object.hasOwn(table.totals, fields.value))
        return measured(serverTotal);
      let total = 0;
      for (const member of members.values()) {
        const value = member[side];
        if (value === null) return null;
        if (value !== undefined) total += value;
      }
      return total;
    }
    const totCur = read(current, 'cur');
    const totCmp = comparison && read(comparison, 'cmp');
    const missing = additive ? 0 : null;
    let blankLabel = 'Unattributed';
    while (members.has(blankLabel)) blankLabel += ' (blank)';
    const rows = [...members.values()].map(member => {
      const { cur = missing, cmp = comparison ? missing : null } = member;
      const delta = cur !== null && cmp !== null ? cur - cmp : null;
      return {
        ...member,
        key: member.key || blankLabel,
        cur,
        cmp,
        delta,
        pct: delta !== null && cmp ? delta / Math.abs(cmp) : null,
        share: additive && cur !== null && totCur ? cur / totCur : null,
      };
    });
    rows.sort((a, b) => (b.cur ?? -Infinity) - (a.cur ?? -Infinity));
    return { rows, totCur, totCmp, additive };
  }

  const colorToken =
    /^--(?:bg-(?:page|elevated|surface|nested)|border-(?:quiet|default|strong|hover)|text-(?:primary|secondary|muted|decor|link)|key-figure|focus-ring|metric(?:-2)?|plan|prior|grid-line|ok|warn|bad|idle|cta-(?:fill|ink))$/;

  const channel = String.raw`(?:\d{1,3}(?:\.\d+)?|\.\d+)%?`;
  const colorValue = new RegExp(
    `^(?:#(?:[a-f\\d]{3,4}|[a-f\\d]{6}|[a-f\\d]{8})|rgba?\\(\\s*${channel}\\s*,\\s*${channel}\\s*,\\s*${channel}(?:\\s*,\\s*${channel})?\\s*\\))$`,
    'i'
  );

  const fontFamily = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,79}$/u;

  const googleFontsOrigin = 'https://fonts.googleapis.com';
  const googleFontFilesOrigin = 'https://fonts.gstatic.com';

  function isGoogleFontStylesheet(value: string): boolean {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return false;
    }
    return (
      url.origin === googleFontsOrigin &&
      !url.username &&
      !url.password &&
      !url.hash &&
      (url.pathname === '/css' || url.pathname === '/css2') &&
      !!url.searchParams.get('family') &&
      [...url.searchParams.keys()].every(key => ['family', 'display', 'subset'].includes(key))
    );
  }
  return {
    dateFilters,
    makeDashboardToday,
    dashboardPeriods,
    scorecardStatus,
    closingPlanValue,
    compareBreakdown,
    stringifySortedJson,
    seriesDateUnit,
    monthlySeriesError,
    colorToken,
    colorValue,
    fontFamily,
    googleFontsOrigin,
    googleFontFilesOrigin,
    isGoogleFontStylesheet,
  };
}

export const {
  dateFilters,
  makeDashboardToday,
  dashboardPeriods,
  stringifySortedJson,
  seriesDateUnit,
  monthlySeriesError,
  colorToken,
  colorValue,
  fontFamily,
  googleFontsOrigin,
  googleFontFilesOrigin,
  isGoogleFontStylesheet,
} = dashboardRules();
