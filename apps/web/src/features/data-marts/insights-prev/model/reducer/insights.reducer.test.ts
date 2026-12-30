import { expect, it } from 'vitest';
import { RequestStatus } from '../../../../../shared/types/request-status.ts';
import type { ApiError } from '../../../../../app/api';
import type { InsightsState } from '../types';
import { InsightsActionType } from './insights.actions.ts';
import { insightsReducer } from './insights.reducer.ts';

it('ends the run state when a run fails to start', () => {
  const running = { executionStatus: RequestStatus.LOADING } as InsightsState;
  const error = { message: 'Service unavailable' } as ApiError;

  expect(
    insightsReducer(running, { type: InsightsActionType.RUN_INSIGHT_ERROR, payload: error })
  ).toMatchObject({ executionStatus: RequestStatus.ERROR, executionTriggerId: null, error });
});
