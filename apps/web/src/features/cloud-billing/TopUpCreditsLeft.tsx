import { useState } from 'react';
import { Info } from 'lucide-react';
import { Button } from '@owox/ui/components/button';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@owox/ui/components/hover-card';
import { isExpiringSoon } from '../../shared/components/ExpirationValue/expiration';
import {
  ExpirationBadge,
  ExpirationValue,
} from '../../shared/components/ExpirationValue/ExpirationValue';
import { formatDateOnly } from '../../utils';
import { getExpirationTime, type UnusedOneTimeCredits } from './cloud-billing';

const number = new Intl.NumberFormat();

function LastDay({
  expirationDate,
  focusable,
}: {
  expirationDate: NonNullable<UnusedOneTimeCredits['expirationDate']>;
  focusable?: boolean;
}) {
  return (
    <ExpirationValue
      expiresAt={getExpirationTime(expirationDate)}
      expiredNotice='The last day to use these credits has passed. They will be removed from the balance.'
      expiringSoonNotice='Credits that are not used by this date are removed from the balance.'
      focusable={focusable}
    />
  );
}

/** All unused one-time credits: top-ups, starting credits of the Free plan and credits added by hand. */
export function TopUpCreditsLeft({
  credits,
  terms = [],
}: {
  credits: number;
  terms?: UnusedOneTimeCredits[];
}) {
  const [isOpen, setIsOpen] = useState(false);
  const onlyDate = terms.length === 1 ? terms[0].expirationDate : null;
  const expiring = terms.filter(
    ({ expirationDate }) => expirationDate && isExpiringSoon(getExpirationTime(expirationDate))
  );

  // Screen readers get the dates with the button, because the list is only shown on hover, focus or tap.
  const termsText = terms
    .map(({ credits, expirationDate }) =>
      expirationDate
        ? `${number.format(credits)} valid until ${formatDateOnly(getExpirationTime(expirationDate), { timeZone: 'UTC' })}`
        : `${number.format(credits)} with no expiration date`
    )
    .join('; ');

  return (
    <div>
      <dt className='text-muted-foreground'>Top-up credits left</dt>
      <dd className='flex flex-wrap items-center gap-x-1.5'>
        {number.format(credits)}
        {onlyDate && (
          <span className='text-muted-foreground inline-flex items-center gap-1'>
            · valid until <LastDay expirationDate={onlyDate} focusable />
          </span>
        )}
        {terms.length > 1 && (
          <>
            {expiring.length > 0 && (
              <ExpirationBadge>
                {expiring.length === terms.length
                  ? 'Expires soon'
                  : `${number.format(expiring.reduce((sum, term) => sum + term.credits, 0))} expire soon`}
              </ExpirationBadge>
            )}
            <HoverCard open={isOpen} onOpenChange={setIsOpen} openDelay={100} closeDelay={150}>
              <HoverCardTrigger asChild>
                <Button
                  type='button'
                  variant='ghost'
                  size='icon-sm'
                  className='text-muted-foreground -my-0.5 size-6'
                  aria-label={`When these credits expire: ${termsText}`}
                  // Touch screens have no hover.
                  onClick={() => {
                    setIsOpen(true);
                  }}
                >
                  <Info aria-hidden='true' />
                </Button>
              </HoverCardTrigger>
              <HoverCardContent
                align='start'
                className='max-h-(--radix-hover-card-content-available-height) w-72 overflow-y-auto p-3 text-sm sm:w-72'
              >
                <table>
                  <thead>
                    <tr className='text-muted-foreground text-left'>
                      <th className='pr-8 pb-1 font-normal'>Credits</th>
                      <th className='pb-1 font-normal'>Valid until</th>
                    </tr>
                  </thead>
                  <tbody>
                    {terms.map(({ credits, expirationDate }) => (
                      <tr key={String(expirationDate)}>
                        <td className='py-1 pr-8 tabular-nums'>{number.format(credits)}</td>
                        <td className='py-1'>
                          {expirationDate ? (
                            <LastDay expirationDate={expirationDate} />
                          ) : (
                            <span className='text-muted-foreground'>No expiration date</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className='text-muted-foreground mt-2 text-xs'>
                  Credits that are not used by the date are removed from the balance.
                </p>
              </HoverCardContent>
            </HoverCard>
          </>
        )}
      </dd>
    </div>
  );
}
