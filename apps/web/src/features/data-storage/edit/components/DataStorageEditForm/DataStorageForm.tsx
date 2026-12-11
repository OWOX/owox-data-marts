import { Button } from '@owox/ui/components/button';
import {
  AppForm,
  Form,
  FormActions,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormLayout,
  FormMessage,
  FormSection,
} from '@owox/ui/components/form';
import { Input } from '@owox/ui/components/input';
import { Switch } from '@owox/ui/components/switch';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@owox/ui/components/accordion';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@owox/ui/components/select';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { OwnersSection } from '../../../../../shared/components/OwnersSection/OwnersSection';
import { ContextPicker } from '../../../../../features/contexts/components/ContextPicker/ContextPicker';
import { AddContextSheet } from '../../../../../features/contexts/components/AddContextSheet/AddContextSheet';
import { useInlineContextCreate } from '../../../../../features/contexts/hooks/useInlineContextCreate';
import type { UserProjectionDto } from '../../../../../shared/types/api';
import { useOwnerState } from '../../../../../shared/hooks/useOwnerState';
import { useUser } from '../../../../idp/hooks/useAuthState';
import { useIsAdmin } from '../../../../idp/hooks/useRole';
import { UserReference } from '../../../../../shared/components/UserReference/UserReference';
import { createDataStorageFormResolver } from '../../model/data-storage-form-resolver';
import {
  applyServerFieldErrors,
  createFormPayload,
  focusFirstInvalidField,
} from '../../../../../utils/form-utils';
import { apiErrorMessage, extractApiFieldErrors, wasErrorToastShown } from '../../../../../app/api';
import toast from 'react-hot-toast';
import { trackEvent } from '../../../../../utils/data-layer';
import { toDataStorageFormField } from '../../model/data-storage-server-errors';
import {
  type DataStorageFormData,
  type StorageCredentialSummary,
  type GoogleBigQueryFormData,
  type LegacyGoogleBigQueryFormData,
  DataStorageHealthIndicator,
  DataStorageStatus,
  DataStorageType,
} from '../../../shared';
import { OwoxStorageUsage } from '../../../shared/components/OwoxStorageUsage';
import type { OwoxStorageLocation } from '../../../shared/api/types';
import type { UseFormReturn } from 'react-hook-form';
import {
  isGoogleBigQueryStorage,
  type DataStorage,
} from '../../../shared/model/types/data-storage.ts';
import { useDuckDbStorageEnabled } from '../../../shared/hooks/useDuckDbStorageEnabled.ts';
import { DataStorageTypeModel } from '../../../shared/types/data-storage-type.model.ts';
import { AwsAthenaFields } from './AwsAthenaFields';
import { DatabricksFields } from './DatabricksFields';
import LegacyGoogleBigQueryTitleDescription from './FormDescriptions/LegacyGoogleBigQueryTitleDescription.tsx';
import StorageTypeAthenaDescription from './FormDescriptions/StorageTypeAthenaDescription.tsx';
import StorageTypeBigQueryDescription from './FormDescriptions/StorageTypeBigQueryDescription.tsx';
import StorageTypeDatabricksDescription from './FormDescriptions/StorageTypeDatabricksDescription.tsx';
import StorageTypeDuckDbDescription from './FormDescriptions/StorageTypeDuckDbDescription.tsx';
import StorageTypeLegacyBigQueryDescription from './FormDescriptions/StorageTypeLegacyBigQueryDescription.tsx';
import StorageTypeRedshiftDescription from './FormDescriptions/StorageTypeRedshiftDescription.tsx';
import StorageTypeSnowflakeDescription from './FormDescriptions/StorageTypeSnowflakeDescription.tsx';
import { DuckDbFields } from './DuckDbFields';
import { GoogleBigQueryFields, type BigQueryFillState } from './GoogleBigQueryFields';
import { LegacyGoogleBigQueryFields } from './LegacyGoogleBigQueryFields';
import { RedshiftFields } from './RedshiftFields';
import { SnowflakeFields } from './SnowflakeFields';
import { ConsumerCredentialField, useCredentialFormBinding } from '../../../../credentials';

const NO_FILL_STATE: BigQueryFillState = {
  hasFillIn: false,
  projectIdSource: null,
  locationSource: null,
};

const OWOX_STORAGE_LOCATIONS: OwoxStorageLocation[] = ['US', 'EU'];

interface DataStorageFormProps {
  initialData?: DataStorage;
  /** Creates an OWOX Storage: the form asks for its title and location only. */
  newOwoxStorage?: boolean;
  onSubmit: (data: DataStorageFormData) => Promise<void>;
  onCancel: () => void;
  onDirtyChange?: (isDirty: boolean) => void;
  promo?: ReactNode;
}

export function DataStorageForm({
  initialData,
  newOwoxStorage = false,
  onSubmit,
  onCancel,
  onDirtyChange,
  promo,
}: DataStorageFormProps) {
  const owoxStorage = initialData?.owoxStorage;
  const owoxMode = newOwoxStorage ? 'new' : owoxStorage ? 'saved' : undefined;
  const {
    form,
    initialCredential,
    initialCredentialId,
    hasBinding,
    credentialSourceRef,
    handleCredentialChange,
  } = useCredentialFormBinding<DataStorageFormData, StorageCredentialSummary>(
    initialData?.reusableCredential,
    ({ hasBinding, initialCredentialId }) => ({
      resolver: createDataStorageFormResolver(hasBinding, owoxMode),
      defaultValues: newOwoxStorage
        ? {
            type: DataStorageType.GOOGLE_BIGQUERY,
            title: 'OWOX Storage',
            config: { location: '' },
            reusableCredentialId: '',
          }
        : { ...initialData, reusableCredentialId: initialCredentialId ?? '' },
    })
  );

  const currentUser = useUser();
  const duckDbEnabled = useDuckDbStorageEnabled();
  const initialOwnerUsers =
    (initialData?.ownerUsers as UserProjectionDto[] | undefined) ??
    (currentUser
      ? [
          {
            userId: currentUser.id,
            fullName: currentUser.fullName ?? null,
            email: currentUser.email ?? null,
            avatar: currentUser.avatar ?? null,
          },
        ]
      : []);
  const {
    ownerUsers,
    ownersDirty,
    handleOwnersChange,
    pendingOwnerIdsRef,
    consumePendingOwnerIds,
  } = useOwnerState(initialOwnerUsers);

  // Fixed at mount too: a Data Mart's embedded copy, without contexts, replaces it while closing.
  const [sharingInitial] = useState(() => ({
    availableForUse: initialData?.availableForUse ?? true,
    availableForMaintenance: initialData?.availableForMaintenance ?? true,
  }));
  const [sharingState, setSharingState] = useState(sharingInitial);

  const sharingDirty =
    sharingState.availableForUse !== sharingInitial.availableForUse ||
    sharingState.availableForMaintenance !== sharingInitial.availableForMaintenance;

  const [initialContextIds] = useState(() => (initialData?.contexts ?? []).map(c => c.id));
  const [contextIds, setContextIds] = useState<string[]>(initialContextIds);
  const contextsDirty =
    contextIds.length !== initialContextIds.length ||
    contextIds.some(id => !initialContextIds.includes(id));

  const isAdmin = useIsAdmin();
  const inlineContext = useInlineContextCreate({
    enabled: isAdmin,
    onCreated: created => {
      setContextIds(prev => (prev.includes(created.id) ? prev : [...prev, created.id]));
    },
  });

  const {
    watch,
    control,
    formState: { isDirty, isSubmitting },
  } = form;
  const selectedType = watch('type');
  const storageId = initialData?.id;

  const [fillState, setFillState] = useState(NO_FILL_STATE);
  // Read at submit time, so a save never closes over an older state.
  const fillStateRef = useRef(fillState);
  fillStateRef.current = fillState;
  const handleFillStateChange = useCallback((state: BigQueryFillState) => {
    setFillState(state);
  }, []);
  // The fields unmount with the type, so their last state would stay behind.
  const isBigQuery = selectedType === DataStorageType.GOOGLE_BIGQUERY && !owoxMode;
  const hasFillIn = isBigQuery && fillState.hasFillIn;

  useEffect(() => {
    onDirtyChange?.(isDirty || ownersDirty || sharingDirty || contextsDirty);
  }, [isDirty, ownersDirty, sharingDirty, contextsDirty, onDirtyChange]);

  const handleSubmit = async (data: DataStorageFormData, event?: { target?: unknown }) => {
    const payload = createFormPayload(data);
    const credentialChanged =
      Boolean(data.reusableCredentialId) && data.reusableCredentialId !== initialCredentialId;
    if (!credentialChanged) {
      delete (payload as Partial<DataStorageFormData>).reusableCredentialId;
    }

    // Read, not consumed: a rejected save keeps the owner change for the retry.
    const ownerIds = pendingOwnerIdsRef.current;
    if (ownerIds !== null) {
      (payload as Record<string, unknown>).ownerIds = ownerIds;
    }

    if (sharingDirty) {
      (payload as Record<string, unknown>).availableForUse = sharingState.availableForUse;
      (payload as Record<string, unknown>).availableForMaintenance =
        sharingState.availableForMaintenance;
    }

    if (contextsDirty) {
      (payload as Record<string, unknown>).contextIds = contextIds;
    }

    try {
      await onSubmit(payload);
      consumePendingOwnerIds();
      if (data.type === DataStorageType.GOOGLE_BIGQUERY) {
        const saved =
          initialData && isGoogleBigQueryStorage(initialData) ? initialData.config : null;
        const { projectIdSource, locationSource } = fillStateRef.current;
        if (projectIdSource && data.config.projectId !== saved?.projectId) {
          trackEvent({
            event: 'storage_project_id_set',
            category: 'DataStorage',
            action: projectIdSource,
            label: data.type,
            context: null,
            value: null,
          });
        }
        if (locationSource && data.config.location !== saved?.location) {
          trackEvent({
            event: 'storage_location_set',
            category: 'DataStorage',
            action: locationSource,
            label: data.type,
            context: null,
            value: null,
          });
        }
      }
      if (credentialChanged) {
        trackEvent({
          event: 'storage_credential_selected',
          category: 'DataStorage',
          action: credentialSourceRef.current,
          label: data.type,
          context: null,
          value: null,
        });
      }
    } catch (error) {
      // When the rejection names the values it refused, mark those inputs the same way
      // client-side validation does, so the user sees which field to fix instead of decoding
      // the toast.
      const highlighted = applyServerFieldErrors(
        form.setError,
        extractApiFieldErrors(error),
        field => toDataStorageFormField(data.type, field)
      );
      if (highlighted) {
        focusFirstInvalidField(undefined, event);
      }
      // Reported once whatever was marked: the marked input may not be on screen (a collapsed
      // section). The API interceptor toasts 400/403/404/5xx; a network failure,
      // any other status or a throw after the save is reported here.
      if (!wasErrorToastShown(error)) {
        console.error(error);
        toast.error(apiErrorMessage(error, 'Failed to save the Storage'));
      }
    }
  };

  const isLegacyGoogleBigQuery = selectedType === DataStorageType.LEGACY_GOOGLE_BIGQUERY;

  return (
    <Form {...form}>
      <AppForm
        data-testid='storageEditForm'
        onSubmit={e => {
          void form.handleSubmit(handleSubmit, focusFirstInvalidField)(e);
        }}
        noValidate
      >
        <FormLayout>
          <FormSection
            title='General'
            defaultOpen={!isLegacyGoogleBigQuery}
            fields={['title', 'type']}
          >
            {storageId && (
              <FormItem>
                <DataStorageHealthIndicator storageId={storageId} credential={initialCredential} />
              </FormItem>
            )}
            <FormField
              control={control}
              name='title'
              render={({ field }) => (
                <FormItem>
                  <FormLabel tooltip='Name the storage to clarify its purpose'>Title</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      placeholder='Storage title'
                      disabled={isLegacyGoogleBigQuery}
                    />
                  </FormControl>
                  {isLegacyGoogleBigQuery && (
                    <FormDescription>
                      <LegacyGoogleBigQueryTitleDescription />
                    </FormDescription>
                  )}
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={control}
              name='type'
              render={({ field }) => (
                <FormItem>
                  <FormLabel tooltip='The selected source will be used to process data in your Data Marts'>
                    Storage Type
                  </FormLabel>
                  <FormControl>
                    {owoxMode ? (
                      <Input value='OWOX Storage' disabled />
                    ) : (
                      <Select
                        value={field.value}
                        onValueChange={field.onChange}
                        disabled={!!initialData}
                      >
                        <SelectTrigger className='w-full'>
                          <SelectValue placeholder='Select a storage type' />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            {DataStorageTypeModel.getOfferedTypes(duckDbEnabled, field.value).map(
                              ({ type, displayName, icon: Icon, status }) => (
                                <SelectItem
                                  key={type}
                                  value={type}
                                  disabled={status === DataStorageStatus.COMING_SOON}
                                >
                                  <div className='flex items-center gap-2'>
                                    <Icon size={20} />
                                    {displayName}
                                  </div>
                                </SelectItem>
                              )
                            )}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    )}
                  </FormControl>
                  <FormDescription>
                    {selectedType === DataStorageType.GOOGLE_BIGQUERY && !owoxMode && (
                      <StorageTypeBigQueryDescription />
                    )}
                    {selectedType === DataStorageType.LEGACY_GOOGLE_BIGQUERY && (
                      <StorageTypeLegacyBigQueryDescription />
                    )}
                    {selectedType === DataStorageType.AWS_ATHENA && (
                      <StorageTypeAthenaDescription />
                    )}
                    {selectedType === DataStorageType.SNOWFLAKE && (
                      <StorageTypeSnowflakeDescription />
                    )}
                    {selectedType === DataStorageType.AWS_REDSHIFT && (
                      <StorageTypeRedshiftDescription />
                    )}
                    {selectedType === DataStorageType.DATABRICKS && (
                      <StorageTypeDatabricksDescription />
                    )}
                    {selectedType === DataStorageType.DUCKDB && <StorageTypeDuckDbDescription />}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
          </FormSection>
          {owoxStorage && isGoogleBigQueryStorage(initialData) && (
            <FormSection title='Connection Settings'>
              <FormItem>
                <FormLabel htmlFor='owox-storage-project'>Project ID</FormLabel>
                <Input id='owox-storage-project' value={initialData.config.projectId} disabled />
              </FormItem>
              <FormItem>
                <FormLabel htmlFor='owox-storage-location'>Location</FormLabel>
                <Input id='owox-storage-location' value={owoxStorage.location} disabled />
              </FormItem>
              <FormItem>
                <FormLabel htmlFor='owox-storage-dataset'>Dataset</FormLabel>
                <Input id='owox-storage-dataset' value={owoxStorage.datasetId} disabled />
              </FormItem>
            </FormSection>
          )}
          {newOwoxStorage && (
            <FormSection title='Connection Settings' fields={['config.location']}>
              <FormField
                control={(form as UseFormReturn<GoogleBigQueryFormData>).control}
                name='config.location'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Location</FormLabel>
                    <Select value={field.value} onValueChange={field.onChange}>
                      <FormControl>
                        <SelectTrigger className='w-full'>
                          <SelectValue placeholder='Select location' />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {OWOX_STORAGE_LOCATIONS.map(location => (
                          <SelectItem key={location} value={location}>
                            {location}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormDescription>The location cannot be changed later.</FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </FormSection>
          )}
          {owoxStorage && initialData.id && (
            <FormSection title='Usage and Tables' name='owox-storage-usage'>
              <FormItem>
                <OwoxStorageUsage storageId={initialData.id} />
              </FormItem>
            </FormSection>
          )}
          {/* DuckDB is a local file and an OWOX Storage's Credential is managed: neither takes one. */}
          {selectedType !== DataStorageType.DUCKDB && !owoxMode && (
            <FormSection title='Authentication' fields={['reusableCredentialId']}>
              <FormField
                control={control}
                name='reusableCredentialId'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel tooltip='Choose the Credential this Storage connects with'>
                      Credential
                    </FormLabel>
                    <FormControl>
                      <ConsumerCredentialField
                        consumer='storage'
                        consumerType={selectedType}
                        isNew={!hasBinding}
                        value={field.value || null}
                        summary={initialCredential}
                        onChange={handleCredentialChange}
                      />
                    </FormControl>
                    {initialCredential?.access === 'pending' && !field.value && (
                      <FormDescription>
                        Uses its own key until you select a Credential
                      </FormDescription>
                    )}
                    <FormMessage />
                  </FormItem>
                )}
              />
            </FormSection>
          )}
          {!owoxMode && selectedType === DataStorageType.GOOGLE_BIGQUERY && (
            <GoogleBigQueryFields
              form={form as UseFormReturn<GoogleBigQueryFormData>}
              storageId={storageId}
              onFillStateChange={handleFillStateChange}
            />
          )}
          {selectedType === DataStorageType.LEGACY_GOOGLE_BIGQUERY && (
            <LegacyGoogleBigQueryFields
              form={form as UseFormReturn<LegacyGoogleBigQueryFormData>}
            />
          )}
          {selectedType === DataStorageType.AWS_ATHENA && (
            <AwsAthenaFields
              form={form}
              storageId={storageId}
              usesSavedKey={
                initialCredential?.access === 'pending' ||
                initialCredential?.access === 'restricted'
              }
            />
          )}
          {selectedType === DataStorageType.SNOWFLAKE && <SnowflakeFields form={form} />}
          {selectedType === DataStorageType.AWS_REDSHIFT && <RedshiftFields form={form} />}
          {selectedType === DataStorageType.DATABRICKS && (
            <DatabricksFields form={form} storageId={storageId} />
          )}
          {selectedType === DataStorageType.DUCKDB && (
            <DuckDbFields
              databasePath={
                initialData?.type === DataStorageType.DUCKDB ? initialData.databasePath : undefined
              }
            />
          )}

          <FormSection title='Ownership' defaultOpen={false} name='storage-ownership'>
            <FormItem>
              <FormLabel tooltip='Team members responsible for this storage'>Owners</FormLabel>
              <OwnersSection ownerUsers={ownerUsers} onSave={handleOwnersChange} />
              <FormDescription>
                <Accordion variant='common' type='single' collapsible>
                  <AccordionItem value='storage-owners-help'>
                    <AccordionTrigger>What is a Storage Owner?</AccordionTrigger>
                    <AccordionContent>
                      <p>
                        Storage Owner is direct ownership of this Storage. When the owner&apos;s
                        project role is Data Owner or Project Admin, they may view, edit, delete,
                        and configure Sharing for this Storage — regardless of Sharing settings.
                        Assigning Owner to a Business User stores the assignment but grants no
                        maintenance permissions until the role changes.
                      </p>
                    </AccordionContent>
                  </AccordionItem>
                </Accordion>
              </FormDescription>
            </FormItem>
          </FormSection>

          {storageId && (
            <FormSection title='Contexts' defaultOpen={false} name='storage-contexts'>
              <FormItem>
                <FormLabel tooltip='Business domains assigned to this Storage. A "Selected contexts only" Data Owner sees it only if they own it, or it is shared and has one of their contexts.'>
                  Assigned
                </FormLabel>
                <ContextPicker
                  selectedContextIds={contextIds}
                  onChange={setContextIds}
                  idPrefix='storage-ctx'
                  {...inlineContext.pickerProps}
                />
              </FormItem>
            </FormSection>
          )}

          {initialData?.id && (
            <FormSection title='Sharing' defaultOpen={false} name='storage-availability'>
              <FormItem>
                <div className='flex items-center justify-between gap-4'>
                  <FormLabel>Shared for use</FormLabel>
                  <Switch
                    checked={sharingState.availableForUse}
                    onCheckedChange={v => {
                      setSharingState(prev => ({ ...prev, availableForUse: v }));
                    }}
                  />
                </div>
                <p className='text-muted-foreground text-sm'>
                  Members with the Data Owner role can use this storage when creating Data Marts
                </p>
                <FormDescription>
                  <Accordion variant='common' type='single' collapsible>
                    <AccordionItem value='sharing-use-help'>
                      <AccordionTrigger>
                        What does &quot;Shared for use&quot; mean?
                      </AccordionTrigger>
                      <AccordionContent>
                        <p>
                          When enabled, members with the Data Owner role who are not owners of this
                          storage can select it when creating new Data Marts. Without this, only
                          storage owners and admins can use it.
                        </p>
                      </AccordionContent>
                    </AccordionItem>
                  </Accordion>
                </FormDescription>
              </FormItem>
              <FormItem>
                <div className='flex items-center justify-between gap-4'>
                  <FormLabel>Shared for maintenance</FormLabel>
                  <Switch
                    checked={sharingState.availableForMaintenance}
                    onCheckedChange={v => {
                      setSharingState(prev => ({ ...prev, availableForMaintenance: v }));
                    }}
                  />
                </div>
                <p className='text-muted-foreground text-sm'>
                  Project members with access can edit and delete this storage
                </p>
                <FormDescription>
                  <Accordion variant='common' type='single' collapsible>
                    <AccordionItem value='sharing-maintenance-help'>
                      <AccordionTrigger>
                        What does &quot;Shared for maintenance&quot; mean?
                      </AccordionTrigger>
                      <AccordionContent>
                        <p>
                          When enabled, project members can edit this storage&apos;s configuration
                          and delete it. Without this, only owners and admins can perform these
                          actions.
                        </p>
                      </AccordionContent>
                    </AccordionItem>
                  </Accordion>
                </FormDescription>
              </FormItem>
            </FormSection>
          )}

          {initialData?.createdAt && (
            <FormSection title='Details' defaultOpen={false} name='storage-details'>
              <FormItem>
                <FormLabel>Created By</FormLabel>
                <div className='text-sm'>
                  {initialData.createdByUser ? (
                    <UserReference userProjection={initialData.createdByUser} variant='full' />
                  ) : (
                    <span className='text-muted-foreground'>Unknown</span>
                  )}
                </div>
              </FormItem>
              <FormItem>
                <FormLabel>Created At</FormLabel>
                <div className='text-muted-foreground text-sm'>
                  {new Date(initialData.createdAt).toLocaleDateString('en-US', {
                    year: 'numeric',
                    month: 'short',
                    day: 'numeric',
                  })}
                </div>
              </FormItem>
            </FormSection>
          )}
        </FormLayout>
        <FormActions>
          <Button
            variant='default'
            type='submit'
            className='w-full'
            aria-label='Save'
            disabled={
              (!isDirty && !ownersDirty && !sharingDirty && !contextsDirty && !hasFillIn) ||
              isSubmitting
            }
          >
            Save
          </Button>
          <Button
            variant='outline'
            type='button'
            onClick={onCancel}
            className='w-full'
            aria-label='Cancel'
          >
            Cancel
          </Button>
        </FormActions>
        {promo}
      </AppForm>
      {/*
       * Sheet-in-sheet: nested Radix Dialogs stack via portals, so the outer
       * Storage sheet stays mounted beneath and its unsaved form state is
       * preserved while the admin creates a new context. The hook bumps
       * the picker refresh token and closes the sheet; we just push the
       * new id into `contextIds`.
       */}
      <AddContextSheet {...inlineContext.sheetProps} />
    </Form>
  );
}
