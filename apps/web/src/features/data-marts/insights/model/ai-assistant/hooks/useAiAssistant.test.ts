import { renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { TaskStatus } from '../../../../../../shared/types/task-status.enum.ts';

const service = vi.hoisted(() => ({
  listSessions: vi.fn(),
  getSession: vi.fn(),
  listRunTriggers: vi.fn(),
  getRunTriggerStatus: vi.fn(),
  getRunTriggerResponse: vi.fn(),
}));

vi.mock('../services/ai-assistant.service', () => ({ aiAssistantService: service }));

import { useAiAssistant } from './useAiAssistant';

it('loads the answer from the session when only the result request fails', async () => {
  const answer = { id: 'm1', role: 'assistant', content: 'Done' };
  service.listSessions.mockResolvedValue([{ id: 's1' }]);
  service.getSession
    .mockResolvedValueOnce({ id: 's1', messages: [] })
    .mockResolvedValue({ id: 's1', messages: [answer] });
  service.listRunTriggers.mockResolvedValue({
    data: [{ id: 't1', status: TaskStatus.PROCESSING, modifiedAt: '2026-01-01T00:00:00Z' }],
  });
  service.getRunTriggerStatus.mockResolvedValue({ status: TaskStatus.SUCCESS });
  service.getRunTriggerResponse.mockRejectedValue(new Error('Service unavailable'));

  const { result } = renderHook(() =>
    useAiAssistant({ dataMartId: 'dm1', scope: 'template', templateId: 'i1' })
  );

  await waitFor(() => {
    expect(result.current.messages).toEqual([answer]);
  });
  expect(result.current.isHeavyProcessing).toBe(false);
  expect(result.current.error).not.toBeNull();
});
