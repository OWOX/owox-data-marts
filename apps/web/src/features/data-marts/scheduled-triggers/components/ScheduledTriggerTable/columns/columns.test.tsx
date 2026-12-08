import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScheduledTrigger } from '../../../model/scheduled-trigger.model';
import { ScheduledTriggerColumnKey } from './columnKeys';
import { getScheduledTriggerColumns } from './columns';

const columns = getScheduledTriggerColumns({ onEditTrigger: vi.fn(), onDeleteTrigger: vi.fn() });

const renderCell = (key: ScheduledTriggerColumnKey, trigger: Partial<ScheduledTrigger>) => {
  const column = columns.find(c => (c as { accessorKey?: string }).accessorKey === key)!;
  const Cell = column.cell as (ctx: unknown) => React.ReactNode;
  return render(<>{Cell({ row: { original: trigger } })}</>);
};

describe('scheduled trigger run time columns', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-08T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads Next Run in the trigger's zone", () => {
    renderCell(ScheduledTriggerColumnKey.NEXT_RUN, {
      nextRun: new Date('2026-12-14T06:00:00.000Z'),
      timeZone: 'Europe/Paris',
    });

    expect(screen.getByText('This Monday at 7:00 AM')).toBeInTheDocument();
  });

  it("reads Last Run in the trigger's zone", () => {
    renderCell(ScheduledTriggerColumnKey.LAST_RUN, {
      lastRun: new Date('2026-12-07T06:00:00.000Z'),
      timeZone: 'Europe/Paris',
    });

    expect(screen.getByText('Yesterday at 7:00 AM')).toBeInTheDocument();
  });

  it('shows the empty labels when there is no run', () => {
    renderCell(ScheduledTriggerColumnKey.NEXT_RUN, { nextRun: null, timeZone: 'Europe/Paris' });
    renderCell(ScheduledTriggerColumnKey.LAST_RUN, { lastRun: null, timeZone: 'Europe/Paris' });

    expect(screen.getByText('Not scheduled')).toBeInTheDocument();
    expect(screen.getByText('Never run')).toBeInTheDocument();
  });
});
