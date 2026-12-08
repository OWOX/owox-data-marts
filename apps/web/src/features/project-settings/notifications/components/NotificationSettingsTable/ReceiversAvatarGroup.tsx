import { AlertTriangle } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@owox/ui/components/tooltip';
import { NOTIFICATIONS_DISABLED_HINT, type ReceiverInfo } from '../../types';
import { UserAvatarGroup } from '../../../../../shared/components/UserAvatarGroup';
import type { UserProjection } from '../../../../../shared/types';

interface ReceiversAvatarGroupProps {
  receivers: ReceiverInfo[];
  maxDisplay?: number;
}

function toUserProjection(receiver: ReceiverInfo): UserProjection {
  return {
    userId: receiver.userId,
    email: receiver.email,
    fullName: receiver.displayName ?? null,
    avatar: receiver.avatarUrl ?? null,
  };
}

export function ReceiversAvatarGroup({ receivers, maxDisplay = 5 }: ReceiversAvatarGroupProps) {
  const receiverMap = new Map(receivers.map(r => [r.userId, r]));

  return (
    <UserAvatarGroup
      users={receivers.map(toUserProjection)}
      maxDisplay={maxDisplay}
      renderBadge={user => {
        const receiver = receiverMap.get(user.userId);
        if (!receiver?.hasNotificationsEnabled) {
          return (
            <Tooltip>
              {/* asChild keeps the badge a div, so a click still opens the edit sheet through the row */}
              <TooltipTrigger asChild>
                <div
                  role='img'
                  aria-label={NOTIFICATIONS_DISABLED_HINT}
                  className='absolute -top-1 -right-1 z-10 flex h-4 w-4 items-center justify-center rounded-full bg-yellow-500'
                >
                  <AlertTriangle className='h-2.5 w-2.5 text-white' />
                </div>
              </TooltipTrigger>
              <TooltipContent>{NOTIFICATIONS_DISABLED_HINT}</TooltipContent>
            </Tooltip>
          );
        }
        return null;
      }}
    />
  );
}
