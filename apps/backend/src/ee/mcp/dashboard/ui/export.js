/* global setTimeout */
/* global dashboardUi, withDashboardDeadline */
/*! Adapted from the OWOX dashboard v1 renderer. MIT License. Copyright (c) 2026 OWOX. */

// An export is a set of OWOX Reports on a Google Sheets Destination, run through the viewer's own
// connection. One spreadsheet for each block. One sheet for each query behind the block.
dashboardUi.createSheetsExport = function (ui) {
  const { CFG, QUERIES, METRICS, COMPONENTS, app, session, reader, el, svgEl } = ui;
  // The Reports of each block stay in this browser. Without browser storage they stay for the
  // open view only. Each use reads the storage again, so two open tabs keep the Reports of both.
  const store = dashboardUi.browserStore(`owox-dashboard-export:${CFG.project.id}:${CFG.title}`);
  let saved = {};
  const recall = () => {
    const stored = store.read();
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) saved = stored;
    return saved;
  };
  const remember = () => store.write(saved);
  const states = Object.create(null);
  const isForecast = c => reader.forecast.types.has(c.type);
  const sheetName = text =>
    String(text)
      .replace(/[[\]*?/\\:]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 90);
  const onOwox = url =>
    typeof url === 'string' &&
    (ui.publicOrigin ? url.startsWith(ui.publicOrigin + '/') : url.startsWith('https://'));

  function show(c, state) {
    states[c.id] = state;
    ui.renderAll();
  }

  function parts(c) {
    const out = new Map();
    const add = (qid, which) => {
      const q = QUERIES[qid];
      const id = which ? `${qid}@${which}` : qid;
      if (!q || out.has(id)) return;
      const input = reader.inputOf(qid, which);
      if (!input) return;
      const period = which === 'cur' ? ' · this period' : which === 'cmp' ? ' · comparison' : '';
      out.set(id, { id, data_mart_id: q.data_mart_id, input, label: (q.label || qid) + period });
    };
    const fromMetric = id => {
      const m = METRICS[id];
      if (!m) return;
      if (m.static) add(m.static.query);
      if (m.series) add(m.series.query);
      if (m.window) for (const which of ['cur', 'cmp']) add(m.window.query, which);
      if (m.plan) add(m.plan.query);
    };
    const fromBreakdown = b => {
      if (!b?.query) return;
      if (reader.isStatic(b.query)) add(b.query);
      else for (const which of ['cur', 'cmp']) add(b.query, which);
    };
    if (c.type === 'plan_vs_fact' || c.type === 'trend') fromMetric(c.metric);
    else if (c.type === 'breakdown') fromBreakdown(c);
    else if (c.type === 'waterfall' || c.type === 'table') fromBreakdown(COMPONENTS[c.from]);
    else if (c.type === 'drivers') for (const id of c.from) fromBreakdown(COMPONENTS[id]);
    else if (isForecast(c))
      for (const baseline of Object.values(CFG.forecast.baselines))
        if (baseline.query) add(baseline.query);
    return [...out.values()];
  }
  const exportable = c =>
    Boolean(app.reportTools) &&
    CFG.export !== false &&
    c.export !== false &&
    Boolean(app.getHostCapabilities()?.serverTools) &&
    parts(c).length > 0;

  async function call(name, args) {
    try {
      const result = await withDashboardDeadline(session.signal, options =>
        app.callServerTool({ name, arguments: args }, options)
      );
      const text = result.content?.find(item => item.type === 'text')?.text;
      let data = result.structuredContent;
      if (!data && text) {
        try {
          data = JSON.parse(text);
        } catch {
          /* The host can return plain text. */
        }
      }
      return result.isError
        ? { ok: false, answered: true, code: data?.error_code, message: data?.message || text }
        : { ok: true, value: data ?? {} };
    } catch (error) {
      return { ok: false, message: error?.message, retry: !error?.clearRows };
    }
  }
  const problem = result =>
    String(result.message || 'OWOX did not confirm this request.').slice(0, 300);

  // The page confirms the project when the viewer opens the export. A host without a connection
  // check of its own gets one get_project_context call.
  async function begin(c, title) {
    states[c.id] = { busy: true, title, steps: [] };
    ui.renderAll();
    try {
      await ui.connect();
    } catch (error) {
      show(c, { error: problem({ message: error?.message }) });
      return false;
    }
    if (app.beforeLoad) return true;
    const context = await call('get_project_context', {});
    if (context.ok && context.value.current_project?.id === CFG.project.id) return true;
    show(c, {
      error: context.ok
        ? `Connect OWOX to the OWOX project “${CFG.project.title}” to export.`
        : problem(context),
    });
    return false;
  }

  async function start(c) {
    if (states[c.id]?.busy) return;
    if (!(await begin(c, 'Finding your Google Sheets Destinations…'))) return;
    const result = await call('list_destinations', { destination_type: 'google_sheets' });
    if (!result.ok) return show(c, { error: problem(result) });
    const choose = (result.value.destinations ?? []).filter(d => d.type === 'google_sheets');
    if (!choose.length) return show(c, { offerConnect: true });
    const last = recall().destination;
    choose.sort((a, b) => (b.id === last) - (a.id === last));
    show(c, { choose, last });
  }

  async function connect(c) {
    if (!(await begin(c, 'Asking OWOX for the Google connection page…'))) return;
    const title = sheetName(`${CFG.title} exports`);
    const result = await call('add_destination', { destination_type: 'google_sheets', title });
    if (!result.ok) return show(c, { error: problem(result) });
    const { authorization_url: url, setup_id: id } = result.value;
    if (!onOwox(url) || typeof id !== 'string')
      return show(c, { error: 'OWOX did not return a connection page.' });
    show(c, { setup: { url, id, title } });
  }

  async function finishConnect(c) {
    const { setup } = states[c.id];
    states[c.id] = { busy: true, title: 'Checking the Google connection…', steps: [] };
    ui.renderAll();
    const status = await call('get_credential_setup_status', { setup_id: setup.id });
    if (!status.ok) return show(c, { setup, error: problem(status) });
    if (status.value.status === 'pending')
      return show(c, {
        setup,
        error:
          'The Google connection is not complete. Complete the form on the OWOX page, then select Done again.',
      });
    if (status.value.status !== 'completed' || !status.value.credential_id)
      return show(c, {
        offerConnect: true,
        error: 'The connection page is closed. Start the connection again.',
      });
    const created = await call('add_destination', {
      destination_type: 'google_sheets',
      credential_id: status.value.credential_id,
      title: setup.title,
    });
    if (!created.ok || !created.value.destination_id)
      return show(c, { setup, error: problem(created) });
    recall().destination = created.value.destination_id;
    remember();
    return run(c, { id: created.value.destination_id, name: setup.title });
  }

  // An export goes into the spreadsheet that this block used last time. When that spreadsheet
  // cannot take the data (deleted, or its sheets changed by hand), the page exports the block one
  // more time into a new spreadsheet. The page keeps the Report IDs itself: the server rule for
  // similar Reports ignores filters, so "this period" and "comparison" of one block would collide.
  // Only these OWOX answers show a lost Report or a lost sheet. Other failures, such as a source
  // error or a request without an answer, must not start new Reports in a new spreadsheet.
  const REPORT_LOST = /^Report\b.*\bnot found/i;
  const SHEET_LOST =
    /\bCan't (?:find the sheet|open the Google spreadsheet) this report writes to\b/;
  const SPREADSHEET_REFUSED = /omit spreadsheet_id to create a new file/;
  // The second pass into a new spreadsheet exports the queries and the period of the first pass.
  async function run(c, dest, fresh = false, plan = undefined) {
    if (session.signal.aborted) return;
    plan ??= {
      list: parts(c),
      period: reader.anchor && ui.winLabel(reader.winOf(reader.period, reader.anchor).cur),
    };
    const { list, period } = plan;
    const key = `${c.id}:${dest.id}`;
    const account = dest.connectedGoogleAccount;
    const state = (states[c.id] = {
      busy: true,
      hidden: fresh && Boolean(states[c.id]?.hidden),
      title: `Exporting ${list.length === 1 ? '1 table' : list.length + ' tables'} to ${fresh ? 'a new spreadsheet' : 'Google Sheets'} (${account ? `${dest.name} · ${account}` : dest.name})…`,
      steps: [],
    });
    ui.renderAll();
    const kept = !fresh && recall()[key];
    const mem = kept && typeof kept.reports === 'object' && kept.reports ? kept : { reports: {} };
    const reused = Boolean(mem.spreadsheet_id);
    const names = new Set();
    const runs = [];
    let problems = 0;
    for (const part of list) {
      const controls = Object.fromEntries(
        ['filters', 'aggregations', 'date_buckets', 'sort', 'slices'].map(name => [
          name,
          part.input[name] ?? [],
        ])
      );
      const reportKey = `${part.data_mart_id}:${part.id}`;
      const known = typeof mem.reports[reportKey] === 'string' ? mem.reports[reportKey] : null;
      const base = sheetName(`${c.title || c.id} · ${part.label}`);
      let name = base;
      for (let n = 2; names.has(name); n++) name = `${base.slice(0, 85)} (${n})`;
      names.add(name);
      let result =
        known &&
        (await call('update_report', { report_id: known, fields: part.input.fields, ...controls }));
      const lost = Boolean(
        result && !result.ok && result.answered && REPORT_LOST.test(String(result.message))
      );
      if (!result || lost)
        result = await call('add_report', {
          data_mart_id: part.data_mart_id,
          destination_id: dest.id,
          name,
          fields: part.input.fields,
          ...Object.fromEntries(Object.entries(controls).filter(([, value]) => value.length)),
          ...(mem.spreadsheet_id && { spreadsheet_id: mem.spreadsheet_id }),
          allow_similar: true,
        });
      if (!result.ok) {
        // The sheet of a lost Report stays in the spreadsheet and keeps its name, so OWOX refuses
        // the spreadsheet. After another failure the Report can exist, or the next try can pass.
        if (lost && reused && SPREADSHEET_REFUSED.test(String(result.message)))
          return run(c, dest, true, plan);
        problems++;
        state.error = problem(result);
        state.steps.push(`${part.label}: not exported`);
        ui.renderAll();
        continue;
      }
      const value = result.value;
      const reportId = value.report_id ?? known;
      mem.reports[reportKey] = reportId;
      mem.spreadsheet_id ??= value.spreadsheet_id;
      mem.sheet_url ??= value.sheet_url;
      if (value.shared_with_requester === false) state.unshared = true;
      recall()[key] = mem;
      remember();
      const outcome = value.initial_run ?? value.run ?? {};
      let runId = outcome.status === 'queued' ? outcome.run_id : null;
      let step = 'saved';
      if (outcome.status === 'not_requested' || outcome.status === 'failed_to_queue') {
        const started = await call('run_report', { report_id: reportId });
        if (started.ok && started.value.run_id) runId = started.value.run_id;
        else {
          problems++;
          step = `Report saved, Report Run not started · ${problem(started)}`;
        }
      }
      state.steps.push(`${part.label}: ${runId ? 'running…' : step}`);
      runs.push({
        index: state.steps.length - 1,
        label: part.label,
        reportId,
        runId,
        had: Boolean(known) && !lost,
      });
      ui.renderAll();
    }
    if (typeof mem.sheet_url === 'string' && mem.sheet_url.startsWith('https://docs.google.com/'))
      state.link = mem.sheet_url;
    ui.renderAll();
    // A Report Run can take a minute or more.
    const started = Date.now();
    let pending = runs.filter(item => item.runId);
    while (pending.length && Date.now() - started < 6 * 60e3 && !session.signal.aborted) {
      await new Promise(resolve => setTimeout(resolve, 15000));
      for (const item of pending) {
        const status = await call('get_report_run_status', {
          report_id: item.reportId,
          run_id: item.runId,
        });
        const { should_poll: poll, status: outcome, error } = status.value ?? {};
        // A status request without an answer says nothing about the Report Run.
        if (status.ok ? poll : status.retry) continue;
        item.done = true;
        if (!status.ok || outcome !== 'success') problems++;
        item.trouble =
          item.had && status.ok && outcome !== 'success' && SHEET_LOST.test(String(error ?? ''));
        state.steps[item.index] =
          `${item.label}: ` +
          (!status.ok
            ? 'status unknown'
            : outcome === 'success'
              ? 'done'
              : outcome + (error ? ' · ' + String(error).slice(0, 120) : ''));
      }
      if (pending.some(item => item.done)) ui.renderAll();
      pending = pending.filter(item => !item.done);
    }
    if (session.signal.aborted) return;
    if (reused && runs.some(item => item.trouble)) return run(c, dest, true, plan);
    state.busy = false;
    state.title = problems
      ? 'The export completed with problems.'
      : pending.length
        ? `Some Report Runs are still in progress. The spreadsheet gets the data when they finish. Check the Run history in OWOX.`
        : `Exported${period ? ' for ' + period : ''}${fresh ? ' into a new spreadsheet' : ''} through the Destination ${dest.name}${account ? ` (${account})` : ''}. The Reports stay in OWOX. You can run or schedule them there.`;
    ui.renderAll();
  }

  function sheetsIcon() {
    const svg = svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    for (const [fill, d] of [
      ['#0f9d58', 'M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z'],
      ['#87ceac', 'M14.5 2v5.5H20z'],
      [
        '#fff',
        'M7 10.5h10v7.5H7zm1.4 1.4v1.6h3v-1.6zm4.2 0v1.6h3v-1.6zm-4.2 3v1.7h3v-1.7zm4.2 0v1.7h3v-1.7z',
      ],
    ])
      svg.append(svgEl('path', { fill, d }));
    return svg;
  }
  function button(c) {
    const state = states[c.id];
    const box = el('span', 'xport' + (state?.busy ? ' xport--busy' : ''));
    const b = el('button', 'xport__btn');
    b.type = 'button';
    const label = isForecast(c)
      ? 'Export the source data to Google Sheets (the forecast itself: the download icon on Levers)'
      : 'Export to Google Sheets';
    b.setAttribute('aria-label', label);
    b.append(sheetsIcon());
    b.addEventListener('click', () => {
      if (!state?.hidden) return void start(c);
      state.hidden = false;
      ui.renderAll();
    });
    box.append(b, el('span', 'xport__tip', label));
    return box;
  }
  const NOT_PICKED = 'not-picked';
  const action = (label, onClick) => {
    const b = el('button', 'btn btn--sm', label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  };
  function panel(c) {
    const state = states[c.id];
    if (!state || state.hidden) return null;
    const p = el('div', 'xpanel');
    // A running export continues after the viewer closes the panel. The icon opens the panel again.
    const close = el('button', 'xpanel__x', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close');
    close.addEventListener('click', () => {
      if (state.busy) state.hidden = true;
      else delete states[c.id];
      ui.renderAll();
    });
    p.append(close);
    const row = el('div', 'xpanel__row');
    if (state.setup) {
      p.append(
        el(
          'div',
          null,
          'Connect your Google account to OWOX: open the page below, sign in to Google and allow access. Then come back and select Done.'
        )
      );
      const link = el('a', null, 'Open the OWOX page to connect Google Sheets ↗');
      link.href = state.setup.url;
      link.target = '_blank';
      link.rel = 'noopener';
      row.append(
        link,
        action('Done, export now', () => void finishConnect(c))
      );
      p.append(row);
    } else if (state.offerConnect) {
      p.append(
        el(
          'div',
          null,
          'This OWOX project has no Google Sheets Destination that you can use. Connect your Google account one time. Then each export can go to your Google Drive.'
        )
      );
      row.append(action('Connect a Google Sheets Destination', () => void connect(c)));
      p.append(row);
    } else if (state.choose) {
      const mustPick = state.choose.length > 1 && !state.choose.some(d => d.id === state.last);
      const control = el('span', 'select-control');
      const select = el('select', 'select select--sm');
      select.setAttribute('aria-label', 'Google Sheets Destination');
      if (mustPick) {
        const none = el('option', null, 'Select a Destination…');
        none.value = NOT_PICKED;
        select.append(none);
      }
      for (const d of state.choose) {
        const option = el(
          'option',
          null,
          d.name +
            (d.connectedGoogleAccount ? ` · ${d.connectedGoogleAccount}` : '') +
            (d.id === state.last ? ' · recently used' : '')
        );
        option.value = d.id;
        select.append(option);
      }
      const other = el('option', null, 'Connect your own Google Sheets Destination…');
      other.value = '';
      select.append(other);
      control.append(select);
      const exportAction = action('Export', () => {
        const dest = state.choose.find(d => d.id === select.value);
        if (!dest) return void connect(c);
        recall().destination = dest.id;
        remember();
        void run(c, dest);
      });
      if (state.picked !== undefined) select.value = state.picked;
      exportAction.disabled = select.value === NOT_PICKED;
      select.addEventListener('change', () => {
        state.picked = select.value;
        exportAction.disabled = select.value === NOT_PICKED;
      });
      row.append(el('span', null, 'Export to'), control, exportAction);
      p.append(
        row,
        el(
          'div',
          'xpanel__hint',
          'OWOX creates the spreadsheet in the Google Drive of the Destination that you select. Select your own, or connect your own Google Sheets Destination.'
        )
      );
    } else {
      p.append(el('div', null, state.title || ''));
      if (state.steps?.length) {
        const list = el('ul');
        for (const step of state.steps) list.append(el('li', null, step));
        p.append(list);
      }
      if (state.link) {
        const link = el('a', null, 'Open in Google Sheets ↗');
        link.href = state.link;
        link.target = '_blank';
        link.rel = 'noopener';
        p.append(link);
      }
    }
    if (state.unshared)
      p.append(
        el(
          'div',
          'xpanel__hint',
          'OWOX could not confirm your access to the spreadsheet. To open it, request access in Google Sheets.'
        )
      );
    if (state.error) p.append(el('p', 'state state--bad', state.error));
    return p;
  }

  const queries = c => [...new Set(parts(c).map(part => part.id.split('@')[0]))];

  return { exportable, button, panel, queries };
};
