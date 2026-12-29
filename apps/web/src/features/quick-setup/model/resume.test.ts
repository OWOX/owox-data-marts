import { describe, expect, it } from 'vitest';
import { resumeStep, stepNeeded } from './resume';
import type { QuickSetupState } from './types';

const base = (): QuickSetupState => ({
  ids: { credentialIds: {}, destinationIds: {}, reportIds: {}, triggerIds: [] },
  handoffs: {},
});
const goal = (sourceKind: 'connector' | 'table' = 'connector') => ({
  sourceKind,
  storageId: 's1',
  destinationKinds: ['google-sheets' as const],
});
const draft = (extra: Partial<QuickSetupState> = {}): QuickSetupState => ({
  ...base(),
  goal: goal(),
  ids: { ...base().ids, dataMartId: 'dm1' },
  ...extra,
});
const none = { runs: [], reports: [] };
const run = (status: string) => ({ runs: [{ status }], reports: [] });

describe('resumeStep', () => {
  it.each<[string, QuickSetupState, Parameters<typeof resumeStep>[1], string]>([
    ['no local state', base(), none, 'recovery'],
    ['only skipRecovery', { ...base(), skipRecovery: true }, none, 'goal'],
    ['goal without draft', { ...base(), goal: goal() }, none, 'source'],
    [
      'goal whose storage was never recorded',
      { ...base(), goal: { ...goal(), storageId: undefined } },
      none,
      'goal',
    ],
    ['draft without sourceCompletedAtMs', draft(), { ...none, dataMartStatus: 'DRAFT' }, 'source'],
    ['draft with source done', draft({ sourceCompletedAtMs: 1 }), none, 'destinations'],
    [
      'destinations done, schedule left at its default',
      draft({ sourceCompletedAtMs: 1, destinationsCompletedAtMs: 2 }),
      none,
      'start',
    ],
    [
      'start pressed on a draft',
      draft({ sourceCompletedAtMs: 1, startPressedAtMs: 4 }),
      { ...none, dataMartStatus: 'DRAFT' },
      'start',
    ],
    [
      'start pressed on a published one',
      draft({ sourceCompletedAtMs: 1, startPressedAtMs: 4 }),
      { ...none, dataMartStatus: 'PUBLISHED' },
      'start',
    ],
    [
      'recovered published without start pressed',
      draft(),
      { ...none, dataMartStatus: 'PUBLISHED' },
      'destinations',
    ],
    [
      'published with destinations done',
      draft({ destinationsCompletedAtMs: 2 }),
      { ...none, dataMartStatus: 'PUBLISHED' },
      'start',
    ],
    ['completed connector, no run', draft({ startCompletedAtMs: 5 }), none, 'progress'],
    ...['PENDING', 'RUNNING', 'INTERRUPTED', 'CANCELLED', 'RESTRICTED'].map(
      s =>
        [`connector run ${s}`, draft({ startCompletedAtMs: 5 }), run(s), 'progress'] as [
          string,
          QuickSetupState,
          Parameters<typeof resumeStep>[1],
          string,
        ]
    ),
    ['connector run FAILED', draft({ startCompletedAtMs: 5 }), run('FAILED'), 'done'],
    ['connector run SUCCESS', draft({ startCompletedAtMs: 5 }), run('SUCCESS'), 'done'],
    [
      'completed non-connector',
      { ...draft({ startCompletedAtMs: 5 }), goal: goal('table') },
      none,
      'done',
    ],
    [
      'cleared scope keeps the goal',
      { ...base(), goal: goal(), sourceCompletedAtMs: undefined },
      none,
      'source',
    ],
  ])('%s -> %s', (_name, state, server, expected) => {
    expect(resumeStep(state, server)).toBe(expected);
  });
});

describe('steps a goal goes without', () => {
  const only = (sourceKind: 'connector' | 'table', destinationKinds: string[] = []) =>
    ({ sourceKind, storageId: 's1', destinationKinds }) as QuickSetupState['goal'] & object;

  it.each([
    ['table without destinations', only('table'), false, false],
    ['table to Looker Studio', only('table', ['looker-studio']), true, false],
    ['table to Email', only('table', ['email']), true, true],
    ['connector without destinations', only('connector'), false, true],
    ['table to Claude', only('table', ['claude']), false, false],
    ['connector to ChatGPT', only('connector', ['chatgpt']), false, true],
    ['table to Claude and Email', only('table', ['claude', 'email']), true, true],
  ])('%s', (_, goal, destinations, schedule) => {
    expect(stepNeeded('destinations', goal)).toBe(destinations);
    expect(stepNeeded('schedule', goal)).toBe(schedule);
  });

  it('goes past destinations that need no input, and asks for them while that is unknown', () => {
    const state = draft({ sourceCompletedAtMs: 1 });
    expect(resumeStep(state, { ...none, destinationsReady: true })).toBe('start');
    expect(resumeStep(state, { ...none, destinationsReady: undefined })).toBe('destinations');
    expect(resumeStep(state, { ...none, destinationsReady: false })).toBe('destinations');
  });

  it('goes from source straight to start for existing data without destinations', () => {
    const state = draft({ goal: only('table'), sourceCompletedAtMs: 1 });
    expect(resumeStep(state, { ...none, dataMartStatus: 'DRAFT' })).toBe('start');
  });

  it('goes from source past its default schedule to start for a connector without destinations', () => {
    const state = draft({ goal: only('connector'), sourceCompletedAtMs: 1 });
    expect(resumeStep(state, { ...none, dataMartStatus: 'DRAFT' })).toBe('start');
  });
});
