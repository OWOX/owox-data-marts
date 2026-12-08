import { useEffect, useState } from 'react';
import { dataStorageApiService } from '../../../shared/api';
import type { StorageLocationSummaryDto, StorageNamespaceNodeDto } from '../../../shared/api/types';

interface ErrorWithResponse {
  response?: { data?: { message?: string } };
}

export function useBigQueryProjects(storageId: string | undefined, credentialId: string | null) {
  const [state, setState] = useState<{
    projects: StorageNamespaceNodeDto[] | null;
    loading: boolean;
    error: string | null;
  }>({ projects: null, loading: false, error: null });

  useEffect(() => {
    if (!storageId || !credentialId) {
      setState({ projects: null, loading: false, error: null });
      return;
    }
    let cancelled = false;
    setState({ projects: null, loading: true, error: null });
    dataStorageApiService
      .listStorageNamespaces(storageId, credentialId)
      .then(projects => {
        if (!cancelled) setState({ projects, loading: false, error: null });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message = (err as ErrorWithResponse | null)?.response?.data?.message;
        setState({ projects: null, loading: false, error: message ?? null });
      });
    return () => {
      cancelled = true;
    };
  }, [storageId, credentialId]);

  return state;
}

export function useBigQueryLocationSummary(
  storageId: string | undefined,
  credentialId: string | null,
  projectId: string
): StorageLocationSummaryDto | null {
  const [summary, setSummary] = useState<StorageLocationSummaryDto | null>(null);

  useEffect(() => {
    setSummary(null);
    if (!storageId || !credentialId || !projectId) return;
    let cancelled = false;
    dataStorageApiService
      .listStorageLocations(storageId, projectId, credentialId)
      .then(result => {
        if (!cancelled) setSummary(result);
      })
      .catch(() => {
        if (!cancelled) setSummary(null);
      });
    return () => {
      cancelled = true;
    };
  }, [storageId, credentialId, projectId]);

  return summary;
}
