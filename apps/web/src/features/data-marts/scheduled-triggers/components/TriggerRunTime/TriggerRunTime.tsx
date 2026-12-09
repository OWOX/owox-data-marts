import RelativeTime from '@owox/ui/components/common/relative-time';
import { Tooltip, TooltipContent, TooltipTrigger } from '@owox/ui/components/tooltip';
import { formatDateShort } from '../../../../../utils/date-formatters';

interface TriggerRunTimeProps {
  date: Date | string;
  timeZone: string;
}

export function TriggerRunTime({ date, timeZone }: TriggerRunTimeProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className='inline-flex'>
          <RelativeTime date={new Date(date)} timeZone={timeZone} showTitle={false} />
        </span>
      </TooltipTrigger>
      <TooltipContent>{formatDateShort(date, { timeZone })}</TooltipContent>
    </Tooltip>
  );
}
