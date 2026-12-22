import { useCallback, useEffect, useState } from 'react';
import type {
  DeliveryKind,
  DestinationKind,
  QuickSetupGoal,
  QuickSetupIds,
  QuickSetupState,
} from './types';

type Times = Pick<
  QuickSetupState,
  | 'startPressedAtMs'
  | 'startedAtMs'
  | 'startCompletedAtMs'
  | 'sourceCompletedAtMs'
  | 'destinationsCompletedAtMs'
  | 'scheduleCompletedAtMs'
>;

export type IdPath =
  | 'storageId'
  | 'dataMartId'
  | `credentialIds.${string}`
  | `destinationIds.${DeliveryKind}`
  | `reportIds.${DeliveryKind}`;

export interface QuickSetupStore {
  userId: string;
  email?: string;
  state: QuickSetupState;
  current(): QuickSetupState;
  setGoal(patch: Partial<QuickSetupGoal>): void;
  recordId(path: IdPath, id: string): void;
  addTriggerId(id: string): void;
  recordSpreadsheet(s: NonNullable<QuickSetupIds['spreadsheet']>): void;
  dropId(path: IdPath): void;
  dropTriggerId(id: string): void;
  setFailedKinds(kinds: DestinationKind[], reasons?: QuickSetupState['failedReasons']): void;
  setAdoptedDraft(): void;
  setDataMartTitle(title: string): void;
  markHandoff(kind: 'looker-studio' | 'excel'): void;
  setTimes(patch: Partial<Times>): void;
  markTerminalSeen(runId: string, atMs: number): void;
  clearDataMartScope(): void;
  reset(): void;
}

const emptyState = (): QuickSetupState => ({
  ids: { credentialIds: {}, destinationIds: {}, reportIds: {}, triggerIds: [] },
  handoffs: {},
});

const keyOf = (projectId: string, userId: string) => `owox.quick-setup.v1:${projectId}:${userId}`;

function read(key: string): QuickSetupState {
  try {
    const parsed = JSON.parse(
      localStorage.getItem(key) ?? 'null'
    ) as Partial<QuickSetupState> | null;
    const base = emptyState();
    return parsed ? { ...base, ...parsed, ids: { ...base.ids, ...parsed.ids } } : base;
  } catch {
    return emptyState();
  }
}

const isUrl = (value: string) => /^https?:\/\//i.test(value.trim());

function stripWebhooks(goal: QuickSetupGoal): QuickSetupGoal {
  if (!goal.channelAddresses) return goal;
  const channelAddresses = Object.fromEntries(
    Object.entries(goal.channelAddresses).filter(([, v]) => v && !isUrl(v))
  );
  return { ...goal, channelAddresses };
}

const DATA_MART_SCOPE: (keyof QuickSetupState)[] = [
  'startPressedAtMs',
  'startedAtMs',
  'startCompletedAtMs',
  'sourceCompletedAtMs',
  'destinationsCompletedAtMs',
  'scheduleCompletedAtMs',
  'failedKinds',
  'failedReasons',
  'adoptedDraft',
  'dataMartTitle',
  'terminalSeenAtMs',
];

const omit = <T extends object>(obj: T, drop: (key: string) => boolean): T =>
  Object.fromEntries(Object.entries(obj).filter(([k]) => !drop(k))) as T;

function setAtPath(state: QuickSetupState, path: IdPath, id: string | undefined): QuickSetupState {
  const [head, leaf] = path.split('.') as [keyof QuickSetupState['ids'], string | undefined];
  const ids = { ...state.ids } as Record<string, unknown>;
  if (leaf) {
    const group = omit(ids[head] as Record<string, string>, k => k === leaf);
    ids[head] = id === undefined ? group : { ...group, [leaf]: id };
  } else if (id === undefined) {
    return { ...state, ids: omit(state.ids, k => k === head) };
  } else {
    ids[head] = id;
  }
  return { ...state, ids: ids as unknown as QuickSetupState['ids'] };
}

export function useQuickSetupState(
  projectId: string,
  userId: string,
  email?: string
): QuickSetupStore {
  const key = keyOf(projectId, userId);
  const [state, setState] = useState(() => read(key));

  useEffect(() => {
    setState(read(key));
    const onStorage = (e: StorageEvent) => {
      if (e.key === key || e.key === null) setState(read(key));
    };
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('storage', onStorage);
    };
  }, [key]);

  const update = useCallback(
    (fn: (current: QuickSetupState) => QuickSetupState) => {
      const next = fn(read(key));
      localStorage.setItem(key, JSON.stringify(next));
      setState(next);
    },
    [key]
  );

  return {
    userId,
    email,
    state,
    current: () => read(key),
    setGoal: patch => {
      update(s => {
        const goal = { ...s.goal, ...patch };
        if (!s.goal && (!patch.sourceKind || !patch.destinationKinds)) {
          throw new Error('The first goal write needs sourceKind and destinationKinds');
        }
        return { ...s, goal: stripWebhooks(goal as QuickSetupGoal) };
      });
    },
    recordId: (path, id) => {
      update(s => {
        const next = setAtPath(s, path, id);
        return path === 'dataMartId' ? omit(next, k => k === 'skipRecovery') : next;
      });
    },
    addTriggerId: id => {
      update(s => ({
        ...s,
        ids: { ...s.ids, triggerIds: [...new Set([...s.ids.triggerIds, id])] },
      }));
    },
    recordSpreadsheet: spreadsheet => {
      update(s => ({ ...s, ids: { ...s.ids, spreadsheet } }));
    },
    dropId: path => {
      update(s => setAtPath(s, path, undefined));
    },
    dropTriggerId: id => {
      update(s => ({
        ...s,
        ids: { ...s.ids, triggerIds: s.ids.triggerIds.filter(t => t !== id) },
      }));
    },
    setFailedKinds: (failedKinds, failedReasons) => {
      update(s => ({ ...s, failedKinds, failedReasons }));
    },
    setAdoptedDraft: () => {
      update(s => ({ ...s, adoptedDraft: true }));
    },
    setDataMartTitle: dataMartTitle => {
      update(s => ({ ...s, dataMartTitle }));
    },
    markHandoff: kind => {
      update(s => ({ ...s, handoffs: { ...s.handoffs, [kind]: true } }));
    },
    setTimes: patch => {
      update(s => ({ ...s, ...patch }));
    },
    markTerminalSeen: (runId, atMs) => {
      update(s =>
        s.terminalSeenAtMs?.[runId] === undefined
          ? { ...s, terminalSeenAtMs: { ...s.terminalSeenAtMs, [runId]: atMs } }
          : s
      );
    },
    clearDataMartScope: () => {
      update(s => {
        const next = omit(s, k => DATA_MART_SCOPE.includes(k as keyof QuickSetupState));
        const ids = omit(s.ids, k => k === 'dataMartId' || k === 'spreadsheet');
        const goal = next.goal && omit(next.goal, k => k === 'customSourceSettings');
        return { ...next, handoffs: {}, goal, ids: { ...ids, reportIds: {}, triggerIds: [] } };
      });
    },
    reset: () => {
      update(() => ({ ...emptyState(), skipRecovery: true }));
    },
  };
}
