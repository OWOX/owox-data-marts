import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useQuickSetupState } from './state';

const KEY = (p: string, u: string) => `owox.quick-setup.v1:${p}:${u}`;
const stored = (p = 'p1', u = 'u1') => JSON.parse(localStorage.getItem(KEY(p, u)) ?? 'null');

describe('useQuickSetupState', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('merges ids written by two stores', () => {
    const a = renderHook(() => useQuickSetupState('p1', 'u1'));
    const b = renderHook(() => useQuickSetupState('p1', 'u1'));
    act(() => {
      a.result.current.recordId('destinationIds.email', 'd1');
    });
    act(() => {
      b.result.current.recordId('credentialIds.google', 'c1');
    });
    expect(stored().ids.destinationIds).toEqual({ email: 'd1' });
    expect(stored().ids.credentialIds).toEqual({ google: 'c1' });
  });

  it('keeps both trigger ids added from two tabs', () => {
    const a = renderHook(() => useQuickSetupState('p1', 'u1'));
    const b = renderHook(() => useQuickSetupState('p1', 'u1'));
    act(() => {
      a.result.current.addTriggerId('t1');
    });
    act(() => {
      b.result.current.addTriggerId('t2');
    });
    expect(stored().ids.triggerIds).toEqual(['t1', 't2']);
  });

  it('keeps state per project and user and re-reads on switch', () => {
    localStorage.setItem(
      KEY('p2', 'u1'),
      JSON.stringify({
        ids: {
          dataMartId: 'dm2',
          credentialIds: {},
          destinationIds: {},
          reportIds: {},
          triggerIds: [],
        },
        handoffs: {},
      })
    );
    const { result, rerender } = renderHook(({ p }) => useQuickSetupState(p, 'u1'), {
      initialProps: { p: 'p1' },
    });
    act(() => {
      result.current.recordId('dataMartId', 'dm1');
    });
    expect(result.current.state.ids.dataMartId).toBe('dm1');
    rerender({ p: 'p2' });
    expect(result.current.state.ids.dataMartId).toBe('dm2');
    expect(stored('p1', 'u1').ids.dataMartId).toBe('dm1');
  });

  it('follows storage events from another tab', () => {
    const { result } = renderHook(() => useQuickSetupState('p1', 'u1'));
    localStorage.setItem(
      KEY('p1', 'u1'),
      JSON.stringify({
        ids: {
          dataMartId: 'dmX',
          credentialIds: {},
          destinationIds: {},
          reportIds: {},
          triggerIds: [],
        },
        handoffs: {},
      })
    );
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: KEY('p1', 'u1') }));
    });
    expect(result.current.state.ids.dataMartId).toBe('dmX');
  });

  it('stores no schedule by default, throws without sourceKind, merges later patches', () => {
    const { result } = renderHook(() => useQuickSetupState('p1', 'u1'));
    expect(() => {
      result.current.setGoal({ destinationKinds: [] });
    }).toThrow();
    act(() => {
      result.current.setGoal({ sourceKind: 'sql', destinationKinds: ['email'] });
    });
    expect(stored().goal).toEqual({ sourceKind: 'sql', destinationKinds: ['email'] });
    act(() => {
      result.current.setGoal({ storageId: 's1' });
    });
    expect(stored().goal).toEqual({
      sourceKind: 'sql',
      destinationKinds: ['email'],
      storageId: 's1',
    });
  });

  it('never persists webhook urls but keeps emails', () => {
    const { result } = renderHook(() => useQuickSetupState('p1', 'u1'));
    act(() => {
      result.current.setGoal({
        sourceKind: 'sql',
        destinationKinds: [],
        channelAddresses: {
          slack: 'https://hooks.slack.com/services/T/B/X',
          'ms-teams': 'https://x.webhook.office.com/abc',
          'google-chat': 'https://chat.googleapis.com/v1/spaces/x',
        },
      });
    });
    act(() => {
      result.current.setGoal({ channelAddresses: { 'google-chat': 'a@b.com' } });
    });
    expect(localStorage.getItem(KEY('p1', 'u1'))).not.toContain('https://');
    expect(stored().goal.channelAddresses).toEqual({ 'google-chat': 'a@b.com' });
  });

  it('reset clears the state and sets skipRecovery; a recorded draft id drops it', () => {
    const { result } = renderHook(() => useQuickSetupState('p1', 'u1'));
    act(() => {
      result.current.recordId('dataMartId', 'dm1');
    });
    act(() => {
      result.current.reset();
    });
    expect(result.current.state.ids.dataMartId).toBeUndefined();
    expect(result.current.state.skipRecovery).toBe(true);
    act(() => {
      result.current.recordId('dataMartId', 'dm2');
    });
    expect(result.current.state.skipRecovery).toBeUndefined();
    expect(stored().skipRecovery).toBeUndefined();
  });

  it('clearDataMartScope drops the data mart and what was made for it, keeps destinations', () => {
    const { result } = renderHook(() => useQuickSetupState('p1', 'u1'));
    act(() => {
      result.current.setGoal({
        sourceKind: 'sql',
        destinationKinds: ['email'],
        customSourceSettings: true,
      });
      result.current.recordId('storageId', 's1');
      result.current.recordId('credentialIds.google', 'c1');
      result.current.recordId('dataMartId', 'dm1');
      result.current.recordId('destinationIds.email', 'd1');
      result.current.recordId('reportIds.email', 'r1');
      result.current.recordSpreadsheet({ spreadsheetId: 'x', sheetId: 1 });
      result.current.addTriggerId('t1');
      result.current.markHandoff('excel');
      result.current.setAdoptedDraft();
      result.current.setFailedKinds(['email']);
      result.current.setTimes({ startPressedAtMs: 1, startedAtMs: 2, sourceCompletedAtMs: 3 });
      result.current.markTerminalSeen('run1', 4);
    });
    act(() => {
      result.current.clearDataMartScope();
    });
    const s = result.current.state;
    expect(s.ids).toEqual({
      storageId: 's1',
      credentialIds: { google: 'c1' },
      destinationIds: { email: 'd1' },
      reportIds: {},
      triggerIds: [],
    });
    expect(s.goal?.destinationKinds).toEqual(['email']);
    expect(s.goal?.customSourceSettings).toBeUndefined();
    expect(s.handoffs).toEqual({});
    expect(s.adoptedDraft).toBeUndefined();
    expect(s.failedKinds).toBeUndefined();
    expect(s.startPressedAtMs).toBeUndefined();
    expect(s.sourceCompletedAtMs).toBeUndefined();
    expect(s.terminalSeenAtMs).toBeUndefined();
  });

  it('keeps the first time a run was seen finished', () => {
    const { result } = renderHook(() => useQuickSetupState('p1', 'u1'));
    act(() => {
      result.current.markTerminalSeen('run1', 10);
      result.current.markTerminalSeen('run1', 20);
      result.current.markTerminalSeen('run2', 30);
    });
    expect(stored().terminalSeenAtMs).toEqual({ run1: 10, run2: 30 });
  });

  it('reads writes made after the render it came from', () => {
    const { result } = renderHook(() => useQuickSetupState('p1', 'u1'));
    const store = result.current;
    act(() => {
      store.recordId('dataMartId', 'dm1');
    });
    expect(store.state.ids.dataMartId).toBeUndefined();
    expect(store.current().ids.dataMartId).toBe('dm1');
  });
});
