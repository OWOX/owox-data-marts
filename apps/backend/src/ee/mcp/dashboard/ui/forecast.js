/* global CSS */
/* global dashboardUi */
/*! Adapted from the OWOX forecast renderer. MIT License. Copyright (c) 2026 OWOX. */

dashboardUi.createForecast = function (ui) {
  const { CFG, PROJECT, QUERIES, PAGES, reader, el, svgEl, isNum, fmt, fmtPct, fmtDay, fmtMonth } =
    ui;
  const FCFG = CFG.forecast;
  const { core: FC, types, queryIds } = reader.forecast;
  const baselineConfig = FCFG.baselines;
  const hasSpend = Object.hasOwn(baselineConfig, 'spend');
  const hasChart = PAGES.some(p => p.components.some(c => c.type === 'forecast_chart'));
  const fmtMonthKey = k => `${fmtMonth(k + '-01')} ${k.slice(0, 4)}`;

  // ---------- baselines and the model ----------
  let evaluated = null;
  function state() {
    const anchor = reader.anchor;
    const win = reader.forecast.window();
    if (!anchor || !win) return null;
    const tables = queryIds.map(id => reader.store[id]?.table);
    if (
      evaluated?.anchor === anchor &&
      evaluated.to === win.to &&
      evaluated.tables.every((table, i) => table === tables[i])
    )
      return evaluated.value;
    const byId = {};
    queryIds.forEach((id, i) => {
      if (tables[i]) byId[id] = tables[i];
    });
    const value = FC.evaluate(FCFG, QUERIES, byId, {
      anchor,
      sourceMaxDays: reader.forecast.sourceDays().filter(Boolean),
      cohortValue(id) {
        const q = QUERIES[id];
        return byId[id].columns.find(name => name !== q.acquired_field && name !== q.ordered_field);
      },
    });
    evaluated = { anchor, to: win.to, tables, value };
    return value;
  }

  const FORMAT = {
    revenue: 'currency',
    spend: 'currency',
    cac: 'currency',
    aov: 'currency',
    fixed_costs: 'currency',
    budget: 'currency',
    first_month_revenue: 'currency',
    new_customers: 'number',
    customer_base: 'number',
    margin: 'percent',
    repeat: 'currency',
    existing: 'currency',
  };
  function fmtBaseline(key, v, compact) {
    const b = Object.hasOwn(baselineConfig, key) ? baselineConfig[key] : null;
    if (b?.op === 'cohort_curve') return fmt(v, 'currency', compact);
    if (b?.op === 'seasonality') {
      if (!Array.isArray(v)) return 'flat';
      const factor = x => ui.nf({ maximumFractionDigits: 2 }).format(x);
      return `×${factor(Math.min(...v))}–×${factor(Math.max(...v))}`;
    }
    if (b?.op === 'input' && v == null) return 'left out';
    return fmt(v, b?.format || FORMAT[key] || 'number', compact);
  }
  function inputsText(baseline, max) {
    const all = baseline.inputs || [];
    const shown = max && all.length > max + 1 ? [...all.slice(0, max), all.at(-1)] : all;
    return shown
      .map(x => `${x.label} ${x.key ? fmtBaseline(x.key, x.value) : fmt(x.value, 'currency')}`)
      .join(' · ');
  }
  const martTitle = id => {
    const q = Object.values(QUERIES).find(x => x.data_mart_id === id);
    return q
      ? String(q.label || id)
          .split(' · ')
          .pop()
      : 'the Data Mart';
  };
  function assume(baseline) {
    const h = el('span', 'help help--anchor');
    const button = el('button', 'help__btn help__btn--assume', '!');
    button.type = 'button';
    button.setAttribute('aria-label', `${baseline.label}: an assumption. How it is computed`);
    const pop = el('span', 'help__pop');
    pop.setAttribute('role', 'tooltip');
    const head = el('span', 'pop__head');
    head.append(el('span', 'tag tag--assume', 'Assumption'), baseline.label);
    pop.append(
      head,
      el(
        'span',
        null,
        'Computed in this page from OWOX values by a fixed rule, not read from a Data Mart.'
      )
    );
    const dl = el('dl', 'pop__dl');
    const row = (term, text, cls) => {
      if (text) dl.append(el('dt', null, term), el('dd', cls, text));
    };
    row('Rule', baseline.rule || baseline.formula);
    row('Inputs', inputsText(baseline, 3), 'num');
    if (baseline.window)
      row(
        'Window',
        `${fmtMonthKey(baseline.window[0])} – ${fmtMonthKey(baseline.window[1])}`,
        'num'
      );
    pop.append(dl);
    if (baseline.suggest) {
      const fix = el('p', 'pop__fix');
      fix.append(
        'Make it a Fact: add ',
        el('code', null, baseline.suggest.name),
        ` to ${martTitle(baseline.suggest.data_mart_id)} as a calculated field (${baseline.suggest.formula}). `,
        ui.martLink(baseline.suggest.data_mart_id, 'Open in OWOX ↗')
      );
      pop.append(fix);
    }
    h.append(button, pop);
    ui.placePop(h, pop);
    return h;
  }
  const kindMark = baseline => (baseline?.kind === 'Assumption' ? assume(baseline) : null);

  // ---------- lever positions: this viewer, this browser ----------
  const storageKey = `owox-forecast:${PROJECT.id}:${CFG.title}`;
  const leverStore = dashboardUi.browserStore(storageKey + ':levers');
  const choiceStore = dashboardUi.browserStore(storageKey + ':scenario');
  const initial = leverStore.read();
  let leverSaved = initial && typeof initial === 'object' && !Array.isArray(initial) ? initial : {};
  const keepsPositions = leverStore.write(leverSaved);
  function leverKeys(st) {
    const b = st.model.b;
    return (FCFG.levers || []).filter(k => {
      if ((k === 'budget' || k === 'cac') && !hasSpend) return false;
      if (k === 'fixed_costs') return !!FC.leverRange(k, FC.leverBase(k, b), b);
      return FC.leverBase(k, b) != null;
    });
  }
  function run() {
    const st = state();
    if (!st || st.missing) return { st };
    const lv = FC.restoreLevers(leverSaved, st.model.b, leverKeys(st));
    return {
      st,
      lv,
      res: FC.forecastModel(st.model.b, FC.toModelLevers(lv, st.model.b), st.model.H),
    };
  }
  const lastHorizonYear = st => st.model.horizonKeys[st.model.H - 1].slice(0, 4);
  const horizonLabel = st =>
    FCFG.horizon === 'through_next_december'
      ? `through December ${lastHorizonYear(st)}`
      : `the next ${st.model.H} months`;
  function problem(host, r) {
    if (!r.st || r.st.missing) {
      host.append(ui.stateBox(queryIds));
      return true;
    }
    if (!r.res.error) return false;
    const why = {
      cac: 'No blended CAC: the window has no new customers or no spend, so the page cannot forecast new customers.',
      curve:
        'No revenue per new customer: the acquisition date cannot be used and the definition has no average order value, so the page cannot price a new customer. Add an average order value baseline, or a valid first-order date.',
      margin:
        'No gross margin: answer the margin question, or add a margin field to the Data Mart.',
    }[r.res.error];
    host.append(el('p', 'state state--warn', why));
    return true;
  }
  function rerender(skipId) {
    for (const c of PAGES[reader.activePage].components) {
      if (!types.has(c.type) || c.id === skipId) continue;
      try {
        ui.replaceComponent(c);
      } catch {
        /* The next full render reports a block that cannot be drawn. */
      }
    }
    ui.renderSummary();
  }
  function leverMeta(k, st) {
    const bl = st.baselines;
    const curveKey = Object.keys(baselineConfig).find(x => baselineConfig[x].op === 'cohort_curve');
    return {
      budget: {
        name: 'Ad budget',
        full: `Ad budget for ${horizonLabel(st)}; now: the last 12 months' spend`,
        src: bl.spend,
      },
      cac: { name: 'Blended CAC', full: 'Blended CAC; now: the last 12 months', src: bl.cac },
      first_month_revenue: {
        name: 'First-month revenue',
        full: 'First-month revenue per new customer',
        src: curveKey ? bl[curveKey] : bl.aov,
      },
      repeat: {
        name: 'Repeat, mo 2–12',
        full: 'Repeat revenue per new customer over months 2–12 after the first order',
        src: curveKey ? bl[curveKey] : null,
      },
      existing: {
        name: 'Existing / month',
        full: 'Monthly revenue from customers you already have (average over the horizon)',
        src: {
          kind: 'Assumption',
          label: 'Revenue from existing customers',
          rule:
            st.mode === 'cohort_curve'
              ? 'Customers won inside the loaded range follow the revenue curve at their age; older customers keep their own year-on-year trend'
              : "The window's repeat revenue, by revenue seasonality",
          inputs: [],
          window: [st.model.window.from, st.model.window.to],
        },
      },
      margin: { name: 'Gross margin', full: 'Gross margin', src: bl.margin },
      fixed_costs: {
        name: 'Fixed costs / month',
        full: 'Fixed costs per month',
        src: bl.fixed_costs,
      },
    }[k];
  }

  // ---------- scenarios: named lever positions ----------
  // A host with shared storage shows each person's scenarios to every viewer of the page. Without
  // one, scenarios stay in this browser. Each person writes only their own list.
  const localScenarios = (() => {
    const store = dashboardUi.browserStore(storageKey + ':scenarios');
    const list = () => {
      const saved = store.read();
      return Array.isArray(saved) ? saved : [];
    };
    if (!store.write(list())) return null;
    let listener;
    return {
      me: 'local',
      shared: false,
      subscribe(next) {
        listener = next;
        next([{ uid: 'local', items: list() }]);
      },
      async save(items) {
        if (!store.write(items)) throw Error('storage');
        listener?.([{ uid: 'local', items }]);
      },
    };
  })();
  let scenarioStore = null;
  let listedBy = null;
  let scenarios = [];
  let scenarioNames = {};
  let scenarioChoice = '';
  let saveOpen = false;
  let saveName = '';
  let scenarioMessage = '';
  let confirmDelete = false;
  const savedChoice = choiceStore.read();
  if (typeof savedChoice === 'string') scenarioChoice = savedChoice;
  const choose = value => {
    scenarioChoice = value;
    choiceStore.write(value);
  };
  function connectScenarios() {
    const store = ui.extras().scenarios || localScenarios;
    if (!store || store === scenarioStore) return;
    scenarioStore = store;
    saveOpen = false;
    const stop = store.subscribe(async list => {
      if (scenarioStore !== store || ui.session.signal.aborted) return;
      listedBy = store;
      scenarios = (Array.isArray(list) ? list : []).map(owner => ({
        uid: String(owner.uid),
        items: (Array.isArray(owner.items) ? owner.items : [])
          .filter(
            item =>
              item &&
              typeof item.name === 'string' &&
              item.levers &&
              typeof item.levers === 'object'
          )
          .slice(0, 20),
      }));
      // The await also moves the render out of a render that started this subscription.
      try {
        scenarioNames = (await store.names?.(scenarios.map(owner => owner.uid))) ?? {};
      } catch {
        /* Names are optional. */
      }
      if (!ui.session.signal.aborted) ui.renderAll();
    });
    if (typeof stop === 'function')
      ui.session.signal.addEventListener('abort', stop, { once: true });
  }
  // A choice names the owner and the scenario name: names are unique in a list, positions change.
  const scenarioKey = (uid, name) => JSON.stringify([uid, name]);
  const choiceOf = value => {
    try {
      const [uid, name] = JSON.parse(value);
      return { uid, name };
    } catch {
      return {};
    }
  };
  const scenarioOf = value => {
    const { uid, name } = choiceOf(value);
    const owner = scenarios.find(x => x.uid === uid);
    const i = owner ? owner.items.findIndex(item => item.name === name) : -1;
    return i < 0 ? null : { uid, i, item: owner.items[i] };
  };
  const mine = () => scenarios.find(x => x.uid === scenarioStore?.me)?.items || [];
  // Write my scenarios, then show them at once. A shared store confirms a moment later.
  async function writeMine(items) {
    await scenarioStore.save(items);
    const own = scenarios.find(x => x.uid === scenarioStore.me);
    if (own) own.items = items;
    else scenarios.push({ uid: scenarioStore.me, items });
  }
  const saveFailure = verb =>
    scenarioStore.shared
      ? `Not ${verb}: your access to this page lets you view scenarios, not change them. Ask its owner for the Contributor role.`
      : `Not ${verb}: this browser blocked the page storage.`;
  const scenarioLevers = (st, value) =>
    FC.restoreLevers(scenarioOf(value)?.item.levers, st.model.b, leverKeys(st));
  function isEdited(st, lv) {
    const ref = scenarioLevers(st, scenarioChoice);
    return Object.keys(ref).some(k => {
      const a = ref[k];
      const b = lv[k];
      return isNum(a) && isNum(b) && Math.abs(a - b) > Math.max(1e-9, Math.abs(a) * 1e-4);
    });
  }
  const ICONS = {
    save: ['M5 3h11l3 3v15H5z', 'M8 3v5h7V3', 'M8 21v-7h8v7'],
    trash: ['M4 7h16', 'M9 7V4h6v3', 'M6 7l1 13h10l1-13'],
    download: ['M12 4v11', 'M7 10l5 5 5-5', 'M5 20h14'],
  };
  function iconButton(kind, label, onClick) {
    const box = el('span', 'xport xport--on');
    const button = el('button', 'xport__btn icon-btn');
    button.type = 'button';
    button.setAttribute('aria-label', label);
    const svg = svgEl('svg', {
      viewBox: '0 0 24 24',
      'aria-hidden': 'true',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 1.8,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    });
    for (const d of ICONS[kind]) svg.append(svgEl('path', { d }));
    button.append(svg);
    button.addEventListener('click', onClick);
    box.append(button, el('span', 'xport__tip', label));
    return box;
  }
  const smallButton = (label, type = 'button') => {
    const button = el('button', 'btn btn--ghost btn--sm', label);
    button.type = type;
    return button;
  };
  function scenarioControls(st) {
    const wrap = el('span', 'scn');
    const control = el('span', 'select-control');
    const sel = el('select', 'select select--sm');
    sel.id = 'scenario';
    sel.setAttribute('aria-label', 'Scenario');
    const def = el('option', null, 'Default');
    def.value = '';
    sel.append(def);
    for (const owner of scenarios) {
      if (!owner.items.length) continue;
      const group = el('optgroup');
      group.label =
        owner.uid === scenarioStore?.me ? 'Yours' : scenarioNames[owner.uid]?.name || 'Someone';
      for (const item of owner.items) {
        const option = el('option', null, item.name);
        option.value = scenarioKey(owner.uid, item.name);
        group.append(option);
      }
      sel.append(group);
    }
    // A choice from the shared list stays until that list arrives.
    const listed =
      scenarioStore &&
      listedBy === scenarioStore &&
      (scenarioStore.shared || choiceOf(scenarioChoice).uid === 'local');
    if (!scenarioOf(scenarioChoice) && listed) choose('');
    sel.value = scenarioOf(scenarioChoice) ? scenarioChoice : '';
    const lv = run().lv || {};
    const edited = isEdited(st, lv);
    const current = sel.options[sel.selectedIndex];
    if (current && edited) current.textContent += ' (edited)';
    sel.addEventListener('change', () => {
      choose(sel.value);
      confirmDelete = false;
      saveOpen = false;
      const chosen = scenarioOf(sel.value);
      leverSaved = chosen ? { ...chosen.item.levers } : {};
      leverStore.write(leverSaved);
      ui.renderAll();
    });
    control.append(sel);
    wrap.append(control);
    if (scenarioStore?.me && listedBy === scenarioStore && edited)
      wrap.append(
        iconButton('save', 'Save these levers as a scenario', () => {
          saveOpen = !saveOpen;
          scenarioMessage = '';
          ui.renderAll();
          ui.find('scenario-name')?.focus();
        })
      );
    const chosen = scenarioOf(scenarioChoice);
    if (chosen && chosen.uid === scenarioStore?.me) {
      if (!confirmDelete) {
        wrap.append(
          iconButton('trash', `Delete “${chosen.item.name}”`, () => {
            confirmDelete = true;
            ui.renderAll();
          })
        );
      } else {
        const yes = smallButton('Delete');
        yes.addEventListener('click', async () => {
          try {
            await writeMine(mine().filter((_, j) => j !== chosen.i));
            choose('');
            leverSaved = {};
            leverStore.write(leverSaved);
            scenarioMessage = '';
          } catch {
            scenarioMessage = saveFailure('deleted');
          }
          confirmDelete = false;
          ui.renderAll();
        });
        const no = smallButton('Keep');
        no.addEventListener('click', () => {
          confirmDelete = false;
          ui.renderAll();
        });
        wrap.append(el('span', 'scn-ask', `Delete “${chosen.item.name}”?`), yes, no);
      }
    }
    if (ui.extras().download)
      wrap.append(
        iconButton('download', 'Download the forecast (CSV): levers, months, baselines', () => {
          void downloadForecast();
        })
      );
    return wrap;
  }
  function saveForm(host) {
    const own = mine();
    const chosen = scenarioOf(scenarioChoice);
    const chosenOwn = chosen && chosen.uid === scenarioStore.me ? chosen.i : null;
    const form = el('form', 'scn-form');
    const mode = (value, text) => {
      const label = el('label', 'scn-opt');
      const radio = el('input');
      radio.type = 'radio';
      radio.name = 'scn-mode';
      radio.value = value;
      label.append(radio, text);
      return { label, radio };
    };
    const fresh = mode('new', 'New');
    const name = el('input');
    name.id = 'scenario-name';
    name.type = 'text';
    name.maxLength = 60;
    name.placeholder = 'Name, e.g. Budget +30%';
    name.setAttribute('aria-label', 'New scenario name');
    name.value = saveName;
    name.addEventListener('input', () => {
      saveName = name.value;
      fresh.radio.checked = true;
    });
    form.append(fresh.label, name);
    let update = null;
    let updateSel = null;
    if (own.length) {
      update = mode('update', 'Update');
      const control = el('span', 'select-control');
      updateSel = el('select', 'select select--sm');
      updateSel.setAttribute('aria-label', 'Scenario to update');
      own.forEach((item, i) => {
        const option = el('option', null, item.name);
        option.value = String(i);
        updateSel.append(option);
      });
      if (chosenOwn != null) updateSel.value = String(chosenOwn);
      updateSel.addEventListener('change', () => {
        update.radio.checked = true;
      });
      control.append(updateSel);
      form.append(update.label, control);
    }
    (chosenOwn != null && update ? update : fresh).radio.checked = true;
    const cancel = smallButton('Cancel');
    cancel.addEventListener('click', () => {
      saveOpen = false;
      ui.renderAll();
    });
    form.append(smallButton('Save', 'submit'), cancel);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const r = run();
      if (!r.lv) return;
      const levers = FC.storedLevers(r.lv, r.st.model.b);
      const title = update?.radio.checked ? own[+updateSel.value].name : name.value.trim();
      if (!title) {
        name.focus();
        return;
      }
      const saved = { name: title, levers, at: Date.now() };
      const list = mine();
      const position = list.findIndex(item => item.name === title);
      const next =
        position < 0
          ? [...list, saved].slice(-20)
          : list.map((item, i) => (i === position ? saved : item));
      try {
        await writeMine(next);
        saveOpen = false;
        saveName = '';
        scenarioMessage = '';
        choose(scenarioKey(scenarioStore.me, title));
        leverSaved = { ...levers };
        leverStore.write(leverSaved);
      } catch {
        scenarioMessage = saveFailure('saved');
      }
      ui.renderAll();
    });
    host.append(form);
  }
  async function downloadForecast() {
    const r = run();
    if (!r.res || r.res.error) return;
    const { st, lv, res } = r;
    const text = FC.forecastCsv({
      title: CFG.title || 'Forecast',
      project: PROJECT.title || '',
      generatedAt: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
      scenario: scenarioOf(scenarioChoice)?.item.name || '',
      levers: leverKeys(st).map(k => {
        const meta = leverMeta(k, st);
        return {
          label: meta.name,
          now: FC.leverBase(k, st.model.b),
          target: lv[k],
          kind: meta.src ? meta.src.kind : 'Assumption',
        };
      }),
      months: st.model.horizonKeys,
      rows: res.rows,
      baselines: Object.values(st.baselines),
    });
    const slug =
      String(CFG.title || 'forecast')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'forecast';
    try {
      await ui.extras().download({ filename: `${slug}-${reader.D.today()}.csv`, text });
      scenarioMessage = '';
    } catch (error) {
      scenarioMessage =
        error?.code === 'declined'
          ? ''
          : `Not downloaded: ${String(error?.message || 'the host refused the file').slice(0, 200)}.`;
    }
    ui.renderAll();
  }

  // ---------- blocks ----------
  function leversBlock(host, c) {
    const r = run();
    if (problem(host, r)) return;
    const { st, lv } = r;
    const b = st.model.b;
    if (scenarioMessage) host.append(el('p', 'scn-msg', scenarioMessage));
    if (saveOpen && scenarioStore) saveForm(host);
    const box = el('div', 'levers');
    for (const k of leverKeys(st)) {
      const base = FC.leverBase(k, b);
      const range = FC.leverRange(k, base, b);
      if (!range) continue;
      const meta = leverMeta(k, st);
      const kind = meta.src ? meta.src.kind : 'Assumption';
      const row = el('div', 'lever');
      const name = el('p', 'lever__name');
      const label = el('span', 'lever__label', meta.name);
      label.title = `${meta.full} (${kind})`;
      name.append(label);
      const mark = kindMark(meta.src);
      if (mark) name.append(mark);
      const track = el('div', 'lever__track');
      const input = el('input');
      input.type = 'range';
      input.min = range[0];
      input.max = range[1];
      input.step = FC.leverStep(range, base);
      input.value = lv[k];
      input.id = `lever-${k}`;
      input.setAttribute('aria-label', meta.name);
      const now = el('span', 'lever__mark');
      now.title = `Now: ${fmtBaseline(k, base)}`;
      now.style.left = `calc(${(base - range[0]) / (range[1] - range[0])} * (100% - 16px) + 8px)`;
      track.append(input, now);
      const values = el('p', 'lever__vals');
      const present = el('span');
      present.title = kind;
      present.append(
        el('em', null, kind === 'Your input' ? 'input ' : 'now '),
        fmtBaseline(k, base, true)
      );
      const target = el('span', 'tgt');
      target.title = 'Target: where the lever ends in the last month';
      const targetValue = el('b', null, fmtBaseline(k, lv[k], true));
      target.append(targetValue);
      values.append(present, target);
      row.append(name, track, values);
      input.addEventListener('input', () => {
        Object.assign(leverSaved, FC.storedLevers({ [k]: +input.value }, b));
        leverStore.write(leverSaved);
        targetValue.textContent = fmtBaseline(k, +input.value, true);
        const head = ui.find(`c-${c.id}`)?.querySelector('.block__head .scn');
        if (head) head.replaceWith(scenarioControls(st));
        rerender(c.id);
      });
      box.append(row);
    }
    host.append(box);
  }
  function stat(title, value, sub) {
    const card = el('article', 'fstat');
    card.append(el('p', 'fstat__name', title), el('p', 'fstat__value', value));
    if (sub) card.append(sub);
    return card;
  }
  // The change is green when it is good for the business. A total compares monthly averages,
  // because the horizon and the months with data in the window can differ from 12.
  function against(st, key, now, upGood, field) {
    const baseline = st.baselines[key];
    if (!baseline || !isNum(baseline.value)) return null;
    const p = el('p', 'fstat__sub');
    p.append(el('em', null, 'last 12 mo '), fmtBaseline(key, baseline.value, true));
    if (isNum(now) && baseline.value) {
      const { history, windowKeys, H } = st.model;
      const months = field ? windowKeys.filter(k => isNum(history[k]?.[field])).length || 12 : H;
      const change = ((now * months) / H - baseline.value) / Math.abs(baseline.value);
      if (Math.abs(change) >= 0.005)
        p.append(' ', el('span', change > 0 === upGood ? 'up-good' : 'down-bad', fmtPct(change)));
    }
    const mark = kindMark(baseline);
    if (mark) p.append(' ', mark);
    return p;
  }
  const note = text => el('p', 'fstat__sub', text);
  function cardsBlock(host) {
    const r = run();
    if (problem(host, r)) return;
    const { st, res } = r;
    const t = res.totals;
    const wrap = el('div', 'fstats');
    wrap.append(
      stat(
        'Revenue',
        fmt(t.revenue, 'currency', true),
        against(st, 'revenue', t.revenue, true, 'revenue')
      )
    );
    if (hasSpend) {
      wrap.append(
        stat(
          'Ad spend',
          fmt(t.budget, 'currency', true),
          against(st, 'spend', t.budget, false, 'spend')
        ),
        stat(
          'New customers',
          fmt(t.newCustomers, 'number', true),
          against(st, 'new_customers', t.newCustomers, true, 'newCustomers')
        ),
        stat('Blended CAC', fmt(t.cac, 'currency'), against(st, 'cac', t.cac, false))
      );
    }
    wrap.append(
      stat(
        t.contributionOnly ? 'Contribution' : 'Operating profit',
        fmt(t.operatingProfit, 'currency', true),
        note(t.contributionOnly ? 'before fixed costs' : 'after ad spend and fixed costs')
      ),
      stat(
        'Peak cash need',
        fmt(t.peakCash, 'currency', true),
        note(
          t.peakCash > 0
            ? `lowest in ${fmtMonthKey(st.model.horizonKeys[t.peakIndex])}`
            : 'cash stays above zero'
        )
      )
    );
    host.append(wrap);
  }
  function sentence(r) {
    const t = r.res.totals;
    const p = el('p');
    const b = v => el('b', null, v);
    const when =
      FCFG.horizon === 'through_next_december'
        ? `Through December ${lastHorizonYear(r.st)}`
        : `Next ${r.st.model.H} months`;
    p.append(`${when}, Estimate: `, b(fmt(t.revenue, 'currency', true)), ' revenue');
    if (hasSpend)
      p.append(
        ' · ',
        b(fmt(t.newCustomers, 'number', true)),
        ' new customers at ',
        b(fmt(t.cac, 'currency'))
      );
    p.append(
      ' · ',
      b(fmt(t.operatingProfit, 'currency', true)),
      t.contributionOnly ? ' contribution' : ' operating profit'
    );
    if (t.peakCash > 0)
      p.append(
        ' · cash low ',
        b('−' + fmt(t.peakCash, 'currency', true)),
        ` in ${fmtMonthKey(r.st.model.horizonKeys[t.peakIndex])}`
      );
    return p;
  }
  const chartLine = {};
  function chartBlock(host, c) {
    const r = run();
    if (problem(host, r)) return;
    const { st, res } = r;
    const m = st.model;
    const anchor = reader.anchor;
    const partialMonth = FC.lastFullMonth(anchor) === m.anchorMonth ? null : m.anchorMonth;
    const mode = chartLine[c.id] || 'profit';
    const profitLabel = res.totals.contributionOnly ? 'Contribution' : 'Operating profit';
    const lineLabel = mode === 'cash' ? 'Cumulative cash' : profitLabel;
    const toggle = el('div', 'switch');
    for (const [key, text] of [
      ['profit', profitLabel],
      ['cash', 'Cumulative cash'],
    ]) {
      const button = el('button', null, text);
      button.type = 'button';
      button.setAttribute('aria-pressed', String(mode === key));
      button.addEventListener('click', () => {
        chartLine[c.id] = key;
        rerender();
      });
      toggle.append(button);
    }
    const legend = el('div', 'legend');
    const add = (cls, text) => {
      const entry = el('span');
      entry.append(el('i', cls), text);
      legend.append(entry);
    };
    add('', 'Revenue, Fact');
    if (partialMonth)
      add('hatch', `${fmtMonth(partialMonth + '-01')} 1–${+anchor.slice(8, 10)}, Fact`);
    add('base', 'Existing customers, Estimate');
    add('new', 'New customers, Estimate');
    if (hasSpend) add('spend', 'Ad spend, below the axis');
    add('profit', lineLabel);
    const top = el('div', 'fchart__top');
    top.append(toggle, legend);
    const plot = el('div', 'chart');
    const lede = sentence(r);
    lede.className = 'fc-lede';
    host.append(top, plot, lede);

    const history = Object.keys(m.history).sort().slice(-13);
    const keys = [...history, ...m.horizonKeys];
    const past = history.length;
    const bars = keys.map((k, i) =>
      i < past
        ? { fact: m.history[k].revenue }
        : { base: res.rows[i - past].baseRev, fresh: res.rows[i - past].newRev }
    );
    const budget = keys.map((k, i) => (i < past ? m.history[k].spend : res.rows[i - past].budget));
    const line = keys.map((k, i) =>
      i < past
        ? null
        : mode === 'cash'
          ? res.rows[i - past].cumCash
          : res.rows[i - past].operatingProfit
    );
    const tops = bars.map((x, i) => (i < past ? x.fact : (x.base || 0) + (x.fresh || 0)));
    // Ad spend is a cost. The chart draws it below the axis.
    const spend = hasSpend ? budget.map(v => (isNum(v) ? -v : null)) : [];
    const all = [...tops, ...spend, ...line].filter(isNum);
    const lo = Math.min(0, ...all);
    const hi = Math.max(0, ...all);
    const step = ui.niceMax((hi - lo) / 4 || 1);
    const yMax = Math.ceil((hi * 1.02) / step) * step || step;
    const yMin = Math.floor((lo * 1.02) / step) * step;
    ui.plot(plot, c, (target, _component, W) => {
      const H = ui.chartHeight(c, W < 560 ? 300 : 230);
      const L = 64;
      const R = 10;
      const T = 12;
      const B = 28;
      const band = (W - L - R) / keys.length;
      const xc = i => L + band * (i + 0.5);
      const yv = v => T + (1 - (v - yMin) / (yMax - yMin)) * (H - T - B);
      const svg = svgEl('svg', {
        viewBox: `0 0 ${W} ${H}`,
        role: 'img',
        'aria-label': `${c.title || 'Revenue by month'}: the last ${past} months and ${horizonLabel(st)}`,
      });
      const hatch = `fc-hatch-${c.id}`;
      const defs = svgEl('defs', {});
      const pattern = svgEl('pattern', {
        id: hatch,
        width: 5,
        height: 5,
        patternUnits: 'userSpaceOnUse',
        patternTransform: 'rotate(45)',
      });
      pattern.append(
        svgEl('rect', { width: 5, height: 5, fill: 'var(--bg-surface)' }),
        svgEl('line', { x1: 0, y1: 0, x2: 0, y2: 5, stroke: 'var(--metric)', 'stroke-width': 2.5 })
      );
      defs.append(pattern);
      svg.append(defs);
      for (let v = yMin; v <= yMax + step / 2; v += step) {
        svg.append(
          svgEl('line', { x1: L, x2: W - R, y1: yv(v), y2: yv(v), stroke: 'var(--border-quiet)' })
        );
        const tick = svgEl('text', { x: L - 6, y: yv(v) + 4, 'text-anchor': 'end' });
        tick.textContent = fmt(Math.abs(v) < step / 1e6 ? 0 : v, 'currency', true);
        svg.append(tick);
      }
      if (yMin < 0)
        svg.append(
          svgEl('line', { x1: L, x2: W - R, y1: yv(0), y2: yv(0), stroke: 'var(--border-strong)' })
        );
      svg.append(
        svgEl('line', {
          x1: L + band * past,
          x2: L + band * past,
          y1: T,
          y2: H - B,
          stroke: 'var(--border-strong)',
          'stroke-dasharray': '2 3',
        })
      );
      const labelEvery = Math.max(keys.length > 16 ? 2 : 1, Math.ceil(34 / band));
      keys.forEach((k, i) => {
        if (i % labelEvery) return;
        const label = svgEl('text', { x: xc(i), y: H - 9, 'text-anchor': 'middle' });
        label.textContent = fmtMonth(k + '-01');
        svg.append(label);
      });
      const bw = Math.min(26, band * 0.66);
      const rect = (i, from, to, attrs) =>
        svg.append(
          svgEl('rect', {
            x: xc(i) - bw / 2,
            y: yv(Math.max(from, to)),
            width: bw,
            height: Math.abs(yv(from) - yv(to)),
            ...attrs,
          })
        );
      bars.forEach((x, i) => {
        if (i < past) {
          if (!isNum(x.fact)) return;
          const partial = keys[i] === partialMonth;
          rect(i, 0, x.fact, {
            fill: partial ? `url(#${CSS.escape(hatch)})` : 'var(--metric)',
            stroke: partial ? 'var(--metric)' : 'none',
          });
          return;
        }
        const base = x.base || 0;
        rect(i, 0, base, { fill: 'color-mix(in srgb, var(--metric) 45%, transparent)' });
        rect(i, base, base + (x.fresh || 0), { fill: 'var(--metric-2)' });
      });
      spend.forEach((v, i) => {
        if (isNum(v))
          rect(i, 0, v, {
            fill: `color-mix(in srgb, var(--warn) ${i < past ? 80 : 55}%, transparent)`,
          });
      });
      svg.append(
        svgEl('path', {
          d: line
            .map((v, i) =>
              isNum(v)
                ? `${i && isNum(line[i - 1]) ? 'L' : 'M'}${xc(i).toFixed(1)},${yv(v).toFixed(1)}`
                : ''
            )
            .join(''),
          fill: 'none',
          stroke: 'var(--ok)',
          'stroke-width': 2,
        })
      );
      const hit = svgEl('rect', {
        x: L,
        y: T,
        width: W - L - R,
        height: H - T - B,
        fill: 'transparent',
      });
      svg.append(hit);
      target.append(svg);
      const tip = ui.tooltip(target);
      hit.addEventListener('pointermove', event => {
        const box = svg.getBoundingClientRect();
        const px = (event.clientX - box.left) * (W / box.width);
        const i = Math.max(0, Math.min(keys.length - 1, Math.floor((px - L) / band)));
        const x = bars[i];
        const lines = [fmtMonthKey(keys[i])];
        if (i < past) {
          lines.push(
            `Revenue ${fmt(x.fact, 'currency')} · Fact${keys[i] === partialMonth ? ' (to ' + fmtDay(anchor, { year: undefined }) + ')' : ''}`
          );
        } else {
          const row = res.rows[i - past];
          lines.push(
            `Existing customers ${fmt(x.base, 'currency')} · Estimate`,
            `New customers ${fmt(x.fresh, 'currency')} · Estimate`,
            `${fmt(row.newCustomers, 'number')} new at ${fmt(row.cac, 'currency')} · Estimate`
          );
        }
        if (hasSpend && isNum(budget[i]))
          lines.push(`Ad spend ${fmt(budget[i], 'currency')} · ${i < past ? 'Fact' : 'Estimate'}`);
        if (isNum(line[i])) lines.push(`${lineLabel} ${fmt(line[i], 'currency')}`);
        tip.show(event, lines);
      });
      hit.addEventListener('pointerleave', () => tip.hide());
    });
  }
  function assumptionsBlock(host) {
    const st = state();
    if (!st || st.missing) {
      host.append(ui.stateBox(queryIds));
      return;
    }
    const wrap = el('div', 'table-wrap');
    const table = el('table', 'fc-table');
    const head = el('tr');
    for (const title of ['Baseline', 'Value', 'Kind', 'How it is read', 'Calculated field to add'])
      head.append(el('th', null, title));
    const thead = el('thead');
    thead.append(head);
    const body = el('tbody');
    for (const baseline of Object.values(st.baselines)) {
      const row = el('tr');
      const kind = el('td', 'fc-wrap');
      kind.append(el('span', 'tag', baseline.kind));
      const mark = kindMark(baseline);
      if (mark) kind.append(mark);
      const inputs = inputsText(baseline);
      const field = el('td', 'fc-wrap');
      if (baseline.suggest)
        field.append(
          `${baseline.suggest.name} = ${baseline.suggest.formula} `,
          ui.martLink(baseline.suggest.data_mart_id, 'Open ↗')
        );
      else field.textContent = '—';
      row.append(
        el('td', null, baseline.label),
        el('td', 'num', fmtBaseline(baseline.key, baseline.value)),
        kind,
        el('td', 'fc-formula', baseline.formula + (inputs ? ` — ${inputs}` : '')),
        field
      );
      body.append(row);
    }
    table.append(thead, body);
    wrap.append(table);
    host.append(wrap);
    if (st.fit)
      host.append(
        el(
          'p',
          'desc',
          `Model fit: the curve built from data to ${fmtMonthKey(FC.addMonths(st.fit.from, -1))} predicts ${fmt(st.fit.predicted, 'currency', true)} for ${fmtMonthKey(st.fit.from)} – ${fmtMonthKey(st.fit.to)} from the customers OWOX counted; OWOX recorded ${fmt(st.fit.actual, 'currency', true)} (${fmtPct(st.fit.gapPct)}).`
        )
      );
    const notes = el('ol', 'notes');
    const modeNote =
      st.mode === 'cohort_curve'
        ? 'revenue per new customer follows the measured cohort curve'
        : "first order value, then the window's repeat revenue per customer";
    for (const text of [`Mode: ${modeNote}.`, ...st.notes]) notes.append(el('li', null, text));
    host.append(el('p', 'mono-label data__h', 'How the forecast reads them'), notes);
  }

  function sources() {
    // OWOX gives the title of a Data Mart with its rows. Before that, the query label names it.
    const titles = new Map();
    for (const { table } of reader.cachedReads)
      if (table?.mart?.title) titles.set(table.mart.id, table.mart.title);
    const by = new Map();
    for (const id of queryIds) {
      const q = QUERIES[id];
      const source = by.get(q.data_mart_id) || {
        role: 'Fact',
        data_mart_id: q.data_mart_id,
        title:
          titles.get(q.data_mart_id) ||
          String(q.label || q.data_mart_id)
            .split(' · ')
            .pop(),
        fields: [],
      };
      for (const name of q.input.fields)
        if (!source.fields.some(field => field.name === name)) source.fields.push({ name });
      by.set(q.data_mart_id, source);
    }
    return [...by.values()];
  }
  function render(c) {
    connectScenarios();
    const levers = c.type === 'forecast_levers';
    const { art, body } = ui.block(
      c,
      c.title || 'Forecast',
      levers
        ? {
            help: [
              c.description || 'Move a lever and every number below follows.',
              `The grey triangle and the grey number under a track are today's value; the handle and the blue number are the target. Each lever moves in a straight line from today's value in the first month to the target in the last. ${keepsPositions ? 'Positions stay in this browser.' : 'Positions stay until you close this view.'}`,
            ],
          }
        : null
    );
    if (c.type === 'forecast_cards') art.classList.add('block--fstats');
    if (levers) {
      art.classList.add('block--sticky');
      const r = run();
      if (r.st && !r.st.missing && r.lv)
        art.querySelector('.block__head').append(scenarioControls(r.st));
    } else if (c.description && c.type !== 'forecast_chart') {
      body.append(el('p', 'desc', c.description));
    }
    const host = el('div');
    if (levers) leversBlock(host, c);
    else if (c.type === 'forecast_cards') cardsBlock(host);
    else if (c.type === 'forecast_chart') chartBlock(host, c);
    else assumptionsBlock(host);
    body.append(host);
    if (!levers && c.type !== 'forecast_cards')
      body.append(
        ui.sourceBlock(
          c.sources || sources(),
          c.type === 'forecast_chart' ? c.description : null,
          c.tags ||
            (c.type === 'forecast_assumptions'
              ? ['Fact', 'Assumption', 'Your input']
              : ['Fact', 'Assumption', 'Estimate']),
          c
        )
      );
    return art;
  }
  function summary() {
    if (hasChart || !PAGES[reader.activePage].components.some(c => types.has(c.type))) return null;
    const r = run();
    return r.res && !r.res.error ? sentence(r) : null;
  }

  return { render, summary, sources };
};
