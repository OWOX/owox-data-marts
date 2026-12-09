import { act, createRef } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ReportSchedulesInlineList,
  type ReportSchedulesInlineListHandle,
} from './ReportSchedulesInlineList';

const serviceMocks = vi.hoisted(() => ({
  createScheduledTrigger: vi.fn(),
  deleteScheduledTrigger: vi.fn(),
  getScheduledTriggers: vi.fn(),
  updateScheduledTrigger: vi.fn(),
}));

vi.mock('../../services', () => ({
  scheduledTriggerService: serviceMocks,
}));

describe('ReportSchedulesInlineList', () => {
  beforeEach(() => {
    serviceMocks.createScheduledTrigger.mockResolvedValue(undefined);
    serviceMocks.getScheduledTriggers.mockResolvedValue([]);
    const resolvedOptions = Intl.DateTimeFormat().resolvedOptions();
    vi.spyOn(Intl, 'supportedValuesOf').mockReturnValue(['Europe/London']);
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      ...resolvedOptions,
      timeZone: 'Etc/UTC',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('persists canonical UTC for a new inline schedule when the browser reports a UTC alias', async () => {
    const ref = createRef<ReportSchedulesInlineListHandle>();
    render(<ReportSchedulesInlineList ref={ref} dataMartId='data-mart-1' />);

    fireEvent.click(screen.getByRole('button', { name: '+ Add trigger' }));

    await act(async () => {
      await ref.current?.persist('report-1');
    });

    expect(serviceMocks.createScheduledTrigger).toHaveBeenCalledWith(
      'data-mart-1',
      expect.objectContaining({ timeZone: 'UTC' })
    );
  });

  const loadTokyoTrigger = () => {
    serviceMocks.getScheduledTriggers.mockResolvedValue([
      {
        id: 'trigger-1',
        type: 'REPORT_RUN',
        cronExpression: '0 9 * * 1',
        timeZone: 'Asia/Tokyo',
        isActive: true,
        nextRunTimestamp: '2026-12-14T00:00:00.000Z',
        lastRunTimestamp: '2026-12-07T00:00:00.000Z',
        triggerConfig: { type: 'scheduled-report-run-config', reportId: 'report-1' },
      },
    ]);
  };

  const hintOf = async (label: string) => {
    const line = (await screen.findByText(label)).parentElement!;
    const trigger = line.querySelector('[data-slot="tooltip-trigger"]')!;
    fireEvent.focus(trigger);
    const text = (await screen.findByRole('tooltip')).textContent;
    fireEvent.blur(trigger);
    return text;
  };

  it("shows the run times in the schedule's saved time zone on hover", async () => {
    loadTokyoTrigger();
    render(<ReportSchedulesInlineList dataMartId='data-mart-1' reportId='report-1' />);

    expect(await hintOf('Next run:')).toBe('Dec 14, 2026, 09:00 AM GMT+9');
    expect(await hintOf('Last run:')).toBe('Dec 7, 2026, 09:00 AM GMT+9');
  });

  it('keeps the run times in the saved zone while a new zone is not saved', async () => {
    loadTokyoTrigger();
    const onDirty = vi.fn();
    render(
      <ReportSchedulesInlineList
        dataMartId='data-mart-1'
        reportId='report-1'
        onDirtyChange={onDirty}
      />
    );
    await screen.findByText('Next run:');

    fireEvent.click(screen.getByRole('combobox', { name: 'Timezone' }));
    fireEvent.click(await within(document.body).findByRole('option', { name: /Europe\/London/ }));

    expect(screen.getByRole('combobox', { name: 'Timezone', hidden: true })).toHaveTextContent(
      'Europe/London'
    );

    expect(onDirty).toHaveBeenLastCalledWith(true);
    expect(await hintOf('Next run:')).toBe('Dec 14, 2026, 09:00 AM GMT+9');
    expect(await hintOf('Last run:')).toBe('Dec 7, 2026, 09:00 AM GMT+9');
  });
});
