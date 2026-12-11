import { Input } from '@owox/ui/components/input';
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
import { FieldCombobox } from './FieldCombobox';
import { useDatabricksWarehouses } from './useDatabricksWarehouses';
import DatabricksHostDescription from './FormDescriptions/DatabricksHostDescription.tsx';
import DatabricksHttpPathDescription from './FormDescriptions/DatabricksHttpPathDescription.tsx';

interface DatabricksFieldsProps {
  form: UseFormReturn<DataStorageFormData>;
  storageId?: string;
}

export const DatabricksFields = ({ form, storageId }: DatabricksFieldsProps) => {
  const { warehouses, loading, failed, error, onHttpPathChange } = useDatabricksWarehouses(
    form,
    storageId
  );

  if (form.watch('type') !== DataStorageType.DATABRICKS) {
    return null;
  }

  return (
    <FormSection title='Connection Settings'>
      <FormField
        control={form.control}
        name='config.host'
        render={({ field }) => (
          <FormItem>
            <FormLabel tooltip='Enter your Databricks workspace URL'>Host</FormLabel>
            <FormControl>
              <Input {...field} placeholder='e.g., adb-123456.7.azuredatabricks.net' />
            </FormControl>
            <FormDescription>
              <DatabricksHostDescription />
            </FormDescription>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name='config.httpPath'
        render={({ field }) => (
          <FormItem>
            <FormLabel tooltip='Select the SQL warehouse to run queries on'>HTTP Path</FormLabel>
            <FormControl>
              <FieldCombobox
                options={(warehouses ?? []).map(w => ({
                  value: w.httpPath,
                  label: w.name,
                  keywords: [w.name, w.httpPath],
                }))}
                value={field.value}
                onValueChange={value => {
                  onHttpPathChange();
                  field.onChange(value);
                }}
                allowCustomValue
                placeholder='Select or enter an HTTP Path'
                searchPlaceholder='Search or enter an HTTP Path'
                emptyMessage={loading ? 'Loading SQL warehouses...' : 'No SQL warehouses found'}
                className='w-full'
                renderLabel={option => (
                  <span className='flex min-w-0 flex-1 items-baseline gap-1.5'>
                    <span className='min-w-0 truncate'>{option.label}</span>
                    {option.label !== option.value && (
                      <>
                        {/* A flex row does not draw this space; it keeps the text "name (path)". */}{' '}
                        <span className='text-muted-foreground shrink-0 text-xs'>
                          ({option.value})
                        </span>
                      </>
                    )}
                  </span>
                )}
              />
            </FormControl>
            <FormDescription>
              {/* These lines ask for an HTTP Path, so a value hides them. */}
              {!field.value && failed && (
                <p className='mb-2'>Couldn't load SQL warehouses. Enter the HTTP Path.</p>
              )}
              {!field.value && error && <p className='mb-2'>{error}</p>}
              {!field.value && warehouses?.length === 0 && (
                <p className='mb-2'>
                  This Credential has no access to any SQL warehouses. Enter the HTTP Path.
                </p>
              )}
              <DatabricksHttpPathDescription />
            </FormDescription>
            <FormMessage />
          </FormItem>
        )}
      />
    </FormSection>
  );
};
