import { ExternalLink } from 'lucide-react';
import { UpgradePlanText, type LinkSource } from '../../../../cloud-billing/CreditConsumptionLink';

const OWOX_APP_URL = 'https://app.owox.com';

interface RunMessageTextProps {
  message: string;
  restricted?: boolean;
  source: LinkSource;
}

export function RunMessageText({ message, restricted = false, source }: RunMessageTextProps) {
  return message.split(/(https:\/\/app\.owox\.com)/g).map((part, index) => {
    const key = `${part}-${String(index)}`;
    if (part === OWOX_APP_URL) {
      return (
        <a
          key={key}
          href={part}
          target='_blank'
          rel='noopener noreferrer'
          className='underline'
          onClick={event => {
            event.stopPropagation();
          }}
        >
          {part}
          <ExternalLink className='ml-0.5 inline size-3 align-[-1px]' aria-hidden='true' />
        </a>
      );
    }
    return restricted ? <UpgradePlanText key={key} text={part} source={source} /> : part;
  });
}
