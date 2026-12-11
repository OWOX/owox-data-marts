import { useCallback, useEffect, useRef, useState } from 'react';
import { useWatch, type UseFormReturn } from 'react-hook-form';
import { useDebounce } from '../../../../../hooks/useDebounce';
import { dataStorageApiService } from '../../../shared/api';
import type { StorageWarehouseDto } from '../../../shared/api/types';
import type { DataStorageFormData } from '../../../shared/types/data-storage.schema.ts';

// A fill-in is not the member's change, so it does not make the form dirty.
const FILL_IN = { shouldDirty: false, shouldValidate: true } as const;
const HOST_SHAPE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

interface ErrorWithResponse {
  response?: { data?: { message?: string } };
}

interface WarehousesResult {
  warehouses: StorageWarehouseDto[] | null;
  loading: boolean;
  failed: boolean;
  error: string | null;
}

export function useDatabricksWarehouses(
  form: UseFormReturn<DataStorageFormData>,
  storageId: string | undefined
) {
  const { control, getValues, setValue } = form;
  const credentialId = useWatch({ control, name: 'reusableCredentialId' }) || null;
  const typedHost = (useWatch({ control, name: 'config.host' }) || '').trim();
  const host = useDebounce(typedHost, 500);
  const canLoad = Boolean(storageId && credentialId && HOST_SHAPE.test(host));
  // Follows the typed Host, so the loading line starts and stops at once, not after the debounce.
  const pending = Boolean(storageId && credentialId && HOST_SHAPE.test(typedHost));

  const key = `${storageId ?? ''}:${credentialId ?? ''}:${host}`;
  // The key is stored with the result, so an answer for another input is never used.
  const [state, setState] = useState<{ key: string; result: WarehousesResult } | null>(null);
  // An input change drops the stored result, so a return to an earlier input waits for a new answer.
  if (state && state.key !== key) setState(null);

  useEffect(() => {
    if (!storageId || !credentialId || !canLoad) return;
    let cancelled = false;
    const controller = new AbortController();
    const done = (result: WarehousesResult) => {
      if (!cancelled) setState({ key, result });
    };
    dataStorageApiService
      .listStorageWarehouses(storageId, host, credentialId, {
        signal: controller.signal,
        skipLoadingIndicator: true,
      })
      .then(warehouses => {
        done({ warehouses, loading: false, failed: false, error: null });
      })
      .catch((err: unknown) => {
        const message = (err as ErrorWithResponse | null)?.response?.data?.message;
        done({ warehouses: null, loading: false, failed: true, error: message ?? null });
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [storageId, credentialId, host, canLoad, key]);

  // While the Host is typed, the answer for the old Host is not used.
  const result: WarehousesResult =
    canLoad && typedHost === host && state?.key === key
      ? state.result
      : { warehouses: null, loading: pending, failed: false, error: null };

  // The value the form wrote itself; a member change or a saved value is never here.
  const fill = useRef<string | undefined>(undefined);

  // A fill-in belongs to the old Credential or Host, so clear it.
  // It watches the typed Host, not the debounced one, so the old path is gone at once.
  const previous = useRef({ credentialId, typedHost });
  useEffect(() => {
    if (previous.current.credentialId === credentialId && previous.current.typedHost === typedHost)
      return;
    previous.current = { credentialId, typedHost };
    if (fill.current && getValues('config.httpPath') === fill.current) {
      setValue('config.httpPath', '', { shouldDirty: false });
    }
    fill.current = undefined;
  }, [credentialId, typedHost, getValues, setValue]);

  const only = result.warehouses?.length === 1 ? result.warehouses[0].httpPath : '';
  useEffect(() => {
    if (!only || getValues('config.httpPath')) return;
    fill.current = only;
    setValue('config.httpPath', only, FILL_IN);
  }, [only, getValues, setValue]);

  return {
    ...result,
    onHttpPathChange: useCallback(() => {
      fill.current = undefined;
    }, []),
  };
}
