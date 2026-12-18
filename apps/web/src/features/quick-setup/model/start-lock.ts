import type { QuickSetupApi } from './api';
import { runStart, type StartStep } from './start';
import type { QuickSetupStore } from './state';

const locksOf = () => (navigator as { locks?: LockManager }).locks;

const lockName = (projectId: string, userId: string) =>
  `owox.quick-setup.start:${projectId}:${userId}`;

export async function withStartLock<T>(
  projectId: string,
  userId: string,
  fn: () => Promise<T>
): Promise<T | 'busy'> {
  const locks = locksOf();
  if (!locks) return fn();
  return locks.request(lockName(projectId, userId), { ifAvailable: true }, async lock =>
    lock ? fn() : 'busy'
  );
}

export async function waitForStartLock(projectId: string, userId: string): Promise<void> {
  await locksOf()?.request(lockName(projectId, userId), () => undefined);
}

export type StartLock = <T>(fn: () => Promise<T>) => Promise<T | 'busy'>;

/** Runs Start in the lock; a tab that finds it held waits, then follows the other tab's result. */
export async function startInLock(ctx: {
  api: QuickSetupApi;
  store: QuickSetupStore;
  lock: StartLock;
  waitForLock: () => Promise<void>;
  onStep: (step: StartStep) => void;
  onBusy: () => void;
}): Promise<void> {
  const { api, store, lock, waitForLock, onStep, onBusy } = ctx;
  while ((await lock(() => runStart({ api, store, onStep }))) === 'busy') {
    onBusy();
    await waitForLock();
    if (store.current().startCompletedAtMs) return;
  }
}
