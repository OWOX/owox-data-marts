import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import apiClient from '../../app/api/apiClient';
import { useCanEdit } from '../idp/hooks/useRole';
import { AppPricing } from './AppPricing';
import type { CreditPacks, PricingPlan } from './app-pricing';
import type { SubscriptionDetails } from './cloud-billing';

vi.mock('../../app/api/apiClient', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../../app/api/token-provider', () => ({
  getTokenProvider: () => ({ getProjectId: () => 'project-1', getUserId: () => 'user-1' }),
}));
vi.mock('../idp/hooks/useAuthState', () => ({
  useUser: () => ({ id: 'user-1', projectId: 'project-1', email: 'billing@example.test' }),
}));
vi.mock('../idp/hooks/useRole', () => ({ useCanEdit: vi.fn(() => true) }));
vi.mock('../../shared/hooks/useProjectId', () => ({ useProjectId: () => 'project-1' }));
const isIntercomBooted = vi.hoisted(() => vi.fn(() => false));
vi.mock('../../app/intercom/intercomUtils', async importOriginal => ({
  ...(await importOriginal<typeof import('../../app/intercom/intercomUtils')>()),
  isIntercomBooted,
}));

beforeEach(() => {
  vi.mocked(useCanEdit).mockReturnValue(true);
  vi.mocked(apiClient.get).mockClear();
});

const plans: PricingPlan[] = [
  {
    productId: 'prod_individual',
    internalName: 'individual_2026_10',
    name: 'Individual',
    offers: [
      {
        priceId: 'price_individual_monthly',
        billingCycle: 'monthly',
        billingPeriodMonths: 1,
        currency: 'usd',
        amountMinor: 29500,
        creditsPerMonth: 150,
        seats: 2,
      },
      {
        priceId: 'price_individual',
        billingCycle: 'yearly',
        billingPeriodMonths: 12,
        currency: 'usd',
        amountMinor: 318600,
        creditsPerMonth: 150,
        seats: 2,
      },
    ],
  },
];
const catalogWithTeam = [
  ...plans,
  {
    ...plans[0],
    name: 'Team',
    productId: 'prod_team',
    internalName: 'team_2026_10',
    offers: plans[0].offers.map(offer => ({
      ...offer,
      priceId: `price_team_${offer.billingCycle}`,
    })),
  },
];
const invoiceUrl = 'https://invoice.stripe.com/i/example';

interface RenderOptions {
  packs?: CreditPacks;
  catalogFailures?: number;
  /** Undefined when the billing API does not have the endpoint yet. */
  creditsPerRun?: number | null | Promise<never>;
}

const freePlan: Partial<SubscriptionDetails> = {
  name: 'Free',
  planType: 'FREE',
  creditsPerMonth: 30,
  billingCycle: 'NON_RECURRING',
};
const teamPlan: Partial<SubscriptionDetails> = {
  name: 'Team',
  planType: 'PAID',
  creditsPerMonth: 400,
  billingCycle: 'MONTHLY',
};

function renderPricing(
  catalog = plans,
  route = '/',
  subscription: Partial<SubscriptionDetails> = freePlan,
  {
    packs = { available: true, offers: [] },
    catalogFailures = 0,
    creditsPerRun,
  }: RenderOptions = {}
) {
  let failuresLeft = catalogFailures;
  vi.mocked(apiClient.get).mockImplementation((url: string) => {
    if (url.endsWith('app-pricing') && failuresLeft-- > 0) {
      return Promise.reject(new Error('Catalog unavailable'));
    }
    if (url.endsWith('run-price')) {
      return creditsPerRun === undefined
        ? Promise.reject(new Error('Not found'))
        : Promise.resolve(creditsPerRun).then(value => ({ data: { creditsPerRun: value } }));
    }
    return Promise.resolve({
      data: url.endsWith('app-pricing')
        ? catalog
        : url.endsWith('app-top-up')
          ? packs
          : subscription,
    });
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[route]}>
        <AppPricing origin='https://ib.example.test' />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

async function requestCheckout(
  recoveryUrl: string | null,
  {
    catalog = plans,
    selection = 'Individual',
    previousProductId = 'prod_individual',
  }: { catalog?: PricingPlan[]; selection?: string; previousProductId?: string | null } = {}
) {
  vi.mocked(apiClient.post).mockResolvedValueOnce({
    status: 409,
    data: { code: 'UNPAID_SUBSCRIPTION', invoiceUrl: recoveryUrl, previousProductId },
  });
  renderPricing(catalog);
  fireEvent.click(await screen.findByRole('button', { name: `Select ${selection} USD` }));
}

it('lets users reload the catalog after a failed request', async () => {
  renderPricing(plans, '/', undefined, { catalogFailures: 1 });

  expect(await screen.findByRole('alert')).toHaveTextContent('Plans could not be loaded.');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

  expect(await screen.findByText('Individual')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

const topUpLink = { name: 'Buy top-up credits' };
const packs: CreditPacks = {
  available: true,
  offers: [{ priceId: 'price_pack', currency: 'usd', amountMinor: 50000, credits: 500 }],
};

it('links to top-up credits without their prices, even when plans could not be loaded', async () => {
  renderPricing(plans, '/', undefined, { catalogFailures: 1, packs });

  expect(await screen.findByText('Plans could not be loaded.')).toBeInTheDocument();
  expect(await screen.findByRole('link', topUpLink)).toHaveAttribute(
    'href',
    expect.stringMatching(/\/project-settings\/subscription$/)
  );
  expect(screen.queryByText(/500 credits/)).not.toBeInTheDocument();
});

it.each([
  ['the plan cannot buy them', { ...packs, available: false }],
  ['none are sold', { ...packs, offers: [] }],
])('does not link to top-up credits when %s', async (_, response) => {
  renderPricing(plans, '/', undefined, { packs: response });

  expect(await screen.findByText('Individual')).toBeInTheDocument();
  await vi.waitFor(() => {
    expect(apiClient.get).toHaveBeenCalledWith('/api/stripe/app-top-up', expect.anything());
  });
  expect(screen.queryByRole('link', topUpLink)).not.toBeInTheDocument();
});

it('links members who cannot manage billing to top-up credits too', async () => {
  vi.mocked(useCanEdit).mockReturnValue(false);
  renderPricing(plans, '/', undefined, { packs });

  expect(await screen.findByRole('link', topUpLink)).toBeInTheDocument();
});

describe('App Pricing billing periods', () => {
  it('shows the yearly savings and rounds the monthly equivalent while keeping the exact total', async () => {
    renderPricing();
    expect(await screen.findByRole('tab', { name: 'Yearly Save up to 10%' })).toBeInTheDocument();
    expect(screen.getByText('$266')).toBeInTheDocument();
    expect(screen.getByText('$3,186 billed yearly for 1,800 credits')).toBeInTheDocument();
    expect(screen.getByText('$295').tagName).toBe('S');
  });

  it('shows the discount on the monthly view so users can compare periods', async () => {
    renderPricing(plans, '/?billingCycle=monthly');
    expect(await screen.findByRole('tab', { name: 'Yearly Save up to 10%' })).toBeInTheDocument();
    expect(screen.getByText('$295')).toBeInTheDocument();
    expect(screen.queryByText('instead of')).not.toBeInTheDocument();
  });

  it('shows no monthly price to compare with when paying yearly is not cheaper', async () => {
    const samePrice = plans.map(plan => ({
      ...plan,
      offers: plan.offers.map(offer => ({
        ...offer,
        amountMinor: 4000 * offer.billingPeriodMonths,
      })),
    }));
    renderPricing(samePrice);
    expect(await screen.findByText(/^\$480 billed yearly/)).toBeInTheDocument();
    expect(screen.queryByText('instead of')).not.toBeInTheDocument();
  });

  it.each([
    [500, 5400, '$5'],
    [4990, 59600, '$50'],
    // Paying yearly costs more here, although the rounded price looks lower.
    [3140, 37740, '$31'],
  ])(
    'hides the monthly price when there is no visible saving (%d a month, %d a year)',
    async (monthly, yearly, shown) => {
      const smallSaving = plans.map(plan => ({
        ...plan,
        offers: plan.offers.map(offer => ({
          ...offer,
          amountMinor: offer.billingCycle === 'monthly' ? monthly : yearly,
        })),
      }));
      renderPricing(smallSaving);
      expect(await screen.findByText(shown)).toBeInTheDocument();
      expect(screen.queryByText('instead of')).not.toBeInTheDocument();
    }
  );

  it('omits the discount when the monthly price covers a different package', async () => {
    const differentPackages = plans.map(plan => ({
      ...plan,
      offers: plan.offers.map(offer =>
        offer.billingCycle === 'monthly' ? { ...offer, seats: 1 } : offer
      ),
    }));
    renderPricing(differentPackages);
    expect(await screen.findByRole('tab', { name: 'Yearly' })).toBeInTheDocument();
    expect(screen.queryByText(/Save up to/)).not.toBeInTheDocument();
    expect(screen.queryByText('instead of')).not.toBeInTheDocument();
  });

  it('shows no saving between two monthly prices of the same package', async () => {
    const [monthly] = plans[0].offers;
    const cheaper = { ...monthly, priceId: 'price_cheaper', amountMinor: 20000 };
    renderPricing([{ ...plans[0], offers: [cheaper, monthly] }], '/?billingCycle=monthly');

    expect(await screen.findByText('$200')).toBeInTheDocument();
    expect(screen.queryByText('instead of')).not.toBeInTheDocument();
    expect(screen.queryByText(/Save up to/)).not.toBeInTheDocument();
  });
});

it('links to the current plan and offers support on every card while a paid subscription blocks new checkout', async () => {
  renderPricing(catalogWithTeam, '/', teamPlan, { creditsPerRun: 0.1 });

  const currentPlan = await screen.findByRole('link', {
    name: 'Team · 400 credits / month · billed monthly',
  });
  expect(currentPlan).toHaveAttribute('href', '/ui/project-1/project-settings/subscription');
  const supportLinks = screen.getAllByRole('link', { name: 'Contact support' });
  expect(supportLinks).toHaveLength(catalogWithTeam.length);
  for (const link of supportLinks) expect(link).toHaveAttribute('href', 'mailto:bi@owox.com');
  expect(screen.queryByRole('button', { name: /^Select / })).not.toBeInTheDocument();
});

it.each([
  [
    'it is billed every 6 months',
    { billingCycle: 'SEMIANNUAL' as const },
    'Team · 400 credits / month · billed every 6 months',
  ],
  ['it has no monthly credits', { creditsPerMonth: 0 }, 'Team · billed monthly'],
  ['it is not billed again', { billingCycle: 'NON_RECURRING' as const }, 'Team'],
  [
    'this version of the app does not know its billing period',
    { billingCycle: 'WEEKLY' as SubscriptionDetails['billingCycle'] },
    'Team · 400 credits / month',
  ],
])('describes the current plan when %s', async (_, changes, name) => {
  renderPricing(plans, '/', { ...teamPlan, ...changes });

  expect(await screen.findByRole('link', { name })).toBeInTheDocument();
});

it('does not show the current plan on Free', async () => {
  renderPricing();

  expect(await screen.findByRole('button', { name: /^Select / })).toBeEnabled();
  expect(screen.queryByText(/Current plan/)).not.toBeInTheDocument();
});

it('opens the support chat from "Contact support" when Intercom has booted', async () => {
  const intercom = vi.fn();
  window.Intercom = intercom;
  isIntercomBooted.mockReturnValue(true);
  try {
    renderPricing(plans, '/', teamPlan);
    const link = await screen.findByRole('link', { name: 'Contact support' });

    // fireEvent returns false when the handler cancelled the navigation to the email address.
    expect(fireEvent.click(link)).toBe(false);
    expect(intercom).toHaveBeenCalledWith('show');
  } finally {
    isIntercomBooted.mockReturnValue(false);
    delete window.Intercom;
  }
});

it('leaves "Contact support" to the email address when Intercom is loaded but has not booted', async () => {
  const intercom = vi.fn();
  window.Intercom = intercom;
  try {
    renderPricing(plans, '/', teamPlan);
    const link = await screen.findByRole('link', { name: 'Contact support' });

    expect(fireEvent.click(link)).toBe(true);
    expect(intercom).not.toHaveBeenCalled();
  } finally {
    delete window.Intercom;
  }
});

it.each([
  { catalog: plans, primary: 'Individual', case: 'the only plan' },
  { catalog: catalogWithTeam, primary: 'Team', case: 'the recommended plan' },
])('highlights the button of $case', async ({ catalog, primary }) => {
  renderPricing(catalog);

  const buttons = await screen.findAllByRole('button', { name: /^Select / });
  expect(buttons).toHaveLength(catalog.length);
  const highlighted = buttons.filter(button => button.classList.contains('bg-primary'));
  expect(highlighted).toEqual([screen.getByRole('button', { name: `Select ${primary} USD` })]);
});

describe('App Pricing credit packages', () => {
  const cloud: PricingPlan[] = [
    {
      productId: 'prod_cloud',
      internalName: 'packages_plan',
      name: 'Cloud',
      offers: [10, 20, 40].map((credits, index) => ({
        priceId: 'price_cloud_monthly',
        billingCycle: 'monthly' as const,
        billingPeriodMonths: 1,
        currency: 'usd',
        amountMinor: [1300, 2600, 5900][index],
        creditsPerMonth: credits,
        seats: null,
      })),
    },
  ];

  it('lets users pick a package and starts checkout for it', async () => {
    // The request fails so the test does not navigate to Stripe.
    vi.mocked(apiClient.post).mockRejectedValueOnce(new Error('offline'));
    renderPricing(cloud, '/?billingCycle=monthly');

    const packages = await screen.findByRole('combobox', { name: 'Credits per month' });
    expect(screen.getByText('$13')).toBeInTheDocument();
    expect(packages).toHaveTextContent('10 credits / month');
    expect(screen.queryByText(/Up to/)).not.toBeInTheDocument();

    fireEvent.pointerDown(packages, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    fireEvent.click(await screen.findByRole('option', { name: '20 credits $26 / month' }));
    expect(await screen.findByText('$26')).toBeInTheDocument();
    expect(packages).toHaveTextContent('20 credits / month');

    fireEvent.click(screen.getByRole('button', { name: 'Select Cloud USD' }));
    expect(await screen.findByText(/Could not open checkout/)).toBeInTheDocument();
    expect(apiClient.post).toHaveBeenCalledWith(
      '/api/stripe/app-checkout-sessions',
      expect.objectContaining({ priceId: 'price_cloud_monthly', creditsPerMonth: 20 }),
      expect.any(Object)
    );
  });

  it('compares the yearly price with the monthly price of the chosen package', async () => {
    const monthly = cloud[0].offers;
    const yearly = monthly.map(offer => ({
      ...offer,
      priceId: 'price_cloud_yearly',
      billingCycle: 'yearly' as const,
      billingPeriodMonths: 12,
      amountMinor: offer.amountMinor * 10,
    }));
    renderPricing([{ ...cloud[0], offers: [...[...monthly].reverse(), ...yearly] }]);

    expect((await screen.findByText('$13')).tagName).toBe('S');
    fireEvent.pointerDown(screen.getByRole('combobox', { name: 'Credits per month' }), {
      button: 0,
      ctrlKey: false,
      pointerType: 'mouse',
    });
    fireEvent.click(await screen.findByRole('option', { name: '20 credits $22 / month' }));
    expect((await screen.findByText('$26')).tagName).toBe('S');
    expect(screen.queryByText('$13')).not.toBeInTheDocument();
  });

  it('keeps the chosen currency when the billing period changes', async () => {
    const offer = (billingCycle: 'monthly' | 'yearly', currency: string, amountMinor: number) => ({
      priceId: `price_cloud_${billingCycle}_${currency}`,
      billingCycle,
      billingPeriodMonths: billingCycle === 'monthly' ? 1 : 12,
      currency,
      amountMinor,
      creditsPerMonth: 20,
      seats: null,
    });
    renderPricing(
      [
        {
          ...cloud[0],
          offers: [
            offer('monthly', 'eur', 2500),
            offer('monthly', 'usd', 2600),
            offer('yearly', 'eur', 25000),
            offer('yearly', 'usd', 26000),
          ],
        },
      ],
      '/?billingCycle=monthly'
    );

    const packages = await screen.findByRole('combobox', { name: 'Credits per month' });
    fireEvent.pointerDown(packages, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    fireEvent.click(await screen.findByRole('option', { name: '20 credits $26 / month' }));
    expect(await screen.findByRole('button', { name: 'Select Cloud USD' })).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole('tab', { name: /Yearly/ }), { button: 0, ctrlKey: false });

    expect(await screen.findByRole('tab', { name: /Yearly/, selected: true })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Select Cloud USD' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Select Cloud EUR' })).not.toBeInTheDocument();
    expect(screen.getByText('$26').tagName).toBe('S');
  });

  it('leaves the package out of checkout when the price has only one', async () => {
    // Backends without credit packages reject the field.
    vi.mocked(apiClient.post).mockRejectedValueOnce(new Error('offline'));
    renderPricing(plans, '/?billingCycle=monthly');

    fireEvent.click(await screen.findByRole('button', { name: 'Select Individual USD' }));

    expect(await screen.findByText(/Could not open checkout/)).toBeInTheDocument();
    const [, body] = vi.mocked(apiClient.post).mock.lastCall ?? [];
    expect(JSON.stringify(body)).not.toContain('creditsPerMonth');
  });

  it('shows the runs of the chosen package and the price of one run', async () => {
    const yearly = cloud[0].offers.map(offer => ({
      ...offer,
      priceId: 'price_cloud_yearly',
      billingCycle: 'yearly' as const,
      billingPeriodMonths: 12,
      amountMinor: offer.amountMinor * 10,
    }));
    renderPricing([{ ...cloud[0], offers: [...cloud[0].offers, ...yearly] }], '/', undefined, {
      creditsPerRun: 0.5,
    });

    // $130 a year is $10.83 a month for 20 runs.
    expect(await screen.findByText('$0.54 per run')).toBeInTheDocument();
    // The quantity in Checkout is the credits of the whole year.
    expect(screen.getByText('$130 billed yearly for 120 credits')).toBeInTheDocument();
    const packages = screen.getByRole('combobox', { name: 'Credits per month' });
    expect(packages).toHaveTextContent('10 credits / month≈About 20 runs');

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Monthly' }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.pointerDown(packages, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    fireEvent.click(
      await screen.findByRole('option', { name: '40 credits About 80 runs $59 / month' })
    );
    expect(await screen.findByText('$0.74 per run')).toBeInTheDocument();
    expect(packages).toHaveTextContent('40 credits / month≈About 80 runs');
    expect(screen.queryByText(/billed yearly/)).not.toBeInTheDocument();
  });

  it.each([
    ['the project has no price for runs', null],
    ['the billing API does not return it', undefined],
    ['one run costs more than the monthly credits', 40],
    ['the price of a run is 0', 0],
  ])('shows only credits when %s', async (_, creditsPerRun) => {
    renderPricing(cloud, '/?billingCycle=monthly', undefined, { creditsPerRun });

    const packages = await screen.findByRole('combobox', { name: 'Credits per month' });
    await vi.waitFor(() => {
      expect(apiClient.get).toHaveBeenCalledWith('/api/consumption/run-price', expect.anything());
    });
    await vi.waitFor(() => {
      expect(packages).toHaveTextContent(/10 credits \/ month$/);
    });
    expect(screen.queryByText(/per run/)).not.toBeInTheDocument();
    fireEvent.pointerDown(packages, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    expect(await screen.findByRole('option', { name: '10 credits $13 / month' })).toBeVisible();
  });

  it.each([
    ['usd', 7, 0.07, '100 runs', '$0.27 per run'],
    ['jpy', 10, 0.5, '20 runs', '¥135 per run'],
  ])(
    'calculates runs in %s for %d credits',
    async (currency, creditsPerMonth, rate, runs, text) => {
      const offer = { ...cloud[0].offers[0], amountMinor: 2700, currency, creditsPerMonth };
      renderPricing([{ ...cloud[0], offers: [offer] }], '/?billingCycle=monthly', undefined, {
        creditsPerRun: rate,
      });

      expect(await screen.findByText(text)).toBeInTheDocument();
      expect(screen.getByText(runs)).toBeInTheDocument();
    }
  );

  it('sells plans while the price of a run is loading', async () => {
    renderPricing(cloud, '/?billingCycle=monthly', undefined, {
      creditsPerRun: new Promise<never>(() => undefined),
    });

    expect(await screen.findByRole('button', { name: 'Select Cloud USD' })).toBeEnabled();
    expect(screen.queryByText(/per run/)).not.toBeInTheDocument();
  });

  it('shows a single package without a selector', async () => {
    renderPricing(plans, '/?billingCycle=monthly', undefined, { creditsPerRun: 0.5 });

    const details = await screen.findByText('$0.98 per run · Up to 2 accounts');
    expect(details.closest('[data-slot="card"]')).toHaveTextContent(
      '150 credits / month≈About 300 runs'
    );
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });
});

describe('App Pricing recovery from an unpaid subscription', () => {
  it('links to the invoice on the previous plan even when checkout started on another plan', async () => {
    await requestCheckout(invoiceUrl, {
      catalog: catalogWithTeam,
      selection: 'Team',
    });
    const link = await screen.findByRole('link', { name: 'Pay outstanding invoice' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(link).toHaveAttribute('href', invoiceUrl);
    expect(link.closest('[data-slot="card"]')).toHaveTextContent('Individual');
    expect(screen.getByRole('button', { name: 'Select Team USD' })).toBeDisabled();
    expect(apiClient.post).toHaveBeenCalledWith(
      '/api/stripe/app-checkout-sessions',
      expect.objectContaining({
        priceId: 'price_team_yearly',
        billingAccount: 'billing@example.test',
      }),
      expect.any(Object)
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Select Individual USD' })).not.toBeInTheDocument();
  });

  it('keeps the invoice available when the previous plan is unknown', async () => {
    await requestCheckout(invoiceUrl, { previousProductId: null });
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('link', { name: 'Pay outstanding invoice' })).toHaveAttribute(
      'href',
      invoiceUrl
    );
    expect(screen.getByRole('button', { name: 'Select Individual USD' })).toBeDisabled();
  });

  it.each([null, 'https://invoice.stripe.com.example.test/pay'])(
    'keeps checkout blocked when a trusted invoice link is unavailable (%s)',
    async recoveryUrl => {
      await requestCheckout(recoveryUrl);
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'The invoice is currently unavailable'
      );
      expect(
        screen.queryByRole('link', { name: 'Pay outstanding invoice' })
      ).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Contact support' })).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Select Individual USD' })
      ).not.toBeInTheDocument();
    }
  );
});
