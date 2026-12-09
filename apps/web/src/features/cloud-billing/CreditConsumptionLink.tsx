import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import { ExternalAnchor } from '@owox/ui/components/common/external-anchor';
import { useProjectRoute } from '../../shared/hooks';
import {
  trackCreditsLinkClick,
  useCreditsUsedUp,
  usePricingUrl,
  type CreditsLinkSource,
} from './cloud-billing';

export type LinkSource = Exclude<CreditsLinkSource, 'credit_consumption'>;

interface CreditConsumptionLinkProps {
  source: LinkSource;
  children: ReactNode;
}

/** Words of a restriction message that open Credit consumption while the project is blocked. */
function CreditConsumptionLink({ source, children }: CreditConsumptionLinkProps) {
  const creditsUsedUp = useCreditsUsedUp();
  const { scope } = useProjectRoute();
  if (!creditsUsedUp) return <>{children}</>;

  return (
    <ExternalAnchor
      href={scope('/project-settings/credit')}
      onClick={() => {
        trackCreditsLinkClick(source);
      }}
    >
      {children}
    </ExternalAnchor>
  );
}

interface CreditConsumptionTextProps {
  text: string;
  words: string;
  source: LinkSource;
}

/** Shows `text` with each `words` linked to Credit consumption. */
export function CreditConsumptionText({ text, words, source }: CreditConsumptionTextProps) {
  return text.split(words).flatMap((part, index) =>
    index === 0
      ? [part]
      : [
          <CreditConsumptionLink key={index} source={source}>
            {words}
          </CreditConsumptionLink>,
          part,
        ]
  );
}

export function NewTabLink({ href, onClick, children }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a
      href={href}
      target='_blank'
      rel='noopener noreferrer'
      className='underline'
      onClick={event => {
        event.stopPropagation();
        onClick?.(event);
      }}
    >
      {children}
      <ExternalLink className='ml-0.5 inline size-3 align-[-1px]' aria-hidden='true' />
    </a>
  );
}

function PricingLink({ source, children }: CreditConsumptionLinkProps) {
  const href = usePricingUrl();
  if (!href) return <>{children}</>;

  return (
    <NewTabLink
      href={href}
      onClick={() => {
        trackCreditsLinkClick(source);
      }}
    >
      {children}
    </NewTabLink>
  );
}

// The words of the backend credits error (ProjectOperationBlockedException).
const UPGRADE_PLAN_WORDS = 'Upgrade your plan';

/** Shows `text` with each "Upgrade your plan" linked to Pricing. */
export function UpgradePlanText({ text, source }: { text: string; source: LinkSource }) {
  return text.split(UPGRADE_PLAN_WORDS).flatMap((part, index) =>
    index === 0
      ? [part]
      : [
          <PricingLink key={index} source={source}>
            {UPGRADE_PLAN_WORDS}
          </PricingLink>,
          part,
        ]
  );
}
