/* global AbortController, CSS, clearTimeout, document, setTimeout, window */
/*! Adapted from the OWOX dashboard v1 renderer.
 * MIT License
 *
 * Copyright (c) 2026 OWOX
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
/* global dashboardUi, dashboardForecast, dateFilters, makeDashboardToday, stringifySortedJson, seriesDateUnit, dashboardPeriods, scorecardStatus, closingPlanValue, compareBreakdown */

async function withDashboardDeadline(signal, call) {
  signal.throwIfAborted();
  const timeout = 240000;
  const request = new AbortController();
  const abort = () => request.abort(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => {
    request.abort(Error('The OWOX request timed out. Check the Run history before you retry.'));
  }, timeout);
  try {
    // A host can ignore cancellation and leave its promise pending.
    const cancelled = new Promise((_, reject) => {
      request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true });
    });
    return await Promise.race([cancelled, call({ signal: request.signal, timeout })]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}

// Resolves after the time or when the signal aborts.
function dashboardPause(milliseconds, signal) {
  return new Promise(resolve => {
    if (!(milliseconds > 0) || signal.aborted) return void resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    signal.addEventListener('abort', done, { once: true });
  });
}

// Each person who can change the page can write to its shared run log, so the page reads the
// document of a viewer as untrusted data: known fields only, each with its type and a size limit.
function cleanDashboardRuns(doc) {
  const text = (value, max = 300) => (typeof value === 'string' ? value.slice(0, max) : '');
  const number = value => (typeof value === 'number' && isFinite(value) ? value : undefined);
  const by = text(doc?.by, 200);
  if (!by || !Array.isArray(doc.runs)) return [];
  return doc.runs.slice(0, 10).flatMap(run => {
    const at = Date.parse(text(run?.at, 40));
    if (isNaN(at) || !Array.isArray(run.calls)) return [];
    return {
      at: new Date(at).toISOString(),
      trigger: text(run.trigger, 40),
      by,
      calls: run.calls.slice(0, 300).flatMap(call =>
        ['ok', 'error', 'cache'].includes(call?.status)
          ? {
              key: text(call.key),
              label: text(call.label),
              server: text(call.server),
              tool: text(call.tool),
              status: call.status,
              code: text(call.code, 64),
              message: text(call.message),
              rows: number(call.rows),
              ms: number(call.ms),
              retried: call.retried === true,
              sourceUpdatedAt: text(call.sourceUpdatedAt, 40),
              input: text(call.input, 20000),
            }
          : []
      ),
    };
  });
}

// Line two of the header: how many queries of the page loaded and what the next click costs.
// The cost is always shown: on a reopened copy, Refresh data is the first action that uses runs.
function dashboardProgressText(cost, loadedSecs) {
  const queries = n => `${n} quer${n === 1 ? 'y' : 'ies'}`;
  const runs = n => `${cost.unset ? 'up to ' : ''}${n} MCP Query Run${n === 1 ? '' : 's'}`;
  const status = cost.tried
    ? `${cost.loaded} of ${queries(cost.total)} loaded` +
      (loadedSecs === undefined ? '' : ` in ${loadedSecs} s`)
    : 'Not loaded yet';
  return `${status} · ${cost.tried && cost.missing ? 'retry' : 'refresh'} uses ${runs(cost.n)}`;
}

// Links into the page. Only a plain #name of ASCII letters, digits and hyphens passes between the
// URL of a Claude Artifact and the page, so a tab is #<tab> and a block is #<tab>--<block>.
// claude.ai keeps a few names for itself; a tab with one of them gets a tab- prefix.
const reservedAnchor = /^(settings|sidebar|customize|upgrade|downloads|comment-.*)$/;
function dashboardSlug(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 48)
    .replace(/^-+|-+$/g, '');
}
// A block without its own ID is named by its place on the tab, as the page names it.
function dashboardAnchors(pages) {
  const used = new Set();
  const claim = name => {
    let out = name;
    for (let n = 2; used.has(out); n++) out = `${name}-${n}`;
    used.add(out);
    return out;
  };
  return pages.map((p, i) => {
    let tab = dashboardSlug(p.title) || `tab-${i + 1}`;
    if (reservedAnchor.test(tab)) tab = `tab-${tab}`;
    tab = claim(tab);
    const blocks = Object.create(null);
    (p.components || []).forEach((c, j) => {
      const id = c.id || `${p.id || p.title}-${j}`;
      blocks[id] = claim(`${tab}--${(c.id && dashboardSlug(c.id)) || `block-${j + 1}`}`);
    });
    return { tab, blocks };
  });
}
function dashboardFindAnchor(anchors, hash) {
  const name = String(hash || '').replace(/^#/, '');
  if (!name) return null;
  for (let page = 0; page < anchors.length; page++) {
    if (anchors[page].tab === name) return { page, block: null };
    for (const [block, anchor] of Object.entries(anchors[page].blocks))
      if (anchor === name) return { page, block };
  }
  return null;
}
// Where a change of address leads: an empty hash is the first tab, as when the page opened without
// one, and an unknown name leads nowhere.
function dashboardRouteTarget(anchors, hash) {
  if (!String(hash || '').replace(/^#/, '')) return { page: 0, block: null };
  return dashboardFindAnchor(anchors, hash);
}

// Table rows in the chosen order. Empty cells stay at the bottom in both directions, equal values
// keep their order, and text compares the numbers inside it as numbers.
function dashboardSortRows(rows, value, dir) {
  const empty = v => v == null || v === '' || (typeof v === 'number' && !isFinite(v));
  return rows
    .map((row, i) => ({ row, i, v: value(row) }))
    .sort((a, b) => {
      if (empty(a.v) || empty(b.v)) return empty(a.v) - empty(b.v) || a.i - b.i;
      const d =
        typeof a.v === 'number' && typeof b.v === 'number'
          ? a.v - b.v
          : String(a.v).localeCompare(String(b.v), undefined, { numeric: true });
      return dir * d || a.i - b.i;
    })
    .map(x => x.row);
}

// Reads go out a few at a time. A failure that can pass usually shows that the connector path is
// overloaded for a short time. The queue then waits, goes on two at a time and widens again after
// four answers.
function createDashboardPace(max) {
  let limit = max;
  let gate = Promise.resolve();
  let streak = 0;
  let busy = 0;
  const waiting = [];
  const wake = () => {
    while (busy < limit && waiting.length) {
      busy++;
      waiting.shift()();
    }
  };
  return {
    async enter() {
      await new Promise(resolve => {
        waiting.push(resolve);
        wake();
      });
      for (let seen; seen !== gate; ) {
        seen = gate;
        await seen;
      }
    },
    leave(answered) {
      busy--;
      if (answered && ++streak >= 4 && limit < max) {
        limit++;
        streak = 0;
      }
      wake();
    },
    slow(wait, signal) {
      streak = 0;
      limit = Math.min(limit, 2);
      const pause = dashboardPause(Math.min(Math.max(4000, wait || 0), 60000), signal);
      gate = Promise.all([gate, pause]);
    },
  };
}

async function readDashboardCalls(calls, active, read, parallel = 4) {
  const pending = calls.entries();
  async function readNext() {
    while (active()) {
      const next = pending.next();
      if (next.done) return;
      const [key, call] = next.value;
      await read(key, call);
    }
  }
  await Promise.all(Array.from({ length: Math.min(parallel, calls.size) }, readNext));
}

// The viewer's own storage. A sandboxed host frame can block it, so each call can fail.
dashboardUi.browserStore = function (key) {
  return {
    read() {
      try {
        return JSON.parse(window.localStorage.getItem(key) ?? 'null');
      } catch {
        return null;
      }
    },
    write(value) {
      try {
        if (value === null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, JSON.stringify(value));
        return true;
      } catch {
        return false;
      }
    },
  };
};

const isSnap = m => m.kind === 'snapshot';
const flat = m => m.kind === 'ratio' || isSnap(m);

function createDashboardReader(CFG, app, session, onChange, log, startPage = 0) {
  const TOOL = 'query_data_mart';
  const TZ = CFG.time_zone || 'UTC';
  const QUERIES = CFG.queries || {};
  const METRICS = CFG.metrics || {};
  const PAGES = CFG.pages || [];
  // A link to a tab or a block opens on its tab.
  let activePage = startPage > 0 && startPage < PAGES.length ? startPage : 0;
  const isStatic = qid => ((QUERIES[qid] || {}).scope || 'static') === 'static';
  const COMPONENTS = Object.create(null);
  PAGES.forEach(p =>
    (p.components || []).forEach((c, i) => {
      c.id = c.id || `${p.id || p.title}-${i}`;
      COMPONENTS[c.id] = c;
    })
  );

  // ---------- dates (ISO day strings, UTC math) ----------
  const D = {
    parse(s) {
      return new Date(s + 'T00:00:00Z');
    },
    iso(d) {
      return d.toISOString().slice(0, 10);
    },
    add(s, n) {
      const d = D.parse(s);
      d.setUTCDate(d.getUTCDate() + n);
      return D.iso(d);
    },
    year(s) {
      return +s.slice(0, 4);
    },
    month(s) {
      return +s.slice(5, 7);
    },
    monthKey(s) {
      return s.slice(0, 7);
    },
    dim(y, m) {
      return new Date(Date.UTC(y, m, 0)).getUTCDate();
    },
    ymd(y, m, d) {
      return `${y}-${String(m).padStart(2, '0')}-${String(Math.min(d, D.dim(y, m))).padStart(2, '0')}`;
    },
    shiftYears(s, n) {
      return D.ymd(D.year(s) + n, D.month(s), +s.slice(8, 10));
    },
    diff(a, b) {
      return Math.round((D.parse(b) - D.parse(a)) / 864e5);
    },
    today: makeDashboardToday(TZ),
  };
  const { toDay } = dashboardUi;
  // ---------- forecast ----------
  const FCFG = CFG.forecast;
  const forecastCore = dashboardForecast(toDay);
  const forecastTypes = new Set([
    'forecast_levers',
    'forecast_cards',
    'forecast_chart',
    'forecast_assumptions',
  ]);
  const forecastQueryIds = FCFG
    ? [
        ...new Set([
          ...Object.values(FCFG.baselines).flatMap(baseline => baseline.query ?? []),
          ...(FCFG.source_dates ?? []).map(source => source.query),
        ]),
      ]
    : [];
  const forecastOnly =
    Boolean(FCFG) &&
    !Object.keys(METRICS).length &&
    PAGES.every(p =>
      p.components.every(c => forecastTypes.has(c.type) || c.type === 'data' || c.type === 'notes')
    );
  // ---------- periods ----------
  const PERIODS = {
    ytd: {
      label: 'Year to date',
      win(a) {
        const y = D.year(a);
        return {
          cur: [`${y}-01-01`, a],
          cmp: [`${y - 1}-01-01`, D.shiftYears(a, -1)],
          cmpLabel: 'same dates last year',
          cmpShort: 'last year',
        };
      },
    },
    mtd: {
      label: 'Month to date',
      win(a) {
        const s = a.slice(0, 8) + '01';
        return {
          cur: [s, a],
          cmp: [D.shiftYears(s, -1), D.shiftYears(a, -1)],
          cmpLabel: 'same dates last year',
          cmpShort: 'last year',
        };
      },
    },
    last_7_days: {
      label: 'Last 7 days',
      win(a) {
        return {
          cur: [D.add(a, -6), a],
          cmp: [D.add(a, -13), D.add(a, -7)],
          cmpLabel: 'the 7 days before',
          cmpShort: 'prior 7 days',
        };
      },
    },
    last_28_days: {
      label: 'Last 28 days',
      win(a) {
        return {
          cur: [D.add(a, -27), a],
          cmp: [D.add(a, -55), D.add(a, -28)],
          cmpLabel: 'the 28 days before',
          cmpShort: 'prior 28 days',
        };
      },
    },
    last_365_days: {
      label: 'Last 365 days',
      win(a) {
        return {
          cur: [D.add(a, -364), a],
          cmp: [D.add(a, -729), D.add(a, -365)],
          cmpLabel: 'the 365 days before',
          cmpShort: 'prior 365 days',
        };
      },
    },
    last_week: {
      label: 'Last full week',
      win(a) {
        const dow = (D.parse(a).getUTCDay() + 6) % 7;
        const end = dow === 6 ? a : D.add(a, -dow - 1);
        return {
          cur: [D.add(end, -6), end],
          cmp: [D.add(end, -13), D.add(end, -7)],
          cmpLabel: 'the week before',
          cmpShort: 'prior week',
        };
      },
    },
    last_month: {
      label: 'Last full month',
      win(a) {
        let y = D.year(a),
          m = D.month(a);
        if (+a.slice(8, 10) !== D.dim(y, m)) {
          m -= 1;
          if (!m) {
            m = 12;
            y -= 1;
          }
        }
        const s = D.ymd(y, m, 1),
          e = D.ymd(y, m, 31);
        return {
          cur: [s, e],
          cmp: [D.shiftYears(s, -1), D.ymd(y - 1, m, 31)],
          cmpLabel: 'the same month last year',
          cmpShort: 'last year',
        };
      },
    },
    last_year: {
      label: 'Last full year',
      win(a) {
        const y = a === `${D.year(a)}-12-31` ? D.year(a) : D.year(a) - 1;
        return {
          cur: [`${y}-01-01`, `${y}-12-31`],
          cmp: [`${y - 1}-01-01`, `${y - 1}-12-31`],
          cmpLabel: 'the year before',
          cmpShort: 'year before',
        };
      },
    },
    last_quarter: {
      label: 'Last full quarter',
      win(a) {
        let y = D.year(a),
          q = Math.ceil(D.month(a) / 3);
        const qEnd = D.ymd(y, q * 3, 31);
        if (a !== qEnd) {
          q -= 1;
          if (!q) {
            q = 4;
            y -= 1;
          }
        }
        const s = D.ymd(y, q * 3 - 2, 1),
          e = D.ymd(y, q * 3, 31);
        return {
          cur: [s, e],
          cmp: [D.ymd(y - 1, q * 3 - 2, 1), D.ymd(y - 1, q * 3, 31)],
          cmpLabel: 'the same quarter last year',
          cmpShort: 'last year',
        };
      },
    },
  };
  const periodKeys = dashboardPeriods(CFG.periods).filter(k => PERIODS[k]);
  let period =
    CFG.periods && CFG.periods.default && PERIODS[CFG.periods.default]
      ? CFG.periods.default
      : periodKeys[0];
  // What a period is compared with. Each period has its own default (the 7 days before, the same month last year);
  // the viewer can switch to "the period before" or "the same period last year" for any period that has both.
  let compare =
    CFG.periods && /^(previous|last_year)$/.test(CFG.periods.compare || '')
      ? CFG.periods.compare
      : null;
  function winOf(key, a) {
    const w = PERIODS[key].win(a);
    const own = w.cmpShort === 'last year' ? 'last_year' : 'previous';
    if (!compare || compare === own) return w;
    if (compare === 'last_year') {
      if (key === 'last_year') return w;
      return Object.assign({}, w, {
        cmp: [D.shiftYears(w.cur[0], -1), D.shiftYears(w.cur[1], -1)],
        cmpLabel: 'the same dates last year',
        cmpShort: 'last year',
      });
    }
    const y = D.year(w.cur[0]),
      m = D.month(w.cur[0]);
    if (key === 'last_month' || key === 'mtd') {
      const py = m === 1 ? y - 1 : y,
        pm = m === 1 ? 12 : m - 1;
      const end = key === 'mtd' ? D.ymd(py, pm, +w.cur[1].slice(8, 10)) : D.ymd(py, pm, 31);
      return Object.assign({}, w, {
        cmp: [D.ymd(py, pm, 1), end],
        cmpLabel: key === 'mtd' ? 'the same days of the month before' : 'the month before',
        cmpShort: 'prior month',
      });
    }
    if (key === 'last_quarter') {
      const py = m <= 3 ? y - 1 : y,
        pm = m <= 3 ? 10 : m - 3;
      return Object.assign({}, w, {
        cmp: [D.ymd(py, pm, 1), D.ymd(py, pm + 2, 31)],
        cmpLabel: 'the quarter before',
        cmpShort: 'prior quarter',
      });
    }
    return w; // year to date has no "period before" of the same kind: it stays on last year
  }
  let anchor = null;
  const store = Object.create(null);
  // The loaded range covers every period and its comparison: from Jan 1 two years before the anchor's year.
  function rangeOf(a) {
    return [`${D.year(a) - 2}-01-01`, a];
  }
  // A daily series over ~3 years passes the 1,000-row limit, so it is read as one call per calendar year.
  function rangeChunks(q, a) {
    const daily = ((q.input || {}).date_buckets || []).some(b => b.unit === 'DAY');
    const [from, to] = rangeOf(a);
    if (!daily) return [[from, to]];
    const out = [];
    for (let y = D.year(from); y <= D.year(to); y++)
      out.push([`${y}-01-01`, y === D.year(to) ? to : `${y}-12-31`]);
    return out;
  }
  const chunkKeys = qid => {
    const q = QUERIES[qid];
    if (!q || q.scope !== 'range' || !anchor) return [qid];
    const n = rangeChunks(q, anchor).length;
    return n === 1 ? [qid] : Array.from({ length: n }, (_, i) => `${qid}~${i}`);
  };
  // An as_of query reads one day, the period's last: OWOX returns a snapshot (ARR, customers, a balance)
  // as it stood then, instead of a sum over the period's days.
  function withDateFilter(input, field, w, asOf) {
    return {
      ...input,
      filters: [
        ...(input.filters ?? []),
        ...dateFilters(field, asOf ? w[1] : w[0], D.add(w[1], 1)),
      ],
    };
  }
  // A window needs its comparison only when a visible component or the summary uses it.
  function neededQueries() {
    const need = new Map();
    const add = (ref, comparison = false) => {
      if (ref) need.set(ref.query, comparison || need.get(ref.query) === true);
    };
    const valueOf = m => m?.static || m?.window || m?.series;
    for (const id of CFG.anchor ? CFG.summary_metrics || [] : []) {
      const m = METRICS[id];
      add(valueOf(m), true);
      add(m?.plan);
    }
    for (const c of PAGES[activePage].components) {
      switch (c.type) {
        case 'scorecards':
          for (const id of c.metrics) {
            const m = METRICS[id];
            add(valueOf(m), true);
            add(m?.series);
            add(m?.plan);
          }
          break;
        case 'plan_vs_fact':
        case 'trend': {
          const m = METRICS[c.metric];
          add(m?.series);
          add(m?.plan);
          if (c.type === 'plan_vs_fact') add(valueOf(m));
          break;
        }
        case 'breakdown':
          add(c, true);
          break;
        case 'waterfall':
        case 'table':
          add(COMPONENTS[c.from], true);
          break;
        case 'forecast_levers':
        case 'forecast_cards':
        case 'forecast_chart':
        case 'forecast_assumptions':
          for (const query of forecastQueryIds) add({ query });
          break;
        case 'drivers':
          for (const id of c.from) {
            const b = COMPONENTS[id];
            add(b, true);
            const m = METRICS[b?.metric];
            if (!m || b.ratio || isStatic(b.query)) continue;
            if (m.plan) {
              add(m.plan);
              add(valueOf(m));
              if (!flat(m)) add(m.series);
            }
            if (CFG.primary_metric && CFG.primary_metric !== b.metric)
              for (const factor of m.to_primary?.multiply || []) add(valueOf(METRICS[factor]));
          }
          break;
      }
    }
    if (need.size) add(CFG.anchor);
    return need;
  }
  // The last complete day of a date column. A day from today on is still being written.
  function lastCompleteDay(table, field) {
    let max = null;
    for (const row of table.rows) {
      const day = toDay(row[field]);
      if (day && (!max || day > max)) max = day;
    }
    if (!max) return null;
    const today = D.today();
    return max >= today ? D.add(today, -1) : max;
  }
  // One entry for each forecast source: undefined before its query returns, null without a usable date.
  function forecastSourceDays() {
    return (FCFG.source_dates ?? []).map(source => {
      const table = store[source.query]?.table;
      return table ? lastCompleteDay(table, source.value) : undefined;
    });
  }
  function forecastWindow() {
    if (!FCFG || !anchor) return null;
    const days = forecastSourceDays();
    if (days.includes(undefined)) return null;
    return forecastCore.forecastWindow(anchor, days.filter(Boolean));
  }
  // trailing: 24 months to the anchor, or the 12-month window itself. cohort: 36 months to the
  // anchor on both the acquisition date and the order date.
  function forecastInput(q, base, win) {
    if (q.scope === 'trailing') {
      const months = q.months ?? 24;
      const from = forecastCore.addMonths(win.to, 1 - months) + '-01';
      const to = months === 12 ? D.ymd(+win.to.slice(0, 4), +win.to.slice(5, 7), 31) : anchor;
      return withDateFilter(base, q.date_field, [from, to]);
    }
    const range = [forecastCore.cohortStart(anchor) + '-01', anchor];
    return withDateFilter(withDateFilter(base, q.acquired_field, range), q.ordered_field, range);
  }
  // With estimate, a forecast call gets an approximate window before its sources return.
  function plannedCalls(estimate = false) {
    const calls = [];
    const need = neededQueries();
    Object.entries(QUERIES).forEach(([qid, q]) => {
      if (!need.has(qid)) return;
      const base = { ...q.input, data_mart_id: q.data_mart_id };
      const scope = q.scope || 'static';
      if (scope === 'static') calls.push({ key: qid, qid, input: base });
      else if (!anchor) return;
      else if (scope === 'range') {
        const ch = rangeChunks(q, anchor);
        ch.forEach((w, i) =>
          calls.push({
            key: ch.length === 1 ? qid : `${qid}~${i}`,
            qid,
            input: withDateFilter(base, q.date_field, w),
          })
        );
      } else if (scope === 'trailing' || scope === 'cohort') {
        const win = forecastWindow();
        if (win) calls.push({ key: qid, qid, input: forecastInput(q, base, win) });
        else if (estimate)
          calls.push({
            key: qid,
            qid,
            input: forecastInput(q, base, forecastCore.forecastWindow(anchor)),
            estimated: true,
          });
      } else if (scope === 'window') {
        const w = winOf(period, anchor);
        calls.push({
          key: `${qid}@cur`,
          qid,
          input: withDateFilter(base, q.date_field, w.cur, q.as_of),
        });
        if (need.get(qid))
          calls.push({
            key: `${qid}@cmp`,
            qid,
            input: withDateFilter(base, q.date_field, w.cmp, q.as_of),
          });
      }
    });
    return calls;
  }

  const cache = new Map();
  // The copy of the last load stays in this browser for cache_hours, under the ID of the viewer.
  // The page opens it only after the host confirms the connection and names the viewer.
  const copyAge = (CFG.cache_hours ?? 12) * 3600e3;
  const inCopy = record => Array.isArray(record?.table?.rows) && Date.now() - record.at < copyAge;
  let viewer;
  const viewerStore = name =>
    viewer
      ? dashboardUi.browserStore(`owox-dashboard:${viewer}:${CFG.project.id}:${CFG.title}:${name}`)
      : null;
  function saveCopy() {
    const reads = [...cache].filter(([, record]) => inCopy(record));
    viewerStore('rows')?.write(
      reads.length
        ? { reads: Object.fromEntries(reads.map(([key, { table, at }]) => [key, { table, at }])) }
        : null
    );
  }
  function openCopy(id) {
    if (viewer || typeof id !== 'string' || !id) return;
    viewer = id;
    if (!copyAge) viewerStore('advice').write(null);
    for (const [key, record] of Object.entries(viewerStore('rows').read()?.reads || {}))
      if (inCopy(record) && !cache.has(key))
        cache.set(key, { table: record.table, error: null, at: record.at, copied: true });
    saveCopy();
  }
  async function connect(signal = session.signal) {
    if (app.beforeLoad)
      openCopy(await withDashboardDeadline(signal, options => app.beforeLoad(options.signal)));
  }
  const deniedMarts = new Map();
  const cachedRead = (key, call) => deniedMarts.get(call.input.data_mart_id) || cache.get(key);
  const activity = { busy: false, refreshing: false, started: 0, total: 0, answered: 0 };
  let run;
  let pauseReason, problem;
  const distinct = calls => new Map(calls.map(call => [stringifySortedJson(call.input), call]));
  function expectedFields(qid) {
    const expected = new Set();
    for (const m of Object.values(METRICS)) {
      for (const ref of [m.static, m.series, m.window, m.plan]) {
        if (ref?.query !== qid) continue;
        if (ref.date) expected.add(ref.date);
        if (ref.value) expected.add(ref.value);
        for (const field of [...(ref.numerator || []), ...(ref.denominator || [])])
          expected.add(field.replace(/^-/, ''));
      }
    }
    for (const c of Object.values(COMPONENTS)) {
      if (c.type === 'breakdown' && c.query === qid)
        [c.dimension, c.value, c.target_value]
          .filter(Boolean)
          .forEach(field => expected.add(field));
    }
    if (CFG.anchor?.query === qid) expected.add(CFG.anchor.value || CFG.anchor.date_field);
    for (const ref of [...Object.values(FCFG?.baselines ?? {}), ...(FCFG?.source_dates ?? [])]) {
      if (ref.query !== qid) continue;
      if (ref.date) expected.add(ref.date);
      if (typeof ref.value === 'string') expected.add(ref.value);
    }
    return expected;
  }

  function syncView() {
    for (const key of Object.keys(store)) delete store[key];
    const fill = () => {
      for (const call of plannedCalls()) {
        const response = cachedRead(stringifySortedJson(call.input), call);
        if (response) store[call.key] = response;
      }
    };
    fill();
    // The anchor and the forecast window come from the static queries of the first pass.
    if (!anchor) computeAnchor();
    fill();
    onChange();
  }

  // With an unknown anchor, the upper bound counts every planned key before deduplication.
  function budget() {
    const unset = Boolean(CFG.anchor && !anchor);
    let raw;
    if (unset) anchor = D.today();
    try {
      raw = plannedCalls(true);
    } finally {
      if (unset) anchor = null;
    }
    const calls = distinct(raw);
    const missing = [...calls].filter(([key, call]) => !cachedRead(key, call)?.table);
    // An estimated call waits for its sources. The sources decide if a read is necessary.
    const untried = missing.some(
      ([key, call]) =>
        !call.estimated &&
        !cachedRead(key, call) &&
        (!unset || (QUERIES[call.qid].scope ?? 'static') === 'static')
    );
    return {
      n: unset ? raw.length : missing.length || calls.size,
      total: calls.size,
      loaded: calls.size - missing.length,
      // A load of this page already ran: a missing read now needs a retry.
      tried: [...calls].some(([key, call]) => cachedRead(key, call)),
      missing: missing.length > 0,
      untried,
      unset,
    };
  }

  const pace = createDashboardPace(CFG.max_parallel_queries ?? 4);
  const canPass = error => error?.soft === true && !error.clearRows;
  async function callHost(signal, call, firstTry = false) {
    try {
      return await withDashboardDeadline(signal, call);
    } catch (error) {
      if (!signal.aborted && !(firstTry && canPass(error)))
        pauseReason ??= error?.message ? error : Error('The host did not confirm the request.');
      throw error;
    }
  }

  function logCall(call, entry) {
    const which = call.key.split('@')[1];
    run.calls.push({
      key: call.key,
      label:
        (QUERIES[call.qid].label || call.qid) +
        (which ? (which === 'cur' ? ' · this period' : ' · comparison') : ''),
      server: CFG.connector || 'OWOX',
      tool: TOOL,
      input: JSON.stringify(call.input, null, 2),
      afterMs: Date.now() - run.startedAt,
      ...entry,
    });
  }

  async function readCall(call, signal, wanted = () => !pauseReason) {
    const martId = call.input.data_mart_id;
    const key = stringifySortedJson(call.input);
    if (cache.get(key)?.table) return cache.get(key);
    let took;
    let retried = false;
    const note = entry => {
      activity.answered++;
      logCall(call, { ms: took, ...(retried && { retried }), ...entry });
    };
    const send = firstTry => {
      const started = Date.now();
      return callHost(
        signal,
        options => app.callServerTool({ name: TOOL, arguments: call.input }, options),
        firstTry
      ).finally(() => (took = Date.now() - started));
    };
    let answered = false;
    let stored = false;
    await pace.enter();
    try {
      if (!wanted()) return;
      let result;
      try {
        result = await send(true);
      } catch (error) {
        if (signal.aborted || !canPass(error)) throw error;
        // The page sends a read that failed this way one more time, later.
        pace.slow(error.retryAfterMs, signal);
        pace.leave(false);
        await dashboardPause(5000 + Math.random() * 3000, signal);
        await pace.enter();
        // During the wait the page can pause and OWOX can deny the Data Mart. When the viewer
        // opens another tab, the read stays untried.
        if (pauseReason || deniedMarts.has(martId)) throw error;
        if (!wanted()) return;
        retried = true;
        result = await send(false);
      }
      if (signal.aborted) return;
      answered = true;
      const table = dashboardUi.extractTable(
        result,
        call.input.data_mart_id,
        expectedFields(call.qid),
        QUERIES[call.qid].scope === 'cohort'
      );
      if (deniedMarts.has(martId)) {
        activity.total--;
        return deniedMarts.get(martId);
      }
      const record = { table, error: null, at: Date.now() };
      cache.set(key, record);
      stored = true;
      note({ status: 'ok', rows: table.rows.length, sourceUpdatedAt: table.updated });
      return record;
    } catch (error) {
      if (signal.aborted) return;
      const message = String(error?.message || 'The host declined the request.').slice(0, 240);
      // A request that the host did not answer can succeed on the next try.
      const failed = { table: null, error: { message, retry: !answered && !error?.clearRows } };
      if (error?.deniedDataMart === martId) {
        deniedMarts.set(martId, failed);
        for (const [readKey, record] of cache)
          if (record.table?.mart.id === martId) cache.delete(readKey);
        if (CFG.anchor && QUERIES[CFG.anchor.query].data_mart_id === martId) anchor = null;
      }
      cache.set(key, failed);
      const code = typeof error?.reason === 'string' && error.reason.slice(0, 64);
      note({ status: 'error', ...(code && { code }), message });
      throw error;
    } finally {
      pace.leave(stored);
    }
  }

  function dropRows(error) {
    cache.clear();
    viewerStore('rows')?.write(null);
    deniedMarts.clear();
    anchor = null;
    log.clear();
    pauseReason = error;
  }

  let copyOpened = !copyAge || !app.beforeLoad;
  async function loadPage(refresh = false, trigger = 'open') {
    if (activity.busy || session.signal.aborted || !app.getHostCapabilities()?.serverTools) return;
    const cost = budget();
    if (!cost.n || (copyOpened && !refresh && (!cost.untried || pauseReason))) return;
    if (refresh) trigger = cost.missing ? 'retry' : 'refresh';
    copyOpened = true;
    const page = activePage;
    const batch = new AbortController();
    const signal = batch.signal;
    const closeBatch = () => batch.abort(session.signal.reason);
    session.signal.addEventListener('abort', closeBatch, { once: true });
    activity.busy = true;
    activity.refreshing = refresh;
    pauseReason = undefined;
    problem = undefined;
    run = { trigger, startedAt: Date.now(), calls: [] };
    Object.assign(activity, { started: run.startedAt, total: 0, answered: 0, loaded: undefined });
    const reload = refresh && !cost.missing;
    if (refresh)
      for (const qid of neededQueries().keys()) deniedMarts.delete(QUERIES[qid].data_mart_id);
    if (reload) {
      for (const key of distinct(plannedCalls()).keys()) cache.delete(key);
      anchor = null;
    }
    function fail(error) {
      if (signal.aborted) return;
      if (error?.clearRows || dashboardUi.isAccessError(error)) {
        // Ignore late successes from this batch after the viewer loses access.
        batch.abort();
        dropRows(error);
      } else if (page === activePage) {
        problem ??= error;
      }
      syncView();
    }
    syncView();
    try {
      if (app.beforeLoad)
        openCopy(await callHost(signal, options => app.beforeLoad(options.signal)));
      if (signal.aborted || page !== activePage) return;
      syncView();
      let anchorKey;
      if (CFG.anchor && !anchor) {
        const call = plannedCalls().find(call => call.qid === CFG.anchor.query);
        if (!call) throw Error('The dashboard date anchor needs a static query.');
        anchorKey = stringifySortedJson(call.input);
        if (refresh || !cachedRead(anchorKey, call)?.error) {
          activity.total++;
          try {
            const response = await readCall(call, signal);
            if (signal.aborted) return;
            store[call.key] = response;
            computeAnchor();
            if (!anchor) {
              const error = Error(
                'The date anchor returned no usable date. Period queries were skipped.'
              );
              cache.set(anchorKey, { table: null, error });
              throw error;
            }
          } catch (error) {
            fail(error);
          }
        }
      }
      if (signal.aborted || page !== activePage) return;
      const active = () => !pauseReason && !signal.aborted && page === activePage;
      const tried = new Set();
      // The forecast queries get their dates from the static queries of an earlier round.
      while (active()) {
        const planned = [...distinct(plannedCalls())].filter(([key]) => !tried.has(key));
        if (!planned.length) break;
        for (const [key, call] of planned) {
          tried.add(key);
          const { table, copied } = cache.get(key) ?? {};
          if (copied && table && !reload)
            logCall(call, {
              status: 'cache',
              rows: table.rows.length,
              sourceUpdatedAt: table.updated,
            });
        }
        const calls = new Map(
          planned.filter(([key, call]) => {
            if (key === anchorKey || (!anchor && !isStatic(call.qid))) return false;
            const record = cache.get(key);
            return reload || !record || (refresh && !record.table);
          })
        );
        activity.total += calls.size;
        await readDashboardCalls(
          calls,
          active,
          async (key, call) => {
            if (deniedMarts.has(call.input.data_mart_id)) {
              activity.total--;
              return;
            }
            if (reload) cache.delete(key);
            try {
              await readCall(call, signal, active);
              if (!signal.aborted) syncView();
            } catch (error) {
              fail(error);
            }
          },
          CFG.max_parallel_queries
        );
      }
    } catch (error) {
      fail(error);
    } finally {
      session.signal.removeEventListener('abort', closeBatch);
      if (!session.signal.aborted) {
        saveCopy();
        activity.busy = false;
        activity.refreshing = false;
        const runs = run.calls.filter(call => call.status !== 'cache').length;
        if (runs) {
          activity.loaded = {
            at: Date.now(),
            secs: Math.round((Date.now() - run.startedAt) / 1000),
            runs,
          };
          log.add({
            at: new Date(run.startedAt).toISOString(),
            trigger: run.trigger,
            by: viewer ?? null,
            calls: run.calls,
          });
        }
        if (!signal.aborted && page !== activePage) await select();
        else syncView();
      }
    }
  }

  let waiting;
  function select({
    page = activePage,
    period: nextPeriod = period,
    compare: nextCompare = compare,
  } = {}) {
    const trigger =
      page !== activePage
        ? 'tab'
        : nextPeriod !== period || nextCompare !== compare
          ? 'period'
          : (waiting ?? 'open');
    activePage = page;
    period = nextPeriod;
    compare = nextCompare;
    waiting = activity.busy ? trigger : undefined;
    if (!activity.busy) problem = undefined;
    syncView();
    return loadPage(false, trigger);
  }

  function inputOf(qid, which) {
    const q = QUERIES[qid];
    const scope = q.scope ?? 'static';
    if (scope === 'static') return q.input;
    if (!anchor) return null;
    if (scope === 'range') return withDateFilter(q.input, q.date_field, rangeOf(anchor));
    if (scope === 'window')
      return withDateFilter(q.input, q.date_field, winOf(period, anchor)[which], q.as_of);
    const win = forecastWindow();
    return win && forecastInput(q, q.input, win);
  }

  function computeAnchor() {
    const table = CFG.anchor && store[CFG.anchor.query]?.table;
    const day = table && lastCompleteDay(table, CFG.anchor.value || CFG.anchor.date_field);
    if (day) anchor = day;
  }

  return {
    D,
    PERIODS,
    periodKeys,
    COMPONENTS,
    store,
    activity,
    isStatic,
    rangeOf,
    chunkKeys,
    winOf,
    budget,
    select,
    loadPage,
    connect,
    viewerStore,
    inputOf,
    forecast: {
      core: forecastCore,
      types: forecastTypes,
      queryIds: forecastQueryIds,
      only: forecastOnly,
      window: forecastWindow,
      sourceDays: forecastSourceDays,
    },
    get anchor() {
      return anchor;
    },
    get period() {
      return period;
    },
    get activePage() {
      return activePage;
    },
    get cachedReads() {
      return cache.values();
    },
    get copiedAt() {
      const times = Object.values(store).flatMap(record => (record.copied ? record.at : []));
      return times.length ? Math.min(...times) : null;
    },
    // The age of the page is the age of its oldest read, not of the newest read in the view.
    get loadedAt() {
      const times = Object.values(store).flatMap(record =>
        record.table && !record.copied && record.at ? record.at : []
      );
      return times.length ? Math.min(...times) : null;
    },
    get error() {
      return (
        pauseReason ||
        problem ||
        (!anchor && CFG.anchor ? store[CFG.anchor.query]?.error : undefined)
      );
    },
  };
}

function dashboardSourceUrl(origin, projectId, martId, field) {
  const base = `${origin}/ui/${encodeURIComponent(projectId)}/data-marts/${encodeURIComponent(martId)}/data-setup`;
  return field ? `${base}?field=${encodeURIComponent(field)}` : base;
}

dashboardUi.mountDashboard = function (mount, CFG, app, session, publicOrigin) {
  const SERVER = CFG.connector || 'OWOX';

  const PROJECT = CFG.project || {};
  const TZ = CFG.time_zone || 'UTC';
  const LOCALE = CFG.locale || 'en-US';
  const CURRENCY = CFG.currency || 'USD';
  const QUERIES = CFG.queries || {};
  const METRICS = CFG.metrics || {};
  const PAGES = CFG.pages || [];
  // ---------- small helpers ----------
  const $ = id => mount.querySelector('#' + CSS.escape(id));
  const refreshButton = $('refresh');
  const refreshLabel = refreshButton.textContent;
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const NS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs) => {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    return n;
  };
  const isNum = v => typeof v === 'number' && isFinite(v);

  // ---------- run log: who loaded the data, when, and the exact queries ----------
  // On a Claude Artifact the viewers of the page share the log. The storage of the page has a
  // document limit, so each viewer keeps their last runs in one document. A viewer who cannot
  // write to it keeps a local log.
  let localRuns = [];
  let sharedRuns = [];
  let sharedReady = false;
  let unsaved = false;
  let saving = Promise.resolve();
  let logNote = '';
  let republished;
  let logTurn = 0;
  function saveRuns() {
    const shared = extras.runs;
    // The first answer of the storage brings the runs of my earlier visits. A write before it
    // would delete them.
    if (!shared?.save || !sharedReady || !unsaved) return;
    unsaved = false;
    const local = new Set(localRuns.map(run => run.at));
    const runs = [
      ...localRuns,
      ...sharedRuns.filter(run => run.by === shared.me && !local.has(run.at)),
    ].sort((a, b) => b.at.localeCompare(a.at));
    const mine = cleanDashboardRuns({ by: shared.me, runs }).map(run => ({
      at: run.at,
      trigger: run.trigger,
      calls: run.calls,
    }));
    const fits = () => JSON.stringify(mine).length <= 60000;
    while (mine.length > 1 && !fits()) mine.pop();
    if (mine.length && !fits()) mine[0].calls = mine[0].calls.map(call => ({ ...call, input: '' }));
    // A run that is still too large for one document stays in the local log.
    if (!mine.length || !fits()) return;
    saving = saving
      .then(() => shared.save(mine))
      .catch(error => {
        logNote = String(error?.message ?? '').slice(0, 300);
        void renderLog();
      });
  }
  const log = {
    add(run) {
      localRuns.unshift(run);
      unsaved = true;
      saveRuns();
      void renderLog();
    },
    clear() {
      localRuns = [];
      void renderLog();
      // The reader dropped all rows. The advice came from those rows.
      clearAdvice();
    },
  };
  const TRIGGERS = {
    open: 'Page open',
    refresh: 'Manual refresh',
    retry: 'Retry of failed queries',
    period: 'Period change',
    tab: 'Tab opened',
  };
  async function renderLog() {
    const turn = ++logTurn;
    const me = extras.runs?.me;
    const seen = new Set(sharedRuns.map(run => run.at + run.by));
    const runs = [
      ...sharedRuns,
      ...localRuns
        .map(run => ({ ...run, by: me || run.by, local: true }))
        .filter(run => !seen.has(run.at + (run.by || ''))),
    ]
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 20);
    const ids = [...new Set(runs.flatMap(run => run.by || []))];
    const names = (ids.length && (await extras.runs?.names(ids).catch(() => null))) || {};
    if (turn !== logTurn) return;
    const body = $('log-body');
    body.replaceChildren();
    if (logNote) body.append(el('p', 'soft', logNote));
    if (!runs.length) return void body.append(el('p', 'empty', 'No runs recorded yet.'));
    for (const run of runs) {
      const { calls } = run;
      const fresh = calls.filter(call => call.status === 'ok').length;
      const failed = calls.filter(call => call.status === 'error').length;
      const name = Object.hasOwn(names, run.by) && names[run.by]?.name;
      const mine = run.local || (me && run.by === me);
      const box = el('div', 'run');
      const head = el('div', 'run__head');
      head.append(
        el('span', 'num', fmtStamp(run.at)),
        el(
          'span',
          'mono-label',
          Object.hasOwn(TRIGGERS, run.trigger) ? TRIGGERS[run.trigger] : run.trigger
        ),
        el('span', 'mono', name ? String(name).slice(0, 300) : mine ? 'you' : 'a viewer'),
        el(
          'span',
          'mono ' + (failed ? 'bad' : 'ok'),
          `${fresh} fresh · ${calls.length - fresh - failed} cached · ${failed} failed`
        )
      );
      box.append(head);
      for (const call of calls) {
        const item = el('div', 'call');
        item.dataset.key = call.key;
        const line = el('div', 'call__line');
        const status =
          call.status === 'error'
            ? 'error' + (call.code ? ' · ' + call.code : '')
            : call.status === 'cache'
              ? 'cached'
              : 'ok';
        line.append(
          el(
            'span',
            'mono ' + (call.status === 'error' ? 'bad' : call.status === 'cache' ? 'warn' : 'ok'),
            status
          ),
          el('span', null, call.label),
          el('span', 'mono', `${call.server} → ${call.tool}`)
        );
        if (isNum(call.rows))
          line.append(el('span', 'mono', `${call.rows} row${call.rows === 1 ? '' : 's'}`));
        if (isNum(call.ms))
          line.append(
            el(
              'span',
              'mono',
              `${(call.ms / 1000).toFixed(1)} s${call.retried ? ' · second try' : ''}`
            )
          );
        if (call.sourceUpdatedAt)
          line.append(el('span', 'mono', `source updated ${fmtStamp(call.sourceUpdatedAt)}`));
        item.append(line);
        if (call.message) item.append(el('p', 'desc', call.message));
        item.append(el('pre', 'cfg', call.input));
        box.append(item);
      }
      body.append(box);
    }
  }
  function openLog(queries) {
    const box = $('log');
    box.open = true;
    for (const item of box.querySelectorAll('.call.is-target')) item.classList.remove('is-target');
    // The last run of another tab does not have the queries of this block.
    const behind = item => queries.includes(item.dataset.key.split(/[@~]/)[0]);
    const runs = [...box.querySelectorAll('.run')];
    const first = runs.find(run => [...run.querySelectorAll('.call')].some(behind)) ?? runs[0];
    for (const item of first?.querySelectorAll('.call') ?? [])
      if (behind(item)) item.classList.add('is-target');
    (first || box).scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      block: 'start',
    });
  }
  const ANCHORS = dashboardAnchors(PAGES);
  const start = dashboardFindAnchor(ANCHORS, window.location.hash);
  // The page and the full-screen block that renderAll drew last.
  const rendered = { page: null, full: null, scroll: new Map() };
  const reader = createDashboardReader(CFG, app, session, renderAll, log, start?.page);
  const {
    D,
    PERIODS,
    periodKeys,
    COMPONENTS,
    store,
    activity,
    isStatic,
    rangeOf,
    chunkKeys,
    winOf,
  } = reader;
  const { toDay } = dashboardUi;
  const forecastOnly = reader.forecast.only;
  // What the host adds after the page opens: Claude's answers, file downloads, shared scenarios.
  const extras = {};
  $('title').textContent = CFG.title;
  const fmtDay = (s, opts) =>
    s
      ? D.parse(s).toLocaleDateString(
          LOCALE,
          Object.assign(
            { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' },
            opts || {}
          )
        )
      : '—';
  const fmtMonth = s => D.parse(s).toLocaleDateString(LOCALE, { month: 'short', timeZone: 'UTC' });
  const fmtStamp = iso => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d)) return '—';
    return d.toLocaleString(LOCALE, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: TZ,
      timeZoneName: 'short',
    });
  };

  const hasBoth = key => key !== 'ytd' && key !== 'last_year';
  const winLabel = w =>
    w[0] === w[1]
      ? fmtDay(w[0])
      : `${fmtDay(w[0], { year: D.year(w[0]) === D.year(w[1]) ? undefined : 'numeric' })} – ${fmtDay(w[1])}`;

  // ---------- formatting ----------
  const nf = o => new Intl.NumberFormat(LOCALE, o);
  function fmt(v, format, compact) {
    if (!isNum(v)) return '—';
    const c = compact && Math.abs(v) >= 10000;
    switch (format) {
      case 'currency': {
        const cents = !c && v !== 0 && Math.abs(v) < 100 && !Number.isInteger(v);
        return nf({
          style: 'currency',
          currency: CURRENCY,
          minimumFractionDigits: cents ? 2 : 0,
          maximumFractionDigits: c ? 1 : cents ? 2 : 0,
          notation: c ? 'compact' : 'standard',
        }).format(v);
      }
      case 'percent':
        return nf({ style: 'percent', maximumFractionDigits: Math.abs(v) < 0.1 ? 2 : 1 }).format(v);
      case 'ratio':
        return nf({ maximumFractionDigits: 2, minimumFractionDigits: 2 }).format(v);
      case 'decimal':
        return nf({ maximumFractionDigits: 2 }).format(v);
      default:
        return nf({
          maximumFractionDigits: c ? 1 : 0,
          notation: c ? 'compact' : 'standard',
        }).format(v);
    }
  }
  function fmtDelta(v, format) {
    if (!isNum(v)) return '—';
    const sign = v > 0 ? '+' : v < 0 ? '−' : '±';
    if (format === 'percent')
      return `${sign}${nf({ maximumFractionDigits: 2 }).format(Math.abs(v) * 100)} pp`;
    return sign + fmt(Math.abs(v), format, true);
  }
  const fmtPct = v =>
    !isNum(v)
      ? '—'
      : `${v > 0 ? '+' : v < 0 ? '−' : '±'}${nf({ maximumFractionDigits: Math.abs(v) < 0.1 ? 1 : 0 }).format(Math.abs(v) * 100)}%`;
  const arrow = v => (!isNum(v) || v === 0 ? '' : v > 0 ? '↑ ' : '↓ ');

  let tick;
  const stopTick = () => {
    window.clearInterval(tick);
    tick = undefined;
  };
  session.signal.addEventListener('abort', stopTick);
  // Line one of the header: the last day with data and the age of the rows of this page. The
  // details sit behind a help button, which opens on hover, keyboard focus and touch.
  const asof = $('asof');
  const asofText = el('span', null, asof.textContent);
  const asofHelp = help([]);
  asofHelp.classList.add('help--anchor');
  asofHelp.querySelector('.help__btn').setAttribute('aria-label', 'About the data freshness');
  asof.replaceChildren(asofText, asofHelp);
  // "cached 12 min ago" must not stay at "just now" while the page is open. The timer updates only
  // line one, so the rest of the header keeps its keyboard focus.
  const ageTick = window.setInterval(() => activity.busy || renderFreshness(), 60000);
  session.signal.addEventListener('abort', () => window.clearInterval(ageTick));
  function renderFreshness() {
    const stamps = [...reader.cachedReads].flatMap(record => record.table?.updated || []).sort();
    const loadedAt = reader.loadedAt;
    const copiedAt = reader.copiedAt;
    const ago = t => {
      const min = Math.round((Date.now() - t) / 60000);
      if (min < 1) return 'just now';
      if (min < 60) return `${min} min ago`;
      if (min < 24 * 60) return `${Math.round(min / 60)} h ago`;
      return fmtStamp(new Date(t).toISOString());
    };
    const through = reader.anchor ? 'Data through ' + fmtDay(reader.anchor) : '';
    const age = copiedAt ? `cached ${ago(copiedAt)}` : loadedAt ? `loaded ${ago(loadedAt)}` : '';
    const project = 'OWOX project · ' + (PROJECT.title || PROJECT.id);
    const details = [project];
    if (through) details.push(through);
    if (copiedAt)
      details.push(
        `Your copy from ${fmtStamp(new Date(copiedAt).toISOString())}: Refresh data for live numbers`
      );
    else if (loadedAt) details.push('Loaded ' + fmtStamp(new Date(loadedAt).toISOString()));
    if (stamps.length)
      details.push(
        'Source tables updated ' +
          fmtStamp(stamps[0]) +
          (stamps[0] === stamps.at(-1) ? '' : ' – ' + fmtStamp(stamps.at(-1)))
      );
    if (reader.anchor && !forecastOnly) {
      const w = winOf(reader.period, reader.anchor);
      details.push(winLabel(w.cur) + ' vs ' + winLabel(w.cmp));
    }
    const line = [through, age].filter(Boolean);
    asofText.textContent = line.length ? line.join(' · ') : project;
    asofHelp.querySelector('.help__pop').replaceChildren(...details.map(t => el('p', null, t)));
  }
  function renderControls() {
    const cost = reader.budget();
    refreshButton.textContent = activity.refreshing
      ? refreshButton.dataset.refreshing
      : refreshLabel;
    refreshButton.disabled = activity.busy || !cost.n || !app.getHostCapabilities()?.serverTools;
    // During a load: the seconds that passed and how many runs of the load have an answer.
    if (activity.busy && !session.signal.aborted) tick ??= window.setInterval(renderControls, 1000);
    else if (tick) {
      stopTick();
      window.setTimeout(renderControls, 6000);
    }
    const loaded = activity.loaded && Date.now() - activity.loaded.at < 6000 && activity.loaded;
    const progress = $('progress');
    progress.hidden = false;
    progress.setAttribute('role', 'status');
    // A screen reader must not read the seconds of a load one by one.
    progress.setAttribute('aria-live', activity.busy ? 'off' : 'polite');
    progress.textContent = activity.busy
      ? `Loading${activity.total ? ` ${activity.answered} of ${activity.total} quer${activity.total === 1 ? 'y' : 'ies'}` : '…'} · ${Math.round((Date.now() - activity.started) / 1000)} s`
      : !app.getHostCapabilities()?.serverTools
        ? (app.unavailableMessage ?? 'This host does not allow OWOX tool calls.')
        : !cost.n
          ? 'This page has no data queries.'
          : dashboardProgressText(cost, loaded ? loaded.secs : undefined);
    renderFreshness();
    const state = $('page-state');
    const activeProblem = reader.error;
    state.hidden = !activeProblem;
    state.textContent = activeProblem?.message ?? '';
    state.setAttribute('role', 'alert');
    if (
      typeof activeProblem?.signInPath === 'string' &&
      /^\/[a-z][a-z-]*\?/.test(activeProblem.signInPath)
    ) {
      const link = el('a', null, 'Connect OWOX');
      link.href = activeProblem.signInPath;
      link.target = '_top';
      state.append(' ', link);
    }
    $('period').disabled = activity.busy;
    $('compare').disabled = activity.busy || !hasBoth(reader.period);
  }

  const tableOf = key => store[key] && store[key].table;
  const errorOf = keys => keys.map(k => store[k] && store[k].error).find(Boolean) || null;
  const loadingOf = keys => keys.some(k => !store[k]);

  // ---------- metric math ----------
  // Three kinds of metric. additive: adds up over days (revenue, orders). ratio: OWOX computes it over the
  // whole period (conversion). snapshot: a level at a date (ARR, customers): never added up over days; a
  // period shows the value on its last day, a month the value on its last loaded day.
  function queryRows(id) {
    const tables = chunkKeys(id).map(tableOf);
    return tables.every(Boolean) ? tables.flatMap(table => table.rows) : null;
  }
  function seriesRows(m) {
    const s = m.series;
    if (!s) return null;
    const rows = queryRows(s.query);
    if (!rows) return null;
    return rows
      .map(r => ({ day: toDay(r[s.date]), v: r[s.value] == null ? null : Number(r[s.value]) }))
      .filter(r => r.day);
  }
  function sumIn(m, rows, w) {
    const unit = seriesDateUnit(QUERIES, m.series);
    // The range query already ends at the anchor, so its last month can be partial.
    const wholeMonths =
      unit === 'MONTH' &&
      w[0].endsWith('-01') &&
      (w[1] === reader.anchor || D.add(w[1], 1).endsWith('-01'));
    if (unit !== 'DAY' && !wholeMonths) return null;
    let total = null;
    for (const { day, v } of rows) {
      if (day >= w[0] && day <= w[1] && isNum(v)) total = (total ?? 0) + v;
    }
    return total;
  }
  function monthly(m) {
    const rows = seriesRows(m);
    if (!rows) return null;
    if (m.kind === 'ratio' && new Set(rows.map(r => D.monthKey(r.day))).size !== rows.length)
      return Error(
        'A ratio series needs one value per month. Remove extra dimensions from the query.'
      );
    const by = {};
    // The first loaded month of a daily range is usually partial: leave it out of monthly views.
    const from = reader.anchor && !flat(m) ? rangeOf(reader.anchor)[0] : null;
    const skip = from && from.slice(8) !== '01' ? D.monthKey(from) : null;
    const last = {};
    rows.forEach(r => {
      const k = D.monthKey(r.day);
      if (!isNum(r.v) || k === skip) return;
      if (isSnap(m)) {
        if (!last[k] || r.day > last[k]) {
          last[k] = r.day;
          by[k] = r.v;
        }
      } else if (m.kind === 'ratio') by[k] = r.v;
      else by[k] = (by[k] || 0) + r.v;
    });
    return by;
  }
  // Plan rows: one per day (default) or per month. A ratio's plan is a ratio of planned sums
  // (numerator ÷ denominator, each a list of fields; "-field" subtracts), never a sum or mean of daily rates.
  function planRows(m) {
    if (!m.plan) return null;
    const rows = queryRows(m.plan.query);
    if (!rows) return null;
    const sum = (r, list) =>
      list.reduce((a, f) => {
        const neg = f.startsWith('-');
        const v = Number(r[neg ? f.slice(1) : f] ?? NaN);
        return a + (neg ? -v : v);
      }, 0);
    return rows
      .map(r => {
        const day = toDay(r[m.plan.date]);
        if (!day) return null;
        const num = m.plan.numerator ? sum(r, m.plan.numerator) : Number(r[m.plan.value] ?? NaN);
        const den = m.plan.denominator ? sum(r, m.plan.denominator) : 1;
        return isNum(num) && isNum(den) ? { day, num, den } : null;
      })
      .filter(Boolean);
  }
  const planValue = (m, num, den, n) =>
    m.plan.numerator ? (den ? num / den : null) : m.kind === 'ratio' ? (n ? num / n : null) : num;
  function planMonths(m) {
    const rows = planRows(m);
    if (!rows) return null;
    if (isSnap(m) || m.plan.cumulative) {
      const by = {};
      new Set(rows.map(r => D.monthKey(r.day))).forEach(k => {
        const y = D.year(k + '-01'),
          mo = D.month(k + '-01');
        const v = planFor(m, [k + '-01', D.ymd(y, mo, D.dim(y, mo))]);
        if (isNum(v)) by[k] = v;
      });
      return by;
    }
    const acc = {};
    rows.forEach(r => {
      const k = D.monthKey(r.day);
      const a = acc[k] || (acc[k] = { num: 0, den: 0, n: 0 });
      a.num += r.num;
      a.den += r.den;
      a.n += 1;
    });
    const by = {};
    Object.entries(acc).forEach(([k, a]) => {
      const v = planValue(m, a.num, a.den, a.n);
      if (isNum(v)) by[k] = v;
    });
    return by;
  }
  // A period's plan: daily plans summed over its days; monthly plans pro-rated by the days inside the period.
  // A snapshot's plan is the planned level on the period's last day. A cumulative plan (a running total)
  // is its value on the last day less its value the day before the period starts.
  function planFor(m, w) {
    const rows = planRows(m);
    if (!rows || !rows.length) return null;
    if (isSnap(m) || m.plan.cumulative)
      return closingPlanValue(rows, w[0], w[1], Boolean(m.plan.cumulative));
    let num = 0,
      den = 0,
      n = 0;
    if ((m.plan.grain || 'day') === 'day') {
      rows.forEach(r => {
        if (r.day >= w[0] && r.day <= w[1]) {
          num += r.num;
          den += r.den;
          n += 1;
        }
      });
      return n ? planValue(m, num, den, n) : null;
    }
    rows.forEach(r => {
      const y = D.year(r.day),
        mo = D.month(r.day),
        s0 = D.ymd(y, mo, 1),
        s1 = D.ymd(y, mo, 31);
      const a = s0 > w[0] ? s0 : w[0],
        b = s1 < w[1] ? s1 : w[1];
      if (a > b) return;
      const f = (D.diff(a, b) + 1) / D.dim(y, mo);
      num += r.num * f;
      den += r.den * f;
      n += f;
    });
    return n ? planValue(m, num, den, n) : null;
  }
  function windowValue(m, which) {
    if (m.static) {
      if (which !== 'cur') return null;
      const t = tableOf(m.static.query);
      if (!t) return null;
      if (t.rows.length === 1 && t.rows[0][m.static.value] != null)
        return Number(t.rows[0][m.static.value]);
      const tot = t.totals?.[m.static.value];
      return isNum(tot) ? tot : null;
    }
    if (m.window) {
      const t = tableOf(`${m.window.query}@${which}`);
      if (!t) return null;
      const field = m.window.value;
      if (t.rows.length === 1 && t.rows[0][field] != null) return Number(t.rows[0][field]);
      if (flat(m) && !t.rows.some(row => row[field] != null)) return null;
      const tot = t.totals?.[field];
      return isNum(tot) ? tot : null;
    }
    if (m.kind === 'ratio') return null;
    const rows = seriesRows(m);
    if (!rows || !reader.anchor) return null;
    const w = winOf(reader.period, reader.anchor)[which];
    if (isSnap(m)) {
      if (seriesDateUnit(QUERIES, m.series) !== 'DAY') return null;
      let best = null;
      rows.forEach(r => {
        if (isNum(r.v) && r.day >= w[0] && r.day <= w[1] && (!best || r.day > best.day)) best = r;
      });
      return best ? best.v : null;
    }
    return sumIn(m, rows, w);
  }
  function metricKeys(m) {
    const keys = [];
    if (m.static) keys.push(m.static.query);
    if (m.series) keys.push(...chunkKeys(m.series.query));
    if (m.window) keys.push(`${m.window.query}@cur`, `${m.window.query}@cmp`);
    if (m.plan) keys.push(...chunkKeys(m.plan.query));
    return keys;
  }
  function forecast(m) {
    if (reader.period === 'ytd') {
      const value = forecastYear(m);
      return isNum(value) ? { value, label: `Full-year forecast ${D.year(reader.anchor)}` } : null;
    }
    if (reader.period !== 'mtd' || flat(m) || !reader.anchor) return null;
    const rows = seriesRows(m);
    if (!rows) return null;
    const start = reader.anchor.slice(0, 8) + '01';
    const actual = sumIn(m, rows, [start, reader.anchor]);
    if (!isNum(actual)) return null;
    const days = D.diff(start, reader.anchor) + 1;
    return {
      value: (actual / days) * D.dim(D.year(reader.anchor), D.month(reader.anchor)),
      label: `${fmtMonth(reader.anchor)} forecast`,
    };
  }
  function evaluate(id) {
    const m = METRICS[id];
    if (!m) return null;
    const w = reader.anchor ? winOf(reader.period, reader.anchor) : null;
    const fact = windowValue(m, 'cur'),
      cmp = windowValue(m, 'cmp');
    const plan = w ? planFor(m, w.cur) : null;
    const target = m.target && isNum(m.target.value) ? m.target.value : null;
    const fc = forecast(m);
    const up = (m.direction || 'up') !== 'down';
    let ref = null,
      refKind = 'comparison';
    if (isNum(plan)) {
      ref = plan;
      refKind = 'plan';
    } else if (isNum(target) && (m.target.horizon || 'period') === 'period') {
      ref = target;
      refKind = 'target';
    } else if (isNum(cmp)) {
      ref = cmp;
    }
    const status = scorecardStatus(fact, ref, up);
    const change = isNum(fact) && isNum(cmp) ? fact - cmp : null;
    const changePct = isNum(change) && cmp ? change / Math.abs(cmp) : null;
    const good = isNum(change) ? (change === 0 ? null : change > 0 === up) : null;
    let targetBasis = fact;
    if (m.target?.horizon === 'year')
      targetBasis = reader.period === 'ytd' ? fc?.value : forecastYear(m);
    const gap = isNum(target) && isNum(targetBasis) ? target - targetBasis : null;
    return {
      m,
      fact,
      cmp,
      plan,
      variance: isNum(plan) && isNum(fact) ? fact - plan : null,
      target,
      gap,
      fc,
      ref,
      refKind,
      status,
      change,
      changePct,
      good,
      up,
      w,
    };
  }

  // ---------- shared UI pieces ----------
  function placePop(h, pop) {
    const place = () =>
      pop.classList.toggle('pop--right', h.getBoundingClientRect().left > window.innerWidth / 2);
    h.addEventListener('mouseenter', place);
    h.addEventListener('focusin', place);
  }
  function help(lines) {
    const h = el('span', 'help');
    const b = el('button', 'help__btn', 'i');
    b.type = 'button';
    b.setAttribute('aria-label', 'About this number');
    const pop = el('span', 'help__pop');
    pop.setAttribute('role', 'tooltip');
    lines.filter(Boolean).forEach(t => pop.append(el('p', null, t)));
    h.append(b, pop);
    placePop(h, pop);
    return h;
  }
  function martLink(id, label, field) {
    if (!publicOrigin) return el('span', null, label);
    const link = el('a', null, label);
    link.href = dashboardSourceUrl(publicOrigin, PROJECT.id, id, field);
    link.target = '_blank';
    link.rel = 'noopener';
    return link;
  }
  // "Source": which Data Marts and fields a block is built on. Collapsed: business readers rarely need it.
  function sourceBlock(sources, description, tags, component) {
    const d = el('details', 'src');
    const sm = el('summary');
    sm.append(document.createTextNode('Source'));
    d.append(sm);
    if (description) d.append(el('p', 'src__text', description));
    // What each kind of number on the block is, said once, inside Source.
    const KIND = {
      Assumption:
        'computed in the page from OWOX values by a fixed rule; a calculated field would make it a Fact',
      'Your input': 'a value you gave; OWOX does not hold it',
      Fact: 'the value OWOX returned from the Data Mart',
      Estimate:
        'a forecast the page projects from OWOX values, such as month to date ÷ days elapsed × days in the month',
      'AI calc': 'arithmetic done in the page on OWOX values: sums over days, changes, shares',
      Hypothesis: 'an explanation to check, not a measured number',
    };
    if (tags && tags.length) {
      const ul = el('ul', 'src__kinds');
      tags.forEach(t => {
        const li = el('li');
        li.append(el('span', 'tag', t), document.createTextNode(KIND[t] || ''));
        ul.append(li);
      });
      d.append(ul);
    }
    const grid = el('div', 'src__grid');
    (sources || []).forEach(s => {
      const box = el('div');
      box.append(el('p', 'src__role', s.role || 'Fact'));
      if (s.data_mart_id) {
        const a = martLink(s.data_mart_id, s.title || s.data_mart_id);
        a.className = 'src__mart';
        a.title = s.title || '';
        box.append(a);
        if (s.via) box.append(el('p', 'src__via', s.via));
        if (s.fields && s.fields.length) {
          const ul = el('ul');
          s.fields.forEach(f => {
            const li = el('li');
            const fa = martLink(s.data_mart_id, f.label || f.name, f.name);
            fa.title = `${f.label || f.name} (${f.name})`;
            li.append(fa);
            ul.append(li);
          });
          box.append(ul);
        }
      }
      if (s.text) box.append(el('p', 'src__text', s.text));
      grid.append(box);
    });
    d.append(grid);
    const queries = component ? sheets.queries(component) : [];
    if (queries.length) {
      const open = el('button', 'linkbtn', 'Log of the run behind this block →');
      open.type = 'button';
      open.addEventListener('click', () => openLog(queries));
      d.append(open);
    }
    return d;
  }

  function failNote(error) {
    if (!error.retry) return el('p', 'state state--bad', error.message);
    const note = el('p', 'soft', error.message);
    const again = el('button', null, 'Retry');
    again.type = 'button';
    again.disabled = activity.busy;
    again.addEventListener('click', () => void reader.loadPage(true));
    note.append(again);
    return note;
  }
  function stateBox(keys, emptyText) {
    const err = errorOf(keys);
    if (err) return failNote(err);
    return el(
      'p',
      'loading',
      emptyText || (activity.busy ? 'Reading from OWOX…' : 'Refresh this page to see its values.')
    );
  }
  function block(c, titleText, opts) {
    const span = c.span ? `span-${c.span}` : 'span-6';
    const art = el('article', `block ${span}`);
    art.id = `c-${c.id}`;
    const head = el('p', 'block__head');
    head.append(el('span', 'mono-label block__title', titleText));
    if (sheets.exportable(c)) head.append(sheets.button(c));
    head.append(...blockActions(c));
    if (opts && opts.help) head.append(help(opts.help));
    if (c.id === fullId) {
      art.classList.add('block--full');
      art.append(fullBar());
    }
    if (held && held.id === c.id && Date.now() < held.flash) art.classList.add('block--target');
    art.append(head);
    const body = el('div', 'block__body');
    art.append(body);
    const exportPanel = sheets.panel(c);
    if (exportPanel) body.append(exportPanel);
    return { art, body };
  }

  // ---------- block links and full screen ----------
  // Each block head has two icons, shown on hover, on keyboard focus and always on touch screens:
  // full screen and a link to the block. The icons carry no tooltip: their names are for screen
  // readers, and a click answers in a short status line.
  const ICONS = {
    full: ['M15 3h6v6', 'M9 21H3v-6', 'M21 3l-7 7', 'M3 21l7-7'],
    exit: ['M4 14h6v6', 'M20 10h-6V4', 'M14 10l7-7', 'M3 21l7-7'],
    link: [
      'M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5',
      'M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5',
    ],
  };
  function icon(name) {
    const svg = svgEl('svg', {
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    });
    for (const d of ICONS[name]) svg.append(svgEl('path', { d }));
    return svg;
  }
  const anchorOf = Object.assign(Object.create(null), ...ANCHORS.map(a => a.blocks));
  let fullId = null;
  // In full screen a line or bar chart takes the height of the frame under the bars. A host can
  // size its frame to the whole page, so the height never goes past the screen.
  const viewHeight = () => Math.min(window.innerHeight, window.screen?.availHeight || Infinity);
  const chartHeight = (c, base) =>
    c.id === fullId ? Math.max(base, Math.round(viewHeight() - 190)) : base;
  // In a chat preview only the inner frame gets the hash, so a copied address would not open the
  // block. The preview has no link icon; a saved Artifact or Site has.
  const linkable = !app?.preview;
  let linkNote = null;
  function actionButton(cls, label, name, onClick) {
    const b = el('button', 'bact ' + cls);
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.append(icon(name));
    b.addEventListener('click', onClick);
    return b;
  }
  function blockActions(c) {
    const on = c.id === fullId;
    const out = [
      actionButton(
        'bact--full',
        on ? 'Exit full screen' : 'Expand to full screen',
        on ? 'exit' : 'full',
        () => (on ? exitFull() : enterFull(c.id))
      ),
    ];
    const name = linkable && anchorOf[c.id];
    if (name) {
      out.push(
        actionButton('bact--link', 'Copy a link to this block', 'link', () => copyLink(c.id))
      );
      const note = el('span', 'bact__note', linkNote?.id === c.id ? linkNote.text : '');
      note.setAttribute('role', 'status');
      note.dataset.block = c.id;
      out.push(note);
    }
    return out;
  }
  function showNote(id, text) {
    const stamp = {};
    linkNote = { id, text, stamp };
    const note = $(`c-${id}`)?.querySelector('.bact__note');
    if (note) note.textContent = text;
    window.setTimeout(() => {
      if (linkNote?.stamp !== stamp) return;
      linkNote = null;
      const now = $(`c-${id}`)?.querySelector('.bact__note');
      if (now) now.textContent = '';
    }, 4000);
  }
  // The page cannot read the address of a saved Artifact: it runs in a frame of claude.ai. The icon
  // puts the block into the address, which the Artifact's address bar follows. A private Artifact
  // has no Copy link in its Share menu, so the note points to the address bar.
  // A page opened at its own address, such as a private Site, copies the full link.
  let ownHash = null;
  async function copyLink(id) {
    const name = anchorOf[id];
    if (window.location.hash !== '#' + name) {
      ownHash = name;
      window.location.hash = name;
    }
    const own = window.parent === window && /^https?:$/.test(window.location.protocol);
    if (!own) return showNote(id, "Copy this block's link from the address bar");
    try {
      await window.navigator.clipboard.writeText(window.location.href);
      showNote(id, 'Link copied');
    } catch {
      showNote(id, 'Copy the link from the address bar');
    }
  }
  // Full screen keeps the block in the page: it covers the frame under a bar that names it, and
  // Esc, the bar's button or the same icon bring it back. Charts redraw at the new width.
  function fullBar() {
    const bar = el('div', 'fsbar');
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Full screen');
    bar.append(el('span', 'mono-label', 'Full screen'));
    const x = el('button', 'btn btn--sm fsbar__exit');
    x.type = 'button';
    x.append(icon('exit'), el('span', null, 'Exit full screen · Esc'));
    x.addEventListener('click', exitFull);
    bar.append(x);
    return bar;
  }
  // While a block is in full screen, everything else is inert, so Tab and Shift+Tab stay in it.
  let inertNodes = [];
  function isolate(node) {
    for (const n of inertNodes) n.inert = false;
    inertNodes = [];
    for (let n = node; n && n.parentElement && n !== document.body; n = n.parentElement)
      for (const sib of n.parentElement.children)
        if (sib !== n && !sib.inert) {
          sib.inert = true;
          inertNodes.push(sib);
        }
  }
  function enterFull(id) {
    fullId = id;
    document.body.classList.add('has-full-block');
    renderAll();
    $(`c-${id}`)?.querySelector('.fsbar__exit')?.focus();
  }
  function exitFull() {
    if (!fullId) return;
    const id = fullId;
    fullId = null;
    document.body.classList.remove('has-full-block');
    renderAll();
    const node = $(`c-${id}`);
    node?.scrollIntoView({ block: 'start' });
    node?.querySelector('.bact--full')?.focus();
  }
  window.addEventListener(
    'keydown',
    e => {
      if (e.key !== 'Escape' || !fullId) return;
      e.preventDefault();
      exitFull();
    },
    { signal: session.signal }
  );
  session.signal.addEventListener(
    'abort',
    () => {
      document.body.classList.remove('has-full-block');
      isolate(null);
    },
    { once: true }
  );

  // Opening #<tab>--<block> shows the tab, scrolls to the block and marks it for a moment. Answers
  // that arrive later grow the blocks above it, so the block stays at the top until the viewer
  // scrolls, clicks or types, or for 20 seconds.
  let held = start?.block ? holdFor(start.block) : null;
  function holdFor(id) {
    return { id, until: Date.now() + 20000, flash: Date.now() + 2500 };
  }
  function keepHeld() {
    if (!held) return;
    if (Date.now() > held.until) {
      held = null;
      return;
    }
    $(`c-${held.id}`)?.scrollIntoView({ block: 'start' });
  }
  const holdObserver = new window.ResizeObserver(keepHeld);
  // The summary and the header above the blocks grow too, so the observer watches the whole page.
  holdObserver.observe(mount);
  session.signal.addEventListener('abort', () => holdObserver.disconnect(), { once: true });
  for (const type of ['wheel', 'touchstart', 'keydown', 'mousedown'])
    window.addEventListener(type, () => (held = null), { passive: true, signal: session.signal });
  function markTabs(page) {
    $('tabs')
      .querySelectorAll('.tab')
      .forEach((t, j) => t.setAttribute('aria-selected', j === page ? 'true' : 'false'));
  }
  function route() {
    if (window.location.hash === '#' + ownHash) return;
    ownHash = null;
    const target = dashboardRouteTarget(ANCHORS, window.location.hash);
    if (!target) return;
    held = target.block ? holdFor(target.block) : null;
    if (fullId) exitFull();
    if (target.page !== reader.activePage) {
      markTabs(target.page);
      void reader.select({ page: target.page });
    } else if (held) {
      renderAll();
    }
  }
  window.addEventListener('hashchange', route, { signal: session.signal });

  // ---------- charts ----------
  const plots = new WeakMap();
  const chartObserver = new window.ResizeObserver(entries => {
    for (const { target, contentRect } of entries) {
      const plot = plots.get(target);
      const width = Math.floor(contentRect.width);
      if (!target.isConnected || !width || width === plot.width) continue;
      plot.width = width;
      target.replaceChildren();
      try {
        plot.draw(target, plot.component, width);
      } catch (error) {
        target.append(
          el('p', 'state state--bad', 'This block could not be drawn: ' + error.message)
        );
      }
    }
  });
  session.signal.addEventListener('abort', () => chartObserver.disconnect(), { once: true });
  function plot(host, component, draw) {
    plots.set(host, { draw, component });
    chartObserver.observe(host);
  }
  function niceMax(v) {
    if (!(v > 0)) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    const f = v / p;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
  }
  function barDomain(values) {
    const min = Math.min(0, ...values);
    const max = Math.max(0, ...values);
    return [min < 0 ? -niceMax(-min) : 0, max > 0 || min === 0 ? niceMax(max) : 0];
  }

  function lastMonthIsPartial(keys) {
    return keys.at(-1) === D.monthKey(reader.anchor) && !D.add(reader.anchor, 1).endsWith('-01');
  }
  function tooltip(host) {
    const tip = el('div', 'tip');
    tip.hidden = true;
    host.append(tip);
    return {
      show(evt, lines) {
        tip.replaceChildren(...lines.map(l => el('div', null, l)));
        tip.hidden = false;
        const r = host.getBoundingClientRect();
        const left = Math.min(
          Math.max(0, evt.clientX - r.left + 12),
          Math.max(0, r.width - tip.offsetWidth)
        );
        tip.style.left = left + 'px';
        tip.style.top = Math.max(0, evt.clientY - r.top - tip.offsetHeight - 10) + 'px';
      },
      hide() {
        tip.hidden = true;
      },
    };
  }
  function sparkline(m, ev) {
    const box = el('div', 'spark');
    const by = monthly(m);
    if (by instanceof Error) return failNote(by);
    if (!by || !reader.anchor) return box;
    const keys = Object.keys(by)
      .sort()
      .filter(k => k <= D.monthKey(reader.anchor));
    if (keys.length < 2) return box;
    const pm = planMonths(m) || {};
    const vals = keys.map(k => by[k]);
    const plans = keys.map(k => (isNum(pm[k]) ? pm[k] : null));
    const lo = Math.min(0, ...vals, ...plans.filter(isNum)),
      hi = Math.max(...vals, ...plans.filter(isNum));
    const W = 240,
      H = 34,
      x = i => (i / (keys.length - 1)) * W,
      y = v => H - 2 - ((v - lo) / (hi - lo || 1)) * (H - 4);
    // The colour says where the line itself is heading: the last three full months against the three before,
    // green when that is the good direction for the metric, red when not, grey when it moved under 1%.
    const fullKeys = lastMonthIsPartial(keys) ? keys.length - 1 : keys.length;
    const fullVals = vals.slice(0, fullKeys);
    const avg = a => a.reduce((x, y) => x + y, 0) / a.length;
    let color = 'var(--text-muted)';
    if (fullVals.length >= 6) {
      const recent = avg(fullVals.slice(-3)),
        before = avg(fullVals.slice(-6, -3));
      const move = before ? (recent - before) / Math.abs(before) : 0;
      if (Math.abs(move) >= 0.01) color = move > 0 === ev.up ? 'var(--ok)' : 'var(--bad)';
    }
    const svg = svgEl('svg', {
      viewBox: `0 0 ${W} ${H}`,
      preserveAspectRatio: 'none',
      'aria-hidden': 'true',
    });
    if (plans.some(isNum))
      svg.append(
        svgEl('path', {
          d: plans
            .map((v, i) =>
              v == null
                ? ''
                : `${i && plans[i - 1] != null ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`
            )
            .join(''),
          fill: 'none',
          stroke: 'var(--plan)',
          'stroke-width': 1,
          'stroke-dasharray': '3 3',
          'vector-effect': 'non-scaling-stroke',
        })
      );
    svg.append(
      svgEl('path', {
        d: vals
          .slice(0, fullKeys)
          .map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`)
          .join(''),
        fill: 'none',
        stroke: color,
        'stroke-width': 1.5,
        'vector-effect': 'non-scaling-stroke',
      })
    );
    if (fullKeys < keys.length) {
      const i = keys.length - 1;
      svg.append(
        svgEl('circle', {
          cx: x(i),
          cy: y(vals[i]),
          r: 2.5,
          fill: 'var(--bg-surface)',
          stroke: color,
          'stroke-width': 1.2,
        })
      );
    }
    box.append(svg);
    return box;
  }

  // Plan vs fact by month: bars for the fact (absolute metrics), lines for ratios; plan dashed; last year muted.
  function planVsFactChart(host, c, W) {
    const m = METRICS[c.metric];
    const ev = evaluate(c.metric);
    const by = monthly(m),
      pm = planMonths(m) || {};
    if (by instanceof Error) return host.append(failNote(by));
    if (!by || !reader.anchor) {
      host.append(stateBox(metricKeys(m)));
      return;
    }
    const y = D.year(reader.anchor),
      months = Array.from({ length: 12 }, (_, i) => `${y}-${String(i + 1).padStart(2, '0')}`);
    const ly = k => `${y - 1}${k.slice(4)}`;
    const curKey = D.monthKey(reader.anchor);
    const ratio = flat(m);
    const cumulative = c.mode === 'cumulative' && !ratio;
    let fact = months.map(k => (k <= curKey && isNum(by[k]) ? by[k] : null));
    let prior = months.map(k => (isNum(by[ly(k)]) ? by[ly(k)] : null));
    let plan = months.map(k => (isNum(pm[k]) ? pm[k] : null));
    const target = ev && isNum(ev.target) && m.target.horizon === 'year' ? ev.target : null;
    let pace = null;
    if (cumulative) {
      const cum = arr => {
        let total = 0;
        return arr.map(v => {
          if (v == null) return null;
          total += v;
          return total;
        });
      };
      fact = cum(fact);
      prior = cum(prior);
      plan = cum(plan);
      if (!plan.some(isNum) && isNum(target)) pace = months.map((k, i) => (target * (i + 1)) / 12);
    }
    // Month forecast for the running month (bars) or the full-year path (cumulative).
    const mtdDays = D.diff(curKey + '-01', reader.anchor) + 1,
      dimCur = D.dim(y, D.month(reader.anchor));
    const curIdx = D.month(reader.anchor) - 1;
    const monthFc =
      !cumulative && !ratio && isNum(by[curKey]) && mtdDays < dimCur
        ? (by[curKey] / mtdDays) * dimCur
        : null;
    const fy =
      cumulative && isNum(fact[curIdx]) && reader.anchor !== `${y}-12-31` ? forecastYear(m) : null;
    const legend = el('div', 'legend');
    const add = (cls, label) => {
      const entry = el('span');
      entry.append(el('i', cls), document.createTextNode(label));
      legend.append(entry);
    };
    add(ratio || cumulative ? 'line' : '', `${y} fact`);
    add('prior', `${y - 1}`);
    if (plan.some(isNum)) add('plan', 'Plan');
    if (pace) add('plan', 'Pace to target');
    if (ratio && isNum(ev?.target)) add('plan', 'Target');
    if (isNum(monthFc)) add('fc', 'Month forecast');
    if (isNum(fy)) add('line fc', 'Full-year forecast');
    host.append(legend);
    const all = [
      ...fact,
      ...prior,
      ...plan,
      ...(pace || []),
      cumulative ? fy : monthFc,
      ratio ? ev?.target : null,
    ].filter(isNum);
    const min = Math.min(0, ...all) * 1.05,
      max = Math.max(0, ...all) * 1.05;
    const step = niceMax(max - min) / 4;
    const firstTick = Math.floor(min / step),
      lastTick = min < 0 ? Math.ceil(max / step) : 4;
    const H = chartHeight(c, 260),
      L = 56,
      R = 10,
      T = 12,
      B = 26;
    const band = (W - L - R) / 12,
      xc = i => L + band * (i + 0.5),
      yv = v => T + ((lastTick - v / step) / (lastTick - firstTick)) * (H - T - B);
    const svg = svgEl('svg', {
      viewBox: `0 0 ${W} ${H}`,
      role: 'img',
      'aria-label': `${c.title || m.label}: fact ${fmt(ev && ev.fact, m.format)} against plan ${fmt(ev && ev.plan, m.format)}`,
    });
    for (let i = firstTick; i <= lastTick; i++) {
      const v = step * i;
      svg.append(
        svgEl('line', { x1: L, x2: W - R, y1: yv(v), y2: yv(v), stroke: 'var(--border-quiet)' })
      );
      const t = svgEl('text', { x: L - 6, y: yv(v) + 4, 'text-anchor': 'end' });
      t.textContent = fmt(v, m.format, true);
      svg.append(t);
    }
    months.forEach((k, i) => {
      if (i % Math.max(1, Math.ceil(34 / band)) !== 0) return;
      const t = svgEl('text', { x: xc(i), y: H - 8, 'text-anchor': 'middle' });
      t.textContent = fmtMonth(k + '-01');
      svg.append(t);
    });
    const line = (arr, attrs) =>
      svg.append(
        svgEl(
          'path',
          Object.assign(
            {
              d: arr
                .map((v, i) =>
                  v == null
                    ? ''
                    : `${i && arr[i - 1] != null ? 'L' : 'M'}${xc(i).toFixed(1)},${yv(v).toFixed(1)}`
                )
                .join(''),
              fill: 'none',
            },
            attrs
          )
        )
      );
    if (!cumulative && !ratio) {
      const bw = Math.min(26, band * 0.36);
      const bar = (x, value, style) =>
        svg.append(
          svgEl('rect', {
            x,
            y: yv(Math.max(0, value)),
            width: bw,
            height: Math.abs(yv(value) - yv(0)),
            ...style,
          })
        );
      months.forEach((k, i) => {
        if (isNum(prior[i])) bar(xc(i) - bw - 1, prior[i], { fill: 'var(--prior)' });
        if (i === curIdx && isNum(monthFc))
          bar(xc(i) + 1, monthFc, {
            fill: 'none',
            stroke: 'var(--metric)',
            'stroke-dasharray': '3 2',
          });
        if (isNum(fact[i])) bar(xc(i) + 1, fact[i], { fill: 'var(--metric)' });
      });
      if (plan.some(isNum))
        plan.forEach((v, i) => {
          if (isNum(v))
            svg.append(
              svgEl('line', {
                x1: xc(i) - band * 0.45,
                x2: xc(i) + band * 0.45,
                y1: yv(v),
                y2: yv(v),
                stroke: 'var(--plan)',
                'stroke-width': 2,
                'stroke-dasharray': '5 3',
              })
            );
        });
    } else {
      line(prior, { stroke: 'var(--prior)', 'stroke-width': 1.5 });
      if (plan.some(isNum))
        line(plan, { stroke: 'var(--plan)', 'stroke-width': 1.5, 'stroke-dasharray': '6 4' });
      if (pace)
        line(pace, { stroke: 'var(--plan)', 'stroke-width': 1.2, 'stroke-dasharray': '2 4' });
      if (ratio && isNum(ev && ev.target))
        svg.append(
          svgEl('line', {
            x1: L,
            x2: W - R,
            y1: yv(ev.target),
            y2: yv(ev.target),
            stroke: 'var(--plan)',
            'stroke-dasharray': '6 4',
          })
        );
      line(fact, { stroke: 'var(--metric)', 'stroke-width': 2.4 });
      if (isNum(fy))
        svg.append(
          svgEl('path', {
            d: `M${xc(curIdx)},${yv(fact[curIdx])}L${xc(11)},${yv(fy)}`,
            stroke: 'var(--metric)',
            'stroke-width': 1.5,
            'stroke-dasharray': '4 4',
            fill: 'none',
          })
        );
      fact.forEach((v, i) => {
        if (isNum(v))
          svg.append(
            svgEl('circle', {
              cx: xc(i),
              cy: yv(v),
              r: i === curIdx ? 3.5 : 2.2,
              fill: i === curIdx ? 'var(--bg-surface)' : 'var(--metric)',
              stroke: 'var(--metric)',
              'stroke-width': 1.5,
            })
          );
      });
    }
    const hit = svgEl('rect', {
      x: L,
      y: T,
      width: W - L - R,
      height: H - T - B,
      fill: 'transparent',
    });
    svg.append(hit);
    host.append(svg);
    const tip = tooltip(host);
    hit.addEventListener('pointermove', e => {
      const r = svg.getBoundingClientRect();
      const px = (e.clientX - r.left) * (W / r.width);
      const i = Math.max(0, Math.min(11, Math.floor((px - L) / band)));
      const lines = [
        fmtMonth(months[i] + '-01') + ' ' + y,
        `Fact ${fmt(fact[i], m.format)}${i === curIdx && D.diff(curKey + '-01', reader.anchor) + 1 < dimCur ? ' (to ' + fmtDay(reader.anchor, { year: undefined }) + ')' : ''}`,
      ];
      if (plan.some(isNum)) lines.push(`Plan ${fmt(plan[i], m.format)}`);
      if (pace) lines.push(`Pace to target ${fmt(pace[i], m.format)}`);
      lines.push(`${y - 1} ${fmt(prior[i], m.format)}`);
      if (i === curIdx && isNum(monthFc)) lines.push(`Month forecast ${fmt(monthFc, m.format)}`);
      if (i === 11 && isNum(fy)) lines.push(`Full-year forecast ${fmt(fy, m.format)}`);
      tip.show(e, lines);
    });
    hit.addEventListener('pointerleave', () => tip.hide());
  }
  function forecastYear(m) {
    if (flat(m) || !reader.anchor) return null;
    const rows = seriesRows(m);
    if (!rows) return null;
    const w = PERIODS.ytd.win(reader.anchor);
    const ytd = sumIn(m, rows, w.cur),
      ytdLy = sumIn(m, rows, w.cmp);
    if (!isNum(ytd) || !ytdLy) return null;
    const lastYearEnd = `${D.year(reader.anchor) - 1}-12-31`;
    if (w.cmp[1] === lastYearEnd) return ytd;
    const rest = sumIn(m, rows, [D.add(w.cmp[1], 1), lastYearEnd]);
    return isNum(rest) ? ytd + rest * (ytd / ytdLy) : null;
  }

  // Monthly line over the whole loaded range (ratios), with the target.
  function trendChart(host, c, W) {
    const m = METRICS[c.metric];
    const by = monthly(m);
    if (by instanceof Error) return host.append(failNote(by));
    if (!by || !reader.anchor) {
      host.append(stateBox(metricKeys(m)));
      return;
    }
    const keys = Object.keys(by)
      .sort()
      .filter(k => k <= D.monthKey(reader.anchor));
    if (!keys.length) {
      host.append(el('p', 'empty', 'No rows for this range.'));
      return;
    }
    const vals = keys.map(k => by[k]);
    const tgt = m.target?.value;
    const pm = planMonths(m) || {};
    const plans = keys.map(k => (isNum(pm[k]) ? pm[k] : null));
    // A ratio's line is read for its movement: the axis spans the values, the plan and the target, not zero.
    const span = [...vals, ...plans, ...(isNum(tgt) ? [tgt] : [])].filter(isNum);
    let lo = Math.min(...span),
      hi = Math.max(...span);
    const pad = (hi - lo || Math.abs(hi) || 1) * 0.15;
    lo = lo < 0 ? lo - pad : Math.max(0, lo - pad);
    hi = hi + pad;
    const H = chartHeight(c, 230),
      L = 56,
      R = 10,
      T = 12,
      B = 26;
    const x = i => L + (keys.length === 1 ? 0.5 : i / (keys.length - 1)) * (W - L - R),
      y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
    const svg = svgEl('svg', {
      viewBox: `0 0 ${W} ${H}`,
      role: 'img',
      'aria-label': `${c.title || m.label} by month`,
    });
    for (let i = 0; i <= 4; i++) {
      const v = lo + ((hi - lo) * i) / 4;
      svg.append(
        svgEl('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: 'var(--border-quiet)' })
      );
      const t = svgEl('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end' });
      t.textContent = fmt(v, m.format, true);
      svg.append(t);
    }
    keys.forEach((k, i) => {
      if (k.endsWith('-01') || i === 0) {
        const t = svgEl('text', { x: x(i), y: H - 8, 'text-anchor': 'middle' });
        t.textContent = k.endsWith('-01') ? k.slice(0, 4) : fmtMonth(k + '-01');
        svg.append(t);
      }
    });
    if (isNum(tgt))
      svg.append(
        svgEl('line', {
          x1: L,
          x2: W - R,
          y1: y(tgt),
          y2: y(tgt),
          stroke: 'var(--plan)',
          'stroke-width': 1.5,
          'stroke-dasharray': '6 4',
        })
      );
    if (plans.some(isNum))
      svg.append(
        svgEl('path', {
          d: plans
            .map((v, i) =>
              v == null
                ? ''
                : `${i && plans[i - 1] != null ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`
            )
            .join(''),
          fill: 'none',
          stroke: 'var(--plan)',
          'stroke-width': 1.5,
          'stroke-dasharray': '6 4',
        })
      );
    const curPartial = lastMonthIsPartial(keys);
    const full = curPartial ? keys.length - 1 : keys.length;
    svg.append(
      svgEl('path', {
        d: vals
          .slice(0, full)
          .map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`)
          .join(''),
        fill: 'none',
        stroke: 'var(--metric)',
        'stroke-width': 2.2,
      })
    );
    if (curPartial && full >= 1)
      svg.append(
        svgEl('path', {
          d: `M${x(full - 1)},${y(vals[full - 1])}L${x(full)},${y(vals[full])}`,
          stroke: 'var(--metric)',
          'stroke-dasharray': '3 3',
          fill: 'none',
        })
      );
    vals.forEach((v, i) =>
      svg.append(
        svgEl('circle', {
          cx: x(i),
          cy: y(v),
          r: i === keys.length - 1 && curPartial ? 3.5 : 2,
          fill: i === keys.length - 1 && curPartial ? 'var(--bg-surface)' : 'var(--metric)',
          stroke: 'var(--metric)',
        })
      )
    );
    const hit = svgEl('rect', {
      x: L,
      y: T,
      width: W - L - R,
      height: H - T - B,
      fill: 'transparent',
    });
    svg.append(hit);
    host.append(svg);
    const tip = tooltip(host);
    hit.addEventListener('pointermove', e => {
      const r = svg.getBoundingClientRect();
      const px = (e.clientX - r.left) * (W / r.width);
      const i = Math.max(
        0,
        Math.min(keys.length - 1, Math.round(((px - L) / (W - L - R)) * (keys.length - 1)))
      );
      const ln = [
        `${fmtMonth(keys[i] + '-01')} ${keys[i].slice(0, 4)}${i === keys.length - 1 && curPartial ? ' (to date)' : ''}`,
        `${m.label} ${fmt(vals[i], m.format)}`,
      ];
      if (isNum(plans[i])) ln.push(`Plan ${fmt(plans[i], m.format)}`);
      if (isNum(tgt)) ln.push(`Target ${fmt(tgt, m.format)}`);
      tip.show(e, ln);
    });
    hit.addEventListener('pointerleave', () => tip.hide());
  }

  // ---------- breakdowns ----------
  const breakdownLabel = c => c.title || METRICS[c.metric]?.label || c.value;
  const bdKeys = c => (isStatic(c.query) ? [c.query] : [`${c.query}@cur`, `${c.query}@cmp`]);
  function breakdownData(c) {
    const q = c.query,
      snap = isStatic(q);
    const cur = snap ? tableOf(q) : tableOf(`${q}@cur`),
      cmp = snap ? null : tableOf(`${q}@cmp`);
    if (!cur || (!snap && !cmp)) return null;
    return {
      ...compareBreakdown(c, cur, cmp, !c.ratio && !flat(METRICS[c.metric] || {})),
      snap,
    };
  }
  function breakdownChart(host, c, W) {
    const keys = bdKeys(c);
    const data = breakdownData(c);
    const m = METRICS[c.metric] || { format: c.format };
    if (!data) {
      host.append(stateBox(keys));
      return;
    }
    if (!data.rows.length) {
      host.append(el('p', 'empty', 'No rows in this period.'));
      return;
    }
    const rows = data.rows.slice(0, c.top || 8);
    const up = (m.direction || 'up') !== 'down';
    const lg = el('div', 'legend');
    const a = el('span');
    a.append(el('i'), document.createTextNode(data.snap ? 'Current' : 'This period'));
    lg.append(a);
    if (!data.snap) {
      const b = el('span');
      b.append(el('i', 'prior'), document.createTextNode('Comparison'));
      lg.append(b);
    }
    if (data.rows.some(r => isNum(r.target))) {
      const t0 = el('span');
      t0.append(el('i', 'plan'), document.createTextNode('Target'));
      lg.append(t0);
    }
    host.append(lg);
    const rowH = 30,
      L = Math.min(150, Math.floor(W * 0.32)),
      R = Math.min(120, Math.floor(W * 0.32)),
      T = 4,
      H = T + rows.length * rowH + 4;
    const [min, max] = barDomain(rows.flatMap(r => [r.cur, r.cmp, r.target]).filter(isNum));
    const x = v => L + ((v - min) / (max - min)) * (W - L - R);
    const zero = x(0);
    const svg = svgEl('svg', {
      viewBox: `0 0 ${W} ${H}`,
      role: 'img',
      'aria-label': `${breakdownLabel(c)} by ${c.dimension_label || c.dimension}`,
    });
    rows.forEach((r, i) => {
      const yy = T + i * rowH;
      const lab = svgEl('text', { x: 0, y: yy + 18 });
      const maxChars = Math.max(1, Math.floor((L - 6) / 7));
      lab.textContent = r.key.length > maxChars ? r.key.slice(0, maxChars - 1) + '…' : r.key;
      lab.setAttribute('style', 'fill: var(--text-secondary)');
      svg.append(lab);
      if (isNum(r.cmp))
        svg.append(
          svgEl('rect', {
            x: Math.min(zero, x(r.cmp)),
            y: yy + 5,
            width: Math.max(1, Math.abs(x(r.cmp) - zero)),
            height: 7,
            fill: 'var(--prior)',
          })
        );
      if (isNum(r.cur))
        svg.append(
          svgEl('rect', {
            x: Math.min(zero, x(r.cur)),
            y: yy + 13,
            width: Math.max(1, Math.abs(x(r.cur) - zero)),
            height: 11,
            fill: 'var(--metric)',
          })
        );
      if (isNum(r.target))
        svg.append(
          svgEl('line', {
            x1: x(r.target),
            x2: x(r.target),
            y1: yy + 2,
            y2: yy + 27,
            stroke: 'var(--plan)',
            'stroke-width': 2,
            'stroke-dasharray': '3 2',
          })
        );
      const v = svgEl('text', { x: W - R + 8, y: yy + 22 });
      v.textContent = fmt(r.cur, m.format, true);
      v.setAttribute('style', 'fill: var(--text-primary)');
      svg.append(v);
      const d = svgEl('text', { x: W, y: yy + 22, 'text-anchor': 'end' });
      d.textContent = fmtPct(r.pct);
      const good = r.delta ? r.delta > 0 === up : null;
      d.setAttribute(
        'style',
        `fill: ${good == null ? 'var(--text-muted)' : good ? 'var(--ok)' : 'var(--bad)'}`
      );
      svg.append(d);
      const hit = svgEl('rect', { x: 0, y: yy, width: W, height: rowH, fill: 'transparent' });
      hit.dataset.i = i;
      svg.append(hit);
    });
    host.append(svg);
    const tip = tooltip(host);
    svg.addEventListener('pointermove', e => {
      const i = e.target.dataset && e.target.dataset.i;
      if (i == null) return tip.hide();
      const r = rows[+i];
      tip.show(
        e,
        [
          r.key,
          `This period ${fmt(r.cur, m.format)}`,
          `Comparison ${fmt(r.cmp, m.format)}`,
          `Change ${fmtDelta(r.delta, m.format)} (${fmtPct(r.pct)})`,
        ].concat(isNum(r.target) ? [`Target ${fmt(r.target, m.format)}`] : [])
      );
    });
    svg.addEventListener('pointerleave', () => tip.hide());
  }
  function waterfallChart(host, c, width) {
    const src = COMPONENTS[c.from];
    const keys = bdKeys(src);
    const data = breakdownData(src);
    const m = METRICS[src.metric] || { format: src.format };
    if (!data) {
      host.append(stateBox(keys));
      return;
    }
    if (data.snap) {
      host.append(el('p', 'empty', 'A change by value needs a date field to compare two periods.'));
      return;
    }
    if (!data.additive) {
      host.append(el('p', 'empty', 'A waterfall needs additive values for each group.'));
      return;
    }
    if (data.totCur === null || data.totCmp === null || data.rows.some(row => row.delta === null)) {
      host.append(
        el('p', 'empty', 'The waterfall needs group values and totals for both periods.')
      );
      return;
    }
    const top = c.top || 6;
    const sorted = [...data.rows].sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
    const steps = sorted.slice(0, top).map(r => ({ label: r.key, v: r.delta }));
    const rest = sorted.slice(top).reduce((a, r) => a + r.delta, 0);
    if (sorted.length > top) steps.push({ label: 'Other', v: rest });
    const bars = [
      { label: 'Comparison', v: data.totCmp, total: true },
      ...steps,
      { label: 'This period', v: data.totCur, total: true },
    ];
    let run = 0;
    const segs = bars.map(b => {
      if (b.total) {
        run = b.v;
        return { ...b, y0: 0, y1: b.v };
      }
      const y0 = run;
      run += b.v;
      return { ...b, y0, y1: run };
    });
    const [yMin, yMax] = barDomain(segs.flatMap(s => [s.y0 * 1.05, s.y1 * 1.05]));
    const W = Math.max(width, 66 + segs.length * 86),
      H = chartHeight(c, 260),
      L = 56,
      R = 10,
      T = 12,
      B = 40,
      band = (W - L - R) / segs.length;
    const yv = v => T + ((yMax - v) / (yMax - yMin)) * (H - T - B);
    const up = (m.direction || 'up') !== 'down';
    const svg = svgEl('svg', {
      viewBox: `0 0 ${W} ${H}`,
      role: 'img',
      'aria-label': `${c.title || breakdownLabel(src)}: from ${fmt(data.totCmp, m.format)} to ${fmt(data.totCur, m.format)}`,
    });
    svg.style.minWidth = W + 'px';
    for (let i = 0; i <= 4; i++) {
      const v = yMin + ((yMax - yMin) * i) / 4;
      svg.append(
        svgEl('line', { x1: L, x2: W - R, y1: yv(v), y2: yv(v), stroke: 'var(--border-quiet)' })
      );
      const t = svgEl('text', { x: L - 6, y: yv(v) + 4, 'text-anchor': 'end' });
      t.textContent = fmt(v, m.format, true);
      svg.append(t);
    }
    segs.forEach((s, i) => {
      const x0 = L + band * i + band * 0.15,
        w = band * 0.7;
      const top = yv(Math.max(s.y0, s.y1)),
        h = Math.max(1, Math.abs(yv(s.y0) - yv(s.y1)));
      const fill = s.total ? 'var(--metric)' : s.v >= 0 === up ? 'var(--ok)' : 'var(--bad)';
      svg.append(
        svgEl('rect', { x: x0, y: top, width: w, height: h, fill, opacity: s.total ? 1 : 0.85 })
      );
      const t = svgEl('text', { x: x0 + w / 2, y: top - 4, 'text-anchor': 'middle' });
      t.textContent = s.total ? fmt(s.v, m.format, true) : fmtDelta(s.v, m.format);
      svg.append(t);
      const lab = svgEl('text', { x: x0 + w / 2, y: H - 22, 'text-anchor': 'middle' });
      lab.textContent = s.label.length > 11 ? s.label.slice(0, 10) + '…' : s.label;
      svg.append(lab);
    });
    const scroller = el('div', 'chart-scroll');
    scroller.append(svg);
    host.append(scroller);
  }

  // Top drivers: the dimension values that moved the metric most, in its own unit.
  function driverList(c) {
    const out = [];
    (c.from || []).forEach(bid => {
      const b = COMPONENTS[bid];
      if (!b) return;
      const data = breakdownData(b);
      if (!data?.additive || data.snap) return;
      const totalChange =
        isNum(data.totCur) && isNum(data.totCmp) ? data.totCur - data.totCmp : null;
      data.rows.forEach(r => {
        if (r.delta)
          out.push(
            Object.assign({}, r, { b, totalChange, totCur: data.totCur, totCmp: data.totCmp })
          );
      });
    });
    return out.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, c.top || 5);
  }

  // The assistant writes the recommendations and hypotheses for the drivers on screen from the same
  // numbers, one time for each period and data load. The answers stay in this browser with the copy.
  const adviceAge = (CFG.cache_hours ?? 12) * 3600e3;
  const adviceStore = () => (adviceAge ? reader.viewerStore('advice') : null);
  const advice = Object.create(null);
  const noAdvice = { status: 'idle', data: {} };
  const adviceLines = value =>
    (Array.isArray(value) ? value : []).slice(0, 2).map(line => String(line).slice(0, 400));
  function clearAdvice() {
    for (const id of Object.keys(advice)) delete advice[id];
    adviceStore()?.write(null);
  }
  function moversText() {
    return Object.values(COMPONENTS)
      .filter(b => b.type === 'breakdown')
      .map(b => {
        const data = breakdownData(b);
        if (!data) return null;
        const m = METRICS[b.metric] || { format: b.format, label: breakdownLabel(b) };
        const rows = [...data.rows]
          .sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta))
          .slice(0, 8)
          .map(
            r => `  ${r.key}: ${fmt(r.cur, m.format)} vs ${fmt(r.cmp, m.format)} (${fmtPct(r.pct)})`
          )
          .join('\n');
        return `${breakdownLabel(b)} (${m.label}, by ${b.dimension_label || b.dimension}):\n${rows}`;
      })
      .filter(Boolean)
      .join('\n\n');
  }
  function kpiText() {
    return Object.keys(METRICS)
      .map(id => {
        const e = evaluate(id);
        if (!isNum(e.fact)) return null;
        const plan = isNum(e.plan)
          ? `; plan ${fmt(e.plan, e.m.format)}, ${fmtPct(e.variance / Math.abs(e.plan || 1))} vs plan`
          : '';
        return `${e.m.label}: ${fmt(e.fact, e.m.format)} (${fmtPct(e.changePct)} vs comparison${plan})`;
      })
      .filter(Boolean)
      .join('\n');
  }
  const driverLine = (d, m, w, id) =>
    `${id}: ${m.label} from ${d.key} (${d.b.dimension_label || d.b.dimension}) went from ${fmt(d.cmp, m.format)} to ${fmt(d.cur, m.format)} (${fmtPct(d.pct)}, ${fmtDelta(d.delta, m.format)}) in ${winLabel(w.cur)} against ${winLabel(w.cmp)}`;
  // The advice for the drivers on screen. A new period or new data starts a new request.
  function adviceFor(c, list, w) {
    if (CFG.ask_agent === false || c.ask_agent === false) return noAdvice;
    const sig = [
      winLabel(w.cur),
      winLabel(w.cmp),
      ...list.map(d => `${d.b.id}:${d.key}:${Math.round(d.delta)}`),
    ].join('|');
    if (advice[c.id]?.sig === sig) return advice[c.id];
    const saved = adviceStore()?.read()?.[c.id];
    if (saved?.sig === sig && saved.data && Date.now() - saved.at < adviceAge)
      return (advice[c.id] = { sig, data: saved.data, by: String(saved.by), status: 'done' });
    if (!extras.sample) return noAdvice;
    const { ask, by } = extras.sample;
    advice[c.id] = { sig, by, status: 'loading', data: {} };
    const ids = list.map((_, i) => `${c.code || 'TOP'}-${i + 1}`);
    const lines = list
      .map((d, i) => {
        const m = METRICS[d.b.metric] || { format: d.b.format, label: breakdownLabel(d.b) };
        return `${driverLine(d, m, w, ids[i])}; the total changed by ${fmtDelta(d.totalChange, m.format)}.`;
      })
      .join('\n');
    const prompt = [
      `You are the data partner of the business behind the OWOX project "${PROJECT.title}". ${CFG.lede || ''}`,
      `Period: ${winLabel(w.cur)}, compared with ${winLabel(w.cmp)}.`,
      `The drivers to explain:\n${lines}`,
      `Headline numbers for the same period:\n${kpiText()}`,
      `Biggest moves in each breakdown on the page:\n${moversText()}`,
      `For every driver write exactly two recommendations ("do") and exactly two hypotheses to check ("check"). Each item is one plain sentence under 22 words, specific to that driver and these numbers. Use only the numbers above; never invent a number, a campaign or a cause you cannot point to in them; when the numbers cannot tell, make the check the query that would. Answer JSON only: {"drivers":[{"id":"${ids[0]}","do":["…","…"],"check":["…","…"]}, …]} with the ids ${ids.join(', ')}.`,
    ].join('\n\n');
    const settle = next => {
      if (advice[c.id]?.sig !== sig || session.signal.aborted) return;
      advice[c.id] = { sig, by, ...next };
      if (next.status === 'done')
        adviceStore()?.write(
          Object.fromEntries(
            Object.entries(advice)
              .filter(([, item]) => item.status === 'done')
              .map(([id, { sig, data, by }]) => [id, { sig, data, by, at: Date.now() }])
          )
        );
      renderAll();
    };
    ask(prompt).then(
      answer => {
        const data = {};
        for (const item of Array.isArray(answer?.drivers) ? answer.drivers : [])
          if (ids.includes(item?.id))
            data[item.id] = { do: adviceLines(item.do), check: adviceLines(item.check) };
        settle({ status: 'done', data });
      },
      error => settle({ status: 'error', data: {}, code: error?.code })
    );
    return advice[c.id];
  }
  function adviceNote(state) {
    const { by } = state;
    if (state.status === 'loading')
      return el('p', 'loading', `${by} is writing them from these numbers…`);
    if (state.status === 'error')
      return el(
        'p',
        'desc',
        state.code === 'not_granted'
          ? `Allow ${by} for this page to get recommendations.`
          : `${by} did not answer. Select Refresh data to ask again.`
      );
    return el('p', 'desc', `${by} gave none for this driver. Select Refresh data to ask again.`);
  }
  function digDeeper(d, m, w, id) {
    const idle = 'Copy a prompt to dig deeper';
    const box = el('span', 'xport');
    const b = el('button', 'xport__btn dig');
    b.type = 'button';
    b.setAttribute('aria-label', idle);
    const icon = svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    icon.append(
      svgEl('circle', {
        cx: 10.5,
        cy: 10.5,
        r: 6,
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 2,
      }),
      svgEl('path', {
        d: 'M15 15l5.5 5.5',
        stroke: 'currentColor',
        'stroke-width': 2,
        'stroke-linecap': 'round',
      })
    );
    b.append(icon);
    const tip = el('span', 'xport__tip', idle);
    b.addEventListener('click', async event => {
      event.preventDefault();
      event.stopPropagation();
      const marts = (d.b.sources || [])
        .filter(source => source.data_mart_id)
        .map(source => {
          const url = publicOrigin
            ? ` (${dashboardSourceUrl(publicOrigin, PROJECT.id, source.data_mart_id)})`
            : '';
          return `${source.title || source.data_mart_id}${url}${source.via ? ', ' + source.via : ''}`;
        })
        .join('; ')
        .replace(/\.$/, '');
      const text = [
        `Use my ${SERVER} connection (project "${PROJECT.title}") to dig into this finding from the dashboard "${CFG.title}":`,
        `${driverLine(d, m, w, id)}; data through ${fmtDay(reader.anchor)}.`,
        `Data Marts behind it: ${marts || "see the block's Source"}.`,
        'Re-query the same two periods. Split the change into volume, rate and value where the data allows. Go one dimension deeper (channel, category, country, segment or device, whichever the data model joins), and rank the drivers until at least 80% of the change is explained. Confirm or reject each hypothesis with numbers. Separate facts, estimates and hypotheses, and invent no metrics.',
      ].join('\n\n');
      try {
        await window.navigator.clipboard.writeText(text);
        tip.textContent = 'Copied. Paste it into a chat with the OWOX connection';
      } catch {
        const field = el('textarea', 'dig__fallback');
        field.value = text;
        const body = box.closest('details').querySelector('.ins__body');
        body.querySelector('.dig__fallback')?.remove();
        body.prepend(field);
        box.closest('details').open = true;
        field.select();
        tip.textContent = 'Select and copy the prompt below';
      }
      setTimeout(() => {
        tip.textContent = idle;
      }, 4000);
    });
    box.append(b, tip);
    return box;
  }

  function driversBlock(host, c) {
    const keys = (c.from || []).flatMap(bid =>
      COMPONENTS[bid] ? [`${COMPONENTS[bid].query}@cur`, `${COMPONENTS[bid].query}@cmp`] : []
    );
    const list = driverList(c);
    if (!list.length) {
      host.append(
        loadingOf(keys) || errorOf(keys)
          ? stateBox(keys)
          : el('p', 'empty', 'No measured changes in this period.')
      );
      return;
    }
    const w = winOf(reader.period, reader.anchor);
    const answers = loadingOf(keys) ? noAdvice : adviceFor(c, list, w);

    const bar = el('div', 'drivers__bar');
    const openAll = el('button', 'linkbtn', 'Expand all');
    openAll.type = 'button';
    const closeAll = el('button', 'linkbtn', 'Collapse all');
    closeAll.type = 'button';
    bar.append(openAll, closeAll);
    const wrap = el('div', 'drivers');
    host.append(bar, wrap);
    const pctFmt = v => nf({ maximumFractionDigits: 0 }).format(Math.abs(v) * 100) + '%';
    list.forEach((d, i) => {
      const id = `${c.code || 'TOP'}-${i + 1}`;
      const m = METRICS[d.b.metric] || { format: d.b.format, label: breakdownLabel(d.b) };
      const up = (m.direction || 'up') !== 'down';
      const good = d.delta > 0 === up;
      const verb = d.delta > 0 ? 'rose' : 'fell';
      const dimLabel = d.b.dimension_label || '';
      const shareOfChange = d.totalChange ? d.delta / d.totalChange : null;
      const det = el('details', 'ins ' + (good ? 'ins--ok' : 'ins--bad'));
      const sum = el('summary');
      sum.append(el('span', 'ins__id', id));
      sum.append(
        el(
          'p',
          'ins__title',
          `${m.short || m.label} from ${d.key}${dimLabel ? ' (' + dimLabel.toLowerCase() + ')' : ''} ${verb} ${d.pct == null ? 'from zero' : pctFmt(d.pct)}`
        )
      );
      sum.append(
        el('span', 'ins__impact ' + (good ? 'up-good' : 'down-bad'), fmtDelta(d.delta, m.format))
      );
      sum.append(
        el('span', 'mono', isNum(shareOfChange) ? `${pctFmt(shareOfChange)} of change` : '')
      );
      sum.append(digDeeper(d, m, w, id));
      det.append(sum);
      const body = el('div', 'ins__body');
      const sec = (h, tag, content) => {
        const s0 = el('div');
        const hh = el('h4');
        hh.append(el('span', 'tag', tag), document.createTextNode(h));
        s0.append(hh);
        s0.append(content);
        return s0;
      };
      body.append(
        sec(
          'What happened',
          'Fact',
          el(
            'p',
            null,
            `${m.label} from ${d.key} was ${fmt(d.cur, m.format)} in ${winLabel(w.cur)}, against ${fmt(d.cmp, m.format)} in ${winLabel(w.cmp)}.`
          )
        )
      );
      // Why it matters: the move's share of the period's change, then where the metric stands against plan and the year.
      const why = [];
      const P = CFG.primary_metric && METRICS[CFG.primary_metric];
      const isPrimary = P && d.b.metric === CFG.primary_metric;
      if (d.totalChange)
        why.push(
          `${d.key} ${Math.sign(d.delta) === Math.sign(d.totalChange) ? 'is' : 'offsets'} ${pctFmt(shareOfChange)} of the ${fmtDelta(d.totalChange, m.format)} change in ${m.label.toLowerCase()}${isPrimary ? ", the project's key metric" : ''}.`
        );
      // In the key metric's unit only where the config gives an unambiguous formula (change × named metrics).
      if (P && !isPrimary && m.to_primary && m.to_primary.multiply) {
        const facts = m.to_primary.multiply.map(x => {
          const factor = METRICS[x];
          const v = factor && windowValue(factor, 'cur');
          return isNum(v) ? { v, label: factor.label } : null;
        });
        if (facts.every(Boolean)) {
          const est = facts.reduce((acc, f) => acc * f.v, d.delta);
          why.push(
            `About ${fmtDelta(est, P.format)} of ${P.label.toLowerCase()} (change × ${facts.map(f => f.label.toLowerCase()).join(' × ')}).`
          );
        }
      }
      const ev = m.plan ? evaluate(d.b.metric) : null;
      if (ev?.plan && isNum(ev.variance))
        why.push(
          `${m.label} is ${fmtPct(ev.variance / Math.abs(ev.plan))} vs plan for the period (${fmtDelta(ev.variance, m.format)}).`
        );
      if (ev && m.plan && !flat(m) && reader.anchor) {
        const y = D.year(reader.anchor),
          yearPlan = planFor(m, [`${y}-01-01`, `${y}-12-31`]),
          fy = forecastYear(m);
        if (isNum(yearPlan) && isNum(fy))
          why.push(
            `Full-year forecast ${fmt(fy, m.format, true)} against the ${y} plan of ${fmt(yearPlan, m.format, true)}: ${fmtDelta(fy - yearPlan, m.format)}.`
          );
      }
      body.append(
        sec(
          'Why it matters',
          'Estimate',
          el('p', null, why.join(' ') || `${d.key} moved by ${fmtDelta(d.delta, m.format)}.`)
        )
      );
      const pb =
        (c.playbook && c.playbook[d.b.id] && c.playbook[d.b.id][d.delta > 0 ? 'up' : 'down']) ||
        null;

      const written = answers.status === 'done' && answers.data[id];
      for (const [key, title] of [
        ['do', 'What to do'],
        ['check', 'What to check'],
      ]) {
        const lines = (written?.[key]?.length ? written : pb)?.[key];
        if (lines?.length) {
          const ul = el('ul');
          for (const line of lines) ul.append(el('li', null, line));
          body.append(sec(title, 'Hypothesis', ul));
        } else if (answers !== noAdvice) {
          body.append(sec(title, 'Hypothesis', adviceNote(answers)));
        }
      }
      if (written)
        body.append(
          el(
            'p',
            'desc',
            `${answers.by} wrote this for ${winLabel(w.cur)} from the numbers on this page. A change of data or period gives new text.`
          )
        );
      det.append(body);
      wrap.append(det);
    });
    openAll.addEventListener('click', () =>
      wrap.querySelectorAll('details').forEach(x => (x.open = true))
    );
    closeAll.addEventListener('click', () =>
      wrap.querySelectorAll('details').forEach(x => (x.open = false))
    );
  }
  // ---------- tables ----------
  // A click on a column head sorts the rows by it; a second click reverses the order. The choice
  // stays through re-renders. The head and the totals row stay in view while the rows scroll.
  const sortState = Object.create(null);
  function sortableTable(id, cols, rows, opts = {}) {
    const st = sortState[id] || opts.sort || null;
    const wrap = el('div', 'table-wrap table-scroll');
    const t = el('table');
    if (opts.label) t.setAttribute('aria-label', opts.label);
    const thead = el('thead');
    const tr = el('tr');
    cols.forEach(col => {
      const th = el('th', col.num ? 'num' : null);
      th.scope = 'col';
      const on = st && st.by === col.key;
      if (on) th.setAttribute('aria-sort', st.dir < 0 ? 'descending' : 'ascending');
      const b = el('button', 'th-sort', col.label);
      b.type = 'button';
      b.dataset.key = col.key;
      const arrow = el('span', 'th-sort__arrow', on ? (st.dir < 0 ? '↓' : '↑') : '');
      arrow.setAttribute('aria-hidden', 'true');
      b.append(arrow);
      b.addEventListener('click', () => {
        sortState[id] = { by: col.key, dir: on ? -st.dir : col.num ? -1 : 1 };
        const next = sortableTable(id, cols, rows, opts);
        wrap.replaceWith(next);
        next.querySelector(`.th-sort[data-key="${CSS.escape(col.key)}"]`)?.focus();
      });
      th.append(b);
      tr.append(th);
    });
    thead.append(tr);
    t.append(thead);
    const tb = el('tbody');
    for (const r of st ? dashboardSortRows(rows, x => x.v[st.by], st.dir) : rows) {
      const row = el('tr');
      row.append(...r.cells());
      tb.append(row);
    }
    t.append(tb);
    if (opts.foot) {
      const tf = el('tfoot');
      const row = el('tr');
      row.append(...opts.foot());
      tf.append(row);
      t.append(tf);
    }
    wrap.append(t);
    return wrap;
  }
  function tableBlock(host, c) {
    const src = COMPONENTS[c.from];
    const keys = bdKeys(src);
    const data = breakdownData(src);
    const m = METRICS[src.metric] || { format: src.format };
    if (!data) {
      host.append(stateBox(keys));
      return;
    }
    const up = (m.direction || 'up') !== 'down';
    const cols = [
      { key: 'key', label: src.dimension_label || 'Value' },
      { key: 'cur', label: 'This period', num: true },
      { key: 'cmp', label: 'Comparison', num: true },
      { key: 'delta', label: 'Change', num: true },
      { key: 'pct', label: 'Change %', num: true },
    ];
    if (data.additive) cols.push({ key: 'share', label: 'Share', num: true });
    const share = v =>
      v == null ? '—' : nf({ style: 'percent', maximumFractionDigits: 1 }).format(v);
    const cells = (r, total) => {
      const good = !total && r.delta ? r.delta > 0 === up : null;
      const out = [
        el('td', null, r.key),
        el('td', 'num', fmt(r.cur, m.format)),
        el('td', 'num', fmt(r.cmp, m.format)),
        el(
          'td',
          'num ' + (good == null ? '' : good ? 'up-good' : 'down-bad'),
          (total ? '' : arrow(r.delta)) + fmtDelta(r.delta, m.format)
        ),
        el('td', 'num', fmtPct(r.pct)),
      ];
      if (data.additive) out.push(el('td', 'num', total ? (r.cur ? '100%' : '—') : share(r.share)));
      return out;
    };
    const delta = isNum(data.totCur) && isNum(data.totCmp) ? data.totCur - data.totCmp : null;
    const total = {
      key: 'Total',
      cur: data.totCur,
      cmp: data.totCmp,
      delta,
      pct: delta !== null && data.totCmp ? delta / Math.abs(data.totCmp) : null,
    };
    host.append(
      sortableTable(
        c.id,
        cols,
        data.rows.map(r => ({ v: r, cells: () => cells(r) })),
        {
          label: c.title || breakdownLabel(src),
          sort: { by: 'cur', dir: -1 },
          foot: () => cells(total, true),
        }
      )
    );
  }

  // ---------- scorecards ----------
  function scorecard(id, parent) {
    const ev = evaluate(id);
    const m = ev.m;
    const card = el('article', 'card card--' + ev.status);
    card.id = `card-${id}`;
    const row = el('div', 'card__row');
    const name = el('h2', 'card__name', m.short && m.label.length > 18 ? m.short : m.label);
    const firstKey = metricKeys(m)[0];
    const upd = firstKey && tableOf(firstKey) && tableOf(firstKey).updated;
    name.append(help([m.about, upd ? `Source tables updated ${fmtStamp(upd)}` : null]));
    const statusText = {
      ok: ev.refKind === 'comparison' ? 'Ahead' : 'On track',
      warn: 'Slightly behind',
      bad: 'Behind',
      idle: m.static ? 'No comparison' : 'Not measurable',
    }[ev.status];
    const st = el('span', 'status status--' + ev.status);
    st.append(
      el('i'),
      document.createTextNode(
        isNum(ev.fact)
          ? statusText
          : loadingOf(metricKeys(m))
            ? activity.busy
              ? 'Loading'
              : 'Awaiting data'
            : statusText
      )
    );
    row.append(st);
    // The card exports like a chart: the series of the metric, its period values and its plan.
    const exported = {
      id: `card-${id}`,
      type: 'trend',
      metric: id,
      title: m.label,
      export: parent.export,
    };
    if (sheets.exportable(exported)) row.append(sheets.button(exported));
    card.append(row, name);
    const exportPanel = sheets.panel(exported);
    if (exportPanel) card.append(exportPanel);
    const err = errorOf(metricKeys(m));
    const big = isNum(ev.fact) && Math.abs(ev.fact) >= 1e6;
    const factEl = el(
      'p',
      'card__fact',
      isNum(ev.fact)
        ? big
          ? nf({
              notation: 'compact',
              maximumFractionDigits: 2,
              ...(m.format === 'currency' ? { style: 'currency', currency: CURRENCY } : {}),
            }).format(ev.fact)
          : fmt(ev.fact, m.format)
        : '—'
    );
    if (big) factEl.title = fmt(ev.fact, m.format);
    card.append(factEl);
    const ch = el(
      'p',
      'card__change ' + (ev.good == null ? 'flat' : ev.good ? 'up-good' : 'down-bad')
    );
    ch.textContent = isNum(ev.change)
      ? `${arrow(ev.change)}${fmtPct(ev.changePct)} · ${fmtDelta(ev.change, m.format)}`
      : '—';
    if (isNum(ev.change)) ch.title = `vs ${winOf(reader.period, reader.anchor).cmpLabel}`;
    card.append(ch);
    const lines = el('ul', 'card__lines');
    const li = (k, v) => {
      const l = el('li');
      l.append(el('em', null, k + ' '), document.createTextNode(v));
      lines.append(l);
    };
    if (m.plan)
      li(
        'Plan',
        isNum(ev.plan)
          ? `${fmt(ev.plan, m.format, true)} · ${fmtDelta(ev.variance, m.format)}`
          : 'no plan data'
      );
    if (isNum(ev.target))
      li(
        m.target.horizon === 'year' ? 'Year target' : 'Target',
        `${fmt(ev.target, m.format)}${isNum(ev.gap) && m.target.horizon === 'year' ? ' · gap ' + fmtDelta(ev.gap, m.format) : ''}`
      );
    if (ev.fc) li(ev.fc.label, fmt(ev.fc.value, m.format));
    card.append(sparkline(m, ev));
    if (lines.childNodes.length) card.append(lines);
    if (err) card.append(failNote(err));
    card.append(sourceBlock(m.sources, undefined, undefined, { type: 'trend', metric: id }));
    return card;
  }

  // ---------- summary (templated from the same numbers) ----------
  function renderSummary() {
    const box = $('summary');
    const ids = CFG.summary_metrics || [];
    box.replaceChildren();
    const forecastLine = forecastUi?.summary();
    if (forecastLine) {
      box.append(forecastLine);
      box.hidden = false;
      return;
    }
    if (!ids.length || !reader.anchor) {
      box.hidden = true;
      return;
    }
    const p = el('p');
    const cls = good => (good == null ? null : good ? 'up-good' : 'down-bad');
    const evs = ids.map(id => evaluate(id)).filter(e => e && isNum(e.fact));
    evs.forEach((e, i) => {
      const m = e.m;
      if (i) p.append(document.createTextNode(' · '));
      p.append(
        document.createTextNode(`${m.short || m.label} `),
        el('b', null, fmt(e.fact, m.format, true))
      );
      if (isNum(e.changePct))
        p.append(document.createTextNode(' '), el('span', cls(e.good), fmtPct(e.changePct)));
      if (isNum(e.plan) && e.plan) {
        const good = e.up ? e.variance >= 0 : e.variance <= 0;
        p.append(
          document.createTextNode(', '),
          el('span', cls(good), `${fmtPct(e.variance / Math.abs(e.plan))} vs plan`)
        );
      } else if (isNum(e.target) && (m.target.horizon || 'period') === 'period') {
        const good = e.up ? e.fact >= e.target : e.fact <= e.target;
        p.append(
          document.createTextNode(', '),
          el('span', cls(good), `${good ? 'meets' : 'misses'} ${fmt(e.target, m.format)}`)
        );
      }
    });
    if (!evs.length) {
      box.hidden = true;
      return;
    }
    box.append(p);
    box.hidden = false;
  }

  // ---------- the Data tab: where each tab's numbers come from, how fresh they are, what to add ----------
  function dataBlock(c) {
    const { art, body } = block(c, c.title || 'Data');
    if (CFG.lede) body.append(el('p', 'desc', CFG.lede));
    const h = t => el('p', 'mono-label data__h', t);
    // Data Marts per tab, from the Source of every block on it.
    body.append(h("Where each tab's numbers come from"));
    const tabRows = [];
    PAGES.forEach(p => {
      const marts = new Map();
      const add = list =>
        (list || []).forEach(
          x => x.data_mart_id && marts.set(x.data_mart_id, x.title || x.data_mart_id)
        );
      (p.components || []).forEach(k => {
        add(k.sources || (reader.forecast.types.has(k.type) ? forecastUi.sources() : null));
        if (k.metric && METRICS[k.metric]) add(METRICS[k.metric].sources);
        (k.metrics || []).forEach(mid => METRICS[mid] && add(METRICS[mid].sources));
        if (k.from) [].concat(k.from).forEach(b => COMPONENTS[b] && add(COMPONENTS[b].sources));
      });
      if (!marts.size) return;
      tabRows.push({
        v: { tab: p.title, marts: [...marts.values()].join(' · ') },
        cells: () => {
          const td = el('td');
          [...marts].forEach(([id, title], i) => {
            if (i) td.append(document.createTextNode(' · '));
            td.append(martLink(id, title));
          });
          return [el('td', null, p.title), td];
        },
      });
    });
    body.append(
      sortableTable(
        `${c.id}:tabs`,
        [
          { key: 'tab', label: 'Tab' },
          { key: 'marts', label: 'Data Marts' },
        ],
        tabRows,
        { label: "Where each tab's numbers come from" }
      )
    );
    // Freshness of the Data Marts loaded in this view.
    const fresh = new Map();
    for (const { table: t } of reader.cachedReads) {
      if (t && t.mart && t.mart.title) {
        const prev = fresh.get(t.mart.title);
        if (!prev || (t.updated || '') > (prev.updated || ''))
          fresh.set(t.mart.title, { updated: t.updated, coverage: t.coverage, id: t.mart.id });
      }
    }
    if (fresh.size) {
      body.append(h('Freshness: when the source tables were last written'));
      body.append(
        sortableTable(
          `${c.id}:fresh`,
          [
            { key: 'mart', label: 'Data Mart' },
            { key: 'updated', label: 'Source tables updated', num: true },
          ],
          [...fresh].map(([title, f]) => ({
            v: { mart: title, updated: f.updated },
            cells: () => [
              el('td', null, title),
              el(
                'td',
                'num',
                f.updated
                  ? fmtStamp(f.updated) + (f.coverage === 'partial' ? ' (at least)' : '')
                  : 'not reported'
              ),
            ],
          })),
          { label: 'Freshness of the Data Marts', sort: { by: 'mart', dir: 1 } }
        )
      );
      body.append(el('p', 'desc', 'Data Marts appear here after you load their data.'));
    }
    appendNotesAndImprovements(body, true);
    return art;
  }

  function appendNotesAndImprovements(body, dataTab = false) {
    const notes = PAGES.flatMap(p => p.components || [])
      .filter(c => c.type === 'notes')
      .flatMap(c => c.items || []);
    if (notes.length) {
      if (dataTab) body.append(el('p', 'mono-label data__h', 'How these numbers are read'));
      const ol = el('ol', 'notes');
      notes.forEach(t => ol.append(el('li', null, t)));
      body.append(ol);
    }
    const more = CFG.improvements || [];
    if (more.length) {
      body.append(
        el('p', dataTab ? 'mono-label data__h' : 'mono-label', 'Get more from this dashboard')
      );
      const ul = el('ul', 'notes');
      more.forEach(x => {
        const li = el('li', null, x.text || String(x));
        if (publicOrigin && x.data_mart_id)
          li.append(martLink(x.data_mart_id, ' Open in OWOX ↗', x.field));
        ul.append(li);
      });
      body.append(ul);
    }
  }

  // ---------- page rendering ----------
  const chartTypes = {
    plan_vs_fact: planVsFactChart,
    trend: trendChart,
    breakdown: breakdownChart,
    waterfall: waterfallChart,
  };
  function renderComponent(c) {
    if (reader.forecast.types.has(c.type)) return forecastUi.render(c);
    if (c.type === 'scorecards') {
      const wrap = el('section', 'cards span-6');
      wrap.id = `c-${c.id}`;
      wrap.setAttribute('aria-label', c.title || 'Key numbers');
      // The row has a link and is outlined when opened from it, but it has no head for icons.
      if (held && held.id === c.id && Date.now() < held.flash) wrap.classList.add('block--target');
      (c.metrics || []).forEach(id => METRICS[id] && wrap.append(scorecard(id, c)));
      return wrap;
    }
    if (c.type === 'notes') return null;
    if (c.type === 'data') return dataBlock(c);
    const m = METRICS[c.metric] || (COMPONENTS[c.from] && METRICS[COMPONENTS[c.from].metric]);
    const source =
      c.type === 'breakdown' ? c : ['waterfall', 'table'].includes(c.type) && COMPONENTS[c.from];
    const title = c.title || (source && breakdownLabel(source)) || m?.label || '';
    const { art, body } = block(c, title, { help: m ? [m.about] : null });
    const host = el('div', 'chart');
    if (Object.hasOwn(chartTypes, c.type)) {
      plot(host, c, chartTypes[c.type]);
    } else if (c.type === 'drivers') {
      driversBlock(host, c);
    } else if (c.type === 'table') {
      tableBlock(host, c);
    }
    body.append(host);
    const sources =
      c.sources ||
      (c.type === 'waterfall' || c.type === 'table' ? COMPONENTS[c.from].sources : null) ||
      (c.type === 'drivers'
        ? (c.from || []).flatMap(b => (COMPONENTS[b] && COMPONENTS[b].sources) || [])
        : null) ||
      (m && m.sources);
    body.append(sourceBlock(sources, c.description, c.tags, c));
    return art;
  }
  // A lever redraws the other forecast blocks in place.
  function replaceComponent(c) {
    const old = $(`c-${c.id}`);
    if (!old) return;
    for (const host of old.querySelectorAll('.chart')) chartObserver.unobserve(host);
    old.replaceWith(renderComponent(c));
  }
  // A table is known by its block and its place among that block's tables.
  function tableKey(node, all) {
    const host = node.closest('[id]');
    return `${host?.id}|${[...all].filter(n => n.closest('[id]') === host).indexOf(node)}`;
  }
  function renderAll() {
    chartObserver.disconnect();
    const holder = $('pages');
    // Keep open Source sections and insight cards open across re-renders.
    const openIds = new Set(
      [...holder.querySelectorAll('details[open]')].map(
        d => d.closest('[id]') && d.closest('[id]').id + '|' + [...d.parentNode.children].indexOf(d)
      )
    );
    const scroll = window.scrollY;
    // Each answer rebuilds the page. Tables and a full-screen block keep their own scroll while the
    // same page is drawn again, also across a draw that shows a block loading without its table.
    const sameView = rendered.page === reader.activePage;
    if (!sameView) rendered.scroll.clear();
    holder.querySelectorAll('.table-scroll').forEach((n, i, all) => {
      const key = tableKey(n, all);
      rendered.scroll.set(key, [n.scrollTop, n.scrollLeft]);
    });
    const fullScroll =
      sameView && rendered.full === fullId ? holder.querySelector('.block--full')?.scrollTop : 0;
    holder.replaceChildren();
    const p = PAGES[reader.activePage];
    if (!p) return;
    const grid = el('div', 'grid');
    (p.components || []).forEach(c => {
      try {
        const n = renderComponent(c);
        if (n) grid.append(n);
      } catch (e) {
        const { art, body } = block(c, c.title || c.type);
        body.append(el('p', 'state state--bad', 'This block could not be drawn: ' + e.message));
        grid.append(art);
      }
    });
    holder.append(grid);
    holder.querySelectorAll('details').forEach(d => {
      const host = d.closest('[id]');
      if (host && openIds.has(host.id + '|' + [...d.parentNode.children].indexOf(d))) d.open = true;
    });
    holder.querySelectorAll('.table-scroll').forEach((n, i, all) => {
      const kept = rendered.scroll.get(tableKey(n, all));
      if (!kept) return;
      n.scrollTop = kept[0];
      n.scrollLeft = kept[1];
    });
    const full = holder.querySelector('.block--full');
    if (full && fullScroll) full.scrollTop = fullScroll;
    rendered.page = reader.activePage;
    rendered.full = fullId;
    isolate(full);
    window.scrollTo(0, scroll);
    keepHeld();
    renderSummary();
    renderControls();
  }

  const ui = {
    CFG,
    PROJECT,
    QUERIES,
    METRICS,
    PAGES,
    COMPONENTS,
    app,
    session,
    reader,
    publicOrigin,
    el,
    svgEl,
    isNum,
    nf,
    fmt,
    fmtPct,
    fmtDay,
    fmtMonth,
    find: $,
    martLink,
    placePop,
    stateBox,
    block,
    sourceBlock,
    niceMax,
    tooltip,
    plot,
    chartHeight,
    replaceComponent,
    renderSummary,
    renderAll,
    winLabel,
    extras: () => extras,
    connect: reader.connect,
  };
  const sheets = dashboardUi.createSheetsExport(ui);
  const forecastUi = CFG.forecast ? dashboardUi.createForecast(ui) : null;
  const wantsAdvice =
    CFG.ask_agent !== false &&
    PAGES.some(p => p.components.some(c => c.type === 'drivers' && c.ask_agent !== false));
  app.connectExtras?.({ forecast: Boolean(forecastUi), advice: wantsAdvice }, (name, value) => {
    if (session.signal.aborted) return;
    extras[name] = value;
    if (name === 'runs') {
      const stop = value.subscribe(docs => {
        sharedRuns = (Array.isArray(docs) ? docs : []).flatMap(cleanDashboardRuns);
        sharedReady = true;
        // Another tab of this viewer can write the document at the same time. The page writes
        // one more time when the last run of this tab is not in the document.
        const last = localRuns[0]?.at;
        const stored = sharedRuns.some(run => run.by === value.me && run.at === last);
        if (last && last !== republished && !stored) {
          republished = last;
          unsaved = true;
        }
        saveRuns();
        void renderLog();
      });
      if (typeof stop === 'function')
        session.signal.addEventListener('abort', stop, { once: true });
    }
    renderAll();
  });

  $('kicker').textContent = CFG.kicker || [PROJECT.title, CFG.context].filter(Boolean).join(' · ');
  (function about() {
    if (PAGES.some(p => (p.components || []).some(k => k.type === 'data'))) {
      $('about').hidden = true;
      return;
    }
    const body = $('about-body');
    body.append(
      el(
        'p',
        'desc',
        CFG.lede ||
          `This dashboard reads from OWOX Data Marts through your ${SERVER} connection when you open it or select Refresh data.`
      )
    );
    appendNotesAndImprovements(body);
  })();
  const sel = $('period');
  if (!CFG.anchor || forecastOnly) sel.hidden = true;
  periodKeys.forEach(k => {
    const o = el('option', null, PERIODS[k].label);
    o.value = k;
    sel.append(o);
  });
  sel.value = reader.period;
  const cmpSel = $('compare');
  const showCompare = () => {
    const w = winOf(reader.period, reader.anchor || D.today());
    cmpSel.hidden = !CFG.anchor || forecastOnly;
    cmpSel.title = hasBoth(reader.period)
      ? ''
      : 'This period always compares with the same dates one year earlier.';
    cmpSel.value = w.cmpShort === 'last year' ? 'last_year' : 'previous';
  };
  showCompare();
  sel.addEventListener('change', () => {
    void reader.select({ period: sel.value });
    showCompare();
  });
  cmpSel.addEventListener('change', () => {
    void reader.select({ compare: cmpSel.value });
  });
  if (PAGES.length > 1) {
    const tabs = $('tabs');
    tabs.hidden = false;
    PAGES.forEach((p, i) => {
      const b = el('button', 'tab', p.title);
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', i === reader.activePage ? 'true' : 'false');
      b.addEventListener('click', () => {
        if (i === reader.activePage) return;
        markTabs(i);
        held = null;
        // The tab goes into the address, so a link opens it and Back returns to the previous tab.
        ownHash = ANCHORS[i].tab;
        window.location.hash = ownHash;
        void reader.select({ page: i });
      });
      tabs.append(b);
    });
  }

  refreshButton.addEventListener('click', () => {
    clearAdvice();
    void reader.loadPage(true);
  });
  void reader.select();
};
