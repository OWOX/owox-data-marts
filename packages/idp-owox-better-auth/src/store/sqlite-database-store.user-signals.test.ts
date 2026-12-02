import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteDatabaseStore } from './sqlite-database-store.js';

const choice = { userId: 'u1', name: 'choice' };
const a = '{"first":"alpha-one","second":"beta-two"}';
const b = '{"first":"delta-four"}';
const numbered = (i: number) => `{"first":"s-${i}"}`;
const MINUTE = 60 * 1000;
const START = Date.UTC(2026, 0, 10);

describe('SqliteDatabaseStore user signals', () => {
  let file: string;
  let store: SqliteDatabaseStore;

  let clock = START;
  const advance = (ms: number) => jest.setSystemTime((clock += ms));

  beforeEach(() => {
    clock = START;
    jest.useFakeTimers({ now: START });
    file = join(tmpdir(), `user-signals-${randomUUID()}.db`);
    store = new SqliteDatabaseStore(file);
  });

  afterEach(() => {
    jest.useRealTimers();
    rmSync(file, { force: true });
  });

  it('stores a new signal with a count of one', async () => {
    await store.recordUserSignal({ ...choice, value: a });
    const [signal] = await store.getUserSignals('u1');
    expect(signal).toEqual({
      ...choice,
      value: a,
      seenCount: 1,
      firstSeenAt: signal.firstSeenAt,
      lastSeenAt: signal.firstSeenAt,
    });
    expect(new Date(signal.firstSeenAt).toISOString()).toBe(signal.firstSeenAt);
  });

  it('stores the context and the occurrence time', async () => {
    const occurredAt = Date.UTC(2026, 0, 2, 3, 4, 5);
    await store.recordUserSignal({ ...choice, value: a, context: '{"page":"/x"}', occurredAt });
    const [signal] = await store.getUserSignals('u1');
    expect(signal.context).toBe('{"page":"/x"}');
    expect(signal.occurredAt).toBe('2026-01-02T03:04:05.000Z');
  });

  it('counts a repeated value instead of adding a row', async () => {
    await store.recordUserSignal({ ...choice, value: a });
    const [first] = await store.getUserSignals('u1');
    advance(2 * MINUTE);
    await store.recordUserSignal({ ...choice, value: a });
    const signals = await store.getUserSignals('u1');
    expect(signals).toHaveLength(1);
    expect(signals[0].seenCount).toBe(2);
    expect(signals[0].firstSeenAt).toBe(first.firstSeenAt);
    expect(signals[0].lastSeenAt).toBe(new Date(START + 2 * MINUTE).toISOString());
  });

  it('does not count a value seen again within a minute, but keeps it the most recent', async () => {
    await store.recordUserSignal({ ...choice, value: a });
    advance(1000);
    await store.recordUserSignal({ ...choice, value: b });
    for (let i = 0; i < 5; i++) {
      advance(1000);
      await store.recordUserSignal({ ...choice, value: a });
    }
    const signals = await store.getUserSignals('u1');
    expect(signals.map(s => [s.value, s.seenCount])).toEqual([
      [a, 1],
      [b, 1],
    ]);
  });

  it('takes the context and time of a repeat, and keeps them when the repeat has none', async () => {
    await store.recordUserSignal({ ...choice, value: a, context: '{"page":"/x"}', occurredAt: 1 });
    advance(2 * MINUTE);
    await store.recordUserSignal({ ...choice, value: a, context: '{"page":"/y"}', occurredAt: 2 });
    advance(2 * MINUTE);
    await store.recordUserSignal({ ...choice, value: a });
    const [signal] = await store.getUserSignals('u1');
    expect(signal.context).toBe('{"page":"/y"}');
    expect(signal.occurredAt).toBe(new Date(2).toISOString());
    expect(signal.seenCount).toBe(3);
  });

  it('keeps different values and different names as separate rows', async () => {
    await store.recordUserSignal({ ...choice, value: a });
    await store.recordUserSignal({ ...choice, value: b });
    await store.recordUserSignal({ userId: 'u1', name: 'other', value: a });
    expect(await store.getUserSignals('u1')).toHaveLength(3);
  });

  it('keeps signals of different users apart', async () => {
    await store.recordUserSignal({ ...choice, value: a });
    expect(await store.getUserSignals('u2')).toEqual([]);
  });

  it('returns the most recently seen signal first', async () => {
    await store.recordUserSignal({ ...choice, value: a });
    advance(1000);
    await store.recordUserSignal({ ...choice, value: b });
    expect((await store.getUserSignals('u1')).map(s => s.value)).toEqual([b, a]);
    advance(1000);
    await store.recordUserSignal({ ...choice, value: a });
    expect((await store.getUserSignals('u1')).map(s => s.value)).toEqual([a, b]);
  });

  it('replaces the least recently seen signal once the user has 50', async () => {
    for (let i = 0; i < 50; i++) {
      await store.recordUserSignal({ ...choice, value: numbered(i) });
      advance(1000);
    }
    advance(1000);
    await store.recordUserSignal({ ...choice, value: numbered(0) });
    advance(1000);
    await store.recordUserSignal({ ...choice, value: b });

    const values = (await store.getUserSignals('u1')).map(s => s.value);
    expect(values).toHaveLength(50);
    expect(values[0]).toBe(b);
    expect(values).toContain(numbered(0));
    expect(values).not.toContain(numbered(1));
  });

  it('does not let one user replace the signals of another', async () => {
    await store.recordUserSignal({ userId: 'u2', name: 'choice', value: a });
    for (let i = 0; i < 51; i++) await store.recordUserSignal({ ...choice, value: numbered(i) });
    expect(await store.getUserSignals('u2')).toHaveLength(1);
  });
});
