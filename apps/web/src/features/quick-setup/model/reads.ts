import { useEffect, useState } from 'react';
import { apiErrorMessage } from '../../../app/api/extract-api-error.util';
import type { QuickSetupApi } from './api';
import { otherConnectorSchedule } from './recheck';
import type { DeliveryKind } from './types';

export interface Read<T> {
  data?: T;
  error?: string;
}

/** Reads once per key; nothing is read while there is no read */
function useRead<T>(read: (() => Promise<T>) | undefined, key: string, failed: string): Read<T> {
  const [state, setState] = useState<Read<T>>({});
  useEffect(() => {
    if (!read) return;
    let active = true;
    read().then(
      data => {
        if (active) setState({ data });
      },
      (e: unknown) => {
        if (active) setState({ error: apiErrorMessage(e, failed) });
      }
    );
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key names what is read
  }, [key]);
  return state;
}

export const useDataMart = (api: QuickSetupApi, dataMartId?: string) =>
  useRead(
    dataMartId ? () => api.getDataMart(dataMartId) : undefined,
    dataMartId ?? '',
    'Could not load the Data Mart'
  );

/** The names of the destinations by kind; a destination that cannot be read has none */
export function useDestinationNames(
  api: QuickSetupApi,
  kinds: DeliveryKind[],
  destinationIds: Partial<Record<DeliveryKind, string>>
) {
  return useRead(
    async () => {
      const names: Partial<Record<DeliveryKind, string>> = {};
      await Promise.all(
        kinds.map(async kind => {
          const id = destinationIds[kind];
          if (!id) return;
          names[kind] = await api.getDestination(id).then(
            d => d.title,
            () => undefined
          );
        })
      );
      return names;
    },
    kinds.map(k => destinationIds[k] ?? '').join(','),
    'Could not load the destinations'
  );
}

/** A connector schedule the Data Mart already has, or null without one */
export const useConnectorSchedule = (
  api: QuickSetupApi,
  dataMartId: string | undefined,
  ownTriggerIds: string[]
) =>
  useRead(
    dataMartId
      ? async () =>
          otherConnectorSchedule(await api.listTriggers(dataMartId), ownTriggerIds) ?? null
      : undefined,
    dataMartId ?? '',
    'Could not load the schedules'
  );
