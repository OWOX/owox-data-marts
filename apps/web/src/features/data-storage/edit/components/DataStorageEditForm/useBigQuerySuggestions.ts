import { useEffect, useState } from 'react';
import { dataStorageApiService } from '../../../shared/api';
import type { StorageLocationSummaryDto, StorageNamespaceNodeDto } from '../../../shared/api/types';

interface ErrorWithResponse {
  response?: { data?: { message?: string } };
}

interface ProjectsResult {
  projects: StorageNamespaceNodeDto[] | null;
  loading: boolean;
  failed: boolean;
  error: string | null;
}

export function useBigQueryProjects(
  storageId: string | undefined,
  credentialId: string | null
): ProjectsResult {
  const key = `${storageId ?? ''}:${credentialId ?? ''}`;
  // The key is stored with the result, so an answer for another input is never returned.
  const [state, setState] = useState<{ key: string; result: ProjectsResult } | null>(null);

  useEffect(() => {
    if (!storageId || !credentialId) return;
    let cancelled = false;
    const controller = new AbortController();
    const request = { signal: controller.signal, skipLoadingIndicator: true };
    const done = (result: ProjectsResult) => {
      if (!cancelled) setState({ key, result });
    };
    dataStorageApiService
      .listStorageNamespaces(storageId, credentialId, request)
      .then(projects => {
        done({ projects, loading: false, failed: false, error: null });
      })
      .catch((err: unknown) => {
        const message = (err as ErrorWithResponse | null)?.response?.data?.message;
        done({ projects: null, loading: false, failed: true, error: message ?? null });
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [storageId, credentialId, key]);

  if (state?.key === key) return state.result;
  return {
    projects: null,
    loading: Boolean(storageId && credentialId),
    failed: false,
    error: null,
  };
}

export function useBigQueryLocationSummary(
  storageId: string | undefined,
  credentialId: string | null,
  projectId: string
): StorageLocationSummaryDto | null {
  const key = `${storageId ?? ''}:${credentialId ?? ''}:${projectId}`;
  const [state, setState] = useState<{ key: string; summary: StorageLocationSummaryDto } | null>(
    null
  );

  useEffect(() => {
    if (!storageId || !credentialId || !projectId) return;
    let cancelled = false;
    const controller = new AbortController();
    const request = { signal: controller.signal, skipLoadingIndicator: true };
    dataStorageApiService
      .listStorageLocations(storageId, projectId, credentialId, request)
      .then(summary => {
        if (!cancelled) setState({ key, summary });
      })
      .catch(() => {
        // An error gives no summary.
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [storageId, credentialId, projectId, key]);

  return state?.key === key ? state.summary : null;
}
