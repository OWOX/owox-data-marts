import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ dispatch: vi.fn(), getInsightRunTriggers: vi.fn() }));

vi.mock('react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('../services', () => ({
  insightsService: { getInsightRunTriggers: mocks.getInsightRunTriggers },
}));
vi.mock('../../../edit/model', () => ({ useDataMartContext: () => ({ dataMart: { id: 'dm1' } }) }));
vi.mock('../context/useInsightsContext.ts', () => ({
  useInsightsContext: () => ({
    state: { list: [], activeInsight: { id: 'i1', lastRun: { status: 'RUNNING' } } },
    dispatch: mocks.dispatch,
  }),
}));

import { useInsights } from './useInsights';

it('keeps the run state when the list of run triggers does not load', async () => {
  mocks.getInsightRunTriggers.mockRejectedValue({ response: { status: 503 } });
  const { result } = renderHook(() => useInsights());

  await act(() => result.current.ensureActiveRunPolling());

  expect(mocks.getInsightRunTriggers).toHaveBeenCalled();
  expect(mocks.dispatch).not.toHaveBeenCalled();
});
