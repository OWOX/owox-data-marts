import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { NUMERIC_TYPE_SET } from '../../../data-marts/data-storage-types/field-type-compatibility';
import { serializeTsv } from '../tools/tabular-serializer';
import { dashboardRules } from './dashboard-rules';

const { compareBreakdown, dashboardPeriods, scorecardStatus } = dashboardRules();
const ui = {} as {
  extractTable(
    result: unknown,
    martId: string,
    expected: string[]
  ): Parameters<typeof compareBreakdown>[1];
  toDay(value: unknown): string | null;
};
runInNewContext(readFileSync(join(__dirname, 'ui/query-result.js'), 'utf8'), {
  dashboardUi: ui,
  numericFieldTypes: NUMERIC_TYPE_SET,
});

describe('dashboard values', () => {
  it('links to the Data Mart and field on the deployment that exported the dashboard', () => {
    const url = runInNewContext(
      readFileSync(join(__dirname, 'ui/dashboard.js'), 'utf8') + '\ndashboardSourceUrl',
      { dashboardUi: {} }
    );
    const base = 'https://owox.example/ui/retail/data-marts/orders/data-setup';
    expect(url('https://owox.example', 'retail', 'orders')).toBe(base);
    expect(url('https://owox.example', 'retail', 'orders', 'Revenue / EUR')).toBe(
      base + '?field=Revenue%20%2F%20EUR'
    );
  });

  it('resumes all queued reads when a viewer leaves a tab and returns during the same batch', async () => {
    const drain = runInNewContext(
      readFileSync(join(__dirname, 'ui/dashboard.js'), 'utf8') + '\nreadDashboardCalls',
      { dashboardUi: {} }
    ) as (
      calls: Map<number, number>,
      active: () => boolean,
      read: (key: number) => Promise<void>
    ) => Promise<void>;
    let active = true;
    const keys = Array.from({ length: 10 }, (_, i) => i);
    const inFlight: (() => void)[] = [];
    const read = jest.fn(async (key: number) => {
      if (key < 4) await new Promise<void>(resolve => inFlight.push(resolve));
    });
    const batch = drain(new Map(keys.map(key => [key, key])), () => active, read);
    expect(inFlight).toHaveLength(4);
    active = false;
    for (const finish of inFlight.slice(0, 3)) finish();
    await new Promise<void>(resolve => setImmediate(resolve));
    active = true;
    inFlight[3]();
    await batch;
    expect(read.mock.calls.map(([key]) => key)).toEqual(keys);
  });

  it('releases a pending host call on timeout or dashboard teardown', async () => {
    jest.useFakeTimers();
    try {
      type Options = { signal: AbortSignal; timeout: number };
      const callWithDeadline = runInNewContext(
        readFileSync(join(__dirname, 'ui/dashboard.js'), 'utf8') + '\nwithDashboardDeadline',
        { dashboardUi: {}, AbortController, setTimeout, clearTimeout }
      ) as (signal: AbortSignal, call: (options: Options) => Promise<void>) => Promise<void>;
      const viewer = new AbortController();
      const hangingCall = jest.fn((_options: Options) => new Promise<void>(() => {}));
      const timeout = expect(callWithDeadline(viewer.signal, hangingCall)).rejects.toThrow(
        /timed out/i
      );
      const [request] = hangingCall.mock.calls[0];
      await jest.advanceTimersByTimeAsync(request.timeout);
      await timeout;
      expect(request.signal.aborted).toBe(true);
      const closed = expect(callWithDeadline(viewer.signal, hangingCall)).rejects.toThrow('Closed');
      viewer.abort(new Error('Closed'));
      await closed;
      expect(hangingCall).toHaveBeenCalledTimes(2);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('distinguishes an expired cumulative plan, a measured zero, and a snapshot carried forward', () => {
    const { closingPlanValue } = dashboardRules();
    const dates = ['2026-01-01', '2026-01-31'] as const;
    const previous = { day: '2025-12-31', num: 20 };
    expect(closingPlanValue([previous], ...dates, true)).toBeNull();
    expect(closingPlanValue([{ day: '2026-01-20', num: 20 }, previous], ...dates, true)).toBe(0);
    expect(closingPlanValue([previous, { day: '2026-01-31', num: 35 }], ...dates, true)).toBe(15);
    expect(closingPlanValue([{ day: '2026-01-01', num: 12 }], ...dates, true)).toBe(12);
    expect(closingPlanValue([previous], ...dates, false)).toBe(20);
  });

  it('validates default fonts in a browser without the static URL.parse method', () => {
    class BrowserURL extends URL {}
    Object.defineProperty(BrowserURL, 'parse', { value: undefined });
    const { isGoogleFontStylesheet } = runInNewContext(`(${dashboardRules.toString()})()`, {
      URL: BrowserURL,
    }) as ReturnType<typeof dashboardRules>;
    expect(isGoogleFontStylesheet('https://fonts.googleapis.com/css2?family=Roboto')).toBe(true);
    expect(isGoogleFontStylesheet('not a URL')).toBe(false);
    expect(isGoogleFontStylesheet('https://other.example/css2?family=Roboto')).toBe(false);
  });

  const breakdown = { dimension: 'channel', value: 'value' };
  const current = {
    rows: [
      { channel: 'Email', value: 0.06 },
      { channel: 'New', value: 0 },
      { channel: 'Unknown', value: null },
    ],
    totals: { value: 0.03 },
  };
  const prior = {
    rows: [
      { channel: 'Email', value: 0.03 },
      { channel: 'Paused', value: 0.04 },
      { channel: 'Unknown', value: 0 },
    ],
    totals: { value: 0.02 },
  };

  it('compares measured rates and preserves unknowns and measured zeroes', () => {
    const result = compareBreakdown(breakdown, current, prior, false);
    expect(result.totCur).toBe(0.03);
    expect(result.totCmp).toBe(0.02);
    expect(result.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'Email',
          cur: 0.06,
          cmp: 0.03,
          delta: 0.03,
          pct: 1,
          share: null,
        }),
        expect.objectContaining({ key: 'New', cur: 0, cmp: null, delta: null, pct: null }),
        expect.objectContaining({ key: 'Paused', cur: null, cmp: 0.04, delta: null }),
        expect.objectContaining({ key: 'Unknown', cur: null, cmp: 0, delta: null }),
      ])
    );
  });

  it('does not combine non-additive rows at a finer grain or substitute missing totals', () => {
    const table = { rows: [current.rows[0], current.rows[0]], totals: {} };
    const result = compareBreakdown(breakdown, table, { ...prior, totals: { value: 0 } }, false);
    expect(result).toMatchObject({ totCur: null, totCmp: 0 });
    expect(result.rows.find(row => row.key === 'Email')).toMatchObject({ cur: null, delta: null });
  });

  it.each([true, false])(
    'compares blank and named Unattributed members separately (additive: %s)',
    additive => {
      const table = {
        rows: [
          { channel: null, value: 10 },
          { channel: 'Unattributed', value: 20 },
        ],
        totals: {},
      };
      const previous = {
        rows: [
          { channel: 'Unattributed', value: 15 },
          { channel: '', value: 3 },
        ],
        totals: {},
      };
      expect(compareBreakdown(breakdown, table, previous, additive)).toMatchObject({
        totCur: additive ? 30 : null,
        totCmp: additive ? 18 : null,
        rows: [
          { key: 'Unattributed', cur: 20, cmp: 15, delta: 5 },
          { key: 'Unattributed (blank)', cur: 10, cmp: 3, delta: 7 },
        ],
      });
      const onlyBlank = { rows: [table.rows[0]], totals: {} };
      expect(compareBreakdown(breakdown, onlyBlank, null, additive).rows[0].key).toBe(
        'Unattributed'
      );
      expect(compareBreakdown(breakdown, onlyBlank, previous, additive).rows[0]).toMatchObject({
        key: 'Unattributed (blank)',
        cur: 10,
        cmp: 3,
      });
    }
  );

  it('keeps sums, contributions and zero-filled missing groups for additive values', () => {
    const table = {
      rows: [
        { channel: 'New', value: 3 },
        { channel: 'New', value: 5 },
      ],
      totals: {},
    };
    const previous = { rows: [{ channel: 'Paused', value: 4 }], totals: {} };
    const result = compareBreakdown(breakdown, table, previous, true);
    expect(result).toMatchObject({
      totCur: 8,
      totCmp: 4,
      rows: [
        { key: 'New', cur: 8, cmp: 0, delta: 8, pct: null, share: 1 },
        { key: 'Paused', cur: 0, cmp: 4, delta: -4, pct: -1, share: 0 },
      ],
    });
    const undated = compareBreakdown(breakdown, table, null, true);
    expect(undated.totCmp).toBeNull();
    expect(undated.rows[0]).toMatchObject({ cur: 8, cmp: null, delta: null, pct: null });
  });

  it('keeps an explicit unknown in either period and in a total derived from incomplete values', () => {
    const rows = [
      { channel: 'Unknown', value: null },
      { channel: 'Mixed', value: 3 },
      { channel: 'Mixed', value: null },
      { channel: 'Zero', value: 0 },
    ];
    const previous = {
      rows: [
        { channel: 'Unknown', value: 100 },
        { channel: 'Prior only', value: 4 },
      ],
      totals: {},
    };
    for (const order of [rows, [...rows].reverse()]) {
      const table = { rows: order, totals: {} };
      const { rows: members, totCur, totCmp } = compareBreakdown(breakdown, table, previous, true);
      expect([totCur, totCmp]).toEqual([null, 104]);
      expect(members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: 'Unknown', cur: null, cmp: 100, delta: null, pct: null }),
          expect.objectContaining({ key: 'Mixed', cur: null, cmp: 0, delta: null }),
          expect.objectContaining({ key: 'Zero', cur: 0, cmp: 0, delta: 0 }),
          expect.objectContaining({ key: 'Prior only', cur: 0, cmp: 4, delta: -4, share: null }),
        ])
      );
      const reversed = compareBreakdown(breakdown, previous, table, true);
      expect(reversed.totCmp).toBeNull();
      expect(reversed.rows.find(r => r.key === 'Unknown')).toMatchObject({
        cmp: null,
        delta: null,
      });
    }
    expect(compareBreakdown(breakdown, { rows, totals: { value: 0 } }, null, true).totCur).toBe(0);
    expect(
      compareBreakdown(breakdown, { ...previous, totals: { value: null } }, null, true).totCur
    ).toBeNull();
  });

  it('totals an empty additive period as zero and preserves failed totals and non-additive values', () => {
    const sales = { rows: [{ channel: 'Shop', value: 12 }], totals: { value: 12 } };
    const empty = { rows: [], totals: { value: null } };
    expect(compareBreakdown(breakdown, sales, empty, true)).toMatchObject({
      totCur: 12,
      totCmp: 0,
      rows: [{ key: 'Shop', cur: 12, cmp: 0, delta: 12, pct: null }],
    });
    expect(compareBreakdown(breakdown, empty, sales, true).totCur).toBe(0);
    expect(compareBreakdown(breakdown, sales, empty, false).totCmp).toBeNull();
    expect(compareBreakdown(breakdown, sales, { rows: [], totals: null }, true).totCmp).toBeNull();
    expect(
      compareBreakdown(breakdown, sales, { rows: [], totals: { value: 5 } }, true).totCmp
    ).toBe(5);
  });

  it('keeps distinct integer identifiers from the MCP result and honors a failed server total', () => {
    const data = {
      source: { data_mart: { id: 'sales' } },
      truncated: false,
      returned_rows: 2,
      column_metadata: [
        { name: 'channel', type: 'INT64' },
        { name: 'value', type: 'REAL' },
      ],
      rows: 'channel\tvalue\n9007199254740992\t1.25\n9007199254740993\t2.5',
      totals: null,
    };
    const read = (result: typeof data & { totals_error?: string }) =>
      ui.extractTable({ structuredContent: result }, 'sales', ['channel', 'value']);
    const result = compareBreakdown(breakdown, read(data), null, true);
    expect(result.rows.map(r => [r.key, r.cur])).toEqual([
      ['9007199254740993', 2.5],
      ['9007199254740992', 1.25],
    ]);
    expect(result.totCur).toBe(3.75);
    const failed = read({ ...data, totals_error: 'Could not calculate totals.' });
    expect(compareBreakdown(breakdown, failed, null, true).totCur).toBeNull();
    expect(() => read({ ...data, rows: data.rows.replace('1.25', 'NaN') })).toThrow('numeric');
  });

  describe('MCP column types', () => {
    function readCell(type: string, value: unknown) {
      const data = {
        source: { data_mart: { id: 'sales' } },
        column_metadata: [{ name: 'value', type }],
        rows: serializeTsv(['value'], [[value]]),
        returned_rows: 1,
        truncated: false,
      };
      return ui.extractTable({ structuredContent: data }, 'sales', ['value']).rows[0].value;
    }

    it.each([
      ['ARRAY<INTEGER>', [1, 2], '[1,2]'],
      ['ARRAY(DECIMAL(18,2))', [1.25, 2.5], '[1.25,2.5]'],
      ['STRUCT<amount NUMERIC>', { amount: 7 }, '{"amount":7}'],
      ['INTERVAL', '1 year 2 months', '1 year 2 months'],
      ['INTERVAL DAY TO SECOND', '1 02:03:04', '1 02:03:04'],
    ] as const)('keeps %s dimension values as text', (type, value, text) => {
      expect(readCell(type, value)).toBe(text);
    });

    it.each(['INT64', 'REAL', 'DOUBLE PRECISION', 'decimal(18, 2)', 'NUMBER(38,0)', 'FIXED'])(
      'checks %s scalar values without converting identifiers',
      type => {
        expect(readCell(type, '9007199254740993')).toBe('9007199254740993');
        expect(() => readCell(type, 'Infinity')).toThrow(
          'A numeric column returned an invalid value'
        );
      }
    );
  });

  it('reads native warehouse dates from MCP TSV in UTC and preserves existing calendar formats', () => {
    const cases = [
      [new Date('2026-03-01T00:00:00Z'), '2026-03-01'],
      ['Sat Feb 28 2026 19:30:00 GMT-0500 (Eastern Standard Time)', '2026-03-01'],
      ['Sun Mar 01 2026 00:30:00 GMT+0200 (Eastern European Standard Time)', '2026-02-28'],
      ['2026-03-01', '2026-03-01'],
      ['2026-03', '2026-03-01'],
      ['3/1/2026', '2026-03-01'],
      [null, null],
      ['Invalid Date', null],
      ['Sun Mar 01 2026 00:30:00', null],
    ];
    const field = 'day | MAX';
    const data = {
      source: { data_mart: { id: 'sales' } },
      truncated: false,
      returned_rows: cases.length,
      column_metadata: [{ name: field, type: 'TIMESTAMP' }],
      rows: serializeTsv(
        [field],
        cases.map(([value]) => [value])
      ),
    };
    const table = ui.extractTable({ structuredContent: data }, 'sales', [field]);
    expect(table.rows.map(row => ui.toDay(row[field]))).toEqual(cases.map(([, day]) => day));
  });

  it.each([
    [5000, -10000, true, 'ok'],
    [-20000, -10000, true, 'bad'],
    [-120, -100, true, 'warn'],
    [-121, -100, true, 'bad'],
    [-150, -100, false, 'ok'],
    [-80, -100, false, 'warn'],
    [10, -100, false, 'bad'],
    [80, 100, true, 'warn'],
    [79, 100, true, 'bad'],
    [125, 100, false, 'warn'],
    [126, 100, false, 'bad'],
    [-5, 100, false, 'ok'],
    [0, 0, true, 'ok'],
    [-1, 0, true, 'bad'],
    [null, 0, true, 'idle'],
  ] as const)(
    'scores %s against %s (higher is better: %s) as %s',
    (fact, reference, up, status) => {
      expect(scorecardStatus(fact, reference, up)).toBe(status);
    }
  );

  it('includes the opening period once and preserves the configured period menu', () => {
    const defaults = dashboardPeriods();
    expect(defaults[0]).toBe('ytd');
    expect(defaults).not.toContain('mtd');
    expect(dashboardPeriods({ default: 'mtd' })).toEqual([...defaults, 'mtd']);
    expect(dashboardPeriods({ default: 'ytd' })).toEqual(defaults);
    expect(dashboardPeriods({ default: 'mtd', options: ['last_month', 'mtd'] })).toEqual([
      'last_month',
      'mtd',
    ]);
  });
});
