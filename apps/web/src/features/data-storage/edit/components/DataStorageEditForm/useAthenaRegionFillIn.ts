import { useCallback, useEffect, useRef, useState } from 'react';
import { useWatch, type UseFormReturn } from 'react-hook-form';
import { useDebounce } from '../../../../../hooks/useDebounce';
import { dataStorageApiService } from '../../../shared/api';
import { normalizeRegion } from '../../../shared';
import type { DataStorageFormData } from '../../../shared/types/data-storage.schema.ts';

// A fill-in is not the member's change, so it does not make the form dirty.
const FILL_IN = { shouldDirty: false, shouldValidate: true } as const;

export function useAthenaRegionFillIn(
  form: UseFormReturn<DataStorageFormData>,
  storageId: string | undefined,
  // The Storage still uses its saved key: the lookup then needs no Credential.
  usesSavedKey = false
) {
  const { control, getValues, setValue } = form;
  const pickedCredentialId = useWatch({ control, name: 'reusableCredentialId' }) || null;
  const credentialId = pickedCredentialId ?? (usesSavedKey ? 'saved-key' : null);
  // The Region depends on the bucket name only; the backend cuts the folder off too.
  const typedBucket = (useWatch({ control, name: 'config.outputBucket' }) || '')
    .trim()
    .split('/')[0];
  const region = useWatch({ control, name: 'config.region' }) || '';
  const bucket = useDebounce(typedBucket, 500);

  const key = `${storageId ?? ''}:${credentialId ?? ''}:${bucket}`;
  const [answer, setAnswer] = useState<{ key: string; region: string } | null>(null);

  useEffect(() => {
    if (!storageId || !credentialId || !bucket) return;
    let cancelled = false;
    const controller = new AbortController();
    dataStorageApiService
      .listStorageLocations(storageId, bucket, pickedCredentialId ?? undefined, {
        signal: controller.signal,
        skipLoadingIndicator: true,
      })
      .then(summary => {
        if (!cancelled && summary.suggestedLocation) {
          setAnswer({ key, region: normalizeRegion(summary.suggestedLocation) });
        }
      })
      .catch(() => {
        // An error gives no hint and no note.
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [storageId, credentialId, pickedCredentialId, bucket, key]);

  // An old answer is never used, and the hint waits for the typed bucket to settle.
  const suggested = answer?.key === key && typedBucket === bucket ? answer.region : '';

  // The value the form wrote itself; a member change or a saved value is never here.
  const fill = useRef<string | undefined>(undefined);

  // A fill-in belongs to the old Credential or bucket, so clear it and fill in again.
  // It goes at once, not after the debounce: a save must not send the old bucket's Region.
  const previous = useRef({ credentialId, typedBucket });
  useEffect(() => {
    if (
      previous.current.credentialId === credentialId &&
      previous.current.typedBucket === typedBucket
    ) {
      return;
    }
    previous.current = { credentialId, typedBucket };
    if (fill.current && getValues('config.region') === fill.current) {
      setValue('config.region', '', { shouldDirty: false });
    }
    fill.current = undefined;
  }, [credentialId, typedBucket, getValues, setValue]);

  useEffect(() => {
    if (!suggested) return;
    const current = getValues('config.region');
    if (current && current !== fill.current) return;
    fill.current = suggested;
    setValue('config.region', suggested, FILL_IN);
  }, [suggested, getValues, setValue]);

  const isFillIn = Boolean(region) && region === fill.current;
  return {
    regionHint:
      suggested && isFillIn && region === suggested
        ? `Output Bucket ${bucket} is in ${suggested}.`
        : null,
    // A saved or chosen Region that differs from the answer gets a note, not a fill-in.
    regionNote:
      suggested && region && region !== suggested && !isFillIn
        ? { value: suggested, bucket }
        : null,
    onRegionChange: useCallback(() => {
      fill.current = undefined;
    }, []),
  };
}
