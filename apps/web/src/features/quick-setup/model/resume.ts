import { DataMartStatus } from '../../data-marts/shared/enums';
import { FINISHED } from './catch-up';
import { PULL_KINDS } from './start';
import { isDeliveryKind, type QuickSetupGoal, type QuickSetupState } from './types';

export type Step =
  | 'recovery'
  | 'goal'
  | 'source'
  | 'destinations'
  | 'schedule'
  | 'start'
  | 'progress'
  | 'done';

export interface ResumeServerState {
  dataMartStatus?: string;
  hasDefinition?: boolean;
  runs: { status: string }[];
  reports: unknown[];
  /** A connector schedule the Data Mart already has, which Start keeps instead of adding one */
  connectorSchedule?: string;
  /** Every destination has what it needs, so the step is not asked; unknown counts as not ready */
  destinationsReady?: boolean;
}

/** Destinations and Schedule have nothing to choose for some goals, so those goals go without them */
export function stepNeeded(step: 'destinations' | 'schedule', goal: QuickSetupGoal): boolean {
  if (step === 'destinations') return goal.destinationKinds.some(isDeliveryKind);
  return (
    goal.sourceKind === 'connector' || goal.destinationKinds.some(k => !PULL_KINDS.includes(k))
  );
}

export function resumeStep(state: QuickSetupState, server: ResumeServerState): Step {
  const { goal, ids } = state;
  if (!goal) return !ids.dataMartId && !state.skipRecovery ? 'recovery' : 'goal';
  if (!goal.storageId) return 'goal';
  if (!ids.dataMartId) return 'source';

  if (state.startCompletedAtMs) {
    if (goal.sourceKind !== 'connector') return 'done';
    const latest = server.runs.at(0);
    return latest && FINISHED.has(latest.status) ? 'done' : 'progress';
  }
  if (state.startPressedAtMs) return 'start';
  const published = server.dataMartStatus === DataMartStatus.PUBLISHED;
  const destinations =
    !state.destinationsCompletedAtMs &&
    stepNeeded('destinations', goal) &&
    server.destinationsReady !== true;
  if (published && destinations) return 'destinations';
  if (!published && (!state.sourceCompletedAtMs || server.hasDefinition === false)) return 'source';
  // Schedule and ready destinations have defaults, so they open only when the user asks for them
  return destinations ? 'destinations' : 'start';
}
