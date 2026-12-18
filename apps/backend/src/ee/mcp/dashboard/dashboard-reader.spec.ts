import { z } from 'zod';
import {
  dashboardTestRow,
  dashboardTestTable,
  createTestDashboard,
} from '../../../../test/utils/dashboard-reader';
import type { DashboardConfig } from './dashboard-config';

function definition(marts: Record<string, string>, ...pages: string[][]): DashboardConfig {
  return {
    version: 1,
    title: 'Sales',
    project: { id: 'retail', title: 'Retail' },
    queries: Object.fromEntries(
      Object.entries(marts).map(([field, id]) => [
        field,
        { data_mart_id: id, input: { fields: [field] } },
      ])
    ),
    metrics: Object.fromEntries(
      Object.keys(marts).map(field => [
        field,
        { label: field, sources: [], static: { query: field, value: field } },
      ])
    ),
    pages: pages.map((metrics, i) => ({
      title: 'Page ' + (i + 1),
      components: [{ type: 'scorecards', metrics }],
    })),
  };
}

function toolDenial(scope?: 'data_mart') {
  return Object.assign(
    Error(JSON.stringify({ error_code: 'permission_denied', error_scope: scope })),
    { code: 'tool_error' }
  );
}

describe('dashboard read queue', () => {
  let view: ReturnType<typeof createTestDashboard>;
  afterEach(() => view?.session.abort());
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  const selectPage = (page: number) => view.reader.select({ page });
  const refresh = () => view.reader.loadPage(true);
  const value = (field: string) => view.reader.store[field]?.table?.rows[0]?.[field];

  it('reuses a completed read across pages and refreshes it on demand', async () => {
    const config = definition({ orders: 'sales' }, ['orders'], ['orders']);
    let count = 0;
    view = createTestDashboard(config, () =>
      dashboardTestTable('sales', 'orders', String(++count))
    );
    await selectPage(0);
    await selectPage(1);
    expect(value('orders')).toBe('1');
    await refresh();
    expect(value('orders')).toBe('2');
  });

  it.each(['truncated', 'field mismatch', 'invalid number', 'query error'])(
    'finishes independent reads and retries a %s result only on explicit refresh',
    async failure => {
      const fields = ['bad', 'a', 'b', 'c', 'd', 'e'];
      const calls: string[] = [];
      const config = definition(Object.fromEntries(fields.map(f => [f, 'sales'])), fields, fields);
      view = createTestDashboard(config, ({ data_mart_id, fields: [field] }) => {
        calls.push(field);
        const result = dashboardTestTable(data_mart_id, field, '42');
        if (field !== 'bad') return result;
        if (failure === 'truncated') return { ...result, truncated: true };
        if (failure === 'query error')
          throw Object.assign(Error(JSON.stringify({ error_code: 'query_failed' })), {
            code: 'tool_error',
          });
        return failure === 'field mismatch'
          ? dashboardTestTable(data_mart_id, 'renamed', '42')
          : dashboardTestTable(data_mart_id, field, 'NaN');
      });
      await selectPage(0);
      expect(calls).toEqual(fields);
      expect(value('e')).toBe('42');
      expect(value('bad')).toBeUndefined();
      await selectPage(1);
      await selectPage(0);
      expect(calls).toEqual(fields);
      await refresh();
      expect(calls).toEqual([...fields, 'bad']);
    }
  );

  // OWOX can run and bill a query that the host then reports as failed, so these get no second try.
  it.each([
    ['binding_unavailable', 503],
    ['upstream_error', 502],
    ['unknown_bridge_error', undefined],
    ['upstream_error', undefined],
    ['server_unavailable', undefined],
  ] as const)(
    'pauses new reads after %s (%s) until the viewer selects Refresh data',
    async (failure, status) => {
      const fields = ['bad', 'a', 'b', 'c', 'd', 'e'];
      const config = definition(Object.fromEntries(fields.map(f => [f, 'sales'])), fields, fields);
      const calls: string[] = [];
      let finish!: () => void;
      const inFlight = new Promise<void>(resolve => {
        finish = resolve;
      });
      let available = false;
      view = createTestDashboard(
        config,
        async ({ data_mart_id, fields: [field] }) => {
          calls.push(field);
          if (!available && field === 'bad') {
            if (status) return Response.json({ status: failure, message: failure }, { status });
            throw Object.assign(Error(failure), { code: failure, retryable: true });
          }
          await inFlight;
          const table = dashboardTestTable(data_mart_id, field, '42');
          return status
            ? Response.json({ status: 'success', result: { structuredContent: table } })
            : table;
        },
        { target: status ? 'chatgpt_site' : 'claude_artifact' }
      );
      const batch = selectPage(0);
      await settle();
      await selectPage(1);
      finish();
      await batch;
      expect(calls).toEqual(fields.slice(0, 4));
      expect(value('a')).toBe('42');
      expect(value('d')).toBeUndefined();
      expect(view.reader.error?.message).toContain(status ? failure : 'Run history');
      await selectPage(0);
      expect(calls).toHaveLength(4);

      available = true;
      await refresh();
      expect(calls).toEqual(['bad', 'a', 'b', 'c', 'bad', 'd', 'e']);
      expect(value('bad')).toBe('42');
      expect(value('e')).toBe('42');
    }
  );

  it.each([
    ['rate_limited', 429],
    ['rate_limited', undefined],
  ] as const)(
    'sends a read that did not reach OWOX one more time after %s (%s) and pauses new reads when that also fails',
    async (failure, status) => {
      jest.useFakeTimers();
      try {
        const fields = ['bad', 'a', 'b', 'c', 'd', 'e'];
        const config = definition(Object.fromEntries(fields.map(f => [f, 'sales'])), fields);
        const calls: string[] = [];
        let available = false;
        view = createTestDashboard(
          config,
          async ({ data_mart_id, fields: [field] }) => {
            calls.push(field);
            if (!available && field === 'bad') {
              if (status) return Response.json({ status: failure, message: failure }, { status });
              throw Object.assign(Error(failure), { code: failure, retryable: true });
            }
            const table = dashboardTestTable(data_mart_id, field, '42');
            return status
              ? Response.json({ status: 'success', result: { structuredContent: table } })
              : table;
          },
          { target: status ? 'chatgpt_site' : 'claude_artifact' }
        );
        const load = selectPage(0);
        await jest.advanceTimersByTimeAsync(3000);
        expect(calls).toEqual(['bad', 'a', 'b', 'c']);
        await jest.advanceTimersByTimeAsync(6000);
        await load;
        expect(calls).toEqual(['bad', 'a', 'b', 'c', 'd', 'e', 'bad']);
        expect(value('e')).toBe('42');
        expect(view.reader.store.bad?.error?.retry).toBe(true);
        expect(view.reader.error?.message).toContain(status ? failure : 'Run history');
        const [run] = view.log.add.mock.calls.at(-1);
        expect(run.calls.at(-1)).toMatchObject({
          key: 'bad',
          status: 'error',
          code: failure,
          retried: true,
        });
        await selectPage(0);
        expect(calls).toHaveLength(7);

        available = true;
        await refresh();
        expect(calls).toHaveLength(8);
        expect(value('bad')).toBe('42');
        expect(view.reader.error).toBeUndefined();
        expect(jest.getTimerCount()).toBe(0);
      } finally {
        jest.useRealTimers();
      }
    }
  );

  it('waits as long as the host asks, then takes two reads at a time and widens after four answers', async () => {
    jest.useFakeTimers();
    try {
      const fields = ['bad', ...Array.from({ length: 13 }, (_, i) => 'f' + i)];
      const config = definition(Object.fromEntries(fields.map(f => [f, 'sales'])), fields);
      const starts: { field: string; at: number; open: number }[] = [];
      const begin = jest.now();
      let open = 0;
      let failed = false;
      view = createTestDashboard(config, async ({ data_mart_id, fields: [field] }) => {
        starts.push({ field, at: jest.now() - begin, open: ++open });
        try {
          if (field === 'bad' && !failed) {
            failed = true;
            throw Object.assign(Error('busy'), { code: 'rate_limited', retryAfterMs: 10_000 });
          }
          await new Promise(resolve => setTimeout(resolve, 100));
          return dashboardTestTable(data_mart_id, field, '7');
        } finally {
          open--;
        }
      });
      const load = selectPage(0);
      await jest.advanceTimersByTimeAsync(9000);
      expect(starts.map(start => start.field)).toEqual(['bad', 'f0', 'f1', 'f2']);
      await jest.advanceTimersByTimeAsync(60_000);
      await load;

      const later = starts.slice(4);
      expect(later.every(start => start.at >= 9900)).toBe(true);
      expect(later.slice(0, 2).map(start => start.open)).toEqual([1, 2]);
      expect(later[2].at).toBeGreaterThan(later[1].at);
      expect(Math.max(...later.map(start => start.open))).toBe(4);
      expect(starts.filter(start => start.field === 'bad')).toHaveLength(2);
      expect(fields.every(field => value(field) === '7')).toBe(true);
      expect(view.reader.error).toBeUndefined();
      const [run] = view.log.add.mock.calls[0];
      const entry = run.calls.find((call: { key: string }) => call.key === 'bad');
      expect(entry).toMatchObject({ status: 'ok', retried: true });
      expect(run.calls.filter((call: { retried?: boolean }) => call.retried)).toHaveLength(1);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('waits as long as the Site asks before the second try', async () => {
    jest.useFakeTimers();
    try {
      const starts: number[] = [];
      const begin = jest.now();
      view = createTestDashboard(
        definition({ bad: 'sales' }, ['bad']),
        async ({ data_mart_id, fields: [field] }) => {
          starts.push(jest.now() - begin);
          return starts.length === 1
            ? Response.json(
                { status: 'rate_limited', message: 'busy', retryAfterMs: 20_000 },
                { status: 429 }
              )
            : Response.json({
                status: 'success',
                result: { structuredContent: dashboardTestTable(data_mart_id, field, '7') },
              });
        },
        { target: 'chatgpt_site' }
      );
      const load = selectPage(0);
      await jest.advanceTimersByTimeAsync(19_000);
      expect(starts).toHaveLength(1);
      await jest.advanceTimersByTimeAsync(2000);
      await load;
      expect(starts).toHaveLength(2);
      expect(starts[1]).toBeGreaterThanOrEqual(20_000);
      expect(value('bad')).toBe('7');
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not send the second try after the viewer opens another tab', async () => {
    jest.useFakeTimers();
    try {
      const calls: string[] = [];
      view = createTestDashboard(
        definition({ bad: 'sales', other: 'sales' }, ['bad'], ['other']),
        async ({ data_mart_id, fields: [field] }) => {
          calls.push(field);
          if (field === 'bad') throw Object.assign(Error('busy'), { code: 'rate_limited' });
          return dashboardTestTable(data_mart_id, field, '7');
        }
      );
      const first = selectPage(0);
      await jest.advanceTimersByTimeAsync(1000);
      const second = selectPage(1);
      await jest.advanceTimersByTimeAsync(9000);
      await Promise.all([first, second]);
      await jest.advanceTimersByTimeAsync(100);
      expect(calls).toEqual(['bad', 'other']);
      expect(value('other')).toBe('7');
      expect(view.reader.error).toBeUndefined();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('reads a query again when the viewer comes back during the wait for its second try', async () => {
    jest.useFakeTimers();
    try {
      const calls: string[] = [];
      let busy = true;
      view = createTestDashboard(
        definition({ bad: 'sales', other: 'sales' }, ['bad'], ['other']),
        async ({ data_mart_id, fields: [field] }) => {
          calls.push(field);
          if (field === 'bad' && busy) throw Object.assign(Error('busy'), { code: 'rate_limited' });
          return dashboardTestTable(data_mart_id, field, '7');
        }
      );
      const first = selectPage(0);
      await jest.advanceTimersByTimeAsync(1000);
      const second = selectPage(1);
      await jest.advanceTimersByTimeAsync(9000);
      await Promise.all([first, second]);
      busy = false;
      const back = selectPage(0);
      await jest.advanceTimersByTimeAsync(1000);
      await back;
      expect(calls).toEqual(['bad', 'other', 'bad']);
      expect(value('bad')).toBe('7');
      const runs = view.log.add.mock.calls.map(([run]) => run.calls.map(call => call.status));
      expect(runs).toEqual([['ok'], ['ok']]);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not send a waiting second try after the page pauses new reads', async () => {
    jest.useFakeTimers();
    try {
      const fields = ['a', 'b', 'c', 'd', 'e', 'f'];
      const config = definition(Object.fromEntries(fields.map(f => [f, 'sales'])), fields);
      const calls: string[] = [];
      view = createTestDashboard(config, async ({ fields: [field] }) => {
        calls.push(field);
        throw Object.assign(Error('busy'), { code: 'rate_limited' });
      });
      const load = selectPage(0);
      await jest.advanceTimersByTimeAsync(9000);
      await load;

      expect(calls.slice(0, 4)).toEqual(['a', 'b', 'c', 'd']);
      expect(calls).toHaveLength(5);
      const [run] = view.log.add.mock.calls[0];
      expect(run.calls.filter((call: { retried?: boolean }) => call.retried)).toHaveLength(1);
      expect(run.calls).toHaveLength(4);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('pauses static reads if the host does not confirm the date lookup', async () => {
    const config = definition({ orders: 'sales' }, ['orders']);
    config.queries.anchor = { data_mart_id: 'events', input: { fields: ['latest'] } };
    config.anchor = { query: 'anchor', value: 'latest' };
    const calls: string[] = [];
    view = createTestDashboard(config, ({ data_mart_id, fields: [field] }) => {
      calls.push(field);
      if (calls.length === 1) throw Error('Connection interrupted');
      return field === 'latest'
        ? dashboardTestTable(data_mart_id, field, '2025-01-31', 'DATE')
        : dashboardTestTable(data_mart_id, field, '9');
    });
    await selectPage(0);
    expect(calls).toEqual(['latest']);
    await refresh();
    expect(calls).toEqual(['latest', 'latest', 'orders']);
    expect(value('orders')).toBe('9');
  });

  it('holds the remaining reads after the host deadline and ignores late replies', async () => {
    jest.useFakeTimers();
    try {
      const fields = ['a', 'b', 'c', 'd', 'e'];
      const config = definition(Object.fromEntries(fields.map(field => [field, 'sales'])), fields);
      let finish!: () => void;
      let recovered = false;
      const pending = new Promise<void>(resolve => {
        finish = resolve;
      });
      const calls: string[] = [];
      view = createTestDashboard(config, async ({ data_mart_id, fields: [field] }) => {
        calls.push(field);
        if (!recovered) await pending;
        return dashboardTestTable(data_mart_id, field, '7');
      });
      const batch = selectPage(0);
      await jest.advanceTimersByTimeAsync(0);
      expect(calls).toEqual(fields.slice(0, 4));
      await jest.advanceTimersByTimeAsync(240_000);
      await batch;
      expect(view.reader.error?.message).toMatch(/timed out/);
      recovered = true;
      finish();
      await selectPage(0);
      expect(value('a')).toBeUndefined();
      expect(calls).toHaveLength(4);
      await refresh();
      expect(value('e')).toBe('7');
      expect(calls).toEqual([...fields.slice(0, 4), ...fields]);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('evicts a denied Data Mart across tabs, ignores its late result and keeps independent reads', async () => {
    const config = definition(
      { orders: 'orders', known: 'plan', denied: 'plan', late: 'plan' },
      ['orders', 'known'],
      ['orders', 'denied', 'late']
    );
    let granted = false;
    let finish!: () => void;
    const calls: string[] = [];
    view = createTestDashboard(config, async ({ data_mart_id, fields: [field] }) => {
      calls.push(field);
      if (field === 'denied' && !granted) throw toolDenial('data_mart');
      if (field === 'late')
        await new Promise<void>(resolve => {
          finish = resolve;
        });
      return dashboardTestTable(data_mart_id, field, '17');
    });
    await selectPage(0);
    expect(value('known')).toBe('17');
    const batch = selectPage(1);
    await settle();
    finish();
    await batch;
    expect(value('orders')).toBe('17');
    expect(value('late')).toBeUndefined();
    expect([...view.reader.cachedReads].filter(read => read.table)).toEqual([
      view.reader.store.orders,
    ]);
    await selectPage(0);
    expect(value('known')).toBeUndefined();
    expect(calls).toEqual(['orders', 'known', 'denied', 'late']);
    granted = true;
    await refresh();
    expect(value('known')).toBe('17');
    expect(calls).toEqual(['orders', 'known', 'denied', 'late', 'known']);
  });

  it('clears all rows when the connector loses project access', async () => {
    let project = 'retail';
    const config = definition({ orders: 'orders', plan: 'plan' }, ['orders'], ['orders', 'plan']);
    config.queries.latest = { data_mart_id: 'orders', input: { fields: ['day'] } };
    config.anchor = { query: 'latest', value: 'day' };
    config.summary_metrics = ['orders'];
    view = createTestDashboard(
      config,
      ({ data_mart_id, fields: [field] }) =>
        field === 'day'
          ? dashboardTestTable(data_mart_id, field, '2025-01-31', 'DATE')
          : dashboardTestTable(data_mart_id, field, '31'),
      { project: () => project }
    );
    await selectPage(0);
    expect(value('orders')).toBe('31');
    expect(view.reader.anchor).toBe('2025-01-31');
    const observed: (string | null | undefined)[] = [];
    view.onChange.mockImplementation(() => observed.push(value('orders')));
    project = 'other-project';
    await selectPage(1);
    expect(value('orders')).toBeUndefined();
    expect(view.reader.anchor).toBeNull();
    expect(view.log.clear).toHaveBeenCalledWith();
    expect(observed.slice(-1)).toEqual([undefined]);
  });

  it('clears all Site rows if a later denial has no confirmed Data Mart', async () => {
    const config = definition({ orders: 'orders', plan: 'plan' }, ['orders', 'plan']);
    let projectDenied = false;
    const calls: string[] = [];
    view = createTestDashboard(
      config,
      ({ data_mart_id: id, fields: [field] }) => {
        calls.push(id);
        if (id === 'orders')
          return Response.json({
            status: 'success',
            result: { structuredContent: dashboardTestTable(id, field, '23') },
          });
        return Response.json(
          {
            status: 'tool_error',
            ...(!projectDenied && { data_mart_id: id }),
            result: {
              structuredContent: {
                error_code: 'permission_denied',
                ...(!projectDenied && { error_scope: 'data_mart' }),
              },
            },
          },
          { status: 403 }
        );
      },
      { target: 'chatgpt_site' }
    );
    await selectPage(0);
    expect(value('orders')).toBe('23');
    expect(value('plan')).toBeUndefined();
    projectDenied = true;
    await refresh();
    expect(value('orders')).toBeUndefined();
    expect(view.log.clear).toHaveBeenCalledWith();
    expect(calls).toEqual(['orders', 'plan', 'plan']);
  });

  it('clears previous reads after a query cannot identify which underlying Data Mart denied access', async () => {
    const config = definition(
      { orders: 'orders', joined: 'blend' },
      ['orders'],
      ['orders', 'joined']
    );
    view = createTestDashboard(config, ({ data_mart_id, fields: [field] }) => {
      if (field === 'joined') throw toolDenial();
      return dashboardTestTable(data_mart_id, field, '31');
    });
    await selectPage(0);
    expect(value('orders')).toBe('31');
    await selectPage(1);
    expect(value('orders')).toBeUndefined();
    expect(view.log.clear).toHaveBeenCalledWith();
  });

  it('clears earlier reads and ignores late replies when access is lost during a pause', async () => {
    const fields = ['stored', 'offline', 'denied', 'late', 'pending', 'queued'];
    const config = definition(
      Object.fromEntries(fields.map(f => [f, 'sales'])),
      ['stored'],
      fields
    );
    let deny!: () => void;
    let finish!: () => void;
    const denial = new Promise<void>(resolve => {
      deny = resolve;
    });
    const pending = new Promise<void>(resolve => {
      finish = resolve;
    });
    const calls: string[] = [];
    view = createTestDashboard(config, async ({ data_mart_id, fields: [field] }) => {
      calls.push(field);
      if (field === 'offline') throw Error('Connector unavailable');
      if (field === 'denied') {
        await denial;
        throw toolDenial();
      }
      if (field !== 'stored') await pending;
      return dashboardTestTable(data_mart_id, field, '37');
    });
    await selectPage(0);
    const batch = selectPage(1);
    await settle();
    expect(view.reader.error?.message).toMatch(/Run history/);
    expect(value('stored')).toBe('37');
    deny();
    await settle();
    finish();
    await batch;
    expect(calls).not.toContain('queued');
    expect([...view.reader.cachedReads]).toEqual([]);
    expect(value('stored')).toBeUndefined();
    expect(value('late')).toBeUndefined();
    expect(view.log.clear).toHaveBeenCalledWith();
  });

  it('keeps independent static metrics when the anchor has no date and only retries it on refresh', async () => {
    const config = definition({ orders: 'sales' }, ['orders'], ['orders']);
    config.queries.anchor = { data_mart_id: 'events', input: { fields: ['latest'] } };
    config.anchor = { query: 'anchor', value: 'latest' };
    const calls: string[] = [];
    view = createTestDashboard(config, ({ data_mart_id, fields: [field] }) => {
      calls.push(field);
      return field === 'latest'
        ? dashboardTestTable(data_mart_id, field, '', 'DATE')
        : dashboardTestTable(data_mart_id, field, '9');
    });
    await selectPage(0);
    expect(value('orders')).toBe('9');
    expect(calls).toEqual(['latest', 'orders']);
    await selectPage(1);
    expect(calls).toEqual(['latest', 'orders']);
    expect(view.reader.error?.message).toContain('no usable date');
    await refresh();
    expect(calls).toEqual(['latest', 'orders', 'latest']);
  });
});

describe('run log and load progress', () => {
  let view: ReturnType<typeof createTestDashboard>;
  afterEach(() => view?.session.abort());
  const runs = () => view.log.add.mock.calls.map(([run]) => run);
  const updated = '2026-12-10T08:00:00.000Z';

  it('records each load as one run with its trigger, viewer and calls', async () => {
    const config = definition({ orders: 'sales', visits: 'web' }, ['orders'], ['visits']);
    config.queries.orders.label = 'Orders by day';
    let fail = false;
    view = createTestDashboard(config, ({ data_mart_id, fields: [field] }) => {
      if (fail) throw Object.assign(Error('busy'), { code: 'binding_unavailable' });
      return {
        ...dashboardTestTable(data_mart_id, field, '5'),
        data_last_updated: { data_last_updated_at: updated },
      };
    });
    await view.reader.select();
    await view.reader.select({ page: 1 });
    await view.reader.loadPage(true);
    fail = true;
    await view.reader.select({ page: 0 });
    await view.reader.loadPage(true);
    await view.reader.loadPage(true);

    expect(runs().map(run => run.trigger)).toEqual(['open', 'tab', 'refresh', 'refresh', 'retry']);
    expect(runs()[0]).toEqual({
      at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      trigger: 'open',
      by: 'viewer-1',
      calls: [
        {
          key: 'orders',
          label: 'Orders by day',
          server: 'test',
          tool: 'query_data_mart',
          input: JSON.stringify({ fields: ['orders'], data_mart_id: 'sales' }, null, 2),
          afterMs: expect.any(Number),
          ms: expect.any(Number),
          status: 'ok',
          rows: 1,
          sourceUpdatedAt: updated,
        },
      ],
    });
    expect(runs()[1].calls.map((call: { label: string }) => call.label)).toEqual(['visits']);
    expect(runs()[3].calls).toEqual([
      expect.objectContaining({ key: 'orders', status: 'error', code: 'binding_unavailable' }),
    ]);
    expect(runs()[3].calls[0]).not.toHaveProperty('rows');
    expect(view.reader.store.orders?.error?.retry).toBe(true);
  });

  it('offers no Retry for a query that OWOX rejects', async () => {
    view = createTestDashboard(definition({ orders: 'sales' }, ['orders']), () => {
      throw Object.assign(Error(JSON.stringify({ error_code: 'query_failed', message: 'Bad' })), {
        code: 'tool_error',
      });
    });
    await view.reader.select();
    expect(view.reader.store.orders?.error).toEqual({ message: 'Bad', retry: false });
    expect(runs()[0].calls).toEqual([
      expect.objectContaining({ status: 'error', code: 'query_failed', message: 'Bad' }),
    ]);
  });

  it('names the two windows of a period query and a change of the period', async () => {
    const config: DashboardConfig = {
      version: 1,
      title: 'Sales',
      project: { id: 'retail', title: 'Retail' },
      anchor: { query: 'latest', value: 'day' },
      queries: {
        latest: { data_mart_id: 'sales', input: { fields: ['day'] } },
        weekly: {
          data_mart_id: 'sales',
          scope: 'window',
          date_field: 'day',
          input: { fields: ['revenue'] },
        },
      },
      metrics: {
        revenue: { label: 'Revenue', sources: [], window: { query: 'weekly', value: 'revenue' } },
      },
      pages: [{ title: 'Sales', components: [{ type: 'scorecards', metrics: ['revenue'] }] }],
    };
    view = createTestDashboard(
      config,
      ({ data_mart_id, fields: [field] }) =>
        field === 'day'
          ? dashboardTestTable(data_mart_id, field, '2026-12-01', 'DATE')
          : dashboardTestTable(data_mart_id, field, '7'),
      { now: '2026-12-11T12:00:00Z' }
    );
    await view.reader.select();
    await view.reader.select({ period: 'last_7_days' });

    expect(runs().map(run => run.trigger)).toEqual(['open', 'period']);
    expect(runs()[0].calls.map((call: { label: string }) => call.label)).toEqual([
      'latest',
      'weekly · this period',
      'weekly · comparison',
    ]);
    expect(runs()[0].by).toBe('viewer-1');
  });

  it('counts the answered runs of a load and keeps the time of the last load', async () => {
    const fields = ['a', 'b', 'c'];
    const config = definition(Object.fromEntries(fields.map(f => [f, 'sales'])), fields);
    let finish!: () => void;
    const held = new Promise<void>(resolve => {
      finish = resolve;
    });
    view = createTestDashboard(config, async ({ data_mart_id, fields: [field] }) => {
      if (field === 'c') await held;
      return dashboardTestTable(data_mart_id, field, '1');
    });
    const load = view.reader.select();
    for (let turn = 0; turn < 20 && view.reader.activity.answered < 2; turn++)
      await new Promise<void>(resolve => setImmediate(resolve));
    expect(view.reader.activity).toMatchObject({ busy: true, total: 3, answered: 2 });
    expect(view.reader.activity.loaded).toBeUndefined();
    finish();
    await load;
    expect(view.reader.activity).toMatchObject({
      busy: false,
      total: 3,
      answered: 3,
      loaded: { secs: 0, runs: 3 },
    });

    await view.reader.select();
    expect(runs()).toHaveLength(1);
  });

  it('shows the cost of the next refresh after a full load and before any load', async () => {
    const fields = ['a', 'b', 'c'];
    const config = definition(Object.fromEntries(fields.map(f => [f, 'sales'])), fields);
    view = createTestDashboard(config, ({ data_mart_id, fields: [field] }) =>
      dashboardTestTable(data_mart_id, field, '1')
    );
    expect(view.progressText(view.reader.budget())).toBe(
      'Not loaded yet · refresh uses 3 MCP Query Runs'
    );

    await view.reader.select();
    expect(view.progressText(view.reader.budget(), 2)).toBe(
      '3 of 3 queries loaded in 2 s · refresh uses 3 MCP Query Runs'
    );
    expect(view.progressText(view.reader.budget())).toBe(
      '3 of 3 queries loaded · refresh uses 3 MCP Query Runs'
    );
  });

  it('shows the cost of a retry after a paused load', async () => {
    const fields = ['a', 'b', 'c', 'd'];
    const config = definition(Object.fromEntries(fields.map(f => [f, 'sales'])), fields);
    config.max_parallel_queries = 1;
    view = createTestDashboard(config, ({ data_mart_id, fields: [field] }) => {
      if (field === 'b') throw Error('Connection interrupted');
      return dashboardTestTable(data_mart_id, field, '1');
    });
    await view.reader.select();

    expect(view.reader.error).toBeDefined();
    expect(view.reader.budget()).toMatchObject({ total: 4, loaded: 1, untried: true });
    expect(view.progressText(view.reader.budget())).toBe(
      '1 of 4 queries loaded · retry uses 3 MCP Query Runs'
    );
  });

  it('shows the cost of a retry when every query of the page fails', async () => {
    const config = definition({ a: 'sales', b: 'sales' }, ['a', 'b']);
    view = createTestDashboard(config, () => {
      throw Object.assign(Error('busy'), { code: 'binding_unavailable' });
    });
    await view.reader.select();

    expect(view.progressText(view.reader.budget())).toBe(
      '0 of 2 queries loaded · retry uses 2 MCP Query Runs'
    );
  });

  it('dates a page by its oldest read, not by a newer read of another tab', async () => {
    const config = definition({ orders: 'sales', visits: 'web' }, ['orders'], ['visits']);
    view = createTestDashboard(
      config,
      ({ data_mart_id, fields: [field] }) => dashboardTestTable(data_mart_id, field, '5'),
      { now: '2026-12-11T08:00:00Z' }
    );
    await view.reader.select();
    view.setNow('2026-12-11T12:00:00Z');
    await view.reader.select({ page: 1 });
    expect(view.reader.loadedAt).toBe(Date.parse('2026-12-11T12:00:00Z'));

    await view.reader.select({ page: 0 });
    expect(view.reader.loadedAt).toBe(Date.parse('2026-12-11T08:00:00Z'));
  });

  it('records no run when the page shows the copy of the viewer', async () => {
    const config = definition({ orders: 'sales' }, ['orders']);
    const items = new Map<string, string>();
    const localStorage = {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, text: string) => void items.set(key, text),
      removeItem: (key: string) => void items.delete(key),
    };
    const query = ({ data_mart_id, fields: [field] }: { data_mart_id: string; fields: string[] }) =>
      dashboardTestTable(data_mart_id, field, '3');
    view = createTestDashboard(config, query, { localStorage });
    await view.reader.select();
    expect(runs()).toHaveLength(1);
    view.session.abort();

    view = createTestDashboard(config, query, { localStorage });
    await view.reader.select();
    expect(view.reader.store.orders?.table?.rows[0].orders).toBe('3');
    expect(runs()).toEqual([]);
  });

  it('reads the run log document of a viewer as untrusted data', () => {
    const { cleanRuns } = (view = createTestDashboard(
      definition({ orders: 'sales' }, ['orders']),
      () => null
    ));
    const at = '2026-12-10T09:15:00.000Z';
    const call = {
      key: 'orders',
      label: 'Orders',
      server: 'OWOX',
      tool: 'query_data_mart',
      status: 'ok',
      rows: 31,
      ms: 1840,
      input: '{}',
      sourceUpdatedAt: updated,
    };
    expect(
      cleanRuns({ by: 'u-kim', runs: [{ at, trigger: 'refresh', by: 'u-other', calls: [call] }] })
    ).toEqual([
      {
        at,
        trigger: 'refresh',
        by: 'u-kim',
        calls: [{ ...call, code: '', message: '', retried: false }],
      },
    ]);

    for (const doc of [
      null,
      7,
      'text',
      [],
      { by: 'u', runs: 'none' },
      { by: { toString: 0 }, runs: [] },
      { runs: [{ at, calls: [] }] },
    ])
      expect(cleanRuns(doc)).toEqual([]);
    const odd = {
      at,
      by: { toString: 0 },
      trigger: ['x'],
      calls: [
        null,
        7,
        'text',
        { status: {} },
        { status: 'done' },
        {
          status: 'error',
          label: ['x'],
          rows: 'many',
          ms: Infinity,
          input: { a: 1 },
          code: 9,
          retried: 'yes',
          sourceUpdatedAt: {},
        },
      ],
    };
    const runs = [
      null,
      7,
      'text',
      [],
      { at: 5, calls: [] },
      { at: 'never', calls: [] },
      { at, calls: 'none' },
      odd,
    ];
    expect(cleanRuns({ by: 'u', runs })).toEqual([
      {
        at,
        trigger: '',
        by: 'u',
        calls: [
          {
            key: '',
            label: '',
            server: '',
            tool: '',
            status: 'error',
            code: '',
            message: '',
            retried: false,
            sourceUpdatedAt: '',
            input: '',
          },
        ],
      },
    ]);

    const long = { ...call, label: 'x'.repeat(500), input: 'y'.repeat(30_000) };
    const many = cleanRuns({
      by: 'u',
      runs: Array.from({ length: 12 }, () => ({
        at,
        calls: Array.from({ length: 400 }, () => long),
      })),
    }) as { calls: { label: string; input: string }[] }[];
    expect(many).toHaveLength(10);
    expect(many[0].calls).toHaveLength(300);
    expect(many[0].calls[0].label).toHaveLength(300);
    expect(many[0].calls[0].input).toHaveLength(20_000);
  });
});

describe('forecast reads and the browser copy', () => {
  type Input = Parameters<Parameters<typeof createTestDashboard>[1]>[0];
  const start = '2026-12-11T12:00:00Z';
  const hours = (count: number) => count * 3_600_000;
  const at = (offset = 0) => new Date(Date.parse(start) + offset).toISOString();
  const copyKey = (viewer = 'viewer-1', name = 'rows') =>
    `owox-dashboard:${viewer}:retail:Sales:${name}`;
  const suggest = { data_mart_id: 'orders', name: 'field', formula: 'a ÷ b', description: 'Why' };
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  const range = (field: string, from: string, until: string) => [
    { field, operator: 'gte', value: from },
    { field, operator: 'lt', value: until },
  ];
  const savedCopy = z.looseObject({
    reads: z.record(
      z.string(),
      z.looseObject({
        at: z.number(),
        table: z.looseObject({ mart: z.looseObject({ id: z.string() }) }),
      })
    ),
  });
  let view: ReturnType<typeof createTestDashboard>;
  afterEach(() => view?.session.abort());

  function forecastDefinition(changes: Partial<DashboardConfig> = {}): DashboardConfig {
    return {
      version: 1,
      title: 'Sales',
      project: { id: 'retail', title: 'Retail' },
      anchor: { query: 'anchor', value: 'latest' },
      queries: {
        anchor: { data_mart_id: 'anchor_mart', input: { fields: ['latest'] } },
        src: { data_mart_id: 'src_mart', input: { fields: ['srcday'] } },
        rev: {
          data_mart_id: 'rev_mart',
          scope: 'trailing',
          date_field: 'd',
          input: { fields: ['d', 'v'] },
        },
        spend: {
          data_mart_id: 'spend_mart',
          scope: 'trailing',
          date_field: 'sd',
          input: { fields: ['sd', 's'] },
        },
        profit: {
          data_mart_id: 'profit_mart',
          scope: 'trailing',
          months: 12,
          date_field: 'od',
          input: { fields: ['p'], limit: 1 },
        },
        cohort: {
          data_mart_id: 'cohort_mart',
          scope: 'cohort',
          acquired_field: 'a',
          ordered_field: 'o',
          input: { fields: ['a', 'o', 'c'], limit: 1000 },
        },
      },
      metrics: {},
      forecast: {
        horizon: 'next_12_months',
        source_dates: [{ query: 'src', value: 'srcday' }],
        baselines: {
          revenue: { op: 'series', label: 'Revenue', query: 'rev', date: 'd', value: 'v' },
          spend: { op: 'series', label: 'Spend', query: 'spend', date: 'sd', value: 's' },
          profit: { op: 'field', label: 'Profit', query: 'profit', value: 'p' },
          curve: {
            op: 'cohort_curve',
            label: 'Curve',
            query: 'cohort',
            sizes: 'revenue',
            suggest,
          },
        },
      },
      pages: [{ title: 'Forecast', components: [{ type: 'forecast_cards' }] }],
      ...changes,
    };
  }

  function warehouse(sourceDay = '2026-10-30') {
    const state = { revenue: '1', truncated: new Set<string>() };
    const calls: Input[] = [];
    const respond = (input: Input) => {
      calls.push(input);
      const id = input.data_mart_id;
      const truncated = state.truncated.has(input.fields[0]);
      switch (input.fields[0]) {
        case 'latest':
          return dashboardTestRow(id, [['latest', 'DATE']], ['2026-12-08']);
        case 'srcday':
          return dashboardTestRow(id, [['srcday', 'DATE']], [sourceDay]);
        case 'd':
          return dashboardTestRow(
            id,
            [
              ['d', 'DATE'],
              ['v', 'INT64'],
            ],
            ['2026-09-01', state.revenue],
            truncated
          );
        case 'sd':
          return dashboardTestRow(
            id,
            [
              ['sd', 'DATE'],
              ['s', 'INT64'],
            ],
            ['2026-09-01', '40'],
            truncated
          );
        case 'p':
          return dashboardTestRow(id, [['p', 'INT64']], ['30'], truncated);
        default:
          return dashboardTestRow(
            id,
            [
              ['a', 'DATE'],
              ['o', 'DATE'],
              ['c', 'INT64'],
            ],
            ['2026-01-01', '2026-02-01', '5'],
            truncated
          );
      }
    };
    return { state, calls, respond };
  }

  function memoryStorage() {
    const items = new Map<string, string>();
    return {
      items,
      getItem: jest.fn((key: string) => items.get(key) ?? null),
      setItem: jest.fn((key: string, value: string) => void items.set(key, value)),
      removeItem: jest.fn((key: string) => void items.delete(key)),
    };
  }
  const readCopy = (storage: ReturnType<typeof memoryStorage>, viewer?: string) =>
    savedCopy.parse(JSON.parse(storage.items.get(copyKey(viewer)) ?? 'null'));

  async function firstVisit(
    storage: ReturnType<typeof memoryStorage>,
    config = forecastDefinition(),
    viewer?: string | null
  ) {
    const source = warehouse();
    view = createTestDashboard(config, source.respond, {
      now: start,
      localStorage: storage,
      viewer,
    });
    await view.reader.select();
    view.session.abort();
    return source;
  }

  it('loads the dates first and then the trailing and cohort queries with their date filters', async () => {
    const source = warehouse();
    view = createTestDashboard(forecastDefinition(), source.respond, { now: start });
    await view.reader.select();
    expect(source.calls.slice(0, 2).map(call => call.fields)).toEqual([['latest'], ['srcday']]);
    expect(source.calls).toHaveLength(6);
    const filters = (id: string) => source.calls.find(call => call.data_mart_id === id)?.filters;
    expect(filters('rev_mart')).toEqual(range('d', '2024-10-01', '2026-12-09'));
    expect(filters('spend_mart')).toEqual(range('sd', '2024-10-01', '2026-12-09'));
    expect(filters('profit_mart')).toEqual(range('od', '2025-10-01', '2026-10-01'));
    expect(filters('cohort_mart')).toEqual([
      ...range('a', '2024-01-01', '2026-12-09'),
      ...range('o', '2024-01-01', '2026-12-09'),
    ]);
    expect(view.reader.anchor).toBe('2026-12-08');
    expect(view.reader.forecast.window()).toMatchObject({ from: '2025-10', to: '2026-09' });
    expect(view.reader.store.rev?.table?.rows).toEqual([{ d: '2026-09-01', v: '1' }]);
  });

  it('keeps the authored filters ahead of the date filters', async () => {
    const config = forecastDefinition();
    config.queries.rev.input.filters = [{ field: 'status', operator: 'eq', value: 'Paid' }];
    const source = warehouse();
    view = createTestDashboard(config, source.respond, { now: start });
    await view.reader.select();
    expect(source.calls.find(call => call.data_mart_id === 'rev_mart')?.filters).toEqual([
      { field: 'status', operator: 'eq', value: 'Paid' },
      ...range('d', '2024-10-01', '2026-12-09'),
    ]);
  });

  it('ends the windows at the last full month of a source that ends on the last day of its month', async () => {
    const source = warehouse('2026-10-31');
    view = createTestDashboard(forecastDefinition(), source.respond, { now: start });
    await view.reader.select();
    const filters = (id: string) => source.calls.find(call => call.data_mart_id === id)?.filters;
    expect(filters('rev_mart')).toEqual(range('d', '2024-11-01', '2026-12-09'));
    expect(filters('profit_mart')).toEqual(range('od', '2025-11-01', '2026-11-01'));
    expect(view.reader.forecast.window()).toMatchObject({ from: '2025-11', to: '2026-10' });
  });

  it('keeps a truncated cohort result and rejects a truncated trailing result', async () => {
    const source = warehouse();
    source.state.truncated = new Set(['a', 'sd']);
    view = createTestDashboard(forecastDefinition(), source.respond, { now: start });
    await view.reader.select();
    const { store } = view.reader;
    expect(store.cohort?.table).toMatchObject({ truncated: true, rows: [{ a: '2026-01-01' }] });
    expect(store.rev?.table?.truncated).toBe(false);
    expect(store.spend?.table).toBeNull();
    expect(store.spend?.error?.message).toContain('incomplete');
    expect(view.reader.error?.message).toContain('incomplete');
  });

  it.each([
    [1, 1],
    [2, 2],
    [undefined, 4],
  ])(
    'has at most as many reads in flight as max_parallel_queries %s allows',
    async (limit, peak) => {
      let inFlight = 0;
      let highest = 0;
      const source = warehouse();
      view = createTestDashboard(
        forecastDefinition({ max_parallel_queries: limit }),
        async input => {
          inFlight++;
          highest = Math.max(highest, inFlight);
          await settle();
          inFlight--;
          return source.respond(input);
        },
        { now: start }
      );
      await view.reader.select();
      expect(source.calls).toHaveLength(6);
      expect(highest).toBe(peak);
    }
  );

  describe('browser copy', () => {
    const visit = async (
      storage: ReturnType<typeof memoryStorage>,
      options: {
        age?: number;
        config?: DashboardConfig;
        viewer?: string | null | (() => Promise<string>);
        viewerLimitPassed?: boolean;
        project?: () => string;
      } = {}
    ) => {
      const source = warehouse();
      view = createTestDashboard(options.config ?? forecastDefinition(), source.respond, {
        now: at(options.age ?? hours(1)),
        localStorage: storage,
        viewer: options.viewer,
        viewerLimitPassed: options.viewerLimitPassed,
        project: options.project,
      });
      await view.reader.select();
      return source;
    };

    it('opens the copy after the connection check, sends no query and exposes its age', async () => {
      const storage = memoryStorage();
      const first = await firstVisit(storage);
      expect(first.calls).toHaveLength(6);
      expect(Object.keys(readCopy(storage).reads)).toHaveLength(6);

      const project = jest.fn(() => 'retail');
      const second = await visit(storage, { age: hours(3), project });
      expect(second.calls).toEqual([]);
      expect(project).toHaveBeenCalledTimes(1);
      expect(view.reader.store.rev?.table?.rows).toEqual([{ d: '2026-09-01', v: '1' }]);
      expect(view.reader.store.cohort?.table?.rows).toHaveLength(1);
      expect(view.reader.anchor).toBe('2026-12-08');
      expect(view.reader.copiedAt).toBe(Date.parse(start));
      await view.reader.select();
      await view.reader.loadPage();
      expect(project).toHaveBeenCalledTimes(1);
      expect(second.calls).toEqual([]);
    });

    it('lists the copied reads of a load as cached in the run log', async () => {
      const storage = memoryStorage();
      await firstVisit(storage);
      const copy = JSON.parse(storage.items.get(copyKey()) ?? 'null');
      const spendKey = Object.keys(copy.reads).find(key => key.includes('"sd"'));
      delete copy.reads[spendKey!];
      storage.items.set(copyKey(), JSON.stringify(copy));

      const second = await visit(storage);
      expect(second.calls.map(input => input.fields[0])).toEqual(['sd']);
      const [[run]] = view.log.add.mock.calls;
      const statuses = run.calls.map((call: { status: string }) => call.status);
      expect(statuses.filter((status: string) => status === 'ok')).toHaveLength(1);
      expect(statuses.filter((status: string) => status === 'cache')).toHaveLength(5);
    });

    it('reads every query again on refresh and lists no copied read', async () => {
      const storage = memoryStorage();
      await firstVisit(storage);
      await visit(storage);
      await view.reader.loadPage(true);
      expect(view.log.add).toHaveBeenCalledTimes(1);
      const [[run]] = view.log.add.mock.calls;
      expect(run.calls.map((call: { status: string }) => call.status)).toEqual(Array(6).fill('ok'));
    });

    it('checks the connection before it shows any copied row', async () => {
      const storage = memoryStorage();
      await firstVisit(storage);
      const shown: unknown[] = [];
      const second = warehouse();
      view = createTestDashboard(forecastDefinition(), second.respond, {
        now: at(hours(1)),
        localStorage: storage,
        project: () => {
          shown.push(view.reader.store.rev);
          return 'retail';
        },
      });
      await view.reader.select();
      expect(shown).toEqual([undefined]);
      expect(view.reader.store.rev?.table?.rows).toHaveLength(1);
    });

    it('keeps a truncated cohort table truncated in the copy', async () => {
      const storage = memoryStorage();
      const source = warehouse();
      source.state.truncated = new Set(['a']);
      view = createTestDashboard(forecastDefinition(), source.respond, {
        now: start,
        localStorage: storage,
      });
      await view.reader.select();
      view.session.abort();

      await visit(storage);
      expect(view.reader.store.cohort?.table?.truncated).toBe(true);
    });

    it('gives another viewer no copied row and reads OWOX for them', async () => {
      const storage = memoryStorage();
      await firstVisit(storage);
      const second = await visit(storage, { viewer: 'viewer-2' });
      expect(second.calls).toHaveLength(6);
      expect(view.reader.copiedAt).toBeNull();
      expect(Object.keys(readCopy(storage, 'viewer-2').reads)).toHaveLength(6);
      expect(Object.keys(readCopy(storage, 'viewer-1').reads)).toHaveLength(6);
    });

    it('keeps no copy when the host gives no viewer ID', async () => {
      const storage = memoryStorage();
      const first = await firstVisit(storage, forecastDefinition(), null);
      expect(first.calls).toHaveLength(6);
      expect(storage.setItem).not.toHaveBeenCalled();
      expect(storage.getItem).not.toHaveBeenCalled();
      expect(storage.items.size).toBe(0);
      const second = await visit(storage, { viewer: null });
      expect(second.calls).toHaveLength(6);
      expect(view.reader.copiedAt).toBeNull();
      expect(storage.setItem).not.toHaveBeenCalled();
    });

    it.each([
      ['fails', () => Promise.reject<string>(Error('no user')), false],
      ['does not arrive in time', () => new Promise<string>(() => {}), true],
    ])(
      'reads OWOX and shows no copy when the viewer ID %s',
      async (_case, viewer, viewerLimitPassed) => {
        const storage = memoryStorage();
        await firstVisit(storage);
        const second = await visit(storage, { viewer, viewerLimitPassed });
        expect(second.calls).toHaveLength(6);
        expect(view.reader.copiedAt).toBeNull();
        expect(view.reader.store.rev?.table?.rows).toHaveLength(1);
      }
    );

    it('keeps no copy on a ChatGPT Site', async () => {
      const storage = memoryStorage();
      const site = (source: ReturnType<typeof warehouse>) => (input: Input) =>
        Response.json({ status: 'success', result: { structuredContent: source.respond(input) } });
      const open = async (age: number) => {
        const source = warehouse();
        view = createTestDashboard(forecastDefinition(), site(source), {
          now: at(age),
          localStorage: storage,
          target: 'chatgpt_site',
        });
        await view.reader.select();
        view.session.abort();
        return source;
      };
      expect((await open(0)).calls).toHaveLength(6);
      expect((await open(hours(1))).calls).toHaveLength(6);
      expect(view.reader.copiedAt).toBeNull();
      expect(storage.setItem).not.toHaveBeenCalled();
      expect(storage.getItem).not.toHaveBeenCalled();
      expect(storage.items.size).toBe(0);
    });

    it.each([
      ['the connector reports another project', () => 'other-project', 'Retail'],
      [
        'the connection check fails for another reason',
        () => {
          throw Error('offline');
        },
        'Could not reach',
      ],
    ])('shows no copied row when %s', async (_name, project, message) => {
      const storage = memoryStorage();
      await firstVisit(storage);
      const second = await visit(storage, { project });
      expect(second.calls).toEqual([]);
      expect(view.reader.store.rev).toBeUndefined();
      expect(view.reader.anchor).toBeNull();
      expect(view.reader.copiedAt).toBeNull();
      expect(view.reader.error?.message).toContain(message);
    });

    it.each([
      [undefined, hours(11), false],
      [undefined, hours(12), true],
      [2, hours(1), false],
      [2, hours(2), true],
      [24, hours(23), false],
      [24, hours(24), true],
    ])(
      'with cache_hours %s, reads OWOX again for a copy %s old only when it is %s',
      async (cacheHours, age, expired) => {
        const storage = memoryStorage();
        const config = forecastDefinition({ cache_hours: cacheHours });
        await firstVisit(storage, config);
        const second = await visit(storage, { age, config });
        expect(second.calls).toHaveLength(expired ? 6 : 0);
        expect(view.reader.copiedAt).toBe(expired ? null : Date.parse(start));
      }
    );

    it('judges each read by its own time and reads only the one that is too old', async () => {
      const storage = memoryStorage();
      await firstVisit(storage);
      const copy = readCopy(storage);
      for (const read of Object.values(copy.reads))
        if (read.table.mart.id === 'rev_mart') read.at = Date.parse(start) - hours(13);
      storage.items.set(copyKey(), JSON.stringify(copy));

      const second = await visit(storage);
      expect(second.calls.map(call => call.data_mart_id)).toEqual(['rev_mart']);
      expect(view.reader.copiedAt).toBe(Date.parse(start));
      expect(view.reader.store.spend?.table?.rows).toHaveLength(1);
    });

    it('removes the expired entries from the storage when the viewer opens the page', async () => {
      const storage = memoryStorage();
      await firstVisit(storage);
      const copy = readCopy(storage);
      for (const read of Object.values(copy.reads))
        if (read.table.mart.id === 'rev_mart') read.at = Date.parse(start) - hours(13);
      storage.items.set(copyKey(), JSON.stringify(copy));

      const second = warehouse();
      view = createTestDashboard(forecastDefinition(), second.respond, {
        now: at(hours(1)),
        localStorage: storage,
      });
      await view.reader.connect();
      const remaining = readCopy(storage).reads;
      expect(Object.keys(remaining)).toHaveLength(5);
      expect(Object.values(remaining).map(read => read.table.mart.id)).not.toContain('rev_mart');
      expect(second.calls).toEqual([]);
    });

    it('drops the whole stored copy on open when every entry has expired', async () => {
      const storage = memoryStorage();
      await firstVisit(storage);
      view = createTestDashboard(forecastDefinition(), warehouse().respond, {
        now: at(hours(13)),
        localStorage: storage,
      });
      await view.reader.connect();
      expect(storage.items.has(copyKey())).toBe(false);
    });

    it('shows no copied row and removes the stored rows and advice when cache_hours is 0', async () => {
      const storage = memoryStorage();
      await firstVisit(storage);
      storage.items.set(copyKey('viewer-1', 'advice'), '{"sig":"x"}');
      storage.setItem.mockClear();
      const config = forecastDefinition({ cache_hours: 0 });
      const second = await visit(storage, { config });
      expect(second.calls).toHaveLength(6);
      expect(view.reader.copiedAt).toBeNull();
      expect(storage.setItem).not.toHaveBeenCalled();
      expect(storage.items.has(copyKey('viewer-1', 'advice'))).toBe(false);
      expect(storage.items.has(copyKey())).toBe(false);
    });

    it('works without a usable browser storage', async () => {
      const blocked = {
        getItem: () => {
          throw Error('blocked');
        },
        setItem: () => {
          throw Error('blocked');
        },
        removeItem: () => {
          throw Error('blocked');
        },
      };
      const source = warehouse();
      view = createTestDashboard(forecastDefinition(), source.respond, {
        now: start,
        localStorage: blocked,
      });
      await view.reader.select();
      expect(source.calls).toHaveLength(6);
      expect(view.reader.store.rev?.table?.rows).toHaveLength(1);
      expect(view.reader.error).toBeUndefined();
    });

    it('drops the rows and the stored copy when the connector loses the project after the copy opened', async () => {
      const storage = memoryStorage();
      await firstVisit(storage);
      let project = 'retail';
      const second = warehouse();
      view = createTestDashboard(forecastDefinition(), second.respond, {
        now: at(hours(1)),
        localStorage: storage,
        project: () => project,
      });
      await view.reader.select();
      expect(view.reader.copiedAt).toBe(Date.parse(start));
      project = 'other-project';
      await view.reader.loadPage(true);
      expect(view.reader.store.rev).toBeUndefined();
      expect(view.reader.anchor).toBeNull();
      expect(storage.items.has(copyKey())).toBe(false);
      expect(view.log.clear).toHaveBeenCalledWith();
    });

    it('reads OWOX again on Refresh data and replaces the copy', async () => {
      const storage = memoryStorage();
      await firstVisit(storage);
      const second = warehouse();
      second.state.revenue = '2';
      view = createTestDashboard(forecastDefinition(), second.respond, {
        now: at(hours(2)),
        localStorage: storage,
      });
      await view.reader.select();
      expect(view.reader.store.rev?.table?.rows).toEqual([{ d: '2026-09-01', v: '1' }]);
      expect(second.calls).toEqual([]);

      await view.reader.loadPage(true);
      expect(second.calls).toHaveLength(6);
      expect(view.reader.store.rev?.table?.rows).toEqual([{ d: '2026-09-01', v: '2' }]);
      expect(view.reader.copiedAt).toBeNull();
      const reads = Object.values(readCopy(storage).reads);
      expect(reads).toHaveLength(6);
      expect(reads.every(read => read.at === Date.parse(at(hours(2))))).toBe(true);
    });
  });
});

describe('links to tabs and blocks, and table order', () => {
  let view: ReturnType<typeof createTestDashboard>;
  afterEach(() => view?.session.abort());
  const open = (startPage?: number) =>
    (view = createTestDashboard(
      definition({ orders: 'sales', visits: 'web' }, ['orders'], ['visits']),
      ({ data_mart_id, fields: [field] }) => dashboardTestTable(data_mart_id, field, '5'),
      { startPage }
    ));

  it('names tabs and blocks with the plain #name a Claude Artifact URL passes', () => {
    const { links } = open();
    expect(links.slug('Paid traffic & spend')).toBe('paid-traffic-spend');
    expect(links.slug('Café — Übersicht')).toBe('cafe-ubersicht');
    expect(links.slug('Звіт')).toBe('');
    const anchors = links.anchors([
      {
        title: 'Overview',
        components: [
          { type: 'trend', id: 'orders_trend', metric: 'm' },
          { type: 'trend', metric: 'm' },
        ],
      },
      { title: 'Overview', components: [{ type: 'notes', id: 'Нотатки', items: ['x'] }] },
      { title: 'Звіт', components: [] },
      { title: 'Settings', components: [] },
    ] as DashboardConfig['pages']);
    expect(anchors).toEqual([
      {
        tab: 'overview',
        blocks: { orders_trend: 'overview--orders-trend', 'Overview-1': 'overview--block-2' },
      },
      { tab: 'overview-2', blocks: { Нотатки: 'overview-2--block-1' } },
      { tab: 'tab-3', blocks: {} },
      { tab: 'tab-settings', blocks: {} },
    ]);
    for (const { tab, blocks } of anchors)
      for (const name of [tab, ...Object.values(blocks)]) expect(name).toMatch(/^[a-z0-9-]+$/);
    expect(links.find(anchors, '#overview-2')).toEqual({ page: 1, block: null });
    expect(links.find(anchors, '#overview--block-2')).toEqual({ page: 0, block: 'Overview-1' });
    expect(links.find(anchors, '#fail')).toBeNull();
    expect(links.find(anchors, '')).toBeNull();
  });

  it('leads an empty address back to the first tab and ignores an unknown name', () => {
    const { links } = open();
    const anchors = links.anchors([
      { title: 'Overview', components: [{ type: 'trend', id: 'orders', metric: 'revenue' }] },
      { title: 'Products', components: [{ type: 'notes', items: ['n'] }] },
    ] as never);
    // Back from a tab chosen in a page that opened without a hash leaves an empty hash.
    expect(links.route(anchors, '')).toEqual({ page: 0, block: null });
    expect(links.route(anchors, '#')).toEqual({ page: 0, block: null });
    expect(links.route(anchors, '#products')).toEqual({ page: 1, block: null });
    expect(links.route(anchors, '#overview--orders')).toEqual({ page: 0, block: 'orders' });
    expect(links.route(anchors, '#comment-12')).toBeNull();
  });

  it('opens on the tab of a link and ignores a tab that does not exist', async () => {
    open(1);
    expect(view.reader.activePage).toBe(1);
    await view.reader.select();
    expect(view.log.add.mock.calls.map(([run]) => run.trigger)).toEqual(['open']);
    expect(Object.keys(view.reader.store)).toEqual(['visits']);
    view.session.abort();
    expect(open(7).reader.activePage).toBe(0);
  });

  it('sorts any column with empty cells last in both directions', () => {
    const { links } = open();
    const rows = [
      { name: 'Item 10', v: 3 },
      { name: 'Item 9', v: null },
      { name: 'item 2', v: 3 },
      { name: '', v: -1 },
      { name: 'Item 1', v: Number.NaN },
    ];
    const names = (by: 'name' | 'v', dir: 1 | -1) =>
      links.sortRows(rows, row => row[by], dir).map(row => row.name);
    expect(names('v', -1)).toEqual(['Item 10', 'item 2', '', 'Item 9', 'Item 1']);
    expect(names('v', 1)).toEqual(['', 'Item 10', 'item 2', 'Item 9', 'Item 1']);
    expect(names('name', 1)).toEqual(['Item 1', 'item 2', 'Item 9', 'Item 10', '']);
    expect(names('name', -1)).toEqual(['Item 10', 'Item 9', 'item 2', 'Item 1', '']);
  });
});
