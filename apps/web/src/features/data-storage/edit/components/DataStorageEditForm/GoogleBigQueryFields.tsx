import type { ComponentProps } from 'react';
import { Button } from '@owox/ui/components/button';
import type { GoogleBigQueryFormData } from '../../../shared';
import { googleBigQueryLocationOptions } from '../../../shared';
import { Combobox } from '../../../../../shared/components/Combobox/combobox.tsx';
import {
  FormField,
  FormItem,
  FormLabel,
  FormControl,
  FormMessage,
  FormSection,
  FormDescription,
} from '@owox/ui/components/form';
import type { UseFormReturn } from 'react-hook-form';
import GoogleBigQueryProjectIdDescription from './FormDescriptions/GoogleBigQueryProjectIdDescription.tsx';
import GoogleBigQueryLocationDescription from './FormDescriptions/GoogleBigQueryLocationDescription.tsx';
import { useBigQueryFillIns, type BigQueryFillState } from './useBigQueryFillIns';

export type { BigQueryFillState };

interface GoogleBigQueryFieldsProps {
  form: UseFormReturn<GoogleBigQueryFormData>;
  storageId?: string;
  onFillStateChange?: (state: BigQueryFillState) => void;
}

// FormControl passes the field's ARIA state as DOM attributes; the Combobox takes them as props.
function FieldCombobox({
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedBy,
  ...props
}: ComponentProps<typeof Combobox> & { 'aria-invalid'?: boolean; 'aria-describedby'?: string }) {
  return <Combobox {...props} ariaInvalid={ariaInvalid} ariaDescribedBy={ariaDescribedBy} />;
}

// The id, then its name in parentheses: smaller, muted, and truncated when long.
function IdWithName({ id, name }: { id: string; name?: string }) {
  return (
    <span className='flex min-w-0 flex-1 items-baseline gap-1.5'>
      <span className='shrink-0'>{id}</span>
      {name && name !== id && (
        <>
          {/* A flex row does not draw this space; it keeps the text "id (name)". */}{' '}
          <span className='text-muted-foreground min-w-0 truncate text-xs'>({name})</span>
        </>
      )}
    </span>
  );
}

export const GoogleBigQueryFields = ({
  form,
  storageId,
  onFillStateChange,
}: GoogleBigQueryFieldsProps) => {
  const {
    projectList,
    projectHint,
    locationHint,
    locationNote,
    onProjectIdChange,
    onLocationChange,
  } = useBigQueryFillIns(form, storageId, onFillStateChange);
  const projects = projectList.projects ?? [];
  const projectOptions = projects.map(p => ({
    value: p.id,
    label: p.id,
    keywords: [p.id, p.label ?? ''],
  }));

  return (
    <FormSection title='Connection Settings'>
      <FormField
        control={form.control}
        name='config.projectId'
        render={({ field }) => (
          <FormItem>
            <FormLabel tooltip='Enter the ID of your Google Cloud project where BigQuery usage will be billed'>
              Project ID
            </FormLabel>
            <FormControl>
              <FieldCombobox
                options={projectOptions}
                value={field.value}
                onValueChange={value => {
                  onProjectIdChange(value);
                  field.onChange(value);
                }}
                allowCustomValue
                clearable
                placeholder='Select or enter a Project ID'
                searchPlaceholder='Search or enter a Project ID'
                // The list says it is loading, so no line under the field appears and moves the form.
                emptyMessage={projectList.loading ? 'Loading projects...' : 'No projects found'}
                className='w-full'
                renderLabel={option => (
                  <IdWithName
                    id={option.value}
                    name={projects.find(p => p.id === option.value)?.label}
                  />
                )}
              />
            </FormControl>
            <FormDescription>
              {projectHint && <p className='mb-2'>{projectHint}</p>}
              {/* These lines ask for a Project ID, so a saved one hides them. */}
              {!field.value && projectList.projects?.length === 0 && (
                <p className='mb-2'>
                  This Credential has no access to any projects. Enter the Project ID.
                </p>
              )}
              {!field.value && projectList.failed && (
                <p className='mb-2'>Couldn't load projects. Enter the Project ID.</p>
              )}
              {!field.value && projectList.error && <p className='mb-2'>{projectList.error}</p>}
              <GoogleBigQueryProjectIdDescription />
            </FormDescription>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name='config.location'
        render={({ field }) => (
          <FormItem>
            <FormLabel tooltip='Choose the same region where your BigQuery data is stored to ensure queries work correctly'>
              Location
            </FormLabel>
            <FormControl>
              <FieldCombobox
                options={googleBigQueryLocationOptions}
                value={field.value}
                onValueChange={value => {
                  onLocationChange();
                  field.onChange(value);
                }}
                renderLabel={option => {
                  // Location labels read "<id> (<place>)".
                  const prefix = `${option.value} (`;
                  return option.label.startsWith(prefix) && option.label.endsWith(')') ? (
                    <IdWithName id={option.value} name={option.label.slice(prefix.length, -1)} />
                  ) : (
                    <IdWithName id={option.label} />
                  );
                }}
                placeholder='Select a location'
                emptyMessage='No locations found'
                className='w-full'
              />
            </FormControl>
            <FormDescription>
              {locationHint && <p className='mb-2'>{locationHint}</p>}
              {locationNote && (
                <p className='mb-2 flex flex-wrap items-center gap-x-2'>
                  {`${locationNote.count} of ${locationNote.total} datasets in this project are in ${locationNote.value}.`}
                  <Button
                    type='button'
                    variant='link'
                    size='sm'
                    className='h-auto px-0'
                    onClick={event => {
                      // The button goes away after the click, so focus moves to the field.
                      const trigger = event.currentTarget
                        .closest('[data-slot="form-item"]')
                        ?.querySelector<HTMLElement>('[role="combobox"]');
                      onLocationChange();
                      form.setValue('config.location', locationNote.value, {
                        shouldDirty: true,
                        shouldValidate: true,
                      });
                      trigger?.focus();
                    }}
                  >
                    Use {locationNote.value}
                  </Button>
                </p>
              )}
              <GoogleBigQueryLocationDescription />
            </FormDescription>
            <FormMessage />
          </FormItem>
        )}
      />
    </FormSection>
  );
};
