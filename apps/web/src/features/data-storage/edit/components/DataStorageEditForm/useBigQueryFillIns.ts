import { useCallback, useEffect, useRef, useState } from 'react';
import { useWatch, type UseFormReturn } from 'react-hook-form';
import type { GoogleBigQueryFormData } from '../../../shared';
import { locationSuggestion, projectFillIn } from './bigquery-suggestions';
import { useBigQueryLocationSummary, useBigQueryProjects } from './useBigQuerySuggestions';

export interface BigQueryFillState {
  hasFillIn: boolean;
  projectIdSource: 'picked' | 'auto' | 'typed' | null;
  locationSource: 'suggested_kept' | 'suggested_changed' | 'manual' | null;
}

// A fill-in is not the member's change, so it does not make the form dirty.
const FILL_IN = { shouldDirty: false, shouldValidate: true } as const;

export function useBigQueryFillIns(
  form: UseFormReturn<GoogleBigQueryFormData>,
  storageId: string | undefined,
  onFillStateChange?: (state: BigQueryFillState) => void
) {
  const { control, getValues, setValue } = form;
  const credentialId = useWatch({ control, name: 'reusableCredentialId' }) || null;
  const projectId = useWatch({ control, name: 'config.projectId' }) || '';
  const location = useWatch({ control, name: 'config.location' }) || '';

  const projectList = useBigQueryProjects(storageId, credentialId);
  const summary = useBigQueryLocationSummary(storageId, credentialId, projectId);
  const projectFill = projectList.projects ? projectFillIn(projectList.projects) : null;
  const suggestion = summary ? locationSuggestion(summary) : null;

  // The values the form wrote itself; a member change or a saved value is never here.
  const fills = useRef<{ projectId?: string; location?: string }>({});
  const [projectIdSource, setProjectIdSource] =
    useState<BigQueryFillState['projectIdSource']>(null);
  const [locationSet, setLocationSet] = useState(false);
  // A suggestion counts only once the member saw it: as a fill-in or as the note.
  const [suggestionShown, setSuggestionShown] = useState(false);

  // A Location fill-in belongs to the old Credential or project, so clear it and fill in again.
  const clearLocationFillIn = useCallback(() => {
    if (fills.current.location && getValues('config.location') === fills.current.location) {
      setValue('config.location', '', { shouldDirty: false });
      setLocationSet(false);
    }
    fills.current.location = undefined;
    setSuggestionShown(false);
  }, [getValues, setValue]);

  const previousCredential = useRef(credentialId);
  useEffect(() => {
    if (previousCredential.current === credentialId) return;
    previousCredential.current = credentialId;
    // A Project ID fill-in belongs to the old Credential, so clear it and let the rules run again.
    if (fills.current.projectId && getValues('config.projectId') === fills.current.projectId) {
      setValue('config.projectId', '', { shouldDirty: false });
      setProjectIdSource(null);
    }
    fills.current.projectId = undefined;
    clearLocationFillIn();
  }, [credentialId, getValues, setValue, clearLocationFillIn]);

  // Runs before the Location fill-in below, so a cached count for the new project fills in again.
  const previousProjectId = useRef(projectId);
  useEffect(() => {
    if (previousProjectId.current === projectId) return;
    previousProjectId.current = projectId;
    clearLocationFillIn();
  }, [projectId, clearLocationFillIn]);

  const projectFillValue = projectFill?.value;
  useEffect(() => {
    if (!projectFillValue) return;
    const current = getValues('config.projectId');
    if (current && current !== fills.current.projectId) return;
    fills.current.projectId = projectFillValue;
    setValue('config.projectId', projectFillValue, FILL_IN);
    setProjectIdSource('auto');
  }, [projectFillValue, getValues, setValue]);

  const suggestedLocation = suggestion?.value;
  useEffect(() => {
    if (!suggestedLocation) return;
    const current = getValues('config.location');
    if (current && current !== fills.current.location) return;
    fills.current.location = suggestedLocation;
    setValue('config.location', suggestedLocation, FILL_IN);
    setLocationSet(true);
    setSuggestionShown(true);
  }, [suggestedLocation, getValues, setValue]);

  const projectIsFillIn = Boolean(projectId) && projectId === fills.current.projectId;
  const locationIsFillIn = Boolean(location) && location === fills.current.location;
  const hasFillIn = projectIsFillIn || locationIsFillIn;
  const locationNote =
    suggestion && location && location !== suggestion.value && !locationIsFillIn
      ? suggestion
      : null;
  const noteShown = Boolean(locationNote);
  useEffect(() => {
    if (noteShown) setSuggestionShown(true);
  }, [noteShown, projectId, credentialId]);
  const locationSource: BigQueryFillState['locationSource'] = !locationSet
    ? null
    : !suggestion || !suggestionShown
      ? 'manual'
      : location === suggestion.value
        ? 'suggested_kept'
        : 'suggested_changed';

  // The parent may pass a new callback on each render; only a new state calls it.
  const onFillStateChangeRef = useRef(onFillStateChange);
  onFillStateChangeRef.current = onFillStateChange;
  useEffect(() => {
    onFillStateChangeRef.current?.({ hasFillIn, projectIdSource, locationSource });
  }, [hasFillIn, projectIdSource, locationSource]);

  return {
    projectList,
    projectHint: projectIsFillIn && projectFill?.value === projectId ? projectFill.hint : null,
    locationHint:
      locationIsFillIn && suggestion?.value === location
        ? `${suggestion.count} of ${suggestion.total} datasets are in ${suggestion.value}.`
        : null,
    // A saved or chosen Location that differs from the suggestion gets a note, not a fill-in.
    locationNote,
    onProjectIdChange: (value: string) => {
      fills.current.projectId = undefined;
      setProjectIdSource(projectList.projects?.some(p => p.id === value) ? 'picked' : 'typed');
    },
    onLocationChange: () => {
      fills.current.location = undefined;
      setLocationSet(true);
    },
  };
}
