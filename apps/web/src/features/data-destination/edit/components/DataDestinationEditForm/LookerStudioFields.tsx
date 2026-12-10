import { type UseFormReturn } from 'react-hook-form';
import {
  type DataDestinationFormData,
  generateLookerStudioJsonConfig,
  JSON_CONFIG_NO_ACCESS_HINT,
} from '../../../shared';
import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  FormDescription,
} from '@owox/ui/components/form';
import { SecureJsonInput } from '../../../../../shared';
import { useMemo } from 'react';
import { isLookerStudioCredentials } from '../../../shared/model/types/looker-studio-credentials.ts';
import LookerStudioJsonConfigDescription from './FormDescriptions/LookerStudioJsonConfigDescription';

interface LookerStudioFieldsProps {
  form: UseFormReturn<DataDestinationFormData>;
  /** An existing destination is open, so a missing secret key means no Copy Credentials access. */
  isEditMode?: boolean;
}

export function LookerStudioFields({ form, isEditMode }: LookerStudioFieldsProps) {
  const credentials = form.getValues('credentials');

  const lookerStudioCredentials = useMemo(() => {
    if (credentials && isLookerStudioCredentials(credentials)) {
      return credentials;
    }
    return { deploymentUrl: '', destinationId: '', destinationSecretKey: '' };
  }, [credentials]);

  const jsonConfig = useMemo(() => {
    return generateLookerStudioJsonConfig(lookerStudioCredentials);
  }, [lookerStudioCredentials]);

  return (
    <>
      {lookerStudioCredentials.destinationSecretKey && (
        <FormField
          control={form.control}
          name='credentials.destinationSecretKey'
          render={() => (
            <FormItem>
              <FormLabel>JSON Config</FormLabel>
              <FormControl>
                <SecureJsonInput
                  value={jsonConfig}
                  displayOnly={true}
                  keysToMask={['destinationSecretKey']}
                  className='bg-muted overflow-auto rounded-md text-sm'
                  showCopyButton={true}
                />
              </FormControl>
              <FormMessage />
              <FormDescription>
                <LookerStudioJsonConfigDescription />
              </FormDescription>
            </FormItem>
          )}
        ></FormField>
      )}
      {isEditMode && !lookerStudioCredentials.destinationSecretKey && (
        <FormItem>
          <FormLabel>JSON Config</FormLabel>
          <FormDescription>{JSON_CONFIG_NO_ACCESS_HINT}</FormDescription>
        </FormItem>
      )}
    </>
  );
}
