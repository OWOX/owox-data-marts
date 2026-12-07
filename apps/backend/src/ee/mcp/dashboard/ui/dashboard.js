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
/* global dashboardUi, dateFilters, makeDashboardToday, stringifySortedJson, seriesDateUnit, dashboardPeriods, scorecardStatus, closingPlanValue, compareBreakdown */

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

async function readDashboardCalls(calls, active, read) {
  const pending = calls.entries();
  async function readNext() {
    while (active()) {
      const next = pending.next();
      if (next.done) return;
      const [key, call] = next.value;
      await read(key, call);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, calls.size) }, readNext));
}

const isSnap = m => m.kind === 'snapshot';
const flat = m => m.kind === 'ratio' || isSnap(m);

function createDashboardReader(CFG, app, session, onChange, log) {
  const TOOL = 'query_data_mart';
  const TZ = CFG.time_zone || 'UTC';
  const QUERIES = CFG.queries || {};
  const METRICS = CFG.metrics || {};
  const PAGES = CFG.pages || [];
  let activePage = 0;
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
  function plannedCalls() {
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
  const deniedMarts = new Map();
  const cachedRead = (key, call) => deniedMarts.get(call.input.data_mart_id) || cache.get(key);
  const activity = { busy: false, refreshing: false, completed: 0 };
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
    return expected;
  }

  function syncView() {
    for (const key of Object.keys(store)) delete store[key];
    for (const call of plannedCalls()) {
      const response = cachedRead(stringifySortedJson(call.input), call);
      if (response) store[call.key] = response;
    }
    onChange();
  }

  // With an unknown anchor, the upper bound counts every planned key before deduplication.
  function budget() {
    const unset = Boolean(CFG.anchor && !anchor);
    let raw;
    if (unset) anchor = D.today();
    try {
      raw = plannedCalls();
    } finally {
      if (unset) anchor = null;
    }
    const calls = distinct(raw);
    const missing = [...calls].filter(([key, call]) => !cachedRead(key, call)?.table);
    const untried = missing.some(
      ([key, call]) =>
        !cachedRead(key, call) && (!unset || (QUERIES[call.qid].scope ?? 'static') === 'static')
    );
    return {
      n: unset ? raw.length : missing.length || calls.size,
      missing: missing.length > 0,
      untried,
      unset,
    };
  }

  async function callHost(signal, call) {
    try {
      return await withDashboardDeadline(signal, call);
    } catch (error) {
      if (!signal.aborted)
        pauseReason ??= error?.message ? error : Error('The host did not confirm the request.');
      throw error;
    }
  }

  async function readCall(call, signal) {
    const martId = call.input.data_mart_id;
    const key = stringifySortedJson(call.input);
    if (cache.get(key)?.table) return cache.get(key);
    const label = QUERIES[call.qid].label || call.qid;
    const item = log.start(label, call.input);
    try {
      const result = await callHost(signal, options =>
        app.callServerTool({ name: TOOL, arguments: call.input }, options)
      );
      if (signal.aborted) return;
      const table = dashboardUi.extractTable(
        result,
        call.input.data_mart_id,
        expectedFields(call.qid)
      );
      if (deniedMarts.has(martId)) return deniedMarts.get(martId);
      const record = { table, error: null };
      cache.set(key, record);
      log.update(item, label + ' · ' + table.rows.length + ' rows');
      activity.completed++;
      return record;
    } catch (error) {
      if (signal.aborted) return;
      const message = String(error?.message || 'The host declined the request.').slice(0, 240);
      const failed = { table: null, error: { message } };
      if (error?.deniedDataMart === martId) {
        deniedMarts.set(martId, failed);
        for (const [readKey, record] of cache)
          if (record.table?.mart.id === martId) cache.delete(readKey);
        log.clear(martId, item);
        if (CFG.anchor && QUERIES[CFG.anchor.query].data_mart_id === martId) anchor = null;
      }
      cache.set(key, failed);
      log.update(item, label + ' · ' + message);
      throw error;
    }
  }

  async function loadPage(refresh = false) {
    if (activity.busy || session.signal.aborted || !app.getHostCapabilities()?.serverTools) return;
    const cost = budget();
    if (!cost.n || (!refresh && (!cost.untried || pauseReason))) return;
    const page = activePage;
    const batch = new AbortController();
    const signal = batch.signal;
    const closeBatch = () => batch.abort(session.signal.reason);
    session.signal.addEventListener('abort', closeBatch, { once: true });
    activity.busy = true;
    activity.refreshing = refresh;
    pauseReason = undefined;
    problem = undefined;
    activity.completed = 0;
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
        cache.clear();
        deniedMarts.clear();
        anchor = null;
        log.clear();
        pauseReason = error;
      } else if (page === activePage) {
        problem ??= error;
      }
      syncView();
    }
    syncView();
    try {
      if (app.beforeLoad) await callHost(signal, options => app.beforeLoad(options.signal));
      if (signal.aborted || page !== activePage) return;
      let anchorKey;
      if (CFG.anchor && !anchor) {
        const call = plannedCalls().find(call => call.qid === CFG.anchor.query);
        if (!call) throw Error('The dashboard date anchor needs a static query.');
        anchorKey = stringifySortedJson(call.input);
        if (refresh || !cachedRead(anchorKey, call)?.error) {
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
      const calls = distinct(plannedCalls());
      await readDashboardCalls(
        calls,
        () => !pauseReason && !signal.aborted && page === activePage,
        async (key, call) => {
          if (key === anchorKey || deniedMarts.has(call.input.data_mart_id)) return;
          if (!anchor && !isStatic(call.qid)) return;
          const record = cache.get(key);
          if (!reload && record && (!refresh || record.table)) return;
          if (reload) cache.delete(key);
          try {
            await readCall(call, signal);
            if (!signal.aborted) syncView();
          } catch (error) {
            fail(error);
          }
        }
      );
    } catch (error) {
      fail(error);
    } finally {
      session.signal.removeEventListener('abort', closeBatch);
      if (!session.signal.aborted) {
        activity.busy = false;
        activity.refreshing = false;
        if (!signal.aborted && page !== activePage) await select();
        else syncView();
      }
    }
  }

  function select({
    page = activePage,
    period: nextPeriod = period,
    compare: nextCompare = compare,
  } = {}) {
    activePage = page;
    period = nextPeriod;
    compare = nextCompare;
    if (!activity.busy) problem = undefined;
    syncView();
    return loadPage();
  }

  function computeAnchor() {
    if (!CFG.anchor) return;
    const t = store[CFG.anchor.query] && store[CFG.anchor.query].table;
    if (!t || !t.rows.length) return;
    const field = CFG.anchor.value || CFG.anchor.date_field;
    let max = null;
    t.rows.forEach(r => {
      const d = toDay(r[field]);
      if (d && (!max || d > max)) max = d;
    });
    if (!max) return;
    // The last complete day: a day equal to (or after) today is still being written.
    const today = D.today();
    anchor = max >= today ? D.add(today, -1) : max;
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

  const log = {
    start(label, input) {
      const list = $('query-log');
      $('log').hidden = false;
      const item = el('li', null, label + ' · reading');
      item.dataset.mart = input.data_mart_id;
      const exact = el('details');
      exact.append(
        el('summary', null, 'query_data_mart arguments'),
        el('pre', 'cfg', JSON.stringify(input, null, 2))
      );
      item.append(exact);
      list.append(item);
      return item;
    },
    update(item, text) {
      item.firstChild.textContent = text;
    },
    clear(martId, keep) {
      const list = $('query-log');
      if (martId === undefined) {
        list.replaceChildren();
        $('log').hidden = true;
      } else {
        for (const entry of [...list.children])
          if (entry !== keep && entry.dataset.mart === martId) entry.remove();
      }
    },
  };
  const reader = createDashboardReader(CFG, app, session, renderAll, log);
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

  function renderControls() {
    const cost = reader.budget();
    refreshButton.textContent = activity.refreshing
      ? refreshButton.dataset.refreshing
      : refreshLabel;
    refreshButton.disabled = activity.busy || !cost.n || !app.getHostCapabilities()?.serverTools;
    const progress = $('progress');
    progress.hidden = false;
    progress.setAttribute('role', 'status');
    progress.textContent = activity.busy
      ? activity.completed + ' queries completed in this load.'
      : !app.getHostCapabilities()?.serverTools
        ? (app.unavailableMessage ?? 'This host does not allow OWOX tool calls.')
        : cost.n
          ? 'Next ' +
            (cost.missing && !cost.untried ? 'retry' : 'refresh') +
            ': ' +
            (cost.unset ? 'up to ' : '') +
            cost.n +
            ' MCP Query Run' +
            (cost.n === 1 ? '' : 's') +
            ' if successful.'
          : 'This page has no data queries.';
    const parts = ['OWOX project · ' + (PROJECT.title || PROJECT.id)];
    if (reader.anchor) {
      const w = winOf(reader.period, reader.anchor);
      parts.push(winLabel(w.cur) + ' vs ' + winLabel(w.cmp));
    }
    $('asof').textContent = parts.join(' · ');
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
  function help(lines) {
    const h = el('span', 'help');
    const b = el('button', 'help__btn', 'i');
    b.type = 'button';
    b.setAttribute('aria-label', 'About this number');
    const pop = el('span', 'help__pop');
    pop.setAttribute('role', 'tooltip');
    lines.filter(Boolean).forEach(t => pop.append(el('p', null, t)));
    h.append(b, pop);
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
  function sourceBlock(sources, description, tags) {
    const d = el('details', 'src');
    const sm = el('summary');
    sm.append(document.createTextNode('Source'));
    d.append(sm);
    if (description) d.append(el('p', 'src__text', description));
    // What each kind of number on the block is, said once, inside Source.
    const KIND = {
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

    return d;
  }

  const failNote = error => el('p', 'state state--bad', error.message);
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
    if (opts && opts.help) head.append(help(opts.help));
    art.append(head);
    const body = el('div', 'block__body');
    art.append(body);
    return { art, body };
  }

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
    const H = 260,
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
    const H = 230,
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
      H = 260,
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

      if (pb) {
        for (const [key, title] of [
          ['do', 'What to do'],
          ['check', 'What to check'],
        ]) {
          if (pb[key]?.length) {
            const ul = el('ul');
            for (const line of pb[key]) ul.append(el('li', null, line));
            body.append(sec(title, 'Hypothesis', ul));
          }
        }
      }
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
  const sortState = Object.create(null);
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
      ['key', src.dimension_label || 'Value'],
      ['cur', 'This period'],
      ['cmp', 'Comparison'],
      ['delta', 'Change'],
      ['pct', 'Change %'],
    ];
    if (data.additive) cols.push(['share', 'Share']);
    const st = sortState[c.id] || { by: 'cur', dir: -1 };
    const rows = [...data.rows].sort((a, b) => {
      const x = a[st.by],
        y = b[st.by];
      if (typeof x === 'string') return st.dir * String(x).localeCompare(String(y));
      return st.dir * ((x ?? -Infinity) - (y ?? -Infinity));
    });
    const wrap = el('div', 'table-wrap'),
      t = el('table'),
      thead = el('thead'),
      tr = el('tr');
    cols.forEach(([k, label]) => {
      const th = el('th', null, label + (st.by === k ? (st.dir < 0 ? ' ↓' : ' ↑') : ''));
      th.addEventListener('click', () => {
        sortState[c.id] = { by: k, dir: st.by === k ? -st.dir : -1 };
        renderAll();
      });
      tr.append(th);
    });
    thead.append(tr);
    t.append(thead);
    const tb = el('tbody');
    rows.forEach(r => {
      const row = el('tr');
      row.append(el('td', null, r.key));
      row.append(el('td', 'num', fmt(r.cur, m.format)));
      row.append(el('td', 'num', fmt(r.cmp, m.format)));
      const good = r.delta ? r.delta > 0 === up : null;
      row.append(
        el(
          'td',
          'num ' + (good == null ? '' : good ? 'up-good' : 'down-bad'),
          arrow(r.delta) + fmtDelta(r.delta, m.format)
        )
      );
      row.append(el('td', 'num', fmtPct(r.pct)));
      if (data.additive)
        row.append(
          el(
            'td',
            'num',
            r.share == null
              ? '—'
              : nf({ style: 'percent', maximumFractionDigits: 1 }).format(r.share)
          )
        );
      tb.append(row);
    });
    const tot = el('tr');
    tot.append(el('td', null, 'Total'));
    tot.append(el('td', 'num', fmt(data.totCur, m.format)));
    tot.append(el('td', 'num', fmt(data.totCmp, m.format)));
    const delta = isNum(data.totCur) && isNum(data.totCmp) ? data.totCur - data.totCmp : null;
    tot.append(el('td', 'num', fmtDelta(delta, m.format)));
    tot.append(
      el('td', 'num', fmtPct(delta !== null && data.totCmp ? delta / Math.abs(data.totCmp) : null))
    );
    if (data.additive) tot.append(el('td', 'num', data.totCur ? '100%' : '—'));
    tb.append(tot);
    t.append(tb);
    wrap.append(t);
    host.append(wrap);
  }

  // ---------- scorecards ----------
  function scorecard(id) {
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
    card.append(row, name);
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
    card.append(sourceBlock(m.sources));
    return card;
  }

  // ---------- summary (templated from the same numbers) ----------
  function renderSummary() {
    const box = $('summary');
    const ids = CFG.summary_metrics || [];
    box.replaceChildren();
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
    const t1 = el('table');
    const hr = el('tr');
    ['Tab', 'Data Marts'].forEach(x => hr.append(el('th', null, x)));
    const th1 = el('thead');
    th1.append(hr);
    t1.append(th1);
    const tb1 = el('tbody');
    PAGES.forEach(p => {
      const marts = new Map();
      const add = list =>
        (list || []).forEach(
          x => x.data_mart_id && marts.set(x.data_mart_id, x.title || x.data_mart_id)
        );
      (p.components || []).forEach(k => {
        add(k.sources);
        if (k.metric && METRICS[k.metric]) add(METRICS[k.metric].sources);
        (k.metrics || []).forEach(mid => METRICS[mid] && add(METRICS[mid].sources));
        if (k.from) [].concat(k.from).forEach(b => COMPONENTS[b] && add(COMPONENTS[b].sources));
      });
      if (!marts.size) return;
      const tr = el('tr');
      tr.append(el('td', null, p.title));
      const td = el('td');
      [...marts].forEach(([id, title], i) => {
        if (i) td.append(document.createTextNode(' · '));
        td.append(martLink(id, title));
      });
      tr.append(td);
      tb1.append(tr);
    });
    t1.append(tb1);
    const w1 = el('div', 'table-wrap');
    w1.append(t1);
    body.append(w1);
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
      const t2 = el('table');
      const r2 = el('tr');
      ['Data Mart', 'Source tables updated'].forEach(x => r2.append(el('th', null, x)));
      const th2 = el('thead');
      th2.append(r2);
      t2.append(th2);
      const tb2 = el('tbody');
      [...fresh]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .forEach(([title, f]) => {
          const tr = el('tr');
          tr.append(el('td', null, title));
          tr.append(
            el(
              'td',
              'num',
              f.updated
                ? fmtStamp(f.updated) + (f.coverage === 'partial' ? ' (at least)' : '')
                : 'not reported'
            )
          );
          tb2.append(tr);
        });
      t2.append(tb2);
      const w2 = el('div', 'table-wrap');
      w2.append(t2);
      body.append(w2);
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
    if (c.type === 'scorecards') {
      const wrap = el('section', 'cards span-6');
      wrap.id = `c-${c.id}`;
      wrap.setAttribute('aria-label', c.title || 'Key numbers');
      (c.metrics || []).forEach(id => METRICS[id] && wrap.append(scorecard(id)));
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
      plots.set(host, { draw: chartTypes[c.type], component: c });
      chartObserver.observe(host);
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
    body.append(sourceBlock(sources, c.description, c.tags));
    return art;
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
    window.scrollTo(0, scroll);
    renderSummary();
    renderControls();
  }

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
  if (!CFG.anchor) sel.hidden = true;
  periodKeys.forEach(k => {
    const o = el('option', null, PERIODS[k].label);
    o.value = k;
    sel.append(o);
  });
  sel.value = reader.period;
  const cmpSel = $('compare');
  const showCompare = () => {
    const w = winOf(reader.period, reader.anchor || D.today());
    cmpSel.hidden = !CFG.anchor;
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
        tabs
          .querySelectorAll('.tab')
          .forEach((t, j) => t.setAttribute('aria-selected', j === i ? 'true' : 'false'));
        void reader.select({ page: i });
      });
      tabs.append(b);
    });
  }

  refreshButton.addEventListener('click', () => void reader.loadPage(true));
  void reader.select();
};
