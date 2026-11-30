import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  HoverCardHeader,
  HoverCardHeaderText,
  HoverCardHeaderTitle,
  HoverCardHeaderDescription,
  HoverCardBody,
  HoverCardItem,
  HoverCardItemValue,
} from '@owox/ui/components/hover-card';
import { Tooltip, TooltipContent, TooltipTrigger } from '@owox/ui/components/tooltip';
import { useDataStorageHealthStatus } from '../../model/hooks/useDataStorageHealthStatus';
import {
  DataStorageHealthStatus,
  SETTING_UP_STATUS_LABEL,
  UNCONFIGURED_STATUS_LABEL,
} from '../../services/data-storage-health-status.service';
import type { StorageCredentialSummary } from '../../model/types';
import { credentialHealthMessage } from '../storage-credential-copy';
import { DataStorageHealthStatusView } from './DataStorageHealthStatusView';
import { DataStorageHealthDot } from './DataStorageHealthDot';

interface DataStorageHealthIndicatorProps {
  storageId: string;
  storageTitle?: string;
  /** The Storage's Credential as the member sees it; its state decides the failure copy. */
  credential?: StorageCredentialSummary | null;
  hovercardSide?: 'top' | 'right' | 'bottom' | 'left';
  variant?: 'default' | 'compact';
}

interface HealthStatusDisplayConfig {
  text: string;
  dotClass: string;
  ringClass: string;
}

// NOTE: `text` here is used for compact-variant tooltips only.
// DataStorageHealthStatusView renders its own labels for each state (non-compact variant).
// VALID/INVALID intentionally use different wording between tooltip and status view (pre-existing).
// TODO: migrate all state display strings to shared constants (following UNCONFIGURED_STATUS_LABEL)
//       so tooltip and status view always stay in sync.
const HEALTH_STATUS_CONFIG: Record<DataStorageHealthStatus, HealthStatusDisplayConfig> = {
  [DataStorageHealthStatus.VALID]: {
    text: 'Storage access is valid',
    dotClass: 'bg-green-500',
    ringClass: 'ring-green-500/50',
  },
  [DataStorageHealthStatus.INVALID]: {
    text: 'Storage access validation failed',
    dotClass: 'bg-red-500',
    ringClass: 'ring-red-500/50',
  },
  [DataStorageHealthStatus.UNCONFIGURED]: {
    text: UNCONFIGURED_STATUS_LABEL,
    dotClass: 'bg-neutral-400 dark:bg-neutral-500',
    ringClass: 'ring-neutral-400/50 dark:ring-neutral-500/50',
  },
  [DataStorageHealthStatus.REAUTH_REQUIRED]: {
    text: 'Reconnect the Credential',
    dotClass: 'bg-red-500',
    ringClass: 'ring-red-500/50',
  },
  [DataStorageHealthStatus.SETTING_UP]: {
    text: SETTING_UP_STATUS_LABEL,
    dotClass: 'bg-warning',
    ringClass: 'ring-warning/50',
  },
};
const HEALTH_STATUS_NOT_FETCHED: HealthStatusDisplayConfig = {
  text: 'Storage status not fetched yet',
  dotClass: 'bg-neutral-300 dark:bg-neutral-600',
  ringClass: 'ring-neutral-300/50 dark:ring-neutral-600/50',
};

const COMPACT_INVALID_STATUS_LABEL = 'Storage access failed. Check Storage settings.';
const COMPACT_REAUTH_REQUIRED_STATUS_LABEL = 'Reconnect the Credential';

function getTooltipText(params: {
  status: DataStorageHealthStatus;
  isLoading: boolean;
  credentialMessage?: string;
}): string {
  const { status, isLoading, credentialMessage } = params;

  if (isLoading) return 'Validating storage access...';
  const failed =
    status === DataStorageHealthStatus.INVALID ||
    status === DataStorageHealthStatus.REAUTH_REQUIRED;
  if (failed && credentialMessage) return credentialMessage;

  return HEALTH_STATUS_CONFIG[status].text;
}

function getCompactStatusMessage(
  status: DataStorageHealthStatus,
  errorMessage?: string,
  credentialMessage?: string
): string | undefined {
  const failed =
    status === DataStorageHealthStatus.INVALID ||
    status === DataStorageHealthStatus.REAUTH_REQUIRED;
  if (failed && credentialMessage) return credentialMessage;

  if (status === DataStorageHealthStatus.INVALID) {
    return COMPACT_INVALID_STATUS_LABEL;
  }

  if (status === DataStorageHealthStatus.REAUTH_REQUIRED) {
    return COMPACT_REAUTH_REQUIRED_STATUS_LABEL;
  }

  return errorMessage;
}

export function DataStorageHealthIndicator({
  storageId,
  storageTitle,
  credential,
  hovercardSide = 'bottom',
  variant = 'default',
}: DataStorageHealthIndicatorProps) {
  const { status, errorMessage, isLoading, isFetched } = useDataStorageHealthStatus(storageId);

  const { dotClass, ringClass } = isFetched
    ? HEALTH_STATUS_CONFIG[status]
    : HEALTH_STATUS_NOT_FETCHED;

  if (variant === 'compact') {
    return (
      <HoverCard>
        <HoverCardTrigger asChild>
          <div className='group inline-flex h-6 w-6 cursor-pointer items-center justify-center'>
            <Tooltip>
              <TooltipTrigger asChild>
                <DataStorageHealthDot
                  dotClass={dotClass}
                  ringClass={ringClass}
                  isLoading={isLoading}
                />
              </TooltipTrigger>

              <TooltipContent side='top' align='center'>
                {getTooltipText({
                  status,
                  isLoading,
                  credentialMessage: credentialHealthMessage(credential, true, status),
                })}
              </TooltipContent>
            </Tooltip>
          </div>
        </HoverCardTrigger>

        {isFetched && !isLoading && (
          <HoverCardContent side={hovercardSide} align='start'>
            <HoverCardHeader>
              <HoverCardHeaderText>
                <HoverCardHeaderTitle>{storageTitle ?? 'Storage Validation'}</HoverCardHeaderTitle>
                <HoverCardHeaderDescription>Storage validation result</HoverCardHeaderDescription>
              </HoverCardHeaderText>
            </HoverCardHeader>

            <HoverCardBody>
              <HoverCardItem>
                <HoverCardItemValue>
                  <DataStorageHealthStatusView
                    status={status}
                    errorMessage={getCompactStatusMessage(
                      status,
                      errorMessage,
                      credentialHealthMessage(credential, true, status)
                    )}
                  />
                </HoverCardItemValue>
              </HoverCardItem>
            </HoverCardBody>
          </HoverCardContent>
        )}
      </HoverCard>
    );
  }

  return (
    <DataStorageHealthStatusView
      status={status}
      errorMessage={
        status === DataStorageHealthStatus.INVALID ||
        status === DataStorageHealthStatus.REAUTH_REQUIRED
          ? (credentialHealthMessage(credential, false, status) ?? errorMessage)
          : errorMessage
      }
      isLoading={isLoading}
    />
  );
}
