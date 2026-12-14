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
    <div className='flex items-start gap-3'>
      <Switch
        id='report-update-after-load'
        aria-label='Update after each data load'
        checked={value}
        onCheckedChange={onChange}
      />
      <div className='flex flex-col gap-1'>
        <label htmlFor='report-update-after-load' className='text-sm font-medium'>
          Update after each data load
        </label>
        <p className='text-muted-foreground text-sm'>
          Runs after every load that completed for at least one account, including partial loads,
          manual runs and the end of a history load.
          {hasSendCondition && " With 'Send always', each run posts a message."}
        </p>
      </div>
    </div>
  );
}
