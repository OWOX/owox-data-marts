import { useQuery } from '@tanstack/react-query';
import apiClient, { type AxiosRequestConfig } from '../../app/api/apiClient';
import { useFlags } from '../../app/store/hooks';
import { useProjectId } from '../../shared/hooks/useProjectId';
import { buildProjectPath } from '../../utils/path';
import { trackEvent } from '../../utils/data-layer';
import { useUser } from '../idp/hooks/useAuthState';
import { projectSettingsApiService } from '../project-settings/overview/services';

export function getCloudBillingOrigin(flags: Record<string, unknown> | null): string | null {
  if (flags?.CLOUD_BILLING_ENABLED !== 'true') {
    return null;
  }
  const origin = flags.CLOUD_BILLING_API_ORIGIN;
  if (typeof origin !== 'string') return null;
  try {
    const url = new URL(origin);
    return url.protocol === 'https:' && (origin === url.origin || origin === `${url.origin}/`)
      ? url.origin
      : null;
  } catch {
    return null;
  }
}

type BillingLocalDate = [year: number, month: number, day: number];

export interface UnusedOneTimeCredits {
  credits: number;
  /** The last day the credits can be used. Null when they do not expire. */
  expirationDate: BillingLocalDate | null;
}

/** One-time credits can be used until the end of their last day in UTC. */
export function getExpirationTime([year, month, day]: BillingLocalDate): string {
  return new Date(Date.UTC(year, month - 1, day + 1) - 1).toISOString();
}

export interface CreditBalance {
  subscriptionPlanType: 'PAID' | 'FREE' | 'NOT_PAID';
  availableCredits: number;
  consumedCredits: number;
  creditUsagePercentage: number;
  /** Unused top-up credits and the starting credits of the Free plan. Older backends omit it. */
  remainingOneTimeCredits?: number;
  /** The same credits by their last day, the soonest to expire first. Older backends omit it. */
  unusedOneTimeCredits?: UnusedOneTimeCredits[];
}

/**
 * Plans without credits, such as Pay As You Go and internal ones, have only usage to show. A paid plan that is not
 * billed again has nothing available after its credits run out, so the balance alone does not tell them apart.
 */
export function hasCredits(
  { subscriptionPlanType, availableCredits }: CreditBalance,
  subscription: SubscriptionDetails | null | undefined
): boolean {
  return (
    subscriptionPlanType === 'FREE' ||
    (subscriptionPlanType === 'PAID' &&
      (availableCredits > 0 || (subscription?.creditsPerMonth ?? 0) > 0))
  );
}

export interface ConsumptionBranch {
  labels: Record<string, string>;
  consumption: number;
  childBranches: ConsumptionBranch[] | null;
}

export interface ConsumptionProjection {
  id: string;
  title: string;
  isEntityDeleted?: boolean;
  origin: string | null;
  childEntities: ConsumptionProjection[] | null;
}

export interface ConsumptionUnit {
  unit: string;
  consumption: number;
  roundedConsumption: number;
  consumptionUnitPrice: number;
  credits: number;
  updated: string;
  decomposition: ConsumptionBranch[] | null;
}

export interface ConsumptionProduct {
  product: string;
  credits: number;
  units: ConsumptionUnit[];
  entityProjections: Partial<Record<string, ConsumptionProjection[]>> | null;
}

export interface ConsumptionSummary {
  credits: number | null;
  actualCreditsCalculationRevision: string;
  products: ConsumptionProduct[];
}

export interface RunPrice {
  /** The highest rate of the project's run types. Null when its prices do not cover Data Marts runs. */
  creditsPerRun: number | null;
}

export interface SubscriptionDetails {
  billingAccount: string | null;
  name: string;
  status: 'ACTIVE' | 'CANCELED';
  startDate: BillingLocalDate;
  endDate: BillingLocalDate | null;
  billingCycle:
    | 'MONTHLY'
    | 'QUARTERLY'
    | 'SEMIANNUAL'
    | 'NINE_MONTHLY'
    | 'YEARLY'
    | 'NON_RECURRING';
  price: number;
  currency: string;
  credits: number;
  creditsPerMonth: number;
  planType: 'PAID' | 'FREE' | 'NOT_PAID';
  subscribeReason: string | null;
}

/** Whether the plan gives new credits every month. Pay As You Go renews too, but has no credits. */
export function hasMonthlyCredits(subscription: SubscriptionDetails | null | undefined): boolean {
  return subscription?.billingCycle !== 'NON_RECURRING' && (subscription?.creditsPerMonth ?? 0) > 0;
}

export const cycleNames: Record<
  Exclude<SubscriptionDetails['billingCycle'], 'NON_RECURRING'>,
  string
> = {
  MONTHLY: 'Monthly',
  QUARTERLY: 'Quarterly',
  SEMIANNUAL: 'Every 6 months',
  NINE_MONTHLY: 'Every 9 months',
  YEARLY: 'Yearly',
};

type BillingEndpoint =
  | '/api/bi-projects/balance'
  | '/api/consumption/project-summary'
  | '/api/consumption/run-price'
  | '/api/billing/subscription-details'
  | '/api/stripe/app-pricing'
  | '/api/stripe/app-top-up'
  | `/api/stripe/app-checkout-sessions/${string}`;

export function useCloudBillingQuery<T>(
  origin: string,
  endpoint: BillingEndpoint,
  period?: { year: number; month: number },
  active = true
) {
  const user = useUser();
  return useQuery({
    queryKey: ['cloud-billing', origin, user?.id, user?.projectId, endpoint, period],
    enabled: active && Boolean(user?.id && user.projectId),
    retry: false,
    queryFn: async ({ signal }) => {
      if (!user?.id || !user.projectId) throw new Error('Project session required');
      const config: AxiosRequestConfig = {
        baseURL: origin,
        signal,
        params: period,
        headers: { 'Content-Type': null },
        withCredentials: false,
        skipErrorToast: true,
        skipLogoutOnUnauthorizedRetry: true,
        expectedSession: { projectId: user.projectId, userId: user.id },
      };
      const { data } = await apiClient.get<T>(endpoint, config);
      return data;
    },
  });
}

export const CREDITS_CHECK_STALE_TIME_MS = 60_000;

export function useCreditsUsedUp(): boolean {
  const origin = getCloudBillingOrigin(useFlags().flags);
  const projectId = useProjectId();
  const query = useQuery({
    queryKey: ['cloud-billing', 'credits-status', projectId],
    // A failed check counts as "not used up" for the cache time only.
    queryFn: () =>
      projectSettingsApiService.getCreditsStatus().catch(() => ({ creditsUsedUp: false })),
    // The link target is a native billing page; without it there is nothing to show.
    enabled: origin !== null && projectId !== null,
    staleTime: CREDITS_CHECK_STALE_TIME_MS,
    retry: false,
  });
  return query.data?.creditsUsedUp === true;
}

/** Pricing of the project that the license key bills, or of this project in OWOX Cloud. */
export function usePricingUrl(): string | null {
  const { flags } = useFlags();
  const projectId = useProjectId();
  const cloudOrigin = flags?.LICENSE_CLOUD_ORIGIN;
  const billingProjectId = flags?.LICENSE_BILLING_PROJECT_ID;
  if (typeof cloudOrigin === 'string' && typeof billingProjectId === 'string' && billingProjectId) {
    return new URL(`/ui/${encodeURIComponent(billingProjectId)}/pricing`, cloudOrigin).href;
  }
  return getCloudBillingOrigin(flags) && projectId ? buildProjectPath(projectId, '/pricing') : null;
}

export type CreditsLinkSource =
  | 'run_history'
  | 'data_quality'
  | 'data_marts_list'
  | 'looker_studio_report'
  | 'quick_setup'
  | 'credit_consumption';

export function trackCreditsLinkClick(source: CreditsLinkSource): void {
  trackEvent({
    event: 'credits_link_clicked',
    category: 'Billing',
    action: 'CreditsLinkClicked',
    label: source,
    context: null,
    value: null,
    error: null,
    details: JSON.stringify({ source }),
  });
}
