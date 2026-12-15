import type { DashboardPage } from './dashboard-resource';
import { dashboardPeriods, dateFilters, makeDashboardToday } from './dashboard-rules';

export function buildDashboardSiteWorker([head, definition, body]: DashboardPage): string {
  return [
    'const definition = ' + JSON.stringify(definition) + ';',
    'const html = ' + JSON.stringify(head) + ' + definition + ' + JSON.stringify(body) + ';',
    worker,
  ].join('\n');
}

// This ES module is the deployment artifact. It has no dependency on NestJS or the Sites starter.
const worker = String.raw`
// The page and its query allowlist use the same definition.
const {config, connector: connectorId} = JSON.parse(definition);
const projectId = config.project.id;
const queries = Object.values(config.queries);
const periods = (${dashboardPeriods.toString()})(config.periods);
const dashboardToday = (${makeDashboardToday.toString()})(config.time_zone);
const dateFilters = ${dateFilters.toString()};
const utf8 = new TextEncoder();
// The date bounds repeat each configured date field in the request.
const maxInputBytes = 1024 + Math.max(...queries.map(({label, ...query}) =>
  utf8.encode(
    JSON.stringify([query, query.date_field, query.acquired_field, query.ordered_field])
  ).byteLength
));
const privateHeaders = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
};
const day = 86400000;

function sameJson(actual, expected) {
  if (actual === expected) return true;
  if (
    !actual ||
    !expected ||
    typeof actual !== 'object' ||
    typeof expected !== 'object' ||
    Array.isArray(actual) !== Array.isArray(expected)
  )
    return false;
  const keys = Object.keys(expected);
  return (
    keys.length === Object.keys(actual).length &&
    keys.every(key => Object.hasOwn(actual, key) && sameJson(actual[key], expected[key]))
  );
}

function parseDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(value) ? time : NaN;
}

function shiftYear(time, by) {
  const date = new Date(time);
  const month = date.getUTCMonth();
  date.setUTCFullYear(date.getUTCFullYear() + by);
  if (month !== date.getUTCMonth()) date.setUTCDate(0);
  return date.getTime();
}

function periodStart(period, end) {
  const date = new Date(end);
  const month = date.getUTCMonth();
  const lastDay = new Date(end + day).getUTCDate() === 1;
  switch (period) {
    case 'last_7_days':
      return end - 6 * day;
    case 'last_28_days':
      return end - 27 * day;
    case 'last_365_days':
      return end - 364 * day;
    case 'last_week':
      return date.getUTCDay() === 0 ? end - 6 * day : NaN;
    case 'last_year':
      return lastDay && month === 11 ? date.setUTCMonth(0, 1) : NaN;
    case 'last_quarter':
      return lastDay && month % 3 === 2 ? date.setUTCMonth(month - 2, 1) : NaN;
    case 'last_month':
      return lastDay ? date.setUTCDate(1) : NaN;
    case 'mtd':
      return date.setUTCDate(1);
    case 'ytd':
      return date.setUTCMonth(0, 1);
    default:
      return NaN;
  }
}

function monthIndex(time) {
  const date = new Date(time);
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
}

// A forecast query starts on the first day of a month. A source in forecast.source_dates can end
// up to 24 months before the anchor.
function allowsForecastDates(q, start, end) {
  if (new Date(start).getUTCDate() !== 1) return false;
  const monthEnd = new Date(end + day).getUTCDate() === 1;
  const span = monthIndex(end) - monthIndex(start);
  if (q.scope === 'cohort') return span === 35;
  if (q.months === 12) return monthEnd && span === 11;
  const fullMonths = monthEnd ? span : span - 1;
  const lag = config.forecast?.source_dates?.length ? 24 : 0;
  return fullMonths >= 23 && fullMonths <= 23 + lag;
}

function allowsDates(q, from, until) {
  const start = parseDay(from);
  const end = parseDay(until) - day;
  const today = parseDay(dashboardToday());
  if (!(start <= end && end < today)) return false;
  if (q.scope === 'trailing' || q.scope === 'cohort') return allowsForecastDates(q, start, end);
  if (q.scope === 'range') {
    const daily = q.input.date_buckets.some(bucket => bucket.unit === 'DAY');
    return (
      from.endsWith('-01-01') &&
      new Date(end).getUTCFullYear() - new Date(start).getUTCFullYear() === (daily ? 0 : 2)
    );
  }
  if (q.scope !== 'window' || (q.as_of && start !== end)) return false;
  return periods.some(period => {
    const first = periodStart(period, end);
    if (Number.isFinite(first) && (q.as_of || first === start)) return true;
    if (!['last_7_days', 'last_28_days', 'last_365_days', 'last_week'].includes(period))
      return false;
    // A prior-year comparison can shift a leap day to February 28.
    const nextYear = shiftYear(end, 1);
    return [nextYear, nextYear + day].some(currentEnd => {
      if (currentEnd >= today || shiftYear(currentEnd, -1) !== end) return false;
      const currentStart = periodStart(period, currentEnd);
      return Number.isFinite(currentStart) && (q.as_of || shiftYear(currentStart, -1) === start);
    });
  });
}

function approvedQuery(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  for (const q of queries) {
    if (input.data_mart_id !== q.data_mart_id) continue;
    const args = { ...q.input, data_mart_id: q.data_mart_id };
    if (q.scope && q.scope !== 'static') {
      if (!Array.isArray(input.filters)) continue;
      const from = input.filters.at(-2)?.value;
      const until = input.filters.at(-1)?.value;
      if (!allowsDates(q, from, until)) continue;
      const fields = q.scope === 'cohort' ? [q.acquired_field, q.ordered_field] : [q.date_field];
      args.filters = [
        ...(q.input.filters ?? []),
        ...fields.flatMap(field => dateFilters(field, from, until)),
      ];
    }
    if (sameJson(input, args)) return structuredClone(args);
  }
}

async function readInput(request) {
  if (!request.body) throw new SyntaxError();
  if (Number(request.headers.get('Content-Length')) > maxInputBytes) throw new RangeError();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let text = '';
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > maxInputBytes) throw new RangeError();
    text += decoder.decode(chunk, { stream: true });
  }
  return JSON.parse(text + decoder.decode());
}

function signInPath(url, referer) {
  let page = url.pathname === '/' ? '/' + url.search : '/';
  if (referer && URL.canParse(referer)) {
    const original = new URL(referer);
    if (original.origin === url.origin && original.pathname === '/') page = '/' + original.search;
  }
  return '/signin-with-chatgpt?return_to=' + encodeURIComponent(page);
}

const unconfirmed = {
  status: 'upstream_error',
  message: 'OWOX did not return a confirmed result. Check the Run history before trying again.',
};

// Publish only Sites connector result fields. Legacy MCP error flags are not a Sites outcome.
async function invoke(binding, action, args) {
  try {
    const raw = await binding.invoke(connectorId, action, args);
    if (
      !raw ||
      typeof raw.status !== 'string' ||
      !raw.status ||
      ['error', 'isError', 'content', 'structuredContent'].some(key => key in raw)
    )
      return unconfirmed;
    const outcome = { status: raw.status };
    if (typeof raw.requestId === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(raw.requestId))
      outcome.requestId = raw.requestId;
    if (raw.status === 'success') {
      if (!raw.result || 'message' in raw || 'retryAfterMs' in raw) return unconfirmed;
    } else {
      if (typeof raw.message !== 'string' || !raw.message) return unconfirmed;
      outcome.message = raw.message;
      if ('retryAfterMs' in raw) {
        if (!Number.isSafeInteger(raw.retryAfterMs) || raw.retryAfterMs < 0) return unconfirmed;
        outcome.retryAfterMs = raw.retryAfterMs;
      }
    }
    if ('result' in raw) {
      const result = raw.result;
      if (
        !result ||
        'error' in result ||
        ('isError' in result && !(raw.status === 'tool_error' && result.isError === true)) ||
        !Array.isArray(result.content) ||
        result.content.some(item => !item || typeof item.type !== 'string')
      )
        return unconfirmed;
      outcome.result = { content: result.content };
      if (Object.hasOwn(result, 'structuredContent'))
        outcome.result.structuredContent = result.structuredContent;
    }
    return outcome;
  } catch {
    return unconfirmed;
  }
}

function structured(result) {
  if (!result) return;
  if (Object.hasOwn(result, 'structuredContent')) return result.structuredContent;
  try {
    return JSON.parse(result.content.find(item => item.type === 'text')?.text);
  } catch {
    return;
  }
}

function json(body, status) {
  return Response.json(body, { status, headers: privateHeaders });
}

function reject(code, message, status = 'invalid_request') {
  return json({ status, message }, code);
}

function connectorResponse(outcome, url, request, dataMartId) {
  const statusCodes = {
    success: 200,
    invalid_request: 400,
    reauthentication_required: 401,
    connector_access_disabled: 403,
    tool_not_allowed: 403,
    tool_not_found: 404,
    request_context_expired: 409,
    rate_limited: 429,
    binding_unavailable: 503,
  };
  let code = Object.hasOwn(statusCodes, outcome.status) ? statusCodes[outcome.status] : 502;
  if (outcome.status === 'reauthentication_required') {
    outcome = { ...outcome, chatGPTSignInPath: signInPath(url, request.headers.get('Referer')) };
  } else if (outcome.status === 'tool_error') {
    const error = structured(outcome.result);
    if (
      ['permission_denied', 'invalid_token', 'missing_scope', 'insufficient_scope',
        'access_denied', 'project_inactive'].includes(error?.error_code)
    ) code = 403;
    if (dataMartId && error?.error_code === 'permission_denied' && error.error_scope === 'data_mart')
      outcome = { ...outcome, data_mart_id: dataMartId };
  }
  try {
    return json(outcome, code);
  } catch {
    return json(unconfirmed, 502);
  }
}

export default {
  async fetch(request, _env, ctx) {
    const url = new URL(request.url);
    const signedIn =
      request.headers.get('oai-authenticated-user-id') &&
      request.headers.get('oai-authenticated-user-email');
    if (url.pathname === '/' && request.method === 'GET') {
      if (!signedIn)
        return new Response(null, {
          status: 302,
          headers: { ...privateHeaders, Location: signInPath(url) },
        });
      return new Response(html, {
        headers: { ...privateHeaders, 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    if (url.pathname !== '/api/dashboard/query') return reject(404, 'Page not found.');
    if (request.method !== 'POST') return reject(405, 'Use POST to run a dashboard query.');
    if (request.headers.get('Origin') !== url.origin)
      return reject(403, 'Open this dashboard to load data.', 'tool_not_allowed');
    if (!signedIn)
      return connectorResponse(
        { status: 'reauthentication_required', message: 'Sign in to use your OWOX connection.' },
        url,
        request
      );
    if (
      request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
    ) {
      return reject(415, 'Send a JSON dashboard query.');
    }
    let args;
    try {
      args = approvedQuery(await readInput(request));
    } catch (error) {
      return reject(error instanceof RangeError ? 413 : 400, 'Invalid dashboard query body.');
    }
    if (!args) return reject(400, 'This query is outside the dashboard definition.');
    const binding = ctx?.props?.CONNECTORS;
    if (!binding?.invoke)
      return reject(
        503,
        'This Site has no OWOX connection for this request.',
        'binding_unavailable'
      );
    const context = await invoke(binding, 'get_project_context', {});
    if (context.status !== 'success') return connectorResponse(context, url, request);
    if (structured(context.result)?.current_project?.id !== projectId) {
      return reject(
        403,
        'This dashboard requires a connection to its OWOX project.',
        'tool_not_allowed'
      );
    }
    const outcome = await invoke(binding, 'query_data_mart', args);
    return connectorResponse(outcome, url, request, args.data_mart_id);
  },
};
`;
