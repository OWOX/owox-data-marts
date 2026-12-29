import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBrowserTimezone } from '../../data-marts/scheduled-triggers/utils/schedule-utils';
import type { QuickSetupApi } from '../model/api';
import { useQuickSetupState } from '../model/state';
import type { QuickSetupGoal, QuickSetupState } from '../model/types';
import { ScheduleStep } from './ScheduleStep';

const KEY = 'owox.quick-setup.v1:p1:u1';
const stored = () => JSON.parse(localStorage.getItem(KEY) ?? '{}') as QuickSetupState;

let api: { listTriggers: ReturnType<typeof vi.fn> };
const onDone = vi.fn();

function save(goal: Partial<QuickSetupGoal>, triggerIds: string[] = []) {
  localStorage.setItem(
    KEY,
    JSON.stringify({
      goal: { sourceKind: 'connector', storageId: 's1', destinationKinds: [], ...goal },
      ids: { dataMartId: 'dm1', credentialIds: {}, destinationIds: {}, reportIds: {}, triggerIds },
      handoffs: {},
    })
  );
}

function Harness() {
  const store = useQuickSetupState('p1', 'u1');
  return <ScheduleStep api={api as unknown as QuickSetupApi} store={store} onDone={onDone} />;
}

const continueButton = () => screen.getByTestId('quickSetupScheduleContinue');
const SCHEDULES = [{ cron: '0 9 * * *', timezone: 'UTC', enabled: true }];
const connectorTrigger = {
  id: 't1',
  type: 'CONNECTOR_RUN',
  cronExpression: '0 7 * * *',
  timeZone: 'UTC',
  isActive: true,
};

beforeEach(() => {
  localStorage.clear();
  onDone.mockReset();
  api = { listTriggers: vi.fn(async () => []) };
});

describe('ScheduleStep', () => {
  it('is skipped when existing data has no push destination, dropping an earlier schedule', async () => {
    save({
      sourceKind: 'table',
      destinationKinds: ['looker-studio', 'excel'],
      schedules: SCHEDULES,
    });
    render(<Harness />);

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(stored().scheduleCompletedAtMs).toBeTypeOf('number');
    expect(stored().goal?.schedules).toBeUndefined();
    expect(api.listTriggers).not.toHaveBeenCalled();
  });

  it('names a connector schedule it did not create and only moves on', async () => {
    api.listTriggers.mockResolvedValue([connectorTrigger]);
    save({ destinationKinds: ['google-sheets'], schedules: SCHEDULES });
    render(<Harness />);

    expect(await screen.findByText(/Daily at 07:00/)).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Daily' })).not.toBeInTheDocument();
    fireEvent.click(continueButton());

    expect(stored().scheduleCompletedAtMs).toBeTypeOf('number');
    expect(stored().goal?.schedules).toBeUndefined();
    expect(onDone).toHaveBeenCalled();
  });

  it('asks again for a connector schedule this setup created', async () => {
    api.listTriggers.mockResolvedValue([connectorTrigger]);
    save({ destinationKinds: ['email'] }, ['t1']);
    render(<Harness />);

    expect(await screen.findByRole('button', { name: '+ Add schedule' })).toBeInTheDocument();
  });

  it('shows one enabled daily schedule in the browser time zone and saves it', async () => {
    save({ sourceKind: 'sql', destinationKinds: ['email'] });
    render(<Harness />);

    await screen.findByRole('button', { name: '+ Add schedule' });
    expect(screen.getAllByRole('button', { name: 'Delete trigger' })).toHaveLength(1);
    expect(screen.getByText('Enabled')).toBeInTheDocument();
    fireEvent.click(continueButton());

    expect(stored().goal?.schedules).toEqual([
      { cron: '0 9 * * *', timezone: getBrowserTimezone(), enabled: true },
    ]);
    expect(stored().scheduleCompletedAtMs).toBeTypeOf('number');
    expect(onDone).toHaveBeenCalled();
  });

  it('starts from the stored schedules and saves added ones without ids', async () => {
    save({
      destinationKinds: ['google-sheets'],
      schedules: [{ cron: '0 6 * * 1', timezone: 'UTC', enabled: false }],
    });
    render(<Harness />);

    fireEvent.click(await screen.findByRole('button', { name: '+ Add schedule' }));
    expect(screen.getByText('Disabled')).toBeInTheDocument();
    fireEvent.click(continueButton());

    expect(stored().goal?.schedules).toEqual([
      { cron: '0 6 * * 1', timezone: 'UTC', enabled: false },
      { cron: '0 9 * * *', timezone: getBrowserTimezone(), enabled: true },
    ]);
  });

  it.each(['0 9 * * ', 'undefined 0 * * *'])(
    'keeps Continue disabled for the schedule %s',
    async cron => {
      save({
        sourceKind: 'sql',
        destinationKinds: ['email'],
        schedules: [{ cron, timezone: 'UTC', enabled: true }],
      });
      render(<Harness />);

      await screen.findByRole('button', { name: '+ Add schedule' });
      expect(continueButton()).toBeDisabled();
    }
  );

  it('saves no schedules with Manual only', async () => {
    save({ destinationKinds: ['google-sheets'], schedules: SCHEDULES });
    render(<Harness />);

    fireEvent.click(await screen.findByRole('button', { name: 'Manual only' }));

    expect(stored().goal?.schedules).toEqual([]);
    expect(stored().scheduleCompletedAtMs).toBeTypeOf('number');
    expect(onDone).toHaveBeenCalled();
  });

  it('offers no Manual only next to a connector schedule it did not create', async () => {
    api.listTriggers.mockResolvedValue([connectorTrigger]);
    save({ destinationKinds: ['google-sheets'] });
    render(<Harness />);

    await screen.findByText(/Daily at 07:00/);
    expect(screen.queryByRole('button', { name: 'Manual only' })).not.toBeInTheDocument();
  });

  it('saves an empty list when every schedule is deleted', async () => {
    save({ destinationKinds: ['google-sheets'] });
    render(<Harness />);

    fireEvent.click(await screen.findByRole('button', { name: 'Delete trigger' }));
    expect(screen.getByText('This removes the schedule from the setup.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.queryByRole('button', { name: 'Delete trigger' })).not.toBeInTheDocument();
    fireEvent.click(continueButton());

    expect(stored().goal?.schedules).toEqual([]);
    expect(onDone).toHaveBeenCalled();
  });
});
