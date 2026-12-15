import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import apiClient from '../../app/api/apiClient';
import { useUser } from '../idp/hooks/useAuthState';
import type { User } from '../idp/types';
import { Subscription } from './Subscription';
import type { CreditPacks } from './app-pricing';
import type { CreditBalance, SubscriptionDetails } from './cloud-billing';

vi.mock('../../app/api/apiClient', () => ({ default: { get: vi.fn() } }));
vi.mock('../idp/hooks/useAuthState', () => ({
  useUser: vi.fn(),
}));

const origin = 'https://ib.example.test';
const freePlan: SubscriptionDetails = {
  billingAccount: null,
  name: 'Free',
  status: 'ACTIVE',
  startDate: [2026, 11, 1],
  endDate: null,
  billingCycle: 'NON_RECURRING',
  price: 0,
  currency: 'USD',
  credits: 0,
  creditsPerMonth: 0,
  planType: 'FREE',
  subscribeReason: 'FIRST_INTERACTION',
};

function renderSubscription(
  subscription: SubscriptionDetails | Error,
  user: Partial<User> = {},
  {
    balance = null,
    packs = { available: true, offers: [] },
    route = '/',
  }: { balance?: CreditBalance | null | Error; packs?: CreditPacks; route?: string } = {}
) {
  vi.mocked(useUser).mockReturnValue({
    id: 'user-1',
    projectId: 'project-1',
    roles: ['viewer'],
    ...user,
  });
  vi.mocked(apiClient.get).mockImplementation((url: string) => {
    const data = url.endsWith('subscription-details')
      ? subscription
      : url.endsWith('balance')
        ? balance
        : packs;
    return data instanceof Error ? Promise.reject(data) : Promise.resolve({ data });
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[route]}>
        <Subscription origin={origin} />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('Subscription notices', () => {
  it('shows the actual subscription status for an active Internal plan', async () => {
    renderSubscription({ ...freePlan, name: 'Internal', planType: 'NOT_PAID' });

    expect(await screen.findByRole('heading', { name: 'Internal' })).toBeInTheDocument();
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.queryByText('Unpaid')).not.toBeInTheDocument();
    expect(screen.queryByText('Price')).not.toBeInTheDocument();
    expect(screen.queryByText('Starting credits')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Billing help' })).toHaveAttribute(
      'href',
      'https://support.owox.com/hc/en-us/sections/12401110143892'
    );
  });

  it.each([
    ['PREVIOUS_SUBSCRIPTION_UNPAID', /previous subscription was unpaid/],
    ['PREVIOUS_SUBSCRIPTION_CANCELED', /previous subscription was canceled/],
  ])('explains a move to Free with reason %s', async (subscribeReason, message) => {
    renderSubscription({ ...freePlan, subscribeReason });

    fireEvent.click(
      await screen.findByRole('button', { name: 'Why this project is on the Free plan' })
    );
    expect(await screen.findByRole('dialog', { name: 'Free plan details' })).toHaveTextContent(
      message
    );
    expect(screen.getByRole('heading', { name: 'Free' })).toBeInTheDocument();
    expect(screen.getByText('Active')).toBeInTheDocument();
  });

  it.each([
    freePlan,
    {
      ...freePlan,
      name: 'Team',
      planType: 'PAID' as const,
      subscribeReason: 'PREVIOUS_SUBSCRIPTION_UNPAID',
    },
  ])('shows no notice for $name without a move to Free', async subscription => {
    renderSubscription(subscription);

    expect(await screen.findByRole('heading', { name: subscription.name })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Why this project is on the Free plan' })
    ).not.toBeInTheDocument();
  });
});

it('renders the billing dates from the IB calendar date arrays', async () => {
  renderSubscription({
    ...freePlan,
    name: 'Team',
    planType: 'PAID',
    billingCycle: 'MONTHLY',
    endDate: [2026, 12, 1],
  });
  const format = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });

  expect(await screen.findByText(format.format(new Date('2026-11-01')))).toBeInTheDocument();
  expect(screen.getByText(format.format(new Date('2026-12-01')))).toBeInTheDocument();
  expect(screen.getByText('Price')).toBeInTheDocument();
  expect(screen.getByText('Credits per month')).toBeInTheDocument();
  expect(apiClient.get).toHaveBeenCalledWith(
    '/api/billing/subscription-details',
    expect.objectContaining({ baseURL: origin, skipLogoutOnUnauthorizedRetry: true })
  );
});

it('shows credits for a one-time plan with a positive credit allowance', async () => {
  renderSubscription({ ...freePlan, name: 'Internal', planType: 'NOT_PAID', credits: 250 });

  expect(await screen.findByText('Starting credits')).toBeInTheDocument();
  expect(screen.getByText('250')).toBeInTheDocument();
  expect(screen.queryByText('Price')).not.toBeInTheDocument();
});

describe('Subscription billing portal', () => {
  const internalPlan: SubscriptionDetails = {
    ...freePlan,
    name: 'Internal',
    planType: 'NOT_PAID',
    billingAccount: 'billing@example.test',
  };

  it.each([
    internalPlan,
    { ...internalPlan, name: 'Team', planType: 'PAID' as const, billingCycle: 'MONTHLY' as const },
  ])('offers pricing and the Stripe portal for $name with a billing account', async plan => {
    renderSubscription(plan, { roles: ['editor'] });

    const link = await screen.findByRole('link', { name: 'Change card & billing info' });
    expect(link).toHaveAttribute(
      'href',
      expect.stringMatching(/^https:\/\/payments\.bi\.owox\.com\/p\/login\//)
    );
    expect(link).toHaveAttribute('target', '_blank');
    expect(
      screen.getByRole('link', { name: plan.planType === 'PAID' ? 'Manage' : 'View plans' })
    ).toHaveAttribute('href', '/ui/project-1/pricing');
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    fireEvent.focus(screen.getByRole('button', { name: 'About signing in to Stripe' }));
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Use the billing account email above to receive a sign-in link from Stripe.'
    );
  });

  it.each([
    { ...freePlan, billingAccount: 'billing@example.test' },
    { ...internalPlan, billingAccount: null },
  ])(
    'keeps pricing available for $name without an eligible billing account',
    async subscription => {
      renderSubscription(subscription, { roles: ['editor'] });

      expect(
        await screen.findByRole('link', {
          name: subscription.planType === 'FREE' ? 'Upgrade' : 'View plans',
        })
      ).toHaveAttribute('href', '/ui/project-1/pricing');
      expect(
        screen.queryByRole('link', { name: 'Change card & billing info' })
      ).not.toBeInTheDocument();
    }
  );

  it('allows viewers to open pricing without exposing the billing portal', async () => {
    renderSubscription(internalPlan);

    expect(await screen.findByRole('link', { name: 'View plans' })).toHaveAttribute(
      'href',
      '/ui/project-1/pricing'
    );
    expect(
      screen.queryByRole('link', { name: 'Change card & billing info' })
    ).not.toBeInTheDocument();
  });
});

describe('Subscription pricing action', () => {
  it.each(['FIRST_INTERACTION', 'PREVIOUS_SUBSCRIPTION_UNPAID', 'PREVIOUS_SUBSCRIPTION_CANCELED'])(
    'offers a primary Upgrade action on Free with reason %s',
    async subscribeReason => {
      renderSubscription({ ...freePlan, subscribeReason });

      await screen.findByRole('heading', { name: 'Free' });
      const action = screen.getByRole('link', { name: 'Upgrade' });
      expect(action).toHaveAttribute('href', '/ui/project-1/pricing');
      expect(action).toHaveClass('bg-primary');
      expect(screen.queryByRole('link', { name: 'View plans' })).not.toBeInTheDocument();
    }
  );

  it('offers Manage with the existing link style on a paid plan', async () => {
    renderSubscription({ ...freePlan, name: 'Individual', planType: 'PAID' });

    const action = await screen.findByRole('link', { name: 'Manage' });
    expect(action).toHaveAttribute('href', '/ui/project-1/pricing');
    expect(action).toHaveClass('text-primary');
    expect(action).not.toHaveClass('bg-primary');
    expect(screen.queryByRole('link', { name: 'Upgrade' })).not.toBeInTheDocument();
  });
});

describe('Subscription billing cycle', () => {
  it.each(['FREE', 'NOT_PAID'] as const)('is hidden for a %s plan without one', async planType => {
    renderSubscription({ ...freePlan, planType });

    expect(await screen.findByText('Start date')).toBeInTheDocument();
    expect(screen.queryByText('Billing cycle')).not.toBeInTheDocument();
  });

  it('is shown for a plan that renews', async () => {
    renderSubscription({ ...freePlan, planType: 'PAID', billingCycle: 'YEARLY' });

    expect(await screen.findByText('Billing cycle')).toBeInTheDocument();
    expect(screen.getByText('Yearly')).toBeInTheDocument();
  });
});

describe('Subscription with top-up credits', () => {
  const cloud: SubscriptionDetails = {
    ...freePlan,
    name: 'Cloud',
    planType: 'PAID',
    billingCycle: 'MONTHLY',
    credits: 100,
    creditsPerMonth: 100,
    price: 4900,
  };
  const balance: CreditBalance = {
    subscriptionPlanType: 'PAID',
    availableCredits: 150,
    consumedCredits: 80,
    creditUsagePercentage: 53.33,
    remainingOneTimeCredits: 50,
  };

  beforeEach(() => {
    vi.mocked(apiClient.get).mockClear();
  });

  it('shows the top-up credits left next to the plan credits', async () => {
    renderSubscription(cloud, {}, { balance });

    expect(await screen.findByText('Extra credits left')).toBeInTheDocument();
    expect(screen.getByText('50')).toBeInTheDocument();
    expect(screen.getByText('Credits per month')).toBeInTheDocument();
  });

  it.each([0, undefined])('hides top-up credits when there are none (%s)', async remaining => {
    renderSubscription(cloud, {}, { balance: { ...balance, remainingOneTimeCredits: remaining } });

    await screen.findByRole('heading', { name: 'Cloud' });
    expect(screen.queryByText('Extra credits left')).not.toBeInTheDocument();
  });

  it('does not call the starting credits of the Free plan a top-up', async () => {
    renderSubscription(
      { ...freePlan, credits: 30 },
      {},
      { balance: { ...balance, subscriptionPlanType: 'FREE', remainingOneTimeCredits: 18 } }
    );

    expect(await screen.findByText('Credits left')).toBeInTheDocument();
    expect(screen.getByText('18')).toBeInTheDocument();
    expect(screen.queryByText('Extra credits left')).not.toBeInTheDocument();
  });

  it('lets users retry loading the top-up credits', async () => {
    renderSubscription(cloud, {}, { balance: new Error('offline') });

    expect(await screen.findByText('Could not load your credit balance')).toBeInTheDocument();
    vi.mocked(apiClient.get).mockResolvedValue({ data: balance });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Extra credits left')).toBeInTheDocument();
    expect(screen.queryByText('Could not load your credit balance')).not.toBeInTheDocument();
  });

  it.each([
    ['Cloud', cloud, 'used after your plan’s monthly credits'],
    ['Free', freePlan, 'after payment and carry over'],
    ['unknown', new Error('offline'), 'after payment and carry over'],
  ])('offers credit packs to editors on the %s plan', async (_, plan, description) => {
    renderSubscription(
      plan,
      { roles: ['editor'], email: 'billing@example.test' },
      {
        balance,
        packs: {
          available: true,
          offers: [{ priceId: 'price_pack', currency: 'usd', amountMinor: 50000, credits: 500 }],
        },
      }
    );

    expect(await screen.findByRole('heading', { name: 'Buy top-up credits' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /^Buy [\d,]+ credits for/ })).toBeEnabled();
    expect(screen.getByText(new RegExp(description))).toBeInTheDocument();
  });

  it('does not offer credit packs to viewers', async () => {
    renderSubscription(cloud, {}, { balance });

    await screen.findByRole('heading', { name: 'Cloud' });
    expect(screen.queryByRole('heading', { name: 'Buy top-up credits' })).not.toBeInTheDocument();
    expect(apiClient.get).not.toHaveBeenCalledWith('/api/stripe/app-top-up', expect.anything());
  });

  it('confirms a canceled credit purchase', async () => {
    renderSubscription(cloud, {}, { balance, route: '/?checkout=canceled' });

    expect(await screen.findByText('Checkout canceled')).toBeInTheDocument();
  });
});
