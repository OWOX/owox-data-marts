import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetForTests, connect } from './index.js';

/**
 * happy-dom gives an unframed document, where window.parent === window. Standing in a
 * distinct object is what makes the identity check meaningful at all -- and is exactly
 * the situation the SDK must refuse when it is real.
 */
function pretendToBeFramed() {
  const parent = { postMessage: vi.fn() };
  Object.defineProperty(window, 'parent', { value: parent, configurable: true, writable: true });
  return parent;
}

function unframe() {
  Object.defineProperty(window, 'parent', { value: window, configurable: true, writable: true });
}

function hostInit(nonce = 'nonce-1') {
  return {
    owox: 'host-init' as const,
    v: 1 as const,
    nonce,
    context: {
      pluginId: 'p1',
      installationId: 'i1',
      projectId: 'j1',
      userId: 'u1',
      theme: 'light' as const,
    },
  };
}

/**
 * Delivers a message as the host page would.
 *
 * The default origin is a real one on purpose: the opaque origin belongs to the plugin,
 * so a message arriving *from* the host carries the host's own. Defaulting to 'null'
 * here is what hid a handshake that refused every genuine host.
 */
function deliverFromParent(
  parent: object,
  data: unknown,
  ports: MessagePort[],
  origin = 'https://app.owox.test'
) {
  const event = new MessageEvent('message', { data, origin, ports });
  Object.defineProperty(event, 'source', { value: parent });
  window.dispatchEvent(event);
}

describe('connect', () => {
  beforeEach(() => {
    __resetForTests();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    unframe();
  });

  it('refuses to connect when the page is not framed', async () => {
    unframe();

    await expect(connect()).rejects.toThrow(/not running inside an OWOX plugin frame/);
  });

  it('announces itself to the host and keeps announcing until answered', async () => {
    const parent = pretendToBeFramed();

    void connect();
    await vi.advanceTimersByTimeAsync(600);

    expect(parent.postMessage.mock.calls.length).toBeGreaterThan(1);
    const [message, targetOrigin] = parent.postMessage.mock.calls[0] as [
      { owox: string; v: number },
      string,
    ];
    expect(message).toMatchObject({ owox: 'plugin-ready', v: 1 });
    // A concrete target origin never matches an opaque one, so anything else would be
    // dropped silently by the browser.
    expect(targetOrigin).toBe('*');
  });

  it('gives up rather than hanging when no host answers', async () => {
    pretendToBeFramed();

    const pending = connect();
    const assertion = expect(pending).rejects.toThrow(/did not complete the plugin handshake/);
    await vi.advanceTimersByTimeAsync(10_001);
    await assertion;
  });

  it('completes the handshake and answers on the port', async () => {
    const parent = pretendToBeFramed();
    const channel = new MessageChannel();
    const hostSide: unknown[] = [];
    channel.port1.onmessage = event => hostSide.push(event.data);
    channel.port1.start();

    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    deliverFromParent(parent, hostInit(), [channel.port2]);

    const context = await pending;
    expect(context.pluginId).toBe('p1');
    expect(context.userId).toBe('u1');

    await vi.advanceTimersByTimeAsync(0);
    expect(hostSide).toContainEqual({
      owox: 'plugin-hello',
      v: 1,
      nonce: 'nonce-1',
    });
  });

  // A plugin script racing the SDK can post to its own window. event.source is then the
  // window itself, never window.parent.
  it('ignores a host-init the page posts to itself', async () => {
    pretendToBeFramed();
    const channel = new MessageChannel();

    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    deliverFromParent(window, hostInit(), [channel.port2]);

    const assertion = expect(pending).rejects.toThrow(/did not complete/);
    await vi.advanceTimersByTimeAsync(10_001);
    await assertion;
  });

  /**
   * The host's origin is a real one, and the plugin cannot know it: OWOX is deployed
   * under whatever domain the customer runs. This test replaces one that asserted the
   * opposite -- it demanded "null" and so described a handshake that never completed
   * anywhere but in the test suite.
   */
  it('accepts a host-init from the real origin the host is served on', async () => {
    const parent = pretendToBeFramed();
    const channel = new MessageChannel();

    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    deliverFromParent(parent, hostInit(), [channel.port2], 'https://owox.customer.example');

    await expect(pending).resolves.toMatchObject({ pluginId: 'p1' });
  });

  it('rejects a host-init from an unsupported protocol v2 host', async () => {
    const parent = pretendToBeFramed();
    const channel = new MessageChannel();

    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    deliverFromParent(parent, { ...hostInit(), v: 2 }, [channel.port2]);

    const assertion = expect(pending).rejects.toThrow(/did not complete/);
    await vi.advanceTimersByTimeAsync(10_001);
    await assertion;
  });

  // Identity of the sender is the check that remains, and it still has to hold.
  it('ignores a host-init from a window that is not the parent', async () => {
    pretendToBeFramed();
    const channel = new MessageChannel();

    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    deliverFromParent({ notTheParent: true }, hostInit(), [channel.port2]);

    const assertion = expect(pending).rejects.toThrow(/did not complete/);
    await vi.advanceTimersByTimeAsync(10_001);
    await assertion;
  });

  it('ignores a host-init carrying no port', async () => {
    const parent = pretendToBeFramed();

    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    deliverFromParent(parent, hostInit(), []);

    const assertion = expect(pending).rejects.toThrow(/did not complete/);
    await vi.advanceTimersByTimeAsync(10_001);
    await assertion;
  });

  // Once bound, the channel is fixed for the document's lifetime: a later host-init,
  // forged or genuine, cannot redirect a running plugin onto another port.
  it('refuses to rebind after the handshake', async () => {
    const parent = pretendToBeFramed();
    const first = new MessageChannel();
    const attacker = new MessageChannel();
    const attackerSaw: unknown[] = [];
    attacker.port1.onmessage = event => attackerSaw.push(event.data);
    attacker.port1.start();

    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    deliverFromParent(parent, hostInit(), [first.port2]);
    await pending;

    deliverFromParent(parent, hostInit('nonce-2'), [attacker.port2]);
    await vi.advanceTimersByTimeAsync(10);

    expect(attackerSaw).toEqual([]);
  });

  // Two asks, two kinds. The host answers them by different rules, so the plugin says
  // which it means rather than leaving the host to guess from a URL shape.
  it('asks the host to open external links and in-app paths separately', async () => {
    const parent = pretendToBeFramed();
    const channel = new MessageChannel();
    const hostSide: { kind?: string; url?: string; path?: string }[] = [];
    channel.port1.onmessage = event => hostSide.push(event.data as { kind?: string });
    channel.port1.start();

    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    deliverFromParent(parent, hostInit(), [channel.port2]);

    const context = await pending;
    await context.ui.openExternal('https://docs.example.test');
    context.ui.navigate('/ui/j1/data-marts/dm-1');
    await vi.advanceTimersByTimeAsync(0);

    expect(hostSide).toContainEqual(
      expect.objectContaining({ kind: 'openExternal', url: 'https://docs.example.test' })
    );
    expect(hostSide).toContainEqual(
      expect.objectContaining({ kind: 'navigate', path: '/ui/j1/data-marts/dm-1' })
    );
  });

  it('returns the same promise however often it is called', async () => {
    const parent = pretendToBeFramed();
    const channel = new MessageChannel();

    const first = connect();
    const second = connect();
    await vi.advanceTimersByTimeAsync(0);
    deliverFromParent(parent, hostInit(), [channel.port2]);

    expect(await first).toBe(await second);
  });

  it('exposes no way to reach the port or a credential', async () => {
    const parent = pretendToBeFramed();
    const channel = new MessageChannel();

    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    const init = hostInit();
    deliverFromParent(parent, { ...init, context: { ...init.context, actions: true } }, [
      channel.port2,
    ]);
    const context = await pending;

    const keys = Object.keys(context);
    expect(keys).not.toContain('port');
    expect(keys).not.toContain('token');

    // The ambient fields are the ones that travel as plain data in the handshake, so they
    // are the ones a credential could ride along in. `owox` is excluded deliberately: it
    // holds the transport, which is the object this whole design keeps out of reach.
    expect(Object.keys(context.actions ?? {}).sort()).toEqual([
      'cancel',
      'get',
      'invoke',
      'start',
      'wait',
    ]);
    const { owox: _owox, signal: _signal, ui: _ui, actions: _actions, ...ambient } = context;
    expect(JSON.stringify(ambient)).not.toContain('token');
  });

  it.each(['/d/42?tab=2', '/'])('exposes the route %s the host opened it on', async route => {
    const parent = pretendToBeFramed();
    const channel = new MessageChannel();
    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    const init = hostInit();
    deliverFromParent(parent, { ...init, context: { ...init.context, route } }, [channel.port2]);

    expect((await pending).route).toBe(route);
  });

  // A host without page links sends no route, and that absence is how a plugin can tell.
  it('leaves the route undefined when the host sends none', async () => {
    const parent = pretendToBeFramed();
    const channel = new MessageChannel();
    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    deliverFromParent(parent, hostInit(), [channel.port2]);

    const context = await pending;

    expect(context.route).toBeUndefined();
  });

  it('offers backend actions when the host advertises them', async () => {
    const parent = pretendToBeFramed();
    const channel = new MessageChannel();
    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    const init = hostInit();
    deliverFromParent(parent, { ...init, context: { ...init.context, actions: true } }, [
      channel.port2,
    ]);

    const context = await pending;

    expect(typeof context.actions?.invoke).toBe('function');
  });

  // A host without backend actions sends no capability, and that absence is how a plugin can tell.
  it('leaves actions undefined when the host sends no capability', async () => {
    const parent = pretendToBeFramed();
    const channel = new MessageChannel();
    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    deliverFromParent(parent, hostInit(), [channel.port2]);

    const context = await pending;

    expect(context.actions).toBeUndefined();
  });

  it('offers schedules when the host advertises them', async () => {
    const parent = pretendToBeFramed();
    const channel = new MessageChannel();
    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    const init = hostInit();
    deliverFromParent(parent, { ...init, context: { ...init.context, schedules: true } }, [
      channel.port2,
    ]);

    const context = await pending;

    expect(Object.keys(context.schedules ?? {}).sort()).toEqual([
      'create',
      'delete',
      'get',
      'list',
      'pause',
      'resume',
      'update',
    ]);
  });

  // A host without schedules sends no capability, and that absence is how a plugin can tell.
  it('leaves schedules undefined when the host sends no capability', async () => {
    const parent = pretendToBeFramed();
    const channel = new MessageChannel();
    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    deliverFromParent(parent, hostInit(), [channel.port2]);

    const context = await pending;

    expect(context.schedules).toBeUndefined();
  });

  it('reports its route to the host without waiting for an answer', async () => {
    const parent = pretendToBeFramed();
    const channel = new MessageChannel();
    const hostSide: unknown[] = [];
    channel.port1.onmessage = event => hostSide.push(event.data);
    channel.port1.start();

    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    deliverFromParent(parent, hostInit(), [channel.port2]);
    const context = await pending;

    context.ui.setRoute('/d/7');
    await vi.advanceTimersByTimeAsync(0);

    expect(hostSide).toContainEqual(expect.objectContaining({ kind: 'route', path: '/d/7' }));
  });

  it('asks the host to copy a link and settles on its answer', async () => {
    const parent = pretendToBeFramed();
    const channel = new MessageChannel();
    const answers: Record<string, unknown> = {
      '/ok': { ok: true, status: 200, headers: {}, body: null },
      '/no': {
        ok: false,
        error: { code: 'PROTOCOL_ERROR', message: 'The request kind is not recognized' },
      },
    };
    channel.port1.onmessage = event => {
      const request = event.data as { id: string; kind: string; path?: string };
      if (request.kind === 'copyLink') {
        channel.port1.postMessage({
          id: request.id,
          ...(answers[request.path ?? '/ok'] as object),
        });
      }
    };
    channel.port1.start();

    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    deliverFromParent(parent, hostInit(), [channel.port2]);
    const context = await pending;

    const copied = context.ui.copyLink('/ok');
    await vi.advanceTimersByTimeAsync(0);
    await expect(copied).resolves.toBeUndefined();

    // Attach `.rejects` before advancing timers, or the rejection is briefly unhandled.
    const refused = expect(context.ui.copyLink('/no')).rejects.toThrow(
      'The request kind is not recognized'
    );
    await vi.advanceTimersByTimeAsync(0);
    await refused;
  });

  async function connectFrom(origin = 'https://app.owox.test') {
    const parent = pretendToBeFramed();
    const channel = new MessageChannel();
    const hostSide: { kind?: string; path?: string }[] = [];
    channel.port1.onmessage = event =>
      hostSide.push(event.data as { kind?: string; path?: string });
    channel.port1.start();
    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    deliverFromParent(parent, hostInit(), [channel.port2], origin);
    return { context: await pending, hostSide };
  }

  it.each(['https://app.owox.test', 'https://owox.customer.example:8443', 'http://localhost:3000'])(
    'exposes the origin %s the host is served on',
    async origin => {
      const { context } = await connectFrom(origin);

      expect(context.appOrigin).toBe(origin);
    }
  );

  it('offers no link when the host origin is opaque', async () => {
    const { context } = await connectFrom('null');

    expect(context.appOrigin).toBeUndefined();
    expect(context.ui.link('/ui/j1/data-marts/dm-1')).toBeUndefined();
  });

  it.each([
    ['/ui/j1/data-marts/dm-1/overview', 'https://app.owox.test/ui/j1/data-marts/dm-1/overview'],
    [
      '/ui/j1/project-settings/contexts?context=c%201#top',
      'https://app.owox.test/ui/j1/project-settings/contexts?context=c%201#top',
    ],
  ])('links %s to its full address', async (path, href) => {
    const { context } = await connectFrom();

    expect(context.ui.link(path)?.href).toBe(href);
  });

  const refusal =
    'A link path must start with a single "/", not "//" or "/\\", and have no tabs or line breaks';

  it.each([
    'ui/j1/data-marts',
    '//evil.example/x',
    '/\\evil.example/x',
    '/\t/evil.example/x',
    '/ui\n/x',
  ])('refuses the path %s', async path => {
    const { context } = await connectFrom();

    expect(() => context.ui.link(path)).toThrow(new TypeError(refusal));
  });

  it('refuses a bad path on a host with an opaque origin', async () => {
    const { context } = await connectFrom('null');

    expect(() => context.ui.link('ui/j1')).toThrow(new TypeError(refusal));
  });

  it.each(['ftp://files.example', 'file://', 'chrome-extension://abc', 'httpx://app.owox.test'])(
    'has no app origin and no link for the non-web origin %s',
    async origin => {
      const { context } = await connectFrom(origin);

      expect(context.appOrigin).toBeUndefined();
      expect(context.ui.link('/x')).toBeUndefined();
    }
  );

  it('builds the address by concatenation and keeps dot segments', async () => {
    const { context } = await connectFrom();

    expect(context.ui.link('/ui/../x')?.href).toBe('https://app.owox.test/ui/../x');
  });

  describe('link clicks', () => {
    const path = '/ui/j1/data-marts/dm-1';

    beforeEach(() => {
      vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    async function expectOnlySentinel(
      context: Awaited<ReturnType<typeof connectFrom>>['context'],
      hostSide: unknown[]
    ) {
      context.ui.navigate('/sentinel');
      await vi.advanceTimersByTimeAsync(0);

      expect(hostSide.filter(m => (m as { kind?: string }).kind === 'navigate')).toEqual([
        expect.objectContaining({ kind: 'navigate', path: '/sentinel' }),
      ]);
    }

    it.each([
      ['MacIntel', { metaKey: true }],
      ['iPad', { metaKey: true }],
      ['Win32', { ctrlKey: true }],
      ['Linux x86_64', { ctrlKey: true }],
      ['MacIntel', { shiftKey: true }],
      ['Win32', { shiftKey: true }],
      ['MacIntel', { button: 1 }],
    ])('leaves a click on %s with %j to the browser', async (platform, init) => {
      vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
      const { context, hostSide } = await connectFrom();
      const event = new MouseEvent('click', { cancelable: true, ...init });

      context.ui.link(path)!.onClick(event);

      expect(event.defaultPrevented).toBe(false);
      await expectOnlySentinel(context, hostSide);
    });

    it.each([
      ['MacIntel', {}],
      ['Win32', {}],
      ['MacIntel', { altKey: true }],
      ['MacIntel', { ctrlKey: true }],
      ['Win32', { metaKey: true }],
      ['Linux x86_64', { metaKey: true }],
    ])('opens the page in place on %s with %j', async (platform, init) => {
      vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
      const { context, hostSide } = await connectFrom();
      const event = new MouseEvent('click', { cancelable: true, ...init });

      context.ui.link(path)!.onClick(event);
      await vi.advanceTimersByTimeAsync(0);

      expect(event.defaultPrevented).toBe(true);
      expect(hostSide).toContainEqual(expect.objectContaining({ kind: 'navigate', path }));
    });

    it('sends nothing for a click another handler already prevented', async () => {
      const { context, hostSide } = await connectFrom();
      const event = new MouseEvent('click', { cancelable: true });
      event.preventDefault();

      context.ui.link(path)!.onClick(event);

      await expectOnlySentinel(context, hostSide);
    });

    it('works as a DOM click listener on a real anchor', async () => {
      const { context, hostSide } = await connectFrom();
      const link = context.ui.link(path)!;
      const a = document.createElement('a');
      a.href = link.href;
      a.addEventListener('click', link.onClick);
      document.body.append(a);

      try {
        expect(a.dispatchEvent(new MouseEvent('click', { cancelable: true, bubbles: true }))).toBe(
          false
        );
        await vi.advanceTimersByTimeAsync(0);

        expect(hostSide).toContainEqual(expect.objectContaining({ kind: 'navigate', path }));
      } finally {
        a.remove();
      }
    });
  });
});

describe('ctx.ui.startLoading', () => {
  beforeEach(() => {
    __resetForTests();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    unframe();
  });

  async function connectedLoading() {
    const parent = pretendToBeFramed();
    const channel = new MessageChannel();
    const sent: unknown[] = [];
    const raw: unknown[] = [];
    channel.port1.onmessage = event => {
      const message = event.data as { kind?: string; active?: boolean; progress?: number };
      if (message.kind === 'loading') {
        raw.push(message);
        sent.push({ active: message.active, progress: message.progress });
      }
    };
    channel.port1.start();

    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    deliverFromParent(parent, hostInit(), [channel.port2]);
    const context = await pending;
    const flush = async () => {
      await vi.advanceTimersByTimeAsync(0);
      return sent.splice(0);
    };
    return { ui: context.ui, flush, raw };
  }

  it('posts a request the host can accept', async () => {
    const { ui, flush, raw } = await connectedLoading();

    ui.startLoading();
    await flush();

    expect(raw).toEqual([{ id: expect.any(String), kind: 'loading', active: true }]);
  });

  it('shows the bar until the last loading stops, and a repeated stop sends nothing', async () => {
    const { ui, flush } = await connectedLoading();

    const first = ui.startLoading();
    const second = ui.startLoading();
    expect(await flush()).toEqual([{ active: true, progress: undefined }]);

    first.stop();
    first.stop();
    expect(await flush()).toEqual([]);

    second.stop();
    expect(await flush()).toEqual([{ active: false, progress: undefined }]);
  });

  it('reports the mean progress, and none while any loading has no progress', async () => {
    const { ui, flush } = await connectedLoading();

    const rows = ui.startLoading();
    rows.setProgress(0.4);
    expect(await flush()).toEqual([
      { active: true, progress: undefined },
      { active: true, progress: 0.4 },
    ]);

    const charts = ui.startLoading();
    expect(await flush()).toEqual([{ active: true, progress: undefined }]);

    charts.setProgress(0.8);
    expect(await flush()).toEqual([{ active: true, progress: 0.6 }]);

    charts.stop();
    charts.setProgress(1);
    expect(await flush()).toEqual([{ active: true, progress: 0.4 }]);
  });

  it('sends a progress change only when it moves by a whole percent', async () => {
    const { ui, flush } = await connectedLoading();

    const loading = ui.startLoading();
    loading.setProgress(0.5);
    loading.setProgress(0.501);
    loading.setProgress(0.504);
    loading.setProgress(0.51);
    expect(await flush()).toEqual([
      { active: true, progress: undefined },
      { active: true, progress: 0.5 },
      { active: true, progress: 0.51 },
    ]);
  });

  it.each([
    [40, 1],
    [Number.POSITIVE_INFINITY, 1],
    [-0.1, 0],
  ])('clamps progress %s to %s', async (value, shown) => {
    const { ui, flush } = await connectedLoading();

    ui.startLoading().setProgress(value);

    expect(await flush()).toEqual([
      { active: true, progress: undefined },
      { active: true, progress: shown },
    ]);
  });

  it.each([Number.NaN, '0.5', null, true])(
    'ignores progress %j, which is not a number',
    async value => {
      const { ui, flush } = await connectedLoading();

      ui.startLoading().setProgress(value as number);

      expect(await flush()).toEqual([{ active: true, progress: undefined }]);
    }
  );

  it('hides the bar when the plugin page goes away while loading', async () => {
    const { ui, flush } = await connectedLoading();
    ui.startLoading();
    await flush();

    window.dispatchEvent(new Event('pagehide'));

    expect(await flush()).toContainEqual({ active: false, progress: undefined });
  });
});

describe('scroll reports', () => {
  beforeEach(() => {
    __resetForTests();
    vi.useFakeTimers();
  });

  afterEach(() => {
    Reflect.deleteProperty(document, 'scrollingElement');
    vi.useRealTimers();
    unframe();
  });

  async function connectedScroll() {
    const scroller = { scrollTop: 37, scrollHeight: 900, clientHeight: 400 };
    Object.defineProperty(document, 'scrollingElement', { value: scroller, configurable: true });
    const parent = pretendToBeFramed();
    const channel = new MessageChannel();
    const raw: unknown[] = [];
    channel.port1.onmessage = event => {
      if ((event.data as { kind?: string }).kind === 'scroll') raw.push(event.data);
    };
    channel.port1.start();

    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    deliverFromParent(parent, hostInit(), [channel.port2]);
    await pending;
    return { raw, flush: () => vi.advanceTimersByTimeAsync(0) };
  }

  it('posts the document scroll position as a scroll request', async () => {
    const { raw, flush } = await connectedScroll();

    document.dispatchEvent(new Event('scroll'));
    await flush();

    expect(raw).toEqual([{ id: expect.any(String), kind: 'scroll', top: 37, max: 500 }]);
  });

  it('resets the position when the plugin page goes away', async () => {
    const { raw, flush } = await connectedScroll();

    window.dispatchEvent(new Event('pagehide'));
    await flush();

    expect(raw).toContainEqual({ id: expect.any(String), kind: 'scroll', top: 0, max: 0 });
  });
});

describe('ctx.ui.setUnsaved', () => {
  beforeEach(() => {
    __resetForTests();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    unframe();
  });

  async function connectedUnsaved() {
    const parent = pretendToBeFramed();
    const channel = new MessageChannel();
    const raw: unknown[] = [];
    channel.port1.onmessage = event => {
      if ((event.data as { kind?: string }).kind === 'unsaved') raw.push(event.data);
    };
    channel.port1.start();

    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    deliverFromParent(parent, hostInit(), [channel.port2]);
    const context = await pending;
    const flush = () => vi.advanceTimersByTimeAsync(0);
    return { ui: context.ui, flush, raw };
  }

  it('posts the flag and the message', async () => {
    const { ui, flush, raw } = await connectedUnsaved();

    ui.setUnsaved(true, 'Two choices are not saved');
    await flush();

    expect(raw).toEqual([
      {
        id: expect.any(String),
        kind: 'unsaved',
        dirty: true,
        message: 'Two choices are not saved',
      },
    ]);
  });

  it('posts no message key without a message', async () => {
    const { ui, flush, raw } = await connectedUnsaved();

    ui.setUnsaved(false);
    await flush();

    expect(raw).toEqual([{ id: expect.any(String), kind: 'unsaved', dirty: false }]);
  });

  it('drops a message that is not a string', async () => {
    const { ui, flush, raw } = await connectedUnsaved();

    ui.setUnsaved(true, 42 as unknown as string);
    await flush();

    expect(raw).toEqual([{ id: expect.any(String), kind: 'unsaved', dirty: true }]);
  });

  it('clears the flag when the plugin page goes away', async () => {
    const { ui, flush, raw } = await connectedUnsaved();
    ui.setUnsaved(true);
    await flush();

    window.dispatchEvent(new Event('pagehide'));
    await flush();

    expect(raw).toContainEqual({ id: expect.any(String), kind: 'unsaved', dirty: false });
  });

  it('keeps the flag when the page goes into the back/forward cache', async () => {
    const { ui, flush, raw } = await connectedUnsaved();
    ui.setUnsaved(true);
    await flush();

    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }));
    await flush();

    expect(raw).not.toContainEqual({ id: expect.any(String), kind: 'unsaved', dirty: false });
  });
});

describe('theme changes', () => {
  beforeEach(() => {
    __resetForTests();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    unframe();
  });

  async function connectedTheme(queued?: unknown) {
    const parent = pretendToBeFramed();
    const channel = new MessageChannel();
    if (queued !== undefined) channel.port1.postMessage(queued);

    const pending = connect();
    await vi.advanceTimersByTimeAsync(0);
    deliverFromParent(parent, hostInit(), [channel.port2]);
    const context = await pending;
    const fromHost = async (data: unknown) => {
      channel.port1.postMessage(data);
      await vi.advanceTimersByTimeAsync(0);
    };
    return { context, fromHost };
  }

  const dark = { owox: 'host-theme', v: 1, theme: 'dark' } as const;

  it('follows a theme change from the host', async () => {
    const { context, fromHost } = await connectedTheme();
    const listener = vi.fn();
    context.onThemeChange(listener);

    await fromHost(dark);

    expect(context.theme).toBe('dark');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith('dark');
  });

  it('does not call a new listener with the current theme', async () => {
    const { context, fromHost } = await connectedTheme();
    const listener = vi.fn();
    context.onThemeChange(listener);
    await vi.advanceTimersByTimeAsync(0);

    await fromHost(dark);

    expect(listener.mock.calls).toEqual([['dark']]);
  });

  it('stops calling a listener after unsubscribe', async () => {
    const { context, fromHost } = await connectedTheme();
    const listener = vi.fn();
    const off = context.onThemeChange(listener);

    off();
    await fromHost(dark);

    expect(listener).not.toHaveBeenCalled();
    expect(context.theme).toBe('dark');
  });

  it('calls no listener for a repeat of the current theme', async () => {
    const { context, fromHost } = await connectedTheme();
    const listener = vi.fn();
    context.onThemeChange(listener);

    await fromHost({ owox: 'host-theme', v: 1, theme: 'light' });
    await fromHost(dark);

    expect(listener.mock.calls).toEqual([['dark']]);
  });

  it.each([
    ['another protocol version', { owox: 'host-theme', v: 2, theme: 'dark' }],
    ['an unknown theme', { owox: 'host-theme', v: 1, theme: 'blue' }],
    ['no theme', { owox: 'host-theme', v: 1 }],
    ['another message', { owox: 'host-init', v: 1, theme: 'dark' }],
    ['a request-shaped message', { id: 'x', kind: 'theme', theme: 'dark' }],
  ])('ignores %s', async (_label, data) => {
    const { context, fromHost } = await connectedTheme();
    const listener = vi.fn();
    context.onThemeChange(listener);

    await fromHost(data);
    await fromHost({ owox: 'host-theme', v: 1, theme: 'light' });
    await fromHost(dark);

    expect(listener.mock.calls).toEqual([['dark']]);
    expect(context.theme).toBe('dark');
  });

  it('compares a change with the current theme, not the first one', async () => {
    const { context, fromHost } = await connectedTheme();
    const listener = vi.fn();
    context.onThemeChange(listener);

    await fromHost(dark);
    await fromHost(dark);
    await fromHost({ owox: 'host-theme', v: 1, theme: 'light' });

    expect(listener.mock.calls).toEqual([['dark'], ['light']]);
    expect(context.theme).toBe('light');
  });

  it('keeps each subscription of the same listener apart', async () => {
    const { context, fromHost } = await connectedTheme();
    const listener = vi.fn();
    const off = context.onThemeChange(listener);
    context.onThemeChange(listener);

    off();
    await fromHost(dark);

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('keeps following theme changes after the page comes back from the back/forward cache', async () => {
    const { context, fromHost } = await connectedTheme();
    const listener = vi.fn();
    context.onThemeChange(listener);

    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }));
    await fromHost(dark);

    expect(context.theme).toBe('dark');
    expect(listener.mock.calls).toEqual([['dark']]);
  });

  it('calls the other listeners when one throws, and reports the error', async () => {
    const { context, fromHost } = await connectedTheme();
    const failure = new Error('listener failed');
    const reported: unknown[] = [];
    const original = globalThis.queueMicrotask.bind(globalThis);
    const queue = vi.spyOn(globalThis, 'queueMicrotask').mockImplementation(callback => {
      original(() => {
        try {
          callback();
        } catch (error) {
          reported.push(error);
        }
      });
    });
    const after = vi.fn();
    context.onThemeChange(() => {
      throw failure;
    });
    context.onThemeChange(after);

    await fromHost(dark);
    await vi.advanceTimersByTimeAsync(0);
    queue.mockRestore();

    expect(after.mock.calls).toEqual([['dark']]);
    expect(reported).toEqual([failure]);
  });

  it('does not call a listener that an earlier one removes during the same change', async () => {
    const { context, fromHost } = await connectedTheme();
    const later = vi.fn();
    let offLater: (() => void) | undefined;
    context.onThemeChange(() => offLater?.());
    offLater = context.onThemeChange(later);

    await fromHost(dark);

    expect(later).not.toHaveBeenCalled();
  });

  it('applies a theme change the host queued before the port was bound', async () => {
    const { context } = await connectedTheme(dark);
    await vi.advanceTimersByTimeAsync(0);

    expect(context.theme).toBe('dark');
  });
});
