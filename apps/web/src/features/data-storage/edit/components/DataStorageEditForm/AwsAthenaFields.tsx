import { Button } from '@owox/ui/components/button';
import { Input } from '@owox/ui/components/input';
import { AwsRegionCombobox } from './AwsRegionCombobox';
import { DataStorageType } from '../../../shared';
import type { DataStorageFormData } from '../../../shared/types/data-storage.schema.ts';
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
import AthenaRegionDescription from './FormDescriptions/AthenaRegionDescription.tsx';
import AthenaOutputBucketDescription from './FormDescriptions/AthenaOutputBucketDescription.tsx';
import { useAthenaRegionFillIn } from './useAthenaRegionFillIn';

interface AwsAthenaFieldsProps {
  form: UseFormReturn<DataStorageFormData>;
  storageId?: string;
  usesSavedKey?: boolean;
}

export const AwsAthenaFields = ({ form, storageId, usesSavedKey }: AwsAthenaFieldsProps) => {
  const { regionHint, regionNote, onRegionChange } = useAthenaRegionFillIn(
    form,
    storageId,
    usesSavedKey
  );
  if (form.watch('type') !== DataStorageType.AWS_ATHENA) {
    return null;
  }
  return (
    <FormSection title='Connection Settings'>
      <FormField
        control={form.control}
        name='config.region'
        render={({ field }) => (
          <FormItem>
            <FormLabel tooltip='Select the AWS region where your Athena service is active'>
              Region
            </FormLabel>
            <FormControl>
              <AwsRegionCombobox
                value={field.value}
                onValueChange={value => {
                  onRegionChange();
                  field.onChange(value);
                }}
              />
            </FormControl>
            <FormDescription>
              {regionHint && <p className='mb-2'>{regionHint}</p>}
              {regionNote && (
                <p className='mb-2 flex flex-wrap items-center gap-x-2'>
                  {`Output Bucket ${regionNote.bucket} is in ${regionNote.value}.`}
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
                      onRegionChange();
                      form.setValue('config.region', regionNote.value, {
                        shouldDirty: true,
                        shouldValidate: true,
                      });
                      trigger?.focus();
                    }}
                  >
                    Use {regionNote.value}
                  </Button>
                </p>
              )}
              <AthenaRegionDescription />
            </FormDescription>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name='config.outputBucket'
        render={({ field }) => (
          <FormItem>
            <FormLabel tooltip='Specify the S3 bucket where Athena query results will be stored'>
              Output Bucket
            </FormLabel>
            <FormControl>
              <Input {...field} placeholder='Enter an output bucket' />
            </FormControl>
            <FormDescription>
              <AthenaOutputBucketDescription />
            </FormDescription>
            <FormMessage />
          </FormItem>
        )}
      />
    </FormSection>
  );
};
