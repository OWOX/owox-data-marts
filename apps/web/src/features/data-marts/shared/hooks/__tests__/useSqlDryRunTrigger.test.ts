import { renderHook, act, waitFor } from '@testing-library/react';
import { vi, describe, it, beforeEach, expect } from 'vitest';
import { TaskStatus } from '../../../../../shared/types/task-status.enum.ts';

// Mock the dataMartService used inside the hook
vi.mock('../../services/data-mart.service', () => {
  return {
    dataMartService: {
      createSqlDryRunTrigger: vi.fn(),
      getSqlDryRunTriggerStatus: vi.fn(),
      getSqlDryRunTriggerResponse: vi.fn(),
      abortSqlDryRunTrigger: vi.fn(),
    },
  };
});

import { dataMartService } from '../../services/data-mart.service';
import { useSqlDryRunTrigger } from '../useSqlDryRunTrigger';

describe('useSqlDryRunTrigger', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Ensure abort returns a thenable to support `.catch` used in cleanup
    (dataMartService.abortSqlDryRunTrigger as any).mockResolvedValue(undefined);
  });

  it('performs a successful validation flow and sets result', async () => {
    (dataMartService.createSqlDryRunTrigger as any).mockResolvedValue({ triggerId: 't1' });
    // Status: SUCCESS immediately (no polling delay)
    const statusMock = dataMartService.getSqlDryRunTriggerStatus as any;
    statusMock.mockResolvedValueOnce(TaskStatus.SUCCESS);

    (dataMartService.getSqlDryRunTriggerResponse as any).mockResolvedValue({
      isValid: true,
      error: null,
      bytes: 123,
    });

    const { result: hook } = renderHook(() => useSqlDryRunTrigger('dm-1'));

    await act(async () => {
      // Do not await here; let the async polling proceed with fake timers
      hook.current.validateSql('SELECT 1');
    });

    await waitFor(() => {
      expect(hook.current.isLoading).toBe(false);
      expect(hook.current.result).toEqual({ isValid: true, error: undefined, bytes: 123 });
    });

    expect(dataMartService.createSqlDryRunTrigger).toHaveBeenCalledWith('dm-1', 'SELECT 1');
    expect(dataMartService.getSqlDryRunTriggerStatus).toHaveBeenCalledTimes(1);
    expect(dataMartService.getSqlDryRunTriggerStatus).toHaveBeenCalledWith('dm-1', 't1');
    expect(dataMartService.getSqlDryRunTriggerResponse).toHaveBeenCalledWith('dm-1', 't1');
  });

  it('handles error during polling and sets error result', async () => {
    (dataMartService.createSqlDryRunTrigger as any).mockResolvedValue({ triggerId: 't2' });
    const err = new Error('Network failed');
    const statusMock = dataMartService.getSqlDryRunTriggerStatus as any;
    statusMock.mockRejectedValueOnce(err);

    const { result: hook } = renderHook(() => useSqlDryRunTrigger('dm-2'));

    await act(async () => {
      hook.current.validateSql('SELECT 2');
    });

    await waitFor(() => {
      expect(hook.current.isLoading).toBe(false);
      expect(hook.current.result?.isValid).toBe(false);
      expect(hook.current.result?.error).toBe('Network failed');
    });
  });

  it.each([
    [503, true],
    [undefined, true],
    [408, true],
    [400, false],
    [403, false],
  ])('on HTTP status %s sets checkFailed to %s', async (status, checkFailed) => {
    (dataMartService.createSqlDryRunTrigger as any).mockRejectedValue({
      response: status && { status, data: { message: 'Refused' } },
    });
    const { result: hook } = renderHook(() => useSqlDryRunTrigger('dm-5'));

    await act(async () => {
      await hook.current.validateSql('SELECT 5');
    });

    expect(hook.current.result).toMatchObject({ isValid: false, checkFailed });
  });

  it('ignores the late failure of an older check', async () => {
    let failFirst: (error: unknown) => void = () => undefined;
    (dataMartService.createSqlDryRunTrigger as any)
      .mockReturnValueOnce(new Promise((_, reject) => (failFirst = reject)))
      .mockResolvedValueOnce({ triggerId: 't6' });
    (dataMartService.getSqlDryRunTriggerStatus as any).mockResolvedValue(TaskStatus.SUCCESS);
    (dataMartService.getSqlDryRunTriggerResponse as any).mockResolvedValue({
      isValid: false,
      error: 'Syntax error',
    });
    const { result: hook } = renderHook(() => useSqlDryRunTrigger('dm-6'));

    await act(async () => {
      const first = hook.current.validateSql('SELECT 6');
      await Promise.resolve();
      await hook.current.validateSql('SELEC 6');
      failFirst({ response: { status: 503 } });
      await first;
    });

    expect(hook.current.result).toMatchObject({ isValid: false, error: 'Syntax error' });
    expect(hook.current.result?.checkFailed).toBeUndefined();
  });

  it('stops loading and aborts the check when a cancel comes before the trigger exists', async () => {
    let create: (value: unknown) => void = () => undefined;
    (dataMartService.createSqlDryRunTrigger as any).mockReturnValue(
      new Promise(resolve => (create = resolve))
    );
    const { result: hook } = renderHook(() => useSqlDryRunTrigger('dm-7'));

    await act(async () => {
      const check = hook.current.validateSql('SELECT 7');
      await Promise.resolve();
      await hook.current.cancel();
      create({ triggerId: 't7' });
      await check;
    });

    expect(hook.current.isLoading).toBe(false);
    expect(dataMartService.abortSqlDryRunTrigger).toHaveBeenCalledWith('dm-7', 't7');
    expect(dataMartService.getSqlDryRunTriggerStatus).not.toHaveBeenCalled();
  });

  it('ignores a failed poll of an older check', async () => {
    let failPoll: (error: unknown) => void = () => undefined;
    (dataMartService.createSqlDryRunTrigger as any)
      .mockResolvedValueOnce({ triggerId: 't8' })
      .mockResolvedValueOnce({ triggerId: 't9' });
    (dataMartService.getSqlDryRunTriggerStatus as any)
      .mockReturnValueOnce(new Promise((_, reject) => (failPoll = reject)))
      .mockResolvedValue(TaskStatus.SUCCESS);
    (dataMartService.getSqlDryRunTriggerResponse as any).mockResolvedValue({ isValid: false });
    const { result: hook } = renderHook(() => useSqlDryRunTrigger('dm-8'));

    await act(async () => {
      const first = hook.current.validateSql('SELECT 8');
      await new Promise(resolve => setTimeout(resolve, 0));
      await hook.current.validateSql('SELEC 8');
      failPoll({ response: { status: 503 } });
      await first;
    });

    expect(hook.current.result?.isValid).toBe(false);
    expect(hook.current.result?.checkFailed).toBeUndefined();
  });

  it('cancels an ongoing validation and calls abort on the service', async () => {
    (dataMartService.createSqlDryRunTrigger as any).mockResolvedValue({ triggerId: 't3' });
    // Keep returning PROCESSING so it continues polling until cancellation
    (dataMartService.getSqlDryRunTriggerStatus as any).mockResolvedValue(TaskStatus.PROCESSING);

    const { result: hook } = renderHook(() => useSqlDryRunTrigger('dm-3'));

    await act(async () => {
      hook.current.validateSql('SELECT 3');
    });

    expect(hook.current.isLoading).toBe(true);

    await act(async () => {
      await hook.current.cancel();
    });

    expect(dataMartService.abortSqlDryRunTrigger).toHaveBeenCalledWith('dm-3', 't3');
    expect(hook.current.isLoading).toBe(false);

    // After cancel no result should be set by polling
    expect(hook.current.result).toBeNull();
  });

  it('aborts on unmount if a trigger is in progress', async () => {
    (dataMartService.createSqlDryRunTrigger as any).mockResolvedValue({ triggerId: 't4' });
    (dataMartService.getSqlDryRunTriggerStatus as any).mockResolvedValue(TaskStatus.PROCESSING);

    const { result: hook, unmount } = renderHook(() => useSqlDryRunTrigger('dm-4'));

    await act(async () => {
      hook.current.validateSql('SELECT 4');
    });

    await act(async () => {
      unmount();
    });

    expect(dataMartService.abortSqlDryRunTrigger).toHaveBeenCalledWith('dm-4', 't4');
  });
});
