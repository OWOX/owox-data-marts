import type { Control } from 'react-hook-form';
import { type DataMartDefinitionFormData } from '../../../model/schema/data-mart-definition.schema.ts';
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@owox/ui/components/form';
import { ExternalAnchor } from '@owox/ui/components/common/external-anchor';
import { DataMartCodeEditor } from './DataMartCodeEditor.tsx';
import type { SqlReferencesContext } from './SqlDataMartReferencePicker.tsx';

interface SqlDefinitionFieldProps {
  control: Control<DataMartDefinitionFormData>;
  /** Lets the query reference other Data Marts; absent where references are not supported. */
  references?: SqlReferencesContext;
  /** An OWOX Storage runs GoogleSQL; the hint names it, since the storage hides its warehouse. */
  isOwoxStorage?: boolean;
}

const OWOX_STORAGE_SQL_DOCS =
  'https://docs.owox.com/docs/storages/supported-storages/owox-storage/' +
  '?utm_source=owox_data_marts&utm_medium=dm_page_data_setup_tab&utm_campaign=sql_query_editor' +
  '#sql-data-marts';

export function SqlDefinitionField({
  control,
  references,
  isOwoxStorage = false,
}: SqlDefinitionFieldProps) {
  return (
    <FormField
      control={control}
      name='definition.sqlQuery'
      render={({ field }) => (
        <FormItem className='dm-card-block'>
          <FormLabel className='text-foreground'>SQL Query</FormLabel>
          <FormControl>
            <DataMartCodeEditor
              value={{ sqlQuery: field.value }}
              onChange={config => {
                field.onChange(config.sqlQuery);
              }}
              references={references}
            />
          </FormControl>
          {(isOwoxStorage || references) && (
            <p className='text-muted-foreground text-xs'>
              {isOwoxStorage && 'Write the query in GoogleSQL. '}
              {references &&
                `Type @ to reference a published Data Mart from ${references.storageTitle}. `}
              {isOwoxStorage && (
                <ExternalAnchor href={OWOX_STORAGE_SQL_DOCS}>Learn more</ExternalAnchor>
              )}
            </p>
          )}
          <FormMessage />
        </FormItem>
      )}
    />
  );
}
