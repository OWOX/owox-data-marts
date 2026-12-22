import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { QuickSetupApi } from '../model/api';
import type { QuickSetupGoal } from '../model/types';
import { DestinationsSummary, ScheduleSummary } from './StepSummary';

const goal = (extra: Partial<QuickSetupGoal> = {}): QuickSetupGoal => ({
  sourceKind: 'connector',
  storageId: 's1',
  destinationKinds: ['email', 'slack'],
  recipients: ['a@x.com', 'b@x.com'],
  channelAddresses: { slack: 'team@x.slack.com' },
  ...extra,
});

describe('step summaries', () => {
  it('shows each destination by its name with where it sends, and opens the step on a click', async () => {
    const onOpen = vi.fn();
    const api = {
      getDestination: vi.fn().mockResolvedValue({ title: 'Marketing team' }),
    } as unknown as QuickSetupApi;
    render(
      <DestinationsSummary
        api={api}
        goal={goal()}
        destinationIds={{ email: 'd1' }}
        onOpen={onOpen}
      />
    );

    expect(await screen.findByText('Marketing team')).toBeTruthy();
    expect(screen.getByText('a@x.com, b@x.com')).toBeTruthy();
    expect(screen.getByText('team@x.slack.com')).toBeTruthy();
    expect(screen.queryByText('Destination')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Change Slack' }));
    expect(onOpen).toHaveBeenCalled();
  });

  it('describes each schedule in words with its time zone', () => {
    render(
      <ScheduleSummary
        goal={goal({ schedules: [{ cron: '0 9 * * *', timezone: 'Europe/Kyiv', enabled: true }] })}
      />
    );

    expect(screen.getByText('Daily at 09:00')).toBeTruthy();
    expect(screen.getByText('Europe/Kyiv')).toBeTruthy();
  });

  it('says nothing runs on its own without schedules', () => {
    render(<ScheduleSummary goal={goal({ schedules: [] })} />);

    expect(screen.getByText('Runs only when you start it')).toBeTruthy();
  });
});
