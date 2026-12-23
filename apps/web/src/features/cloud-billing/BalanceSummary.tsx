import {
  hasCredits,
  hasMonthlyCredits,
  type CreditBalance,
  type SubscriptionDetails,
} from './cloud-billing';

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });
const dayLabel = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

/** The billing API keeps two decimals. Subtraction adds a tail, so 0 could look like a number above it. */
const round = (credits: number) => Math.round(credits * 100) / 100;

function getCreditsLeft({ availableCredits, consumedCredits }: CreditBalance): number {
  return Math.max(round(availableCredits - consumedCredits), 0);
}

/** What the credits left consist of, in the order in which the billing API uses them. */
function getSources(balance: CreditBalance, planRenews: boolean) {
  const oneTime = balance.remainingOneTimeCredits ?? 0;
  const plan = Math.max(round(getCreditsLeft(balance) - oneTime), 0);
  // Starting credits are the only ones without a date that a Free project still gets. On other plans such credits
  // can also be added by hand, so they count as top-up credits there, as on the Subscription screen.
  const starting =
    balance.subscriptionPlanType === 'FREE'
      ? round(
          (balance.unusedOneTimeCredits ?? [])
            .filter(({ expirationDate }) => expirationDate === null)
            .reduce((sum, { credits }) => sum + credits, 0)
        )
      : 0;
  const now = new Date();
  const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0));

  return [
    {
      name: 'Plan credits',
      credits: plan,
      note: plan > 0 ? `Valid until ${dayLabel.format(monthEnd)}` : 'Used up this month',
      // The plan brings new credits next month, so its 0 is worth showing.
      isShown: plan > 0 || (planRenews && oneTime > 0),
    },
    {
      name: 'Starting credits',
      credits: starting,
      note: 'No expiration date',
      isShown: starting > 0,
    },
    {
      name: 'Top-up credits',
      credits: round(oneTime - starting),
      note: '',
      isShown: round(oneTime - starting) > 0,
    },
  ]
    .filter(({ isShown }) => isShown)
    .map((source, index, sources) =>
      index === 0
        ? source
        : { ...source, note: `Used after ${sources[index - 1].name.toLowerCase()}` }
    );
}

function MainNumber({ credits, label }: { credits: number; label: string }) {
  return (
    <p>
      <span className='text-3xl font-semibold'>{number.format(credits)}</span>{' '}
      {credits === 1 ? 'credit' : 'credits'} {label}
    </p>
  );
}

/** How many credits are left and what they consist of, or the month's usage for a plan without credits. */
export function BalanceSummary({
  balance,
  subscription,
}: {
  balance: CreditBalance;
  /** Undefined when it could not be loaded. */
  subscription: SubscriptionDetails | null | undefined;
}) {
  const { consumedCredits, availableCredits, subscriptionPlanType } = balance;
  if (!hasCredits(balance, subscription)) {
    return <MainNumber credits={consumedCredits} label='used this month' />;
  }

  const sources = getSources(balance, hasMonthlyCredits(subscription));
  return (
    // A part that moves to the next line starts at the left edge, and its border is cut off there.
    <div className='flex flex-wrap items-center gap-x-20 gap-y-4 overflow-hidden'>
      <div>
        <MainNumber credits={getCreditsLeft(balance)} label='left' />
        <p className='text-muted-foreground text-sm'>
          {number.format(consumedCredits)}
          {/* The Free plan has no monthly credits to compare with. */}
          {subscriptionPlanType !== 'FREE' &&
            availableCredits > 0 &&
            ` of ${number.format(availableCredits)}`}{' '}
          used this month
        </p>
      </div>
      {sources.length > 1 && (
        <dl className='-ml-10 flex flex-wrap gap-x-10 gap-y-4 border-l pl-10'>
          {sources.map(({ name, credits, note }) => (
            <div key={name}>
              <dt className='text-muted-foreground text-sm'>{name}</dt>
              <dd className='text-xl font-semibold'>{number.format(credits)}</dd>
              <dd className='text-muted-foreground text-xs'>{note}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
