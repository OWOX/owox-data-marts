import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { NotificationSettingsItem } from '../../types';
import { EditNotificationSheet } from './EditNotificationSheet';

vi.mock('../../hooks', () => ({
  useProjectMembers: () => ({ members: [], isLoading: false }),
  useTestWebhook: () => ({ testWebhook: vi.fn(), isTesting: false }),
}));
vi.mock('./form/GeneralSection', () => ({ GeneralSection: () => null }));
vi.mock('./selection/RecipientsSection', () => ({ RecipientsSection: () => null }));
vi.mock('./form/GroupingDelaySection', () => ({ GroupingDelaySection: () => null }));
vi.mock('./form/WebhookSection', () => ({
  WebhookSection: (props: { webhookUrl: string; onWebhookUrlChange: (url: string) => void }) => (
    <input
      aria-label='Webhook URL'
      value={props.webhookUrl}
      onChange={event => {
        props.onWebhookUrlChange(event.target.value);
      }}
    />
  ),
}));

const setting = {
  notificationType: 'FAILED_RUNS',
  enabled: true,
  receivers: [],
  webhookUrl: null,
  groupingDelayCron: '0 * * * *',
} as unknown as NotificationSettingsItem;

function renderSheet(link?: string | null) {
  return render(
    <EditNotificationSheet
      isOpen
      onClose={vi.fn()}
      setting={setting}
      projectId='p1'
      onSave={vi.fn()}
      link={link}
    />
  );
}

describe('EditNotificationSheet', () => {
  // An unchanged value can be the mask of a session that could not edit the settings.
  it.each([
    ['is not changed', '**********', undefined],
    ['is changed', 'https://hooks.example.com/new', 'https://hooks.example.com/new'],
    ['is cleared', '', null],
  ])('saves the webhook URL correctly when it %s', async (_, typed, saved) => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <EditNotificationSheet
        isOpen
        onClose={vi.fn()}
        setting={{ ...setting, webhookUrl: '**********' }}
        projectId='p1'
        onSave={onSave}
      />
    );

    fireEvent.change(screen.getByLabelText('Webhook URL'), { target: { value: typed } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    const request = onSave.mock.calls[0][1] as { webhookUrl?: string | null };
    expect(request.webhookUrl).toBe(saved);
  });

  it('shows Copy link only when it gets a link', () => {
    const { unmount } = renderSheet();
    expect(screen.queryByRole('button', { name: 'Copy link to this notification' })).toBeNull();
    unmount();

    renderSheet('https://app.test/ui/p1/notifications?notification=FAILED_RUNS');
    expect(
      screen.getByRole('button', { name: 'Copy link to this notification' })
    ).toBeInTheDocument();
  });
});
