import { renderHook, waitFor } from '@testing-library/react';
import { AxiosError } from 'axios';
import { describe, expect, it, vi } from 'vitest';
import type { QuickSetupApi } from './api';
import { useConnectorSchedule, useDataMart, useDestinationNames } from './reads';

const http = (status: number) =>
  new AxiosError('x', 'E', undefined, undefined, { status } as never);

describe('quick setup reads', () => {
  it('reads the Data Mart only once it has an id', async () => {
    const api = { getDataMart: vi.fn(async (id: string) => ({ id, title: 'Ads' })) };
    const { result, rerender } = renderHook(
      ({ id }: { id?: string }) => useDataMart(api as unknown as QuickSetupApi, id),
      { initialProps: {} }
    );
    expect(api.getDataMart).not.toHaveBeenCalled();

    rerender({ id: 'dm1' });

    await waitFor(() => {
      expect(result.current.data).toEqual({ id: 'dm1', title: 'Ads' });
    });
  });

  it('names the destinations it can read and leaves the rest unnamed', async () => {
    const api = {
      getDestination: vi.fn(async (id: string) => {
        if (id === 'gone') throw http(404);
        return { title: `Name ${id}` };
      }),
    };
    const { result } = renderHook(() =>
      useDestinationNames(api as unknown as QuickSetupApi, ['email', 'slack', 'excel'], {
        email: 'dE',
        slack: 'gone',
      })
    );

    await waitFor(() => {
      expect(result.current.data).toEqual({ email: 'Name dE', slack: undefined });
    });
    expect(api.getDestination).toHaveBeenCalledTimes(2);
  });

  it('gives the connector schedule of other triggers, null without one, and the error', async () => {
    const trigger = {
      id: 't1',
      type: 'CONNECTOR_RUN',
      cronExpression: '0 7 * * *',
      timeZone: 'UTC',
      isActive: true,
    };
    const listTriggers = vi.fn(async () => [trigger]);
    const api = { listTriggers } as unknown as QuickSetupApi;

    const other = renderHook(() => useConnectorSchedule(api, 'dm1', []));
    await waitFor(() => {
      expect(other.result.current.data).toMatch(/07:00/);
    });

    const own = renderHook(() => useConnectorSchedule(api, 'dm1', ['t1']));
    await waitFor(() => {
      expect(own.result.current.data).toBeNull();
    });

    listTriggers.mockRejectedValueOnce(http(500));
    const failed = renderHook(() => useConnectorSchedule(api, 'dm1', []));
    await waitFor(() => {
      expect(failed.result.current.error).toEqual(expect.any(String));
    });
  });
});
