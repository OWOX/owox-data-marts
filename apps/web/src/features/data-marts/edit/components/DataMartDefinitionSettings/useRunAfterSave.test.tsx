import type { PropsWithChildren } from 'react';
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DataMartContext } from '../../model/context/context';
import { DataStorageType } from '../../../../data-storage/shared/model/types/data-storage-type.enum';
import { DataMartStatus } from '../../../shared/enums';
import { useRunAfterSave } from './useRunAfterSave';
import { scheduledTriggerService } from '../../../scheduled-triggers/services';
import { trackEvent } from '../../../../../utils/data-layer';

vi.mock('../../../scheduled-triggers/services', () => ({
  scheduledTriggerService: {
    createScheduledTrigger: vi.fn().mockResolvedValue({}),
    updateScheduledTrigger: vi.fn().mockResolvedValue({}),
    deleteScheduledTrigger: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock('../../../../../utils/data-layer', () => ({ trackEvent: vi.fn() }));

const schedule = { id: null, cron: '0 6 * * *', timezone: 'Europe/Kyiv', enabled: true };
const added = (...items: (typeof schedule)[]) => ({ initial: [], items });
const createTrigger = vi.mocked(scheduledTriggerService.createScheduledTrigger);
const updateTrigger = vi.mocked(scheduledTriggerService.updateScheduledTrigger);
const deleteTrigger = vi.mocked(scheduledTriggerService.deleteScheduledTrigger);

const configured = { projectId: 'project', location: 'US' };

function renderInDataMart({
  status = DataMartStatus.PUBLISHED,
  config = configured,
  hasActiveRuns = false,
  publishDataMart = vi.fn().mockResolvedValue(undefined),
}: {
  status?: DataMartStatus;
  config?: Record<string, string>;
  hasActiveRuns?: boolean;
  publishDataMart?: ReturnType<typeof vi.fn>;
} = {}) {
  const context = {
    dataMart: {
      id: 'dm-1',
      status: { code: status },
      storage: { type: DataStorageType.GOOGLE_BIGQUERY, config },
    },
    hasActiveRuns,
    publishDataMart,
    runDataMart: vi.fn().mockResolvedValue('run-1'),
    getDataMartRuns: vi.fn().mockResolvedValue([]),
  };
  const wrapper = ({ children }: PropsWithChildren) => (
    <DataMartContext.Provider value={context as never}>{children}</DataMartContext.Provider>
  );
  return { context, result: renderHook(() => useRunAfterSave(), { wrapper }).result };
}

describe('useRunAfterSave', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('offers Save & Run for a configured Storage with no active run', () => {
    expect(renderInDataMart().result.current.canRunAfterSave).toBe(true);
  });

  it('reports a draft Data Mart so Save & Run is the main action', () => {
    expect(renderInDataMart({ status: DataMartStatus.DRAFT }).result.current.isDraft).toBe(true);
  });

  it('reports a published Data Mart as not a draft', () => {
    expect(renderInDataMart().result.current.isDraft).toBe(false);
  });

  it('does not offer Save & Run for an unconfigured Storage', () => {
    const { result } = renderInDataMart({ config: { projectId: '', location: '' } });

    expect(result.current.canRunAfterSave).toBe(false);
  });

  it('does not offer Save & Run while a run is active', () => {
    expect(renderInDataMart({ hasActiveRuns: true }).result.current.canRunAfterSave).toBe(false);
  });

  it('does not offer Save & Run outside a Data Mart and runs nothing there', async () => {
    const { result } = renderHook(() => useRunAfterSave());

    expect(result.current.canRunAfterSave).toBe(false);
    expect(result.current.canScheduleAfterSave).toBe(false);
    await expect(result.current.runSavedDataMart()).resolves.toBeUndefined();
  });

  it('publishes a draft and refreshes its runs instead of starting a run', async () => {
    const { context, result } = renderInDataMart({ status: DataMartStatus.DRAFT });

    await result.current.runSavedDataMart();

    expect(context.publishDataMart).toHaveBeenCalledWith('dm-1');
    expect(context.getDataMartRuns).toHaveBeenCalledWith('dm-1');
    expect(context.runDataMart).not.toHaveBeenCalled();
  });

  it('starts an incremental run of a published Data Mart', async () => {
    const { context, result } = renderInDataMart();

    await result.current.runSavedDataMart();

    expect(context.runDataMart).toHaveBeenCalledWith({
      id: 'dm-1',
      payload: { runType: 'INCREMENTAL' },
    });
    expect(context.publishDataMart).not.toHaveBeenCalled();
  });

  it('settles a failed publish without a run refresh', async () => {
    const { context, result } = renderInDataMart({
      status: DataMartStatus.DRAFT,
      publishDataMart: vi.fn().mockRejectedValue(new Error('Publish rejected')),
    });

    await expect(result.current.runSavedDataMart()).resolves.toBeUndefined();
    expect(context.getDataMartRuns).not.toHaveBeenCalled();
  });

  it('schedules a draft Data Mart', () => {
    expect(
      renderInDataMart({ status: DataMartStatus.DRAFT }).result.current.canScheduleAfterSave
    ).toBe(true);
  });

  it('creates the connector schedules before Save & Run publishes a draft', async () => {
    const { context, result } = renderInDataMart({ status: DataMartStatus.DRAFT });

    await result.current.finishSave(true, added(schedule, { ...schedule, enabled: false }));

    expect(context.publishDataMart).toHaveBeenCalledWith('dm-1');
    expect(createTrigger).toHaveBeenNthCalledWith(1, 'dm-1', {
      type: 'CONNECTOR_RUN',
      cronExpression: '0 6 * * *',
      timeZone: 'Europe/Kyiv',
      isActive: true,
      triggerConfig: undefined,
    });
    expect(createTrigger).toHaveBeenNthCalledWith(
      2,
      'dm-1',
      expect.objectContaining({ isActive: false })
    );
    expect(createTrigger.mock.invocationCallOrder[0]).toBeLessThan(
      context.publishDataMart.mock.invocationCallOrder[0]
    );
    expect(vi.mocked(trackEvent)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(trackEvent)).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'scheduled_trigger_created', context: 'connector-setup' })
    );
  });

  it('keeps the schedules of a draft on a plain save without publishing it', async () => {
    const { context, result } = renderInDataMart({ status: DataMartStatus.DRAFT });

    await result.current.finishSave(false, added(schedule));

    expect(context.publishDataMart).not.toHaveBeenCalled();
    expect(createTrigger).toHaveBeenCalledTimes(1);
  });

  it('schedules a published Data Mart on a plain save without a run', async () => {
    const { context, result } = renderInDataMart();

    await result.current.finishSave(false, added(schedule));

    expect(context.runDataMart).not.toHaveBeenCalled();
    expect(createTrigger).toHaveBeenCalledTimes(1);
  });

  it('still runs after a rejected schedule', async () => {
    createTrigger.mockRejectedValueOnce(new Error('Trigger rejected'));
    const { context, result } = renderInDataMart();

    await result.current.finishSave(true, added(schedule));

    expect(context.runDataMart).toHaveBeenCalled();
  });

  it('schedules nothing outside a Data Mart', async () => {
    const { result } = renderHook(() => useRunAfterSave());

    await result.current.finishSave(false, added(schedule));

    expect(createTrigger).not.toHaveBeenCalled();
  });

  it('updates the changed and deletes the removed existing schedules', async () => {
    const kept = { ...schedule, id: 'kept' };
    const changed = { ...schedule, id: 'changed' };
    const removed = { ...schedule, id: 'removed' };
    const { result } = renderInDataMart();

    await result.current.finishSave(false, {
      initial: [kept, changed, removed],
      items: [kept, { ...changed, enabled: false }],
    });

    expect(deleteTrigger).toHaveBeenCalledExactlyOnceWith('dm-1', 'removed');
    expect(updateTrigger).toHaveBeenCalledExactlyOnceWith('dm-1', 'changed', {
      cronExpression: '0 6 * * *',
      timeZone: 'Europe/Kyiv',
      isActive: false,
    });
    expect(createTrigger).not.toHaveBeenCalled();
  });
});
