import { useCallback, useEffect, useReducer, useState } from 'react';
import { apiErrorMessage } from '../../../app/api/extract-api-error.util';
import { useFlags } from '../../../app/store/hooks';
import { checkVisible } from '../../../utils/check-visible';
import type { OwoxStorageLocation } from '../../data-storage/shared/api/types/response/data-storage.response.dto';
import { useDuckDbStorageEnabled } from '../../data-storage/shared/hooks/useDuckDbStorageEnabled';
import { useDataStorage } from '../../data-storage/shared/model/hooks/useDataStorage';
import { DataStorageType } from '../../data-storage/shared/model/types/data-storage-type.enum';
import {
  DataStorageHealthStatus,
  fetchAndCacheDataStorageHealthStatus,
  getCachedDataStorageHealthStatus,
  invalidateDataStorageHealthStatus,
  subscribeToDataStorageHealthStatusUpdates,
} from '../../data-storage/shared/services/data-storage-health-status.service';

/** A storage of the project, or OWOX Storage that the setup creates */
export interface StorageChoice {
  /** null: OWOX Storage that does not exist yet */
  id: string | null;
  type: DataStorageType;
  title: string;
  owox: boolean;
  location?: OwoxStorageLocation;
}

export const OWOX_LOCATIONS: OwoxStorageLocation[] = ['US', 'EU'];

export const NEW_OWOX_STORAGE: StorageChoice = {
  id: null,
  type: DataStorageType.GOOGLE_BIGQUERY,
  title: 'OWOX Storage',
  owox: true,
};

export type DefinitionKind = 'table' | 'view' | 'pattern' | 'sql';

/** What existing data in a storage can be read as: DuckDB has no table patterns, legacy BigQuery runs SQL only */
export function definitionKinds(type: DataStorageType): DefinitionKind[] {
  if (type === DataStorageType.LEGACY_GOOGLE_BIGQUERY) return ['sql'];
  if (type === DataStorageType.DUCKDB) return ['table', 'view', 'sql'];
  return ['table', 'view', 'pattern', 'sql'];
}

const lastStatus = new Map<string, DataStorageHealthStatus>();

/**
 * A storage's access status, the last one known while it is checked again: a recheck before a
 * save must not make the step forget the storage was ready and swap its form for a loader
 */
function knownStatus(id: string) {
  const status = getCachedDataStorageHealthStatus(id)?.status;
  if (status) lastStatus.set(id, status);
  return status ?? lastStatus.get(id);
}

/** A storage whose settings were just saved: its old status is not kept while it is checked again */
export function forgetStorageStatus(id: string) {
  lastStatus.delete(id);
  invalidateDataStorageHealthStatus(id);
}

/** One storage's access status, read again whenever it is invalidated */
export function useStorageStatus(id: string | undefined) {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => subscribeToDataStorageHealthStatusUpdates(rerender), []);
  const cached = id ? getCachedDataStorageHealthStatus(id)?.status : undefined;
  useEffect(() => {
    if (id && !cached) fetchAndCacheDataStorageHealthStatus(id);
  }, [id, cached]);
  return id ? knownStatus(id) : undefined;
}

const LAST_STORAGE_KEY = 'quick-setup:last-storage';

const lastStorageId = () => {
  try {
    return localStorage.getItem(LAST_STORAGE_KEY);
  } catch {
    return null;
  }
};

/** Remembers the storage a setup used, to suggest it next time */
export function rememberStorage(id: string) {
  try {
    localStorage.setItem(LAST_STORAGE_KEY, id);
  } catch {
    /* ignore */
  }
}

/** The project's storages with their access status, the same list as in Storages */
export function useProjectStorages() {
  const { dataStorages, fetchDataStorages } = useDataStorage();
  const { flags } = useFlags();
  const duckDbEnabled = useDuckDbStorageEnabled();
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string>();
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  // A failed list is not an empty project: nothing is created for it until it loads
  const load = useCallback(() => {
    setError(undefined);
    fetchDataStorages().then(
      () => {
        setLoaded(true);
      },
      (e: unknown) => {
        setError(apiErrorMessage(e, 'Could not load your storages'));
      }
    );
  }, [fetchDataStorages]);
  useEffect(load, [load]);
  useEffect(() => subscribeToDataStorageHealthStatusUpdates(rerender), []);
  useEffect(() => {
    dataStorages.forEach(s => {
      fetchAndCacheDataStorageHealthStatus(s.id);
    });
  }, [dataStorages]);

  const statusOf = (id: string | null) => (id ? knownStatus(id) : DataStorageHealthStatus.VALID);
  // Health statuses arrive one by one, so the order and the default must not depend on them
  const used = (s: (typeof dataStorages)[number]) =>
    s.publishedDataMartsCount + s.draftDataMartsCount;
  const storages: StorageChoice[] = dataStorages
    // Legacy BigQuery storages belong to the old extension and are not offered here
    .filter(s => s.type !== DataStorageType.LEGACY_GOOGLE_BIGQUERY)
    .filter(s => duckDbEnabled || s.type !== DataStorageType.DUCKDB)
    .sort((a, b) => used(b) - used(a))
    .map(s => ({
      id: s.id,
      type: s.type,
      title: s.title,
      owox: Boolean(s.owoxStorage),
      location: s.owoxStorage?.location,
    }));
  const owox = storages.find(s => s.owox);
  const owoxLocations = OWOX_LOCATIONS.filter(l => !storages.some(s => s.owox && s.location === l));
  const offersNewOwox = checkVisible('OWOX_STORAGE_ENABLED', 'true', flags) && !owox;

  return {
    // The first load only: a refresh keeps the step on screen
    loaded,
    /** Why the first load failed */
    error,
    /** Loads the list again after an error */
    retry: load,
    storages,
    /** Storages a connector loads into */
    connectorStorages: offersNewOwox ? [NEW_OWOX_STORAGE, ...storages] : storages,
    /** The storage last picked here, else the one most Data Marts use, wins over a new OWOX Storage */
    suggested:
      storages.find(s => s.id === lastStorageId()) ??
      storages.at(0) ??
      (offersNewOwox ? NEW_OWOX_STORAGE : null),
    /** A new OWOX Storage is offered only while the project has none */
    offersNewOwox,
    /** Locations a new OWOX Storage can still take */
    owoxLocations,
    statusOf,
    refresh: fetchDataStorages,
  };
}
