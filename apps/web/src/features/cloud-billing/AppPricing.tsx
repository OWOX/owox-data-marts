import { useRef, useState, type MouseEvent } from 'react';
import { isAxiosError } from 'axios';
import { Link, useSearchParams } from 'react-router';
import { Alert, AlertDescription, AlertTitle } from '@owox/ui/components/alert';
import { Badge } from '@owox/ui/components/badge';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbSeparator,
} from '@owox/ui/components/breadcrumb';
import { Button } from '@owox/ui/components/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@owox/ui/components/select';
import { CardContent, CardFooter, CardHeader, CardTitle } from '@owox/ui/components/card';
import { Skeleton } from '@owox/ui/components/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@owox/ui/components/tabs';
import { isIntercomBooted, openIntercom } from '../../app/intercom/intercomUtils';
import { useProjectRoute } from '../../shared/hooks';
import { useUser } from '../idp/hooks/useAuthState';
import { useCanEdit } from '../idp/hooks/useRole';
import {
  findPricierMonthlyOffer,
  formatAmount,
  getMaxYearlySavings,
  getRuns,
  looksCheaper,
  topUpLinkState,
  useIsTopUpOnSale,
  useStartCheckout,
  type PricingOffer,
  type PricingPlan,
} from './app-pricing';
import { BillingLoadState } from './BillingLoadState';
import {
  cycleNames,
  useCloudBillingQuery,
  type RunPrice,
  type SubscriptionDetails,
} from './cloud-billing';
import { ApproximateSign, Runs } from './Runs';

const planCopy: Record<string, { name: string; recommended?: boolean }> = {
  individual_2026_10: { name: 'Individual' },
  team_2026_10: { name: 'Team', recommended: true },
};

const pricingCardClass =
  'dm-card flex min-w-0 flex-col gap-6 px-0! py-8! lg:row-span-3 lg:grid lg:grid-rows-subgrid lg:py-9!';
const bigNumberClass = 'text-4xl leading-tight font-semibold';
const supportEmailUrl = 'mailto:bi@owox.com';

// Support answers in the Intercom messenger. Where it has not booted (Intercom is not
// configured, the session is view-only, or its JWT was not issued), the link's own address
// opens an email instead.
function openSupportChat(event: MouseEvent<HTMLAnchorElement>) {
  if (!isIntercomBooted()) return;
  event.preventDefault();
  openIntercom();
}

const contactSupportLink = (
  <a href={supportEmailUrl} onClick={openSupportChat}>
    Contact support
  </a>
);

const packageKey = (offer: PricingOffer) => `${offer.currency}:${String(offer.creditsPerMonth)}`;
const offerKey = (offer: PricingOffer) => `${offer.priceId}:${packageKey(offer)}`;

/** Such as "Cloud · 60 credits / month · billed monthly". */
function describePlan({ name, creditsPerMonth, billingCycle }: SubscriptionDetails): string {
  if (billingCycle === 'NON_RECURRING') return name;
  return [
    name,
    creditsPerMonth > 0 && `${creditsPerMonth.toLocaleString()} credits / month`,
    // The billing API can get a new period before this app does.
    billingCycle in cycleNames && `billed ${cycleNames[billingCycle].toLowerCase()}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

function OfferSummary({
  offer,
  monthly,
  runPrice,
}: {
  offer: PricingOffer;
  monthly?: PricingOffer;
  runPrice?: string;
}) {
  const seats =
    offer.seats === null
      ? null
      : `Up to ${String(offer.seats)} ${offer.seats === 1 ? 'account' : 'accounts'}`;
  return (
    <>
      <p className='flex flex-wrap items-baseline gap-x-1'>
        <span className={bigNumberClass}>{formatAmount(offer, offer.billingPeriodMonths)}</span>
        {monthly && looksCheaper(offer, monthly) && (
          <span className='text-muted-foreground text-lg'>
            <span className='sr-only'>instead of </span>
            <s>{formatAmount(monthly)}</s>
          </span>
        )}
        <span className='text-muted-foreground text-sm'>/ month</span>
      </p>
      <div className='text-muted-foreground text-sm'>
        {(runPrice ?? seats) && (
          <p>
            {runPrice && (
              <>
                <ApproximateSign /> {runPrice} per run
              </>
            )}
            {runPrice && seats && ' · '}
            {seats}
          </p>
        )}
        <p className='min-h-lh'>
          {/* The quantity in Checkout is the credits for the whole billing period. */}
          {offer.billingCycle === 'yearly' &&
            `${formatAmount(offer)} billed yearly for ${(offer.creditsPerMonth * offer.billingPeriodMonths).toLocaleString()} credits`}
        </p>
      </div>
    </>
  );
}

export function AppPricing({ origin }: { origin: string }) {
  const project = useProjectRoute();
  const subscriptionUrl = project.scope('/project-settings/subscription');
  const user = useUser();
  const canEdit = useCanEdit();
  const [params, setParams] = useSearchParams();
  const cycle = params.get('billingCycle') === 'monthly' ? 'monthly' : 'yearly';
  const [checkoutError, setCheckoutError] = useState('');
  const [recovery, setRecovery] = useState<{
    userId: string;
    projectId: string;
    previousProductId: string | null;
    invoiceUrl: string | null;
  }>();
  // The package chosen on each plan card, kept when the billing period changes.
  const [selectedOffers, setSelectedOffers] = useState<Partial<Record<string, string>>>({});
  const submissionInFlight = useRef(false);
  const lastAttempt = useRef<{ key: string; id: string }>(undefined);
  const plans = useCloudBillingQuery<PricingPlan[]>(origin, '/api/stripe/app-pricing');
  const runPrice = useCloudBillingQuery<RunPrice>(origin, '/api/consumption/run-price');
  const yearlySavings = plans.isSuccess ? getMaxYearlySavings(plans.data) : 0;
  const subscription = useCloudBillingQuery<SubscriptionDetails | null>(
    origin,
    '/api/billing/subscription-details'
  );
  const checkout = useStartCheckout(origin);
  const canManageBilling = canEdit && !user?.viewOnly;
  const isTopUpOnSale = useIsTopUpOnSale(origin);
  const paidSubscription = subscription.data?.planType === 'PAID' ? subscription.data : null;
  const outstandingInvoice =
    paidSubscription === null &&
    canManageBilling &&
    recovery?.userId === user?.id &&
    recovery?.projectId === user?.projectId
      ? recovery
      : undefined;
  const hasRecoveryCard =
    outstandingInvoice !== undefined &&
    plans.isSuccess &&
    plans.data.some(plan => plan.productId === outstandingInvoice.previousProductId);
  const recoverPlanLink =
    outstandingInvoice &&
    (outstandingInvoice.invoiceUrl ? (
      <a href={outstandingInvoice.invoiceUrl} target='_blank' rel='noopener noreferrer'>
        Pay outstanding invoice
      </a>
    ) : (
      contactSupportLink
    ));
  const canBuy =
    canManageBilling && !outstandingInvoice && subscription.isSuccess && paidSubscription === null;

  async function startCheckout(offer: PricingOffer) {
    if (!canBuy || !user?.id || !user.projectId || submissionInFlight.current) return;
    const billingAccount = user.email?.trim();
    if (!billingAccount) {
      setCheckoutError('Your account needs an email address to start checkout.');
      return;
    }
    submissionInFlight.current = true;
    setCheckoutError('');
    const key = JSON.stringify([
      user.id,
      user.projectId,
      billingAccount,
      offer.priceId,
      offer.creditsPerMonth,
    ]);
    if (lastAttempt.current?.key !== key) {
      lastAttempt.current = { key, id: crypto.randomUUID() };
    }
    try {
      const packages = (plans.data ?? [])
        .flatMap(plan => plan.offers)
        .filter(candidate => candidate.priceId === offer.priceId).length;
      const result = await checkout.mutateAsync({
        priceId: offer.priceId,
        // Backends without credit packages reject this field, so send it only to pick a package.
        creditsPerMonth: packages > 1 ? offer.creditsPerMonth : undefined,
        billingAccount,
        attemptId: lastAttempt.current.id,
      });
      if (result.kind === 'outstanding-invoice') {
        setRecovery({
          userId: user.id,
          projectId: user.projectId,
          previousProductId: result.previousProductId,
          invoiceUrl: result.invoiceUrl,
        });
        return;
      }
      window.location.assign(result.url);
    } catch (error) {
      if (isAxiosError(error) && error.response?.status === 404) {
        setCheckoutError('This offer changed. Select an available plan.');
        void plans.refetch();
      } else {
        setCheckoutError('Could not open checkout. Try again or check your current subscription.');
      }
    } finally {
      submissionInFlight.current = false;
    }
  }

  function checkoutButton(offer: PricingOffer, name: string, primary: boolean) {
    return (
      <Button
        variant={primary ? 'default' : 'outline'}
        size='lg'
        className='w-full'
        onClick={() => {
          void startCheckout(offer);
        }}
        disabled={checkout.isPending || outstandingInvoice !== undefined}
        aria-label={`Select ${name} ${offer.currency.toUpperCase()}`}
      >
        {checkout.isPending &&
        checkout.variables.priceId === offer.priceId &&
        (checkout.variables.creditsPerMonth ?? offer.creditsPerMonth) === offer.creditsPerMonth
          ? 'Opening checkout…'
          : 'Select plan'}
      </Button>
    );
  }

  return (
    <div className='dm-page'>
      <header className='dm-page-header'>
        <Breadcrumb>
          <BreadcrumbList className='dm-page-header-title'>
            <BreadcrumbItem>
              <BreadcrumbLink asChild>
                <Link to={subscriptionUrl}>Subscription</Link>
              </BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <h1 aria-current='page' className='text-foreground'>
                Plans and pricing
              </h1>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      </header>
      <div className='dm-page-content space-y-4 pb-6'>
        {checkoutError && canManageBilling && (
          <Alert variant='destructive'>
            <AlertTitle>{checkoutError}</AlertTitle>
          </Alert>
        )}
        {params.get('checkout') === 'canceled' && (
          <Alert>
            <AlertTitle>Checkout canceled</AlertTitle>
            <AlertDescription>You can select a plan when you’re ready.</AlertDescription>
          </Alert>
        )}
        {outstandingInvoice && (!hasRecoveryCard || !outstandingInvoice.invoiceUrl) && (
          <Alert>
            <AlertTitle>Your previous subscription is unpaid</AlertTitle>
            <AlertDescription>
              <p>
                {outstandingInvoice.invoiceUrl
                  ? 'Pay the outstanding Stripe invoice to restore your previous subscription.'
                  : 'The invoice is currently unavailable. Contact support for help restoring your subscription.'}
              </p>
              {!hasRecoveryCard && recoverPlanLink && (
                <Button asChild variant='outline' size='sm' className='mt-2'>
                  {recoverPlanLink}
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}
        {paidSubscription && (
          <p className='text-muted-foreground text-sm'>
            Current plan:{' '}
            <Button asChild variant='link' className='h-auto p-0 text-left whitespace-normal'>
              <Link to={subscriptionUrl}>{describePlan(paidSubscription)}</Link>
            </Button>
          </p>
        )}
        {plans.isPending ? (
          <Skeleton className='h-20 w-full' aria-label='Loading plans' />
        ) : plans.isError ? (
          <div role='alert' className='flex flex-col items-start gap-2'>
            <p className='text-muted-foreground text-sm'>Plans could not be loaded.</p>
            <Button
              variant='outline'
              disabled={plans.isFetching}
              onClick={() => {
                void plans.refetch();
              }}
            >
              Try again
            </Button>
          </div>
        ) : (
          <>
            {plans.data.length > 0 && (
              <Tabs
                value={cycle}
                onValueChange={value => {
                  const next = new URLSearchParams(params);
                  next.set('billingCycle', value);
                  setParams(next, { replace: true });
                }}
              >
                <TabsList aria-label='Billing period'>
                  <TabsTrigger value='monthly'>Monthly</TabsTrigger>
                  <TabsTrigger value='yearly'>
                    Yearly
                    {yearlySavings > 0 && (
                      <Badge variant='secondary'>Save up to {yearlySavings}%</Badge>
                    )}
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            )}
            {subscription.isError && canEdit && !user?.viewOnly && (
              <BillingLoadState
                isPending={false}
                errorTitle='Could not check your subscription'
                onRetry={() => void subscription.refetch()}
              />
            )}
            {plans.data.length === 0 && (
              <Alert>
                <AlertTitle>No plans available for online purchase</AlertTitle>
              </Alert>
            )}
            <div className='grid grid-cols-1 gap-4 lg:grid-cols-3'>
              {plans.data.map(plan => {
                const copy = Object.prototype.hasOwnProperty.call(planCopy, plan.internalName)
                  ? planCopy[plan.internalName]
                  : undefined;
                const name = copy?.name ?? plan.name;
                const offers = plan.offers.filter(offer => offer.billingCycle === cycle);
                const chosen = selectedOffers[plan.productId];
                const firstOffer =
                  offers.find(offer => offerKey(offer) === chosen) ??
                  offers.find(offer => chosen?.endsWith(`:${packageKey(offer)}`)) ??
                  offers.at(0);
                const creditsPerRun = runPrice.data?.creditsPerRun;
                const runs =
                  firstOffer && creditsPerRun ? getRuns(firstOffer, creditsPerRun) : null;
                const volume = firstOffer && (
                  <span className='block text-left'>
                    <span className='flex flex-wrap items-baseline gap-x-1'>
                      <span className={bigNumberClass}>
                        {firstOffer.creditsPerMonth.toLocaleString()}
                      </span>{' '}
                      <span className='text-muted-foreground text-sm'>credits / month</span>
                    </span>
                    {/* The line keeps its place while the price of a run loads. */}
                    {(runs ?? runPrice.isPending) && (
                      <span className='block min-h-lh pl-px text-sm'>
                        {runs && <Runs count={runs.perMonth} />}
                      </span>
                    )}
                  </span>
                );
                const showRecoveryOnCard = outstandingInvoice?.previousProductId === plan.productId;
                const showCheckout =
                  firstOffer && !showRecoveryOnCard && (canBuy || outstandingInvoice !== undefined);
                return (
                  <div key={plan.productId} data-slot='card' className={pricingCardClass}>
                    <CardHeader>
                      <CardTitle className='flex flex-wrap items-center gap-2'>
                        {name}
                        {copy?.recommended && <Badge variant='secondary'>Recommended</Badge>}
                      </CardTitle>
                    </CardHeader>
                    <CardContent className='space-y-4 lg:row-start-2'>
                      {firstOffer ? (
                        <>
                          {offers.length > 1 ? (
                            <Select
                              value={offerKey(firstOffer)}
                              onValueChange={value => {
                                setSelectedOffers(current => ({
                                  ...current,
                                  [plan.productId]: value,
                                }));
                              }}
                            >
                              <SelectTrigger
                                aria-label='Credits per month'
                                className='w-full data-[size=default]:h-auto *:data-[slot=select-value]:line-clamp-none'
                              >
                                <SelectValue>{volume}</SelectValue>
                              </SelectTrigger>
                              <SelectContent>
                                {offers.map(offer => {
                                  const offerRuns = creditsPerRun
                                    ? getRuns(offer, creditsPerRun)
                                    : null;
                                  return (
                                    <SelectItem
                                      key={offerKey(offer)}
                                      value={offerKey(offer)}
                                      className='*:[span]:last:justify-between'
                                    >
                                      <span>
                                        {offer.creditsPerMonth.toLocaleString()} credits{' '}
                                        {offerRuns && (
                                          <span className='text-muted-foreground'>
                                            <Runs count={offerRuns.perMonth} />
                                          </span>
                                        )}
                                      </span>{' '}
                                      <span className='tabular-nums'>
                                        {formatAmount(offer, offer.billingPeriodMonths)}{' '}
                                        <span className='text-muted-foreground'>/ month</span>
                                      </span>
                                    </SelectItem>
                                  );
                                })}
                              </SelectContent>
                            </Select>
                          ) : (
                            <p>{volume}</p>
                          )}
                          <OfferSummary
                            offer={firstOffer}
                            monthly={findPricierMonthlyOffer(plan.offers, firstOffer)}
                            runPrice={runs?.price}
                          />
                        </>
                      ) : (
                        <p className='text-muted-foreground text-sm'>
                          Unavailable for this billing period
                        </p>
                      )}
                    </CardContent>
                    {(showRecoveryOnCard || paidSubscription !== null || showCheckout) && (
                      <CardFooter className='lg:row-start-3 lg:self-start'>
                        {showRecoveryOnCard && recoverPlanLink && (
                          <Button asChild variant='outline' size='lg' className='w-full'>
                            {recoverPlanLink}
                          </Button>
                        )}
                        {showCheckout &&
                          checkoutButton(
                            firstOffer,
                            name,
                            // The only plan on sale needs no "Recommended" badge to be the main choice.
                            copy?.recommended === true || plans.data.length === 1
                          )}
                        {paidSubscription && (
                          <Button asChild variant='outline' size='lg' className='w-full'>
                            {contactSupportLink}
                          </Button>
                        )}
                      </CardFooter>
                    )}
                  </div>
                );
              })}
              <div data-slot='card' className={pricingCardClass}>
                <CardHeader>
                  <CardTitle>Enterprise</CardTitle>
                </CardHeader>
                <CardContent className='space-y-4 lg:row-start-2'>
                  <p className={bigNumberClass}>Let’s talk</p>
                  <p className='text-muted-foreground text-sm'>
                    We size the subscription to your goals, set it up with you and stay with you.
                  </p>
                </CardContent>
                <CardFooter className='lg:row-start-3 lg:self-start'>
                  <Button asChild variant='outline' size='lg' className='w-full'>
                    <a href='https://www.owox.com/book-a-call' target='_blank' rel='noreferrer'>
                      Talk to Sales
                    </a>
                  </Button>
                </CardFooter>
              </div>
            </div>
          </>
        )}
        {/* Links for projects out of credits lead here, so this page must show the way to a top-up. */}
        {isTopUpOnSale && (
          <p className='text-muted-foreground text-sm'>
            Need more credits this month?{' '}
            <Button asChild variant='link' className='h-auto p-0'>
              <Link to={subscriptionUrl} state={topUpLinkState}>
                Buy top-up credits
              </Link>
            </Button>
          </p>
        )}
      </div>
    </div>
  );
}
