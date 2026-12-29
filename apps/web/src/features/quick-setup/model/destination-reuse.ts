import { useCallback, useEffect, useState } from 'react';
import { z } from 'zod';
import { apiErrorMessage } from '../../../app/api/extract-api-error.util';
import {
  DataDestinationCredentialsType,
  DataDestinationType,
} from '../../data-destination/shared/enums';
import type { DataDestinationResponseDto } from '../../data-destination/shared/services/types';
import type { QuickSetupApi } from './api';
import {
  isAiKind,
  type DeliveryKind,
  type DestinationKind,
  type QuickSetupGoal,
  type QuickSetupIds,
} from './types';

export const DESTINATION_TYPE: Record<DeliveryKind, DataDestinationType> = {
  'google-sheets': DataDestinationType.GOOGLE_SHEETS,
  'looker-studio': DataDestinationType.LOOKER_STUDIO,
  excel: DataDestinationType.EXCEL,
  email: DataDestinationType.EMAIL,
  slack: DataDestinationType.SLACK,
  'ms-teams': DataDestinationType.MS_TEAMS,
  'google-chat': DataDestinationType.GOOGLE_CHAT,
};

export function addressesOf(kind: DestinationKind, goal: QuickSetupGoal): string[] | undefined {
  if (kind === 'email') return goal.recipients;
  if (kind === 'slack' || kind === 'ms-teams') {
    const address = goal.channelAddresses?.[kind];
    return address ? [address] : undefined;
  }
  if (kind === 'google-chat' && goal.googleChatMode === 'email') {
    const address = goal.channelAddresses?.['google-chat'];
    return address ? [address] : undefined;
  }
  return undefined;
}

const normalized = (addresses: string[]) =>
  addresses
    .map(a => a.trim().toLowerCase())
    .sort()
    .join(',');

function canCreateSpreadsheet(d: DataDestinationResponseDto): boolean {
  const credential = d.reusableCredential;
  if (credential?.state !== 'ready') return false;
  return credential.definitionId !== 'google-service-account' || !!d.config?.folderId;
}

/** Admins list every destination, so one they neither own nor got shared is not theirs to reuse */
export const usableBy = (d: DataDestinationResponseDto, userId: string) =>
  d.availableForUse === true ||
  d.availableForMaintenance === true ||
  (d.ownerUsers ?? []).some(u => u.userId === userId);

export function findReusableDestination(
  kind: DeliveryKind,
  goal: QuickSetupGoal,
  destinations: DataDestinationResponseDto[],
  userId: string
): DataDestinationResponseDto | undefined {
  const ofType = destinations.filter(d => d.type === DESTINATION_TYPE[kind] && usableBy(d, userId));
  switch (kind) {
    case 'looker-studio':
      return ofType[0];
    case 'google-sheets':
      return ofType.find(canCreateSpreadsheet);
    default: {
      const addresses = addressesOf(kind, goal);
      if (!addresses?.length) return undefined;
      return ofType.find(
        d =>
          d.credentials?.type === DataDestinationCredentialsType.EMAIL_CREDENTIALS &&
          normalized(d.credentials.to) === normalized(addresses)
      );
    }
  }
}

export const isEmail = (value: string) => z.email().safeParse(value).success;

const emailTo = (d: DataDestinationResponseDto) =>
  d.credentials?.type === DataDestinationCredentialsType.EMAIL_CREDENTIALS
    ? d.credentials.to
    : undefined;
const sendsTo = (to: string[], email: string) =>
  to.some(a => a.trim().toLowerCase() === email.trim().toLowerCase());

/** The only Email destination; among several, the one sent to the user alone, then any sent to them */
export function defaultEmailDestination(
  destinations: DataDestinationResponseDto[],
  userId: string,
  email?: string
): DataDestinationResponseDto | undefined {
  const list = destinations.filter(
    d => d.type === DataDestinationType.EMAIL && usableBy(d, userId) && emailTo(d)?.length
  );
  if (list.length === 1) return list[0];
  if (!email) return undefined;
  const mine = list.filter(d => sendsTo(emailTo(d) ?? [], email));
  return mine.find(d => emailTo(d)?.length === 1) ?? mine[0];
}

/** Email without recipients of its own goes where the default Email destination sends, else to the user */
export function withDefaultRecipients(
  goal: QuickSetupGoal,
  email: string | undefined,
  destinations: DataDestinationResponseDto[] | undefined,
  userId: string
): QuickSetupGoal {
  if (goal.recipients?.length || !goal.destinationKinds.includes('email') || !destinations) {
    return goal;
  }
  const existing = defaultEmailDestination(destinations, userId, email);
  const to = (existing && emailTo(existing)) ?? (email ? [email] : undefined);
  return to ? { ...goal, recipients: to } : goal;
}

export const sheetsDestinationId = (
  goal: QuickSetupGoal,
  ids: QuickSetupIds,
  destinations: DataDestinationResponseDto[] | undefined,
  userId: string
) =>
  ids.destinationIds['google-sheets'] ??
  (destinations && findReusableDestination('google-sheets', goal, destinations, userId)?.id);

/** Whether every destination has what it needs without asking; undefined until the destinations are listed */
export function destinationsReady(
  goal: QuickSetupGoal,
  ids: QuickSetupIds,
  destinations: DataDestinationResponseDto[] | undefined,
  userId: string,
  email?: string
): boolean | undefined {
  const ready = goal.destinationKinds.map(kind => {
    // Reports that would go to other people are confirmed in the step first
    if (kind === 'email' && !goal.recipients?.length) {
      if (!destinations) return undefined;
      const existing = defaultEmailDestination(destinations, userId, email);
      // Ready without asking only when the reports go to the user alone
      const to = existing ? (emailTo(existing) ?? []) : [email ?? ''];
      return !!email && to.length === 1 && sendsTo(to, email) && isEmail(email);
    }
    if (kind === 'looker-studio' || kind === 'excel' || isAiKind(kind)) return true;
    if (kind === 'google-sheets') {
      const id = sheetsDestinationId(goal, ids, destinations, userId);
      return id || destinations ? !!id : undefined;
    }
    if (kind === 'google-chat' && goal.googleChatMode === 'webhook') {
      return !!(ids.credentialIds[kind] ?? ids.destinationIds[kind]);
    }
    const addresses = addressesOf(kind, goal);
    return !!addresses?.length && addresses.every(isEmail);
  });
  if (ready.includes(false)) return false;
  return ready.includes(undefined) ? undefined : true;
}

export interface DestinationList {
  listed?: DataDestinationResponseDto[];
  error?: string;
  /** Lists again after an error */
  retry: () => void;
  /** Lists again, as destinations may have been created since */
  reload: () => void;
}

/** The project's destinations, listed once they are needed */
export function useDestinationList(api: QuickSetupApi, needed: boolean): DestinationList {
  const [list, setList] = useState<Omit<DestinationList, 'retry' | 'reload'>>({});
  const listed = !!list.listed;
  const failed = !!list.error;
  useEffect(() => {
    if (!needed || listed || failed) return;
    let active = true;
    api.listDestinations().then(
      rows => {
        if (active) setList({ listed: rows });
      },
      (e: unknown) => {
        if (active) setList({ error: apiErrorMessage(e, 'Could not load your destinations') });
      }
    );
    return () => {
      active = false;
    };
  }, [api, needed, listed, failed]);
  const retry = useCallback(() => {
    setList(l => (l.error ? {} : l));
  }, []);
  const reload = useCallback(() => {
    setList({});
  }, []);
  return { ...list, retry, reload };
}
