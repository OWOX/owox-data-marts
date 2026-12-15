import { isAxiosError } from 'axios';
import { useId, useRef, useState } from 'react';
import { Alert, AlertTitle } from '@owox/ui/components/alert';
import { Button } from '@owox/ui/components/button';
import { CardContent, CardDescription, CardHeader, CardTitle } from '@owox/ui/components/card';
import { FormRadioCard, FormRadioCardGroup } from '@owox/ui/components/form';
import { Input } from '@owox/ui/components/input';
import { cn } from '@owox/ui/lib/utils';
import { useUser } from '../idp/hooks/useAuthState';
import { useCanEdit } from '../idp/hooks/useRole';
import { formatAmount, useStartCheckout, type CreditPack, type CreditPacks } from './app-pricing';
import { BillingLoadState } from './BillingLoadState';
import { useCloudBillingQuery } from './cloud-billing';

const number = new Intl.NumberFormat();
const creditsLabel = (credits: number) =>
  `${number.format(credits)} ${credits === 1 ? 'credit' : 'credits'}`;

const pricePerCredit = ({ amountMinor, credits, currency }: CreditPack) =>
  `${formatAmount({ amountMinor: amountMinor / credits, currency })} per credit`;

/** The cheapest pack that gives at least as many credits as the entered number, for no more money. */
function findBetterPack(packs: CreditPack[], custom: CreditPack, credits: number) {
  const total = custom.amountMinor * credits;
  return packs
    .filter(
      pack =>
        pack.currency === custom.currency &&
        pack.credits >= credits &&
        pack.amountMinor <= total &&
        (pack.credits > credits || pack.amountMinor < total)
    )
    .sort((a, b) => a.amountMinor - b.amountMinor || b.credits - a.credits)
    .at(0);
}

/** Top-up credits for the current project, shown to members who manage billing. */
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
  const packs = useCloudBillingQuery<CreditPacks>(
    origin,
    '/api/stripe/app-top-up',
    undefined,
    canManage
  );
  const checkout = useStartCheckout(origin, '/api/stripe/app-top-up-sessions');
  const [priceId, setPriceId] = useState<string>();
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
  if (!canManage || !packs.isFetched || unsupported) return null;
  // The plan can change while the page is open: then a refused purchase still needs its explanation.
  if (nothingToBuy) return errorAlert;

  const offers = packs.data?.offers ?? [];
  const fixedPacks = offers.filter(offer => !offer.customCredits);
  const selected =
    offers.find(offer => offer.priceId === priceId) ?? fixedPacks.at(0) ?? offers.at(0);
  const range = selected?.customCredits;
  const entered = Number(enteredCredits);
  const isEnteredIn = ({ min, max }: { min: number; max: number }) =>
    Number.isInteger(entered) && entered >= min && entered <= max;
  const isEnteredValid = !range || isEnteredIn(range);
  const isEnteredInvalid = enteredCredits !== '' && !isEnteredValid;
  const credits = range ? entered : (selected?.credits ?? 0);
  const total =
    selected &&
    formatAmount({
      amountMinor: range ? selected.amountMinor * credits : selected.amountMinor,
      currency: selected.currency,
    });
  const betterPack =
    selected && range && isEnteredValid ? findBetterPack(fixedPacks, selected, credits) : undefined;

  async function buy() {
    if (!selected || !isEnteredValid || !user?.id || !user.projectId || submissionInFlight.current)
      return;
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
      selected.priceId,
      credits,
    ]);
    if (lastAttempt.current?.key !== key) {
      lastAttempt.current = { key, id: crypto.randomUUID() };
    }
    try {
      const result = await checkout.mutateAsync({
        priceId: selected.priceId,
        credits: range ? credits : undefined,
        billingAccount,
        attemptId: lastAttempt.current.id,
      });
      if (result.kind === 'checkout') window.location.assign(result.url);
    } catch {
      setError('Could not open checkout. Try again or check your subscription.');
      void packs.refetch();
    } finally {
      submissionInFlight.current = false;
    }
  }

  return (
    <div className='dm-card flex flex-col gap-4' data-testid='buy-credits'>
      <CardHeader className='px-0'>
        <CardTitle id={`${id}-title`} role='heading' aria-level={2}>
          Buy top-up credits
        </CardTitle>
        <CardDescription>
          {hasMonthlyCredits
            ? 'Top-up credits are added to this project after payment. They are used after your plan’s monthly credits and carry over to the next month.'
            : 'Top-up credits are added to this project after payment and carry over to the next month.'}
        </CardDescription>
      </CardHeader>
      <CardContent className='space-y-4 px-0'>
        {errorAlert}
        {!packs.isSuccess || !selected ? (
          <BillingLoadState
            isPending={packs.isPending}
            errorTitle='Could not load credit packs'
            onRetry={() => void packs.refetch()}
          />
        ) : (
          <>
            <div role='radiogroup' aria-labelledby={`${id}-title`}>
              <FormRadioCardGroup className='xl:grid-cols-4'>
                {[...fixedPacks, ...offers.filter(offer => offer.customCredits)].map(offer => {
                  const { customCredits } = offer;
                  const isSelected = offer === selected;
                  return (
                    <FormRadioCard
                      key={offer.priceId}
                      value={offer.priceId}
                      label={
                        customCredits
                          ? 'Other amount'
                          : `${creditsLabel(offer.credits)} for ${formatAmount(offer)}`
                      }
                      description={
                        customCredits && isEnteredIn(customCredits)
                          ? `${pricePerCredit(offer)} · ${formatAmount({ ...offer, amountMinor: offer.amountMinor * entered })} total`
                          : pricePerCredit(offer)
                      }
                      checked={isSelected}
                      onChange={setPriceId}
                      disabled={checkout.isPending}
                      className='px-4'
                      data-testid={customCredits ? 'credits-other-amount' : undefined}
                    >
                      {customCredits && (
                        <div className='space-y-1'>
                          <Input
                            type='number'
                            min={customCredits.min}
                            max={customCredits.max}
                            step={1}
                            placeholder='Number of credits'
                            aria-label='Number of credits'
                            aria-describedby={`${id}-${offer.priceId}-range`}
                            aria-invalid={(isSelected && isEnteredInvalid) || undefined}
                            value={enteredCredits}
                            disabled={checkout.isPending}
                            // A focused number field changes its value on scroll, and with it the price.
                            onWheel={event => {
                              event.currentTarget.blur();
                            }}
                            // Not on focus: Tab from a pack to the button passes through this field.
                            onClick={() => {
                              setPriceId(offer.priceId);
                            }}
                            onChange={event => {
                              setPriceId(offer.priceId);
                              setEnteredCredits(event.target.value);
                            }}
                          />
                          <p
                            id={`${id}-${offer.priceId}-range`}
                            className={cn(
                              'text-sm',
                              isSelected && isEnteredInvalid
                                ? 'text-destructive'
                                : 'text-muted-foreground'
                            )}
                          >
                            From {number.format(customCredits.min)} to{' '}
                            {creditsLabel(customCredits.max)}
                          </p>
                        </div>
                      )}
                    </FormRadioCard>
                  );
                })}
              </FormRadioCardGroup>
            </div>
            <div className='flex flex-col gap-3 sm:flex-row sm:items-center'>
              <Button
                onClick={() => {
                  void buy();
                }}
                disabled={checkout.isPending || !isEnteredValid}
                data-testid='buy-credits-button'
              >
                {checkout.isPending
                  ? 'Opening checkout…'
                  : isEnteredValid
                    ? `Buy ${creditsLabel(credits)} for ${total ?? ''}`
                    : 'Buy credits'}
              </Button>
              <p className='text-muted-foreground text-sm'>Taxes are calculated at checkout.</p>
            </div>
            {betterPack && (
              <p className='text-sm' role='status'>
                {creditsLabel(betterPack.credits)} cost {formatAmount(betterPack)} as a pack.{' '}
                <Button
                  variant='link'
                  className='h-auto p-0'
                  disabled={checkout.isPending}
                  onClick={() => {
                    setPriceId(betterPack.priceId);
                  }}
                >
                  Choose this pack
                </Button>
              </p>
            )}
          </>
        )}
      </CardContent>
    </div>
  );
}
