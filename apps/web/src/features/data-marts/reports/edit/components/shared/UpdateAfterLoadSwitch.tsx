import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@owox/ui/components/accordion';
import { FormItem } from '@owox/ui/components/form';
import { Label } from '@owox/ui/components/label';
import { Switch } from '@owox/ui/components/switch';
import {
  DataDestinationType,
  isPullBasedDestinationType,
} from '../../../../../data-destination/shared/enums';
import { DataMartDefinitionType } from '../../../../shared';

interface UpdateAfterLoadSwitchProps {
  dataMartType: DataMartDefinitionType | null | undefined;
  destinationType: DataDestinationType;
  hasSendCondition?: boolean;
  value: boolean;
  onChange: (value: boolean) => void;
}

export function UpdateAfterLoadSwitch({
  dataMartType,
  destinationType,
  hasSendCondition = false,
  value,
  onChange,
}: UpdateAfterLoadSwitchProps) {
  if (
    dataMartType !== DataMartDefinitionType.CONNECTOR ||
    isPullBasedDestinationType(destinationType)
  ) {
    return null;
  }

  return (
    <FormItem>
      <div className='flex items-center gap-2'>
        <Switch
          id='report-update-after-load'
          aria-label='Update after each data load'
          checked={value}
          onCheckedChange={onChange}
        />
        <Label htmlFor='report-update-after-load' className='text-sm font-medium'>
          Update after each data load
        </Label>
      </div>
      <div className='text-muted-foreground text-sm'>
        <Accordion variant='common' type='single' collapsible>
          <AccordionItem value='update-after-load-details'>
            <AccordionTrigger>When does the report run?</AccordionTrigger>
            <AccordionContent>
              <p className='mb-2'>
                After every load that completed for at least one account, including partial loads,
                manual runs and the end of a history load.
              </p>
              <p>
                If a load completes while the report is running, the report runs once more after the
                current run finishes.
                {hasSendCondition && " With 'Send always', each run posts a message."}
              </p>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      </div>
    </FormItem>
  );
}
