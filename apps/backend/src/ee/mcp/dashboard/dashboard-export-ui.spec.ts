import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';

type Args = Record<string, unknown>;
type Result = { structuredContent?: object; isError?: boolean; content?: object[] };
type Component = { id: string; type: string; metric: string; title: string };

class FakeNode {
  children: FakeNode[] = [];
  handlers: Record<string, (() => void)[]> = {};
  attributes: Record<string, unknown> = {};
  dataset: Record<string, string> = {};
  classList = { add: () => {}, remove: () => {}, toggle: () => {} };
  href = '';
  target = '';
  rel = '';
  type = '';
  disabled = false;
  private chosen: string | undefined;
  constructor(
    readonly tag: string,
    public className = '',
    public textContent = ''
  ) {}
  get value() {
    return this.chosen ?? (this.tag === 'select' ? (this.children[0]?.value ?? '') : '');
  }
  set value(value: string) {
    this.chosen = value;
  }
  append(...nodes: FakeNode[]) {
    this.children.push(...nodes);
  }
  addEventListener(type: string, handler: () => void) {
    (this.handlers[type] ??= []).push(handler);
  }
  setAttribute(name: string, value: unknown) {
    this.attributes[name] = value;
  }
  click() {
    for (const handler of this.handlers.click ?? []) handler();
  }
  find(predicate: (node: FakeNode) => boolean): FakeNode | undefined {
    if (predicate(this)) return this;
    for (const child of this.children) {
      const found = child.find(predicate);
      if (found) return found;
    }
  }
  texts(): string[] {
    return [this.textContent, ...this.children.flatMap(child => child.texts())].filter(Boolean);
  }
}

type Exporter = {
  exportable(component: Component): boolean;
  button(component: Component): FakeNode;
  panel(component: Component): FakeNode | null;
  queries(component: Component): string[];
};
type Store = { value: unknown; read(): unknown; write(value: unknown): boolean };

const source = readFileSync(join(__dirname, 'ui/export.js'), 'utf8');
const ok = (value: object): Result => ({ structuredContent: value });
const failure = (text: string): Result => ({ isError: true, content: [{ type: 'text', text }] });
const destination = (changes: Args = {}) => ({
  id: 'd1',
  name: 'Main',
  type: 'google_sheets',
  available_for_use: true,
  connectedGoogleAccount: 'owner@example.com',
  ...changes,
});
const sheetUrl = 'https://docs.google.com/spreadsheets/d/sp1';
const component: Component = { id: 'trend-1', type: 'trend', metric: 'm', title: 'Revenue' };
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

function memoryStore(value: unknown = null): Store {
  const store: Store = {
    value,
    read: () => structuredClone(store.value),
    write: next => {
      store.value = structuredClone(next);
      return true;
    },
  };
  return store;
}

const blockedStore = (): Store => ({ value: null, read: () => null, write: () => false });

function harness(replies: Record<string, (args: Args) => Result>, store = memoryStore()) {
  const clock = { now: Date.parse('2026-12-11T12:00:00Z') };
  const storeKeys: string[] = [];
  const dashboardUi: {
    createSheetsExport?: (ui: object) => Exporter;
    browserStore(key: string): Store;
  } = {
    browserStore(key) {
      storeKeys.push(key);
      return store;
    },
  };
  const context = createContext({
    dashboardUi,
    withDashboardDeadline: (signal: AbortSignal, call: (options: object) => unknown) =>
      call({ signal }),
    setTimeout: (callback: () => void, milliseconds: number) => {
      clock.now += milliseconds;
      callback();
      return 0;
    },
    Date: class extends Date {
      static now() {
        return clock.now;
      }
    },
  });
  runInContext(source, context, { filename: 'export.js' });
  const callServerTool = jest.fn(
    async ({ name, arguments: args }: { name: string; arguments: Args }) => {
      const reply = { get_project_context: sameProject, ...replies }[name];
      if (!reply) throw Error('Unexpected tool ' + name);
      return reply(args);
    }
  );
  const session = new AbortController();
  const element = (tag: string, className?: string | null, text?: string | null) =>
    new FakeNode(tag, className ?? '', text ?? '');
  const ui = {
    CFG: { title: 'Sales', project: { id: 'p1', title: 'Shop' }, forecast: undefined },
    QUERIES: {
      s: { data_mart_id: 'dm-s', label: 'Sales by day' },
      p: { data_mart_id: 'dm-p', label: 'Plan' },
    },
    METRICS: { m: { series: { query: 's' }, plan: { query: 'p' } } },
    COMPONENTS: {},
    publicOrigin: 'https://owox.example',
    app: {
      reportTools: true,
      getHostCapabilities: () => ({ serverTools: true }),
      callServerTool,
    },
    session,
    reader: {
      inputOf: (id: string) => ({ fields: ['f_' + id], limit: 5 }),
      isStatic: () => true,
      forecast: { types: new Set<string>() },
      anchor: '2026-12-10',
      period: 'mtd',
      winOf: () => ({ cur: ['Dec 1', 'Dec 10'] }),
    },
    winLabel: (window: string[]) => window.join(' – '),
    renderAll: jest.fn(),
    connect: jest.fn(async () => {}),
    el: element,
    svgEl: (tag: string) => new FakeNode(tag),
  };
  const created = dashboardUi.createSheetsExport?.(ui);
  if (!created) throw new Error('export.js did not register createSheetsExport');
  const exporter: Exporter = created;
  const busy = () => exporter.button(component).className.includes('xport--busy');
  async function idle() {
    for (let turn = 0; turn < 500 && busy(); turn++) await settle();
    if (busy()) throw new Error('The export never finished.');
  }
  const panel = () => {
    const found = exporter.panel(component);
    if (!found) throw new Error('No panel is open.');
    return found;
  };
  const lines = () => panel().texts().slice(1);
  const action = (label: string) => {
    const found = panel().find(node => node.tag === 'button' && node.textContent === label);
    if (!found) throw new Error(`No action "${label}" in: ${panel().texts().join(' | ')}`);
    return found;
  };
  async function open() {
    exporter.button(component).children[0].click();
    await idle();
  }
  async function exportNow() {
    const select = panel().find(node => node.tag === 'select');
    if (select?.value === 'not-picked') {
      select.value = select.children[1].value;
      select.handlers.change[0]();
    }
    action('Export').click();
    await idle();
  }
  const callsOf = (name: string) =>
    callServerTool.mock.calls
      .filter(([request]) => request.name === name)
      .map(([r]) => r.arguments);
  return {
    ui,
    exporter,
    session,
    store,
    storeKeys,
    clock,
    callServerTool,
    callsOf,
    panel,
    lines,
    action,
    idle,
    open,
    exportNow,
  };
}

const queuedReport = (id: string, run: string, changes: Args = {}) =>
  ok({
    report_id: id,
    spreadsheet_id: 'sp1',
    sheet_url: sheetUrl,
    initial_run: { status: 'queued', run_id: run },
    ...changes,
  });
const finishedRuns = () => ok({ should_poll: false, status: 'success' });
const sameProject = () => ok({ current_project: { id: 'p1' } });
const reportsOf = (store: Store, key = 'trend-1:d1') =>
  (store.value as Record<string, { reports: Args }>)[key]?.reports;

describe('Google Sheets export panel', () => {
  it('finds the parts of a block and offers the export only when the host allows it', () => {
    const view = harness({});
    expect(view.exporter.queries(component)).toEqual(['s', 'p']);
    expect(view.exporter.exportable(component)).toBe(true);
    expect(view.exporter.exportable({ ...component, export: false } as Component)).toBe(false);
  });

  it('exports each part into one spreadsheet and polls the runs until they finish', async () => {
    const added: Result[] = [queuedReport('r1', 'run1'), queuedReport('r2', 'run2')];
    const polls = new Map<string, number>();
    const view = harness({
      list_destinations: () => ok({ destinations: [destination()] }),
      add_report: () => added.shift() as Result,
      get_report_run_status: args => {
        const count = (polls.get(String(args.run_id)) ?? 0) + 1;
        polls.set(String(args.run_id), count);
        return count < 2 ? ok({ should_poll: true, status: 'running' }) : finishedRuns();
      },
    });
    await view.open();
    expect(view.callsOf('list_destinations')).toEqual([{ destination_type: 'google_sheets' }]);
    await view.exportNow();

    expect(view.ui.connect).toHaveBeenCalled();
    expect(view.callsOf('add_report')).toEqual([
      {
        data_mart_id: 'dm-s',
        destination_id: 'd1',
        name: 'Revenue · Sales by day',
        fields: ['f_s'],
        allow_similar: true,
      },
      {
        data_mart_id: 'dm-p',
        destination_id: 'd1',
        name: 'Revenue · Plan',
        fields: ['f_p'],
        spreadsheet_id: 'sp1',
        allow_similar: true,
      },
    ]);
    expect(view.callsOf('update_report')).toEqual([]);
    expect(view.callsOf('get_report_run_status')).toHaveLength(4);
    expect([...polls.values()]).toEqual([2, 2]);
    const texts = view.lines();
    expect(texts[0]).toBe(
      'Exported for Dec 1 – Dec 10 through the Destination Main (owner@example.com). The Reports stay in OWOX. You can run or schedule them there.'
    );
    expect(view.storeKeys).toEqual(['owox-dashboard-export:p1:Sales']);
    expect(texts).toEqual(
      expect.arrayContaining(['Sales by day: done', 'Plan: done', 'Open in Google Sheets ↗'])
    );
    expect(view.panel().find(node => node.tag === 'a')?.href).toBe(sheetUrl);
    expect(view.panel().find(node => node.className === 'state state--bad')).toBeUndefined();
    expect(view.store.value).toEqual({
      destination: 'd1',
      'trend-1:d1': {
        reports: { 'dm-s:s': 'r1', 'dm-p:p': 'r2' },
        spreadsheet_id: 'sp1',
        sheet_url: sheetUrl,
      },
    });
  });

  describe('with remembered Reports', () => {
    const remembered = () =>
      memoryStore({
        destination: 'd1',
        'trend-1:d1': {
          reports: { 'dm-s:s': 'r1', 'dm-p:p': 'r2' },
          spreadsheet_id: 'sp1',
          sheet_url: sheetUrl,
        },
      });

    it('adds a Report in the same spreadsheet when OWOX does not find the remembered one', async () => {
      const updates: Result[] = [queuedReport('r1', 'run1'), failure('Report not found.')];
      const view = harness(
        {
          list_destinations: () => ok({ destinations: [destination()] }),
          update_report: () => updates.shift() as Result,
          get_report_run_status: finishedRuns,
          add_report: () => queuedReport('new', 'run-new'),
        },
        remembered()
      );
      await view.open();
      await view.exportNow();

      expect(view.callsOf('update_report')).toEqual([
        {
          report_id: 'r1',
          fields: ['f_s'],
          filters: [],
          aggregations: [],
          date_buckets: [],
          sort: [],
          slices: [],
        },
        {
          report_id: 'r2',
          fields: ['f_p'],
          filters: [],
          aggregations: [],
          date_buckets: [],
          sort: [],
          slices: [],
        },
      ]);
      expect(view.callsOf('add_report')).toEqual([
        {
          data_mart_id: 'dm-p',
          destination_id: 'd1',
          name: 'Revenue · Plan',
          fields: ['f_p'],
          spreadsheet_id: 'sp1',
          allow_similar: true,
        },
      ]);
      const texts = view.lines();
      expect(texts[0]).toMatch(/^Exported for Dec 1 – Dec 10 through the Destination Main/);
      expect(texts).toEqual(expect.arrayContaining(['Sales by day: done', 'Plan: done']));
      expect(reportsOf(view.store)).toEqual({ 'dm-s:s': 'r1', 'dm-p:p': 'new' });
    });

    it('exports the block again into a new spreadsheet when the sheet of a lost Report keeps its name', async () => {
      const updates: Result[] = [
        queuedReport('r1', 'run1'),
        failure('Report with ID r2 not found'),
      ];
      const added: Result[] = [
        failure(
          'Spreadsheet sp1 already has a sheet named "Revenue · Plan". Use a different report name, or omit spreadsheet_id to create a new file.'
        ),
        queuedReport('n1', 'run-n1', { spreadsheet_id: 'sp2', sheet_url: sheetUrl + '2' }),
        queuedReport('n2', 'run-n2', { spreadsheet_id: 'sp2' }),
      ];
      const view = harness(
        {
          list_destinations: () => ok({ destinations: [destination()] }),
          update_report: () => updates.shift() as Result,
          add_report: () => added.shift() as Result,
          get_report_run_status: finishedRuns,
        },
        remembered()
      );
      await view.open();
      await view.exportNow();

      expect(view.callsOf('update_report').map(args => args.report_id)).toEqual(['r1', 'r2']);
      expect(view.callsOf('add_report').map(args => args.spreadsheet_id)).toEqual([
        'sp1',
        undefined,
        'sp2',
      ]);
      const texts = view.lines();
      expect(texts[0]).toMatch(
        /^Exported for Dec 1 – Dec 10 into a new spreadsheet through the Destination Main \(owner@example\.com\)\./
      );
      expect(view.panel().find(node => node.className === 'state state--bad')).toBeUndefined();
      expect(view.panel().find(node => node.tag === 'a')?.href).toBe(sheetUrl + '2');
      expect(reportsOf(view.store)).toEqual({ 'dm-s:s': 'n1', 'dm-p:p': 'n2' });
    });

    it.each([
      ['OWOX refuses the update', () => failure('You cannot change this Report.')],
      [
        'the host does not answer',
        () => {
          throw Error('Could not reach “OWOX”.');
        },
      ],
    ] as const)('adds no Report and starts no new spreadsheet when %s', async (_, refused) => {
      const view = harness(
        {
          list_destinations: () => ok({ destinations: [destination()] }),
          update_report: args =>
            args.report_id === 'r1' ? queuedReport('r1', 'run1') : (refused() as Result),
          get_report_run_status: finishedRuns,
        },
        remembered()
      );
      await view.open();
      await view.exportNow();

      expect(view.callsOf('update_report').map(args => args.report_id)).toEqual(['r1', 'r2']);
      expect(view.callsOf('add_report')).toEqual([]);
      const texts = view.lines();
      expect(texts[0]).toBe('The export completed with problems.');
      expect(texts).toEqual(expect.arrayContaining(['Sales by day: done', 'Plan: not exported']));
      expect(view.panel().find(node => node.className === 'state state--bad')?.textContent).toMatch(
        /cannot change this Report|Could not reach/
      );
      expect(reportsOf(view.store)).toEqual({ 'dm-s:s': 'r1', 'dm-p:p': 'r2' });
    });

    it.each([
      [
        'the host does not answer',
        'Could not reach “OWOX”.',
        () => {
          throw Error('Could not reach “OWOX”.');
        },
      ],
      [
        'Google is not available for a short time',
        'Google Sheets is temporarily unavailable. Please try again in a few minutes.',
        () =>
          failure('Google Sheets is temporarily unavailable. Please try again in a few minutes.'),
      ],
    ] as const)(
      'starts no new spreadsheet for the new Report when %s',
      async (_, message, refused) => {
        const view = harness(
          {
            list_destinations: () => ok({ destinations: [destination()] }),
            update_report: args =>
              args.report_id === 'r1'
                ? queuedReport('r1', 'run1')
                : failure('Report with ID r2 not found'),
            add_report: () => refused() as Result,
            get_report_run_status: finishedRuns,
          },
          remembered()
        );
        await view.open();
        await view.exportNow();

        expect(view.callsOf('add_report')).toHaveLength(1);
        const texts = view.lines();
        expect(texts[0]).toBe('The export completed with problems.');
        expect(texts).toEqual(expect.arrayContaining(['Sales by day: done', 'Plan: not exported']));
        expect(view.panel().find(node => node.className === 'state state--bad')?.textContent).toBe(
          message
        );
      }
    );

    it('starts no new spreadsheet for a part that had no Report', async () => {
      const store = memoryStore({
        'trend-1:d1': { reports: { 'dm-p:p': 'r2' }, spreadsheet_id: 'sp1', sheet_url: sheetUrl },
      });
      const view = harness(
        {
          list_destinations: () => ok({ destinations: [destination()] }),
          add_report: () => failure('You cannot use this Data Mart.'),
          update_report: () => queuedReport('r2', 'run2'),
          get_report_run_status: finishedRuns,
        },
        store
      );
      await view.open();
      await view.exportNow();

      expect(view.callsOf('add_report')).toHaveLength(1);
      const texts = view.lines();
      expect(texts[0]).toBe('The export completed with problems.');
      expect(texts).toEqual(expect.arrayContaining(['Sales by day: not exported', 'Plan: done']));
      expect(view.panel().find(node => node.className === 'state state--bad')?.textContent).toBe(
        'You cannot use this Data Mart.'
      );
      expect(reportsOf(store)).toEqual({ 'dm-p:p': 'r2' });
    });

    it('keeps a Report of the same part ID under another Data Mart out of the update', async () => {
      const store = memoryStore({
        'trend-1:d1': {
          reports: { 'other-mart:s': 'rX', 'dm-p:p': 'r2' },
          spreadsheet_id: 'sp1',
        },
      });
      const view = harness(
        {
          list_destinations: () => ok({ destinations: [destination()] }),
          add_report: () => queuedReport('r1', 'run1'),
          update_report: () => queuedReport('r2', 'run2'),
          get_report_run_status: finishedRuns,
        },
        store
      );
      await view.open();
      await view.exportNow();
      expect(view.callsOf('add_report')).toEqual([
        {
          data_mart_id: 'dm-s',
          destination_id: 'd1',
          name: 'Revenue · Sales by day',
          fields: ['f_s'],
          spreadsheet_id: 'sp1',
          allow_similar: true,
        },
      ]);
      expect(view.callsOf('update_report').map(args => args.report_id)).toEqual(['r2']);
      expect(reportsOf(store)).toEqual({ 'other-mart:s': 'rX', 'dm-p:p': 'r2', 'dm-s:s': 'r1' });
    });
  });

  it('counts a Report Run that did not start as a problem and says so in the step', async () => {
    const added: Result[] = [
      queuedReport('r1', 'run1', { initial_run: { status: 'failed_to_queue' } }),
      queuedReport('r2', 'run2', { initial_run: { status: 'not_requested' } }),
    ];
    const started: Result[] = [failure('The queue is full.'), ok({ run_id: 'run2b' })];
    const view = harness({
      list_destinations: () => ok({ destinations: [destination()] }),
      add_report: () => added.shift() as Result,
      run_report: () => started.shift() as Result,
      get_report_run_status: finishedRuns,
    });
    await view.open();
    await view.exportNow();

    expect(view.callsOf('run_report')).toEqual([{ report_id: 'r1' }, { report_id: 'r2' }]);
    expect(view.callsOf('get_report_run_status')).toEqual([{ report_id: 'r2', run_id: 'run2b' }]);
    const texts = view.lines();
    expect(texts).toEqual(
      expect.arrayContaining([
        'Sales by day: Report saved, Report Run not started · The queue is full.',
        'Plan: done',
        'The export completed with problems.',
      ])
    );
    expect(texts.some(text => text.startsWith('Exported'))).toBe(false);
    expect(reportsOf(view.store)).toEqual({ 'dm-s:s': 'r1', 'dm-p:p': 'r2' });
  });

  it('reports a failed run and an unknown status as problems', async () => {
    const added: Result[] = [queuedReport('r1', 'run1'), queuedReport('r2', 'run2')];
    const view = harness({
      list_destinations: () => ok({ destinations: [destination()] }),
      add_report: () => added.shift() as Result,
      get_report_run_status: args =>
        args.run_id === 'run1'
          ? ok({ should_poll: false, status: 'failed', error: 'Quota' })
          : failure('gone'),
    });
    await view.open();
    await view.exportNow();
    const texts = view.lines();
    expect(texts).toEqual(
      expect.arrayContaining([
        'Sales by day: failed · Quota',
        'Plan: status unknown',
        'The export completed with problems.',
      ])
    );
  });

  it('asks for the status again after a request that got no answer', async () => {
    const added: Result[] = [queuedReport('r1', 'run1'), queuedReport('r2', 'run2')];
    const waits: number[] = [];
    let refused = false;
    const view = harness({
      list_destinations: () => ok({ destinations: [destination()] }),
      add_report: () => added.shift() as Result,
      get_report_run_status: args => {
        waits.push(view.clock.now);
        if (args.run_id === 'run1' && !refused) {
          refused = true;
          throw Error('The host limits requests.');
        }
        return finishedRuns();
      },
    });
    await view.open();
    await view.exportNow();
    expect(view.callsOf('get_report_run_status').map(args => args.run_id)).toEqual([
      'run1',
      'run2',
      'run1',
    ]);
    expect(waits[2] - waits[0]).toBe(15000);
    const texts = view.lines();
    expect(texts[0]).toMatch(/^Exported for/);
    expect(texts).toEqual(expect.arrayContaining(['Sales by day: done', 'Plan: done']));
  });

  it('asks for no status again after the connection is refused', async () => {
    const added: Result[] = [queuedReport('r1', 'run1'), queuedReport('r2', 'run2')];
    const view = harness({
      list_destinations: () => ok({ destinations: [destination()] }),
      add_report: () => added.shift() as Result,
      get_report_run_status: () => {
        throw Object.assign(Error('Reconnect OWOX.'), { clearRows: true });
      },
    });
    await view.open();
    await view.exportNow();
    expect(view.callsOf('get_report_run_status')).toHaveLength(2);
    expect(view.lines()).toEqual(
      expect.arrayContaining(['Plan: status unknown', 'The export completed with problems.'])
    );
  });

  it('exports again into a new spreadsheet after a run of remembered Reports fails for the spreadsheet', async () => {
    const replies = {
      list_destinations: () => ok({ destinations: [destination()] }),
      add_report: () => queuedReport('r1', 'run1'),
      update_report: () => ok({ report_id: 'r1', run: { status: 'queued', run_id: 'run1' } }),
      get_report_run_status: () =>
        ok({
          should_poll: false,
          status: 'failed',
          error: "Can't open the Google spreadsheet this report writes to. Details: 404",
        }),
    };
    const first = harness(replies);
    await first.open();
    await first.exportNow();
    expect(first.callsOf('add_report')).toHaveLength(2);
    expect(first.lines()[0]).toBe('The export completed with problems.');

    const again = harness(replies, first.store);
    await again.open();
    await again.exportNow();
    expect(again.callsOf('update_report')).toHaveLength(2);
    expect(again.callsOf('add_report')).toHaveLength(2);
    expect(again.callsOf('add_report')[0]).not.toHaveProperty('spreadsheet_id');
    expect(again.lines()[0]).toBe('The export completed with problems.');
  });

  it('starts no new spreadsheet when the run of a new Report fails for its sheet', async () => {
    const store = memoryStore({
      'trend-1:d1': { reports: { 'dm-p:p': 'r2' }, spreadsheet_id: 'sp1', sheet_url: sheetUrl },
    });
    const view = harness(
      {
        list_destinations: () => ok({ destinations: [destination()] }),
        add_report: () => queuedReport('r1', 'run-new'),
        update_report: () => ok({ report_id: 'r2', run: { status: 'queued', run_id: 'run2' } }),
        get_report_run_status: args =>
          args.run_id === 'run2'
            ? finishedRuns()
            : ok({
                should_poll: false,
                status: 'failed',
                error: "Can't find the sheet this report writes to.",
              }),
      },
      store
    );
    await view.open();
    await view.exportNow();
    expect(view.callsOf('add_report')).toHaveLength(1);
    expect(view.lines()[0]).toBe('The export completed with problems.');
  });

  it.each([
    ['the data source', 'Not found: Dataset shop.sales. Check the access to it.'],
    [
      'a Google error that can pass',
      "Google Sheets couldn't finish updating the spreadsheet this report writes to. Run the report again.",
    ],
  ])('starts no new spreadsheet when a run fails for %s', async (_, error) => {
    const replies = {
      list_destinations: () => ok({ destinations: [destination()] }),
      add_report: () => queuedReport('r1', 'run1'),
      update_report: () => ok({ report_id: 'r1', run: { status: 'queued', run_id: 'run1' } }),
      get_report_run_status: () => ok({ should_poll: false, status: 'failed', error }),
    };
    const first = harness(replies);
    await first.open();
    await first.exportNow();
    const again = harness(replies, first.store);
    await again.open();
    await again.exportNow();
    expect(again.callsOf('add_report')).toEqual([]);
    expect(again.lines()).toEqual(
      expect.arrayContaining([
        'The export completed with problems.',
        'Plan: failed · ' + error.slice(0, 120),
      ])
    );
  });

  it('exports the queries and the period of the first pass into the new spreadsheet', async () => {
    const replies = {
      list_destinations: () => ok({ destinations: [destination()] }),
      add_report: () => queuedReport('r1', 'run1'),
      update_report: () => ok({ report_id: 'r1', run: { status: 'queued', run_id: 'run1' } }),
      get_report_run_status: (args: Args) =>
        args.run_id === 'run-new'
          ? finishedRuns()
          : ok({
              should_poll: false,
              status: 'failed',
              error: "Can't find the sheet this report writes to.",
            }),
    };
    const first = harness({ ...replies, get_report_run_status: finishedRuns });
    await first.open();
    await first.exportNow();

    const again = harness(
      {
        ...replies,
        update_report: () => {
          again.ui.reader.inputOf = (id: string) => ({ fields: ['changed_' + id], limit: 5 });
          again.ui.reader.winOf = () => ({ cur: ['Nov 1', 'Nov 30'] });
          return replies.update_report();
        },
        add_report: () => queuedReport('n1', 'run-new', { spreadsheet_id: 'sp2' }),
      },
      first.store
    );
    await again.open();
    await again.exportNow();
    expect(again.callsOf('add_report').map(args => args.fields)).toEqual([['f_s'], ['f_p']]);
    expect(again.lines()[0]).toMatch(/^Exported for Dec 1 – Dec 10 into a new spreadsheet/);
  });

  it('keeps the Reports that another tab stored during the export', async () => {
    const other = { reports: { 'dm-s:s': 'r9' }, spreadsheet_id: 'sp9' };
    const added: Result[] = [queuedReport('r1', 'run1'), queuedReport('r2', 'run2')];
    const view = harness({
      list_destinations: () => ok({ destinations: [destination()] }),
      add_report: () => added.shift() as Result,
      get_report_run_status: finishedRuns,
    });
    await view.open();
    view.store.write({ 'other-1:d2': other });
    await view.exportNow();
    expect(view.store.value).toMatchObject({ 'other-1:d2': other, destination: 'd1' });
    expect(reportsOf(view.store)).toEqual({ 'dm-s:s': 'r1', 'dm-p:p': 'r2' });
  });

  it('says that runs are still in progress when they outlast the wait', async () => {
    const added: Result[] = [queuedReport('r1', 'run1'), queuedReport('r2', 'run2')];
    const view = harness({
      list_destinations: () => ok({ destinations: [destination()] }),
      add_report: () => added.shift() as Result,
      get_report_run_status: () => ok({ should_poll: true, status: 'running' }),
    });
    await view.open();
    await view.exportNow();
    const texts = view.lines();
    expect(texts[0]).toMatch(/^Some Report Runs are still in progress\./);
    expect(texts).toEqual(expect.arrayContaining(['Sales by day: running…', 'Plan: running…']));
    expect(texts).not.toContain('The export completed with problems.');
    expect(view.callsOf('get_report_run_status').length).toBeGreaterThan(2);
  });

  it('works without browser storage and keeps the Reports for the open view only', async () => {
    const added: Result[] = [queuedReport('r1', 'run1'), queuedReport('r2', 'run2')];
    const view = harness(
      {
        list_destinations: () => ok({ destinations: [destination()] }),
        add_report: () => added.shift() as Result,
        update_report: args => queuedReport(String(args.report_id), 'run-' + args.report_id),
        get_report_run_status: finishedRuns,
      },
      blockedStore()
    );
    await view.open();
    await view.exportNow();
    expect(view.callsOf('add_report')).toHaveLength(2);
    expect(view.lines()[0]).toMatch(/^Exported/);

    await view.open();
    expect(
      view
        .panel()
        .find(node => node.tag === 'select')
        ?.children.map(option => option.textContent)
    ).toEqual([
      'Main · owner@example.com · recently used',
      'Connect your own Google Sheets Destination…',
    ]);
    await view.exportNow();
    expect(view.callsOf('add_report')).toHaveLength(2);
    expect(view.callsOf('update_report').map(args => args.report_id)).toEqual(['r1', 'r2']);
    expect(view.lines()[0]).toMatch(/^Exported/);
  });

  it('keeps the stored Reports of other blocks and ignores a stored value that is not an object', async () => {
    const other = { reports: { 'dm-s:s': 'r9' }, spreadsheet_id: 'sp9' };
    const replies = {
      list_destinations: () => ok({ destinations: [destination()] }),
      add_report: (args: Args) =>
        queuedReport(`r-${args.data_mart_id}`, `run-${args.data_mart_id}`),
      get_report_run_status: finishedRuns,
    };
    const view = harness(replies, memoryStore({ 'other-1:d1': other }));
    await view.open();
    await view.exportNow();
    expect(view.store.value).toMatchObject({ 'other-1:d1': other });
    expect(reportsOf(view.store)).toEqual({ 'dm-s:s': 'r-dm-s', 'dm-p:p': 'r-dm-p' });

    const odd = harness(replies, memoryStore(['not', 'an', 'object']));
    await odd.open();
    await odd.exportNow();
    expect(reportsOf(odd.store)).toEqual({ 'dm-s:s': 'r-dm-s', 'dm-p:p': 'r-dm-p' });
  });

  it('lists a Destination without a connected Google account and leaves out other types', async () => {
    const view = harness({
      list_destinations: () =>
        ok({
          destinations: [
            destination({ id: 'd2', name: 'No account', connectedGoogleAccount: undefined }),
            destination({ id: 'd4', name: 'Looker', type: 'looker_studio' }),
          ],
        }),
    });
    await view.open();
    const select = view.panel().find(node => node.tag === 'select');
    expect(select?.children.map(option => option.textContent)).toEqual([
      'Select a Destination…',
      'No account',
      'Connect your own Google Sheets Destination…',
    ]);
    expect(select?.children[1].value).toBe('d2');
  });

  it('lists the own Destination of the viewer that is not shared with other members', async () => {
    const view = harness({
      list_destinations: () =>
        ok({ destinations: [destination({ id: 'd5', name: 'Own', available_for_use: false })] }),
    });
    await view.open();
    const select = view.panel().find(node => node.tag === 'select');
    expect(select?.children.map(option => option.textContent)).toEqual([
      'Select a Destination…',
      'Own · owner@example.com',
      'Connect your own Google Sheets Destination…',
    ]);
    expect(select?.children[1].value).toBe('d5');
  });

  it('asks the viewer to pick when several Destinations are listed and none was used lately', async () => {
    const added: Result[] = [queuedReport('r1', 'run1'), queuedReport('r2', 'run2')];
    const view = harness({
      list_destinations: () =>
        ok({
          destinations: [
            destination({ id: 'd2', name: 'Other member', available_for_use: false }),
            destination({ id: 'd3', name: 'Mine' }),
          ],
        }),
      add_report: () => added.shift() as Result,
      get_report_run_status: finishedRuns,
    });
    await view.open();
    const panel = view.panel();
    const select = panel.find(node => node.tag === 'select');
    const exportAction = panel.find(node => node.tag === 'button' && node.textContent === 'Export');
    expect(select?.children.map(option => option.textContent)).toEqual([
      'Select a Destination…',
      'Other member · owner@example.com',
      'Mine · owner@example.com',
      'Connect your own Google Sheets Destination…',
    ]);
    expect(select?.value).toBe('not-picked');
    expect(exportAction?.disabled).toBe(true);

    if (select) select.value = '';
    select?.handlers.change[0]();
    expect(exportAction?.disabled).toBe(false);
    if (select) select.value = 'not-picked';
    select?.handlers.change[0]();
    expect(exportAction?.disabled).toBe(true);

    if (select) select.value = 'd3';
    select?.handlers.change[0]();
    expect(exportAction?.disabled).toBe(false);
    exportAction?.click();
    await view.idle();
    expect(view.callsOf('add_report')).toHaveLength(2);
    expect(view.store.value).toMatchObject({ destination: 'd3' });
  });

  it('asks the viewer to pick the only Destination, which can belong to another member', async () => {
    const view = harness({
      list_destinations: () =>
        ok({ destinations: [destination({ name: 'Other member', available_for_use: false })] }),
    });
    await view.open();
    expect(view.panel().find(node => node.tag === 'select')?.value).toBe('not-picked');
    expect(view.action('Export').disabled).toBe(true);
  });

  it('keeps the Export action enabled with a recently used Destination', async () => {
    const recent = harness(
      {
        list_destinations: () =>
          ok({ destinations: [destination({ id: 'd2', name: 'First' }), destination()] }),
      },
      memoryStore({ destination: 'd1' })
    );
    await recent.open();
    const select = recent.panel().find(node => node.tag === 'select');
    expect(select?.children.map(option => option.textContent)).toEqual([
      'Main · owner@example.com · recently used',
      'First · owner@example.com',
      'Connect your own Google Sheets Destination…',
    ]);
    expect(recent.action('Export').disabled).toBe(false);

    const gone = harness(
      {
        list_destinations: () =>
          ok({ destinations: [destination({ id: 'd2', name: 'First' }), destination()] }),
      },
      memoryStore({ destination: 'deleted' })
    );
    await gone.open();
    expect(gone.panel().find(node => node.tag === 'select')?.children[0].textContent).toBe(
      'Select a Destination…'
    );
    expect(gone.action('Export').disabled).toBe(true);
  });

  describe('when the page redraws after the viewer picks in the list', () => {
    const selectOf = (panel: FakeNode) => {
      const select = panel.find(node => node.tag === 'select');
      if (!select) throw new Error('The panel has no list of Destinations.');
      return select;
    };
    const pick = (panel: FakeNode, value: string) => {
      const select = selectOf(panel);
      select.value = value;
      select.handlers.change[0]();
    };

    it('exports to the picked Destination and not to the recently used one', async () => {
      const view = harness(
        {
          list_destinations: () =>
            ok({ destinations: [destination(), destination({ id: 'd2', name: 'Picked' })] }),
          add_report: args => queuedReport(`r-${args.data_mart_id}`, `run-${args.data_mart_id}`),
          get_report_run_status: finishedRuns,
        },
        memoryStore({ destination: 'd1' })
      );
      await view.open();
      pick(view.panel(), 'd2');

      expect(selectOf(view.panel()).value).toBe('d2');
      await view.exportNow();
      expect(view.callsOf('add_report').map(args => args.destination_id)).toEqual(['d2', 'd2']);
    });

    it('connects a new Destination when the viewer picked that', async () => {
      const view = harness({
        list_destinations: () => ok({ destinations: [destination()] }),
        add_destination: () =>
          ok({ authorization_url: 'https://owox.example/setup', setup_id: 'setup-1' }),
      });
      await view.open();
      pick(view.panel(), '');

      expect(selectOf(view.panel()).value).toBe('');
      await view.exportNow();
      expect(view.callsOf('add_report')).toEqual([]);
      expect(view.callsOf('add_destination')).toHaveLength(1);
      expect(view.lines()).toContain('Done, export now');
    });

    it('keeps the Export action in step with the pick and forgets the pick when the panel closes', async () => {
      const listed = [destination({ id: 'd2', name: 'First' }), destination({ id: 'd3' })];
      const view = harness({ list_destinations: () => ok({ destinations: listed }) });
      await view.open();
      pick(view.panel(), 'd2');
      expect(view.action('Export').disabled).toBe(false);
      pick(view.panel(), 'not-picked');
      expect(view.action('Export').disabled).toBe(true);

      pick(view.panel(), 'd2');
      view.action('×').click();
      listed[0] = destination({ id: 'd4', name: 'New' });
      await view.open();
      expect(selectOf(view.panel()).value).toBe('not-picked');
      expect(view.action('Export').disabled).toBe(true);
    });
  });

  it('offers to connect Google when no Destination can be used', async () => {
    const view = harness({ list_destinations: () => ok({ destinations: [] }) });
    await view.open();
    expect(view.lines()).toContain('Connect a Google Sheets Destination');
  });

  it('stops before it changes any Report when the connection check fails', async () => {
    const view = harness({ list_destinations: () => ok({ destinations: [destination()] }) });
    view.ui.connect.mockRejectedValueOnce(new Error('Connect the right project.'));
    await view.open();
    expect(view.callServerTool).not.toHaveBeenCalled();
    expect(view.lines()).toEqual(['Connect the right project.']);
  });

  it('stops when a host without a connection check is on another project', async () => {
    const view = harness({
      get_project_context: () => ok({ current_project: { id: 'p2' } }),
      list_destinations: () => ok({ destinations: [destination()] }),
    });
    await view.open();
    expect(view.callsOf('list_destinations')).toEqual([]);
    expect(view.lines()).toEqual(['Connect OWOX to the OWOX project “Shop” to export.']);
  });

  it('leaves the project check to a host that has its own', async () => {
    const view = harness({ list_destinations: () => ok({ destinations: [destination()] }) });
    Object.assign(view.ui.app, { beforeLoad: async () => 'viewer-1' });
    await view.open();
    expect(view.callsOf('get_project_context')).toEqual([]);
    expect(view.lines()).toContain('Export');
  });
});
