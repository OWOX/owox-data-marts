import { isAxiosError } from 'axios';
import { useEffect, useId, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { Alert, AlertTitle } from '@owox/ui/components/alert';
import { Button } from '@owox/ui/components/button';
import { CardContent, CardDescription, CardHeader, CardTitle } from '@owox/ui/components/card';
import { FormRadioCard, FormRadioCardGroup } from '@owox/ui/components/form';
import { Input } from '@owox/ui/components/input';
import { cn } from '@owox/ui/lib/utils';
import { CollapsibleCardReveal } from '../../shared/components/CollapsibleCard';
import { useUser } from '../idp/hooks/useAuthState';
import { useCanEdit } from '../idp/hooks/useRole';
import { AdminsHoverCard } from '../project-members/components/AdminsHoverCard';
import {
  countRuns,
  formatAmount,
  getMinorDigits,
  topUpLinkState,
  useStartCheckout,
  type CreditPack,
  type CreditPacks,
} from './app-pricing';
import { BillingLoadState } from './BillingLoadState';
import { useCloudBillingQuery, type RunPrice } from './cloud-billing';
import { Runs } from './Runs';

const number = new Intl.NumberFormat();
const creditsLabel = (credits: number) =>
  `${number.format(credits)} ${credits === 1 ? 'credit' : 'credits'}`;

const pricePerCredit = ({ amountMinor, credits, currency }: CreditPack) =>
  `${formatAmount({ amountMinor: amountMinor / credits, currency })} per credit`;

const presetSums = [30, 50, 100];

/** Whole credits for about $30, $50 and $100 at the price of one credit, offered when no packs are sold. */
function getPresets(offer: CreditPack): CreditPack[] {
  const { amountMinor, currency, customCredits } = offer;
  if (!customCredits) return [];
  const credits = presetSums
    .map(sum => Math.floor((sum * 10 ** getMinorDigits(currency)) / amountMinor))
    .filter(count => count >= customCredits.min && count <= customCredits.max);
  return [...new Set(credits)].map(count => ({
    ...offer,
    credits: count,
    amountMinor: amountMinor * count,
    customCredits: null,
  }));
}

/** Presets share a price ID. "Other amount" stays selected when the price of one credit changes. */
const offerKey = ({ priceId, credits, currency, customCredits }: CreditPack) =>
  customCredits ? `${currency}:other` : `${priceId}:${String(credits)}`;

/** Scrolls to the block and blinks three times, once for each click on a link to the block. */
function LinkTargetRing() {
  const location = useLocation();
  const navigate = useNavigate();
  const [isLinkTarget] = useState(
    () => (location.state as Partial<typeof topUpLinkState> | null)?.showTopUp === true
  );

  useEffect(() => {
    if (!isLinkTarget) return;
    // The state survives a reload and Back, so clear it.
    void navigate({ search: location.search, hash: location.hash }, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the block appears
  }, []);

  return isLinkTarget ? (
    <>
      <CollapsibleCardReveal navigationKey='top-up' />
      <div
        aria-hidden='true'
        className='border-brand-blue-500 pointer-events-none absolute inset-0 m-0 rounded-md border-2 opacity-0 motion-safe:animate-[soft-glow_1s_ease-in-out_3]'
        data-testid='buy-credits-ring'
      />
    </>
  ) : null;
}

/** Top-up credits for the current project. Members who cannot manage billing see the prices and cannot pay. */
export function BuyCredits({
  origin,
  hasMonthlyCredits,
}: {
  origin: string;
  hasMonthlyCredits: boolean;
}) {
  const user = useUser();
  const canEdit = useCanEdit();
  const canManage = canEdit && !user?.viewOnly;
  const packs = useCloudBillingQuery<CreditPacks>(origin, '/api/stripe/app-top-up');
  const runPrice = useCloudBillingQuery<RunPrice>(origin, '/api/consumption/run-price');
  const creditsPerRun = runPrice.data?.creditsPerRun;
  const estimateRuns = (credits: number) => (creditsPerRun ? countRuns(credits, creditsPerRun) : 0);
  const checkout = useStartCheckout(origin, '/api/stripe/app-top-up-sessions');
  const [selectedKey, setSelectedKey] = useState<string>();
  const [enteredCredits, setEnteredCredits] = useState('');
  const [error, setError] = useState('');
  const submissionInFlight = useRef(false);
  const lastAttempt = useRef<{ key: string; id: string }>(undefined);
  const id = useId();

  // A backend without credit packs answers 404: there is nothing to buy.
  const unsupported = isAxiosError(packs.error) && packs.error.response?.status === 404;
  const nothingToBuy = packs.data && (!packs.data.available || packs.data.offers.length === 0);
  const errorAlert = error ? (
    <Alert variant='destructive'>
      <AlertTitle>{error}</AlertTitle>
    </Alert>
  ) : null;
  // Until the first answer it is unknown whether the plan can buy credits, so nothing is shown.
  if (!packs.isFetched || unsupported) return null;
  // The plan can change while the page is open: then a refused purchase still needs its explanation.
  if (nothingToBuy) return errorAlert;

  const customOffers = packs.data?.offers.filter(offer => offer.customCredits) ?? [];
  const fixedPacks = packs.data?.offers.filter(offer => !offer.customCredits) ?? [];
  const offers = [
    ...(fixedPacks.length > 0 ? fixedPacks : customOffers.flatMap(getPresets)),
    ...customOffers,
  ];
  const selected = offers.find(offer => offerKey(offer) === selectedKey) ?? offers.at(0);
  const range = selected?.customCredits;
  const entered = Number(enteredCredits);
  const isEnteredIn = ({ min, max }: { min: number; max: number }) =>
    Number.isInteger(entered) && entered >= min && entered <= max;
  const isEnteredValid = !range || isEnteredIn(range);
  const isEnteredInvalid = enteredCredits !== '' && !isEnteredValid;
  const credits = range ? entered : (selected?.credits ?? 0);
  const enteredRuns = range && isEnteredValid ? estimateRuns(entered) : 0;
  // The entered number costs the same as a pack with this number of credits.
  const purchase =
    (range &&
      fixedPacks.find(pack => pack.currency === selected.currency && pack.credits === entered)) ??
    selected;
  const total =
    purchase &&
    formatAmount({
      amountMinor: purchase.customCredits ? purchase.amountMinor * credits : purchase.amountMinor,
      currency: purchase.currency,
    });

  function select(key: string) {
    setSelectedKey(key);
    setError('');
  }

  async function buy() {
    if (!canManage || !purchase || !isEnteredValid || submissionInFlight.current) return;
    if (!user?.id || !user.projectId) return;
    const billingAccount = user.email?.trim();
    if (!billingAccount) {
      setError('Your account needs an email address to start checkout.');
      return;
    }
    submissionInFlight.current = true;
    setError('');
    const key = JSON.stringify([
      user.id,
      user.projectId,
      billingAccount,
      purchase.priceId,
      credits,
    ]);
    if (lastAttempt.current?.key !== key) {
      lastAttempt.current = { key, id: crypto.randomUUID() };
    }
    try {
      const result = await checkout.mutateAsync({
        priceId: purchase.priceId,
        // A pack has its own number of credits; the rest is sold by the price of one credit.
        credits: customOffers.some(offer => offer.priceId === purchase.priceId)
          ? credits
          : undefined,
        billingAccount,
        attemptId: lastAttempt.current.id,
      });
      // The billing API checks unpaid subscriptions only for plans, so this answer is not expected here.
      if (result.kind !== 'checkout') throw new Error('Unexpected unpaid subscription');
      window.location.assign(result.url);
    } catch {
      setError('Could not open checkout. Try again or check your subscription.');
      void packs.refetch();
    } finally {
      submissionInFlight.current = false;
    }
  }

  return (
    <div
      data-slot='card'
      className='dm-card relative flex scroll-mt-4 flex-col gap-4'
      data-testid='buy-credits'
    >
      <CardHeader className='px-0'>
        <CardTitle id={`${id}-title`} role='heading' aria-level={2}>
          Buy top-up credits
        </CardTitle>
        <CardDescription>
          {hasMonthlyCredits
            ? 'Top-up credits are added to this project after payment and are valid for one year. They are used after your plan’s monthly credits.'
            : 'Top-up credits are added to this project after payment and are valid for one year.'}
        </CardDescription>
      </CardHeader>
      <CardContent className='space-y-4 px-0'>
        {!packs.isSuccess || !selected ? (
          <>
            {errorAlert}
            <BillingLoadState
              isPending={packs.isPending}
              errorTitle='Could not load credit packs'
              onRetry={() => void packs.refetch()}
            />
          </>
        ) : (
          <>
            <LinkTargetRing />
            <div role='radiogroup' aria-labelledby={`${id}-title`}>
              <FormRadioCardGroup className='xl:grid-cols-4'>
                {offers.map(offer => {
                  const { customCredits } = offer;
                  const key = offerKey(offer);
                  const isSelected = offer === selected;
                  return (
                    <FormRadioCard
                      key={key}
                      value={key}
                      label={
                        customCredits
                          ? 'Other amount'
                          : `${creditsLabel(offer.credits)} for ${formatAmount(offer)}`
                      }
                      description={pricePerCredit(isSelected && purchase ? purchase : offer)}
                      checked={isSelected}
                      onChange={select}
                      disabled={checkout.isPending}
                      className='px-4'
                      data-testid={customCredits ? 'credits-other-amount' : undefined}
                    >
                      {/* This row is as high as the field, so the cards always have the same height. */}
                      {customCredits ? (
                        <Input
                          type='number'
                          min={customCredits.min}
                          max={customCredits.max}
                          step={1}
                          className='dm-card-formcontrol -mt-2 h-8'
                          placeholder={`${number.format(customCredits.min)} to ${creditsLabel(customCredits.max)}`}
                          aria-label={`Number of credits, from ${number.format(customCredits.min)} to ${number.format(customCredits.max)}`}
                          aria-describedby={`${id}-note`}
                          aria-invalid={(isSelected && isEnteredInvalid) || undefined}
                          value={enteredCredits}
                          disabled={checkout.isPending}
                          // A focused number field changes its value on scroll, and with it the price.
                          onWheel={event => {
                            event.currentTarget.blur();
                          }}
                          // Not on focus: Tab from a pack to the button passes through this field.
                          onClick={() => {
                            select(key);
                          }}
                          onChange={event => {
                            select(key);
                            setEnteredCredits(event.target.value);
                          }}
                        />
                      ) : (
                        <div className='text-muted-foreground -mt-2 flex h-8 items-center text-sm'>
                          {estimateRuns(offer.credits) > 0 && (
                            <span>
                              <Runs count={estimateRuns(offer.credits)} />
                            </span>
                          )}
                        </div>
                      )}
                    </FormRadioCard>
                  );
                })}
              </FormRadioCardGroup>
            </div>
            {/* The longest message takes two lines in a narrow window. */}
            <div className='flex flex-col gap-3 sm:min-h-10 sm:flex-row sm:items-center'>
              <Button
                onClick={() => {
                  void buy();
                }}
                disabled={!canManage || checkout.isPending || !isEnteredValid}
                data-testid='buy-credits-button'
              >
                {checkout.isPending
                  ? 'Opening checkout…'
                  : isEnteredValid
                    ? `Buy ${creditsLabel(credits)} for ${total ?? ''}`
                    : 'Buy credits'}
              </Button>
              <p
                id={`${id}-note`}
                role='status'
                className={cn(
                  'text-sm',
                  canManage && (isEnteredInvalid || error)
                    ? 'text-destructive'
                    : 'text-muted-foreground'
                )}
              >
                {!canManage ? (
                  <>
                    Your project role can’t buy credits. Ask a{' '}
                    <AdminsHoverCard>
                      <span
                        tabIndex={0}
                        className='cursor-help underline decoration-dotted underline-offset-2'
                      >
                        Project Admin
                      </span>
                    </AdminsHoverCard>
                    .
                  </>
                ) : range && !isEnteredValid ? (
                  `Enter a whole number from ${number.format(range.min)} to ${number.format(range.max)}.`
                ) : error ? (
                  error
                ) : (
                  <>
                    {enteredRuns > 0 && (
                      <>
                        <Runs count={enteredRuns} />.{' '}
                      </>
                    )}
                    Taxes are calculated at checkout.
                  </>
                )}
              </p>
            </div>
          </>
        )}
      </CardContent>
    </div>
  );
}
