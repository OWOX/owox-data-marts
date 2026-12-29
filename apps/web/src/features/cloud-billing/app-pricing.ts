import { useMutation } from '@tanstack/react-query';
import apiClient, { type AxiosRequestConfig } from '../../app/api/apiClient';
import { getTokenProvider } from '../../app/api/token-provider';
import { useUser } from '../idp/hooks/useAuthState';
import { useCloudBillingQuery } from './cloud-billing';

const stripeCheckoutOrigins = new Set([
  'https://checkout.stripe.com',
  'https://payments.bi.owox.com',
]);
const stripeInvoiceOrigins = new Set([
  'https://invoice.stripe.com',
  'https://payments.bi.owox.com',
]);

export interface PricingOffer {
  priceId: string;
  billingCycle: 'monthly' | 'yearly';
  billingPeriodMonths: number;
  currency: string;
  amountMinor: number;
  creditsPerMonth: number;
  /** Null when the plan sells credit packages without seats. */
  seats: number | null;
}

export interface PricingPlan {
  productId: string;
  internalName: string;
  name: string;
  offers: PricingOffer[];
}

/** The monthly offer with the same credits and seats, when paying yearly costs less. */
export function findPricierMonthlyOffer(
  offers: PricingOffer[],
  yearly: PricingOffer
): PricingOffer | undefined {
  if (yearly.billingCycle !== 'yearly') return undefined;
  return offers.find(
    offer =>
      offer.billingCycle === 'monthly' &&
      offer.currency === yearly.currency &&
      offer.creditsPerMonth === yearly.creditsPerMonth &&
      offer.seats === yearly.seats &&
      offer.amountMinor * yearly.billingPeriodMonths > yearly.amountMinor
  );
}

export function getMaxYearlySavings(plans: PricingPlan[]): number {
  let maxSavings = 0;
  for (const { offers } of plans) {
    for (const yearly of offers) {
      const monthly = findPricierMonthlyOffer(offers, yearly);
      if (!monthly) continue;

      const monthlyTotal = monthly.amountMinor * yearly.billingPeriodMonths;
      const savings = Math.floor(((monthlyTotal - yearly.amountMinor) * 100) / monthlyTotal);
      maxSavings = Math.max(maxSavings, savings);
    }
  }
  return maxSavings;
}

/** A one-time pack that adds a fixed number of credits, or the price of one credit when the buyer enters the number. */
export interface CreditPack {
  priceId: string;
  currency: string;
  amountMinor: number;
  credits: number;
  /** Set when the buyer enters the number of credits; `amountMinor` is then the price of one credit. */
  customCredits?: { min: number; max: number } | null;
}

export interface CreditPacks {
  /** False when the project's plan cannot buy credits online. */
  available: boolean;
  offers: CreditPack[];
}

export interface CheckoutSession {
  id: string;
  checkoutUrl: string | null;
  status: string;
  paymentStatus: string;
  /** `payment` for a credit pack. Older backends omit it. */
  mode?: 'subscription' | 'payment';
}

/** Router state of a link to the top-up block: the block scrolls into view and blinks. */
export const topUpLinkState = { showTopUp: true };

/** Whether this project can buy top-up credits. It does not depend on the role, like the links to the plans. */
export function useIsTopUpOnSale(origin: string): boolean {
  const { data } = useCloudBillingQuery<CreditPacks>(origin, '/api/stripe/app-top-up');
  return data !== undefined && data.available && data.offers.length > 0;
}

interface StartCheckout {
  priceId: string;
  /** Selects the credit package when a price offers several. Credit packs omit it. */
  creditsPerMonth?: number;
  /** The number of credits bought at the price of one credit. Packs omit it. */
  credits?: number;
  billingAccount: string;
  attemptId: string;
}

type CheckoutPath = '/api/stripe/app-checkout-sessions' | '/api/stripe/app-top-up-sessions';

interface CheckoutConflict {
  code: string;
  invoiceUrl: string | null;
  previousProductId?: string | null;
}

function trustedStripeUrl(value: string | null, origins: ReadonlySet<string>): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return origins.has(url.origin) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function getMinorDigits(currency: string): number {
  const format = new Intl.NumberFormat(undefined, { style: 'currency', currency });
  return format.resolvedOptions().maximumFractionDigits ?? 2;
}

/** Whether the yearly price per month, which is shown in whole units, still looks lower than the monthly price. */
export function looksCheaper(yearly: PricingOffer, monthly: PricingOffer): boolean {
  const unit = 10 ** getMinorDigits(yearly.currency);
  const shown = Math.round(yearly.amountMinor / yearly.billingPeriodMonths / unit) * unit;
  return shown < monthly.amountMinor;
}

export function formatAmount(
  { amountMinor, currency }: { amountMinor: number; currency: string },
  dividedBy = 1
): string {
  const minorDigits = getMinorDigits(currency);
  const fractionDigits = dividedBy > 1 ? 0 : minorDigits;
  const format = new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
    // Whole amounts drop the fraction; the rest keep all of it: $25 and $1.50.
    minimumFractionDigits: amountMinor % 10 ** minorDigits === 0 ? 0 : fractionDigits,
    maximumFractionDigits: fractionDigits,
  });
  return format.format(amountMinor / 10 ** minorDigits / dividedBy);
}

/** Estimates the runs that the credits cover. */
export function countRuns(credits: number, creditsPerRun: number): number {
  // Floating point makes 7 / 0.07 slightly less than 100; the small addition keeps it at 100 runs.
  return Math.floor(credits / creditsPerRun + 1e-6);
}

/** Estimates the runs that the monthly credits of an offer cover and the price of one run, such as 20 and $0.54. */
export function getRuns(
  offer: PricingOffer,
  creditsPerRun: number
): { perMonth: number; price: string } | null {
  const perMonth = countRuns(offer.creditsPerMonth, creditsPerRun);
  if (perMonth < 1) return null;
  const price =
    offer.amountMinor / 10 ** getMinorDigits(offer.currency) / offer.billingPeriodMonths / perMonth;
  const format = new Intl.NumberFormat(undefined, { style: 'currency', currency: offer.currency });
  return { perMonth, price: format.format(price) };
}

export function useStartCheckout(
  origin: string,
  path: CheckoutPath = '/api/stripe/app-checkout-sessions'
) {
  const user = useUser();
  return useMutation({
    mutationFn: async (request: StartCheckout) => {
      if (!user?.id || !user.projectId) throw new Error('Project session required');
      const config: AxiosRequestConfig = {
        baseURL: origin,
        withCredentials: false,
        skipErrorToast: true,
        skipLogoutOnUnauthorizedRetry: true,
        expectedSession: { projectId: user.projectId, userId: user.id },
        validateStatus: status => (status >= 200 && status < 300) || status === 409,
      };
      const { data, status } = await apiClient.post<CheckoutSession | CheckoutConflict>(
        path,
        request,
        config
      );
      const provider = getTokenProvider();
      if (provider?.getProjectId?.() !== user.projectId || provider.getUserId?.() !== user.id) {
        throw new Error('The active project or account changed');
      }
      if (status === 409) {
        if (!('code' in data) || data.code !== 'UNPAID_SUBSCRIPTION') {
          throw new Error('Could not start checkout');
        }
        return {
          kind: 'outstanding-invoice' as const,
          invoiceUrl: trustedStripeUrl(data.invoiceUrl, stripeInvoiceOrigins),
          previousProductId: data.previousProductId ?? null,
        };
      }
      const url = trustedStripeUrl(
        'checkoutUrl' in data ? data.checkoutUrl : null,
        stripeCheckoutOrigins
      );
      if (!url) throw new Error('Invalid Stripe Checkout URL');
      return { kind: 'checkout' as const, url };
    },
  });
}
