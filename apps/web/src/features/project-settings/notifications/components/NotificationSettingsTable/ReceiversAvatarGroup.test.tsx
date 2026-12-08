import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { NOTIFICATIONS_DISABLED_HINT, type ReceiverInfo } from '../../types';
import { ReceiversAvatarGroup } from './ReceiversAvatarGroup';

const receiver = (
  userId: string,
  displayName: string,
  hasNotificationsEnabled: boolean
): ReceiverInfo => ({
  userId,
  email: `${userId}@example.com`,
  displayName,
  hasNotificationsEnabled,
});

const on = (userId: string, displayName: string) => receiver(userId, displayName, true);
const off = (userId: string, displayName: string) => receiver(userId, displayName, false);

describe('ReceiversAvatarGroup', () => {
  it('explains the badge when the user hovers it', async () => {
    render(<ReceiversAvatarGroup receivers={[on('u1', 'Olena'), off('u2', 'Marco')]} />);
    fireEvent.pointerMove(screen.getByRole('img', { name: NOTIFICATIONS_DISABLED_HINT }), {
      pointerType: 'mouse',
    });
    expect(await screen.findByRole('tooltip')).toHaveTextContent(NOTIFICATIONS_DISABLED_HINT);
  });

  it('shows the badge on a hidden recipient in the "+N" list', async () => {
    // 7 receivers, default maxDisplay 5: u2 visible and off, u7 hidden and off.
    const sevenReceivers = [
      on('u1', 'Olena'),
      off('u2', 'Marco'),
      on('u3', 'Ivan'),
      on('u4', 'Anna'),
      on('u5', 'Petro'),
      on('u6', 'Sofia'),
      off('u7', 'Taras'),
    ];
    render(<ReceiversAvatarGroup receivers={sevenReceivers} />);
    expect(screen.getAllByRole('img', { name: NOTIFICATIONS_DISABLED_HINT })).toHaveLength(1);
    fireEvent.pointerEnter(screen.getByText('+2'), { pointerType: 'mouse' });
    await waitFor(
      () => {
        expect(screen.getAllByRole('img', { name: NOTIFICATIONS_DISABLED_HINT })).toHaveLength(2);
      },
      { timeout: 2000 }
    );
    fireEvent.pointerMove(screen.getAllByRole('img', { name: NOTIFICATIONS_DISABLED_HINT })[1], {
      pointerType: 'mouse',
    });
    expect(await screen.findByRole('tooltip')).toHaveTextContent(NOTIFICATIONS_DISABLED_HINT);
  });

  it('shows no badge when every recipient gets notifications', () => {
    render(<ReceiversAvatarGroup receivers={[on('u1', 'Olena'), on('u2', 'Marco')]} />);
    expect(screen.queryByRole('img', { name: NOTIFICATIONS_DISABLED_HINT })).toBeNull();
  });
});
