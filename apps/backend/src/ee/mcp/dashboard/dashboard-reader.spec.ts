import { dashboardTestTable, createTestDashboard } from '../../../../test/utils/dashboard-reader';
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

  it.each([
    ['rate_limited', 429],
    ['upstream_error', 502],
    ['binding_unavailable', 503],
    ['unknown_bridge_error', undefined],
  ] as const)(
    'pauses new reads after %s until the viewer selects Refresh data',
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
            throw Object.assign(Error(failure), { code: failure });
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
