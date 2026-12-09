import {
  NewTabLink,
  UpgradePlanText,
  type LinkSource,
} from '../../../../cloud-billing/CreditConsumptionLink';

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
        <NewTabLink key={key} href={part}>
          {part}
        </NewTabLink>
      );
    }
    return restricted ? <UpgradePlanText key={key} text={part} source={source} /> : part;
  });
}
