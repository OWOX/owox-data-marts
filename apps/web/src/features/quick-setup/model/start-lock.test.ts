import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QuickSetupApi } from './api';
import { startInLock, waitForStartLock, withStartLock, type StartLock } from './start-lock';
import type { QuickSetupStore } from './state';

const runStart = vi.hoisted(() => vi.fn());
vi.mock('./start', () => ({ runStart }));

const fakeLocks = () => {
  const held = new Set<string>();
  const waiters = new Map<string, (() => void)[]>();
  const release = (name: string) => {
    held.delete(name);
    waiters
      .get(name)
      ?.splice(0)
      .forEach(w => {
        w();
      });
  };
  const request = async (
    name: string,
    a: unknown,
    b?: (lock: unknown) => Promise<unknown>
  ): Promise<unknown> => {
    const opts = (b ? a : {}) as { ifAvailable?: boolean };
    const cb = (b ?? a) as (lock: unknown) => Promise<unknown>;
    if (held.has(name)) {
      if (opts.ifAvailable) return cb(null);
      await new Promise<void>(r => waiters.set(name, [...(waiters.get(name) ?? []), r]));
    }
    held.add(name);
    try {
      return await cb({ name });
    } finally {
      release(name);
    }
  };
  return { request, held };
};

describe('start lock', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('runs unlocked without navigator.locks', async () => {
    vi.stubGlobal('navigator', {});
    expect(await withStartLock('p', 'u', async () => 5)).toBe(5);
    await expect(waitForStartLock('p', 'u')).resolves.toBeUndefined();
  });

  it('returns busy while held and waitForStartLock resolves on release', async () => {
    const locks = fakeLocks();
    vi.stubGlobal('navigator', { locks });
    let finish!: () => void;
    const holder = withStartLock(
      'p',
      'u',
      () =>
        new Promise<string>(
          r =>
            (finish = () => {
              r('done');
            })
        )
    );
    expect(await withStartLock('p', 'u', async () => 'second')).toBe('busy');
    let waited = false;
    const waiting = waitForStartLock('p', 'u').then(() => (waited = true));
    await Promise.resolve();
    expect(waited).toBe(false);
    finish();
    expect(await holder).toBe('done');
    await waiting;
    expect(waited).toBe(true);
  });

  it('uses separate locks per project and user', async () => {
    vi.stubGlobal('navigator', { locks: fakeLocks() });
    let finish!: () => void;
    const holder = withStartLock('p', 'u', () => new Promise<void>(r => (finish = r)));
    expect(await withStartLock('p2', 'u', async () => 'ok')).toBe('ok');
    finish();
    await holder;
  });
});

describe('startInLock', () => {
  const setup = () => {
    const state: { startCompletedAtMs?: number } = {};
    let busy = true;
    const lock = vi.fn(async (fn: () => Promise<unknown>) => {
      if (busy) {
        busy = false;
        return 'busy';
      }
      return fn();
    });
    const onBusy = vi.fn();
    const run = (waitForLock: () => Promise<void>) =>
      startInLock({
        api: {} as QuickSetupApi,
        store: { current: () => state } as unknown as QuickSetupStore,
        lock: lock as unknown as StartLock,
        waitForLock,
        onStep: () => undefined,
        onBusy,
      });
    return { state, lock, onBusy, run };
  };

  it('follows the other tab when it finished Start while this tab waited', async () => {
    runStart.mockReset();
    const { state, lock, onBusy, run } = setup();

    await run(async () => {
      state.startCompletedAtMs = 1;
    });

    expect(onBusy).toHaveBeenCalledTimes(1);
    expect(lock).toHaveBeenCalledTimes(1);
    expect(runStart).not.toHaveBeenCalled();
  });

  it('takes over Start when the other tab released the lock without finishing', async () => {
    runStart.mockReset();
    runStart.mockResolvedValue({ failedKinds: [] });
    const { lock, onBusy, run } = setup();

    await run(async () => undefined);

    expect(onBusy).toHaveBeenCalledTimes(1);
    expect(lock).toHaveBeenCalledTimes(2);
    expect(runStart).toHaveBeenCalledTimes(1);
  });
});
