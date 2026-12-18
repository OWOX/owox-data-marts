import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AxiosError, type AxiosResponse } from 'axios';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import apiClient from '../../app/api/apiClient';
import { useUser } from '../idp/hooks/useAuthState';
import { useCanEdit } from '../idp/hooks/useRole';
import type { User } from '../idp/types';
import { topUpLinkState, type CreditPacks } from './app-pricing';
import { AppPricing } from './AppPricing';
import { BuyCredits } from './BuyCredits';

vi.mock('../../app/api/apiClient', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../../app/api/token-provider', () => ({
  getTokenProvider: () => ({ getProjectId: () => 'project-1', getUserId: () => 'user-1' }),
}));
vi.mock('../idp/hooks/useAuthState', () => ({
  useUser: vi.fn(),
}));
vi.mock('../../shared/hooks/useProjectId', () => ({ useProjectId: () => 'project-1' }));
vi.mock('../idp/hooks/useRole', () => ({ useCanEdit: vi.fn(() => true) }));

const user = {
  id: 'user-1',
  projectId: 'project-1',
  email: 'billing@example.test',
} as User;

const packs: CreditPacks = {
  available: true,
  offers: [
    { priceId: 'price_pack_500', currency: 'usd', amountMinor: 50000, credits: 500 },
    { priceId: 'price_pack_1000', currency: 'usd', amountMinor: 90000, credits: 1000 },
  ],
};

function renderBuyCredits(response: CreditPacks = packs, creditsPerRun: number | null = 0.1) {
  vi.mocked(apiClient.get).mockImplementation(url =>
    Promise.resolve({ data: url.endsWith('run-price') ? { creditsPerRun } : response })
  );
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <BuyCredits origin='https://ib.example.test' hasMonthlyCredits />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

/** The block is empty before the answer too, so tests of an empty block must wait for the answer. */
async function settleRequests() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 20));
  });
}

beforeEach(() => {
  vi.mocked(apiClient.get).mockReset();
  vi.mocked(apiClient.post).mockReset();
  vi.mocked(useCanEdit).mockReturnValue(true);
  vi.mocked(useUser).mockReturnValue(user);
});

const withCustomAmount: CreditPacks = {
  available: true,
  offers: [
    {
      priceId: 'price_credit',
      currency: 'usd',
      amountMinor: 400,
      credits: 1,
      customCredits: { min: 3, max: 2000 },
    },
    { priceId: 'price_pack_15', currency: 'usd', amountMinor: 5000, credits: 15 },
    { priceId: 'price_pack_30_eur', currency: 'eur', amountMinor: 100, credits: 30 },
    { priceId: 'price_pack_100', currency: 'usd', amountMinor: 30000, credits: 100 },
  ],
};

async function enterCredits(credits: string) {
  const input = await screen.findByRole('spinbutton', { name: /^Number of credits/ });
  fireEvent.change(input, { target: { value: credits } });
  return input;
}

describe('Buy credits', () => {
  it('starts a one-time payment for the selected pack', async () => {
    // The request fails so the test does not navigate to Stripe.
    vi.mocked(apiClient.post).mockRejectedValueOnce(new Error('offline'));
    renderBuyCredits();

    expect(await screen.findByRole('radio', { name: /^500 credits for \$500/ })).toBeChecked();
    expect(screen.queryByText('Other amount')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /^1,000 credits for \$900/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Buy 1,000 credits for $900' }));

    expect(await screen.findByText(/Could not open checkout/)).toBe(screen.getByRole('status'));
    expect(apiClient.post).toHaveBeenCalledWith(
      '/api/stripe/app-top-up-sessions',
      {
        priceId: 'price_pack_1000',
        billingAccount: 'billing@example.test',
        attemptId: expect.any(String) as string,
      },
      expect.objectContaining({ baseURL: 'https://ib.example.test', withCredentials: false })
    );
    expect(apiClient.get).toHaveBeenCalledWith(
      '/api/stripe/app-top-up',
      expect.objectContaining({ baseURL: 'https://ib.example.test' })
    );
    fireEvent.click(screen.getByRole('radio', { name: /^500 credits/ }));
    expect(screen.queryByText(/Could not open checkout/)).not.toBeInTheDocument();
  });

  it('scrolls to the block and blinks once for each click on the pricing page link', async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    vi.mocked(apiClient.get).mockImplementation(url =>
      Promise.resolve({
        data: url.endsWith('app-top-up') ? packs : url.endsWith('app-pricing') ? [] : null,
      })
    );
    const router = createMemoryRouter([
      { path: '/', element: <AppPricing origin='https://ib.example.test' /> },
      {
        path: '*',
        element: <BuyCredits origin='https://ib.example.test' hasMonthlyCredits />,
      },
    ]);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    );

    fireEvent.click(await screen.findByRole('link', { name: 'Buy top-up credits' }));
    expect(await screen.findByTestId('buy-credits-ring')).toBeInTheDocument();
    await vi.waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalled();
    });
    expect(scrollIntoView.mock.contexts[0]).toBe(screen.getByTestId('buy-credits'));
    expect(router.state.location.state).toBeNull();

    await act(() => router.navigate(-1));
    expect(screen.queryByTestId('buy-credits')).not.toBeInTheDocument();
    scrollIntoView.mockClear();
    await act(() => router.navigate(1));
    expect(screen.getByTestId('buy-credits')).toBeInTheDocument();
    await settleRequests();
    expect(screen.queryByTestId('buy-credits-ring')).not.toBeInTheDocument();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('keeps the rest of the address when it clears the mark of the link', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    vi.mocked(apiClient.get).mockResolvedValue({ data: packs });
    const router = createMemoryRouter(
      [{ path: '*', element: <BuyCredits origin='https://ib.example.test' hasMonthlyCredits /> }],
      { initialEntries: [{ pathname: '/a', search: '?b=1', hash: '#c', state: topUpLinkState }] }
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    );

    expect(await screen.findByTestId('buy-credits-ring')).toBeInTheDocument();
    expect(router.state.location).toMatchObject({
      pathname: '/a',
      search: '?b=1',
      hash: '#c',
      state: null,
    });
  });

  it('retries the same purchase attempt after a failure', async () => {
    vi.mocked(apiClient.post).mockRejectedValue(new Error('offline'));
    renderBuyCredits();

    fireEvent.click(await screen.findByRole('button', { name: 'Buy 500 credits for $500' }));
    await screen.findByText(/Could not open checkout/);
    fireEvent.click(screen.getByRole('button', { name: 'Buy 500 credits for $500' }));
    await vi.waitFor(() => {
      expect(apiClient.post).toHaveBeenCalledTimes(2);
    });

    const attempts = vi
      .mocked(apiClient.post)
      .mock.calls.map(([, body]) => (body as { attemptId: string }).attemptId);
    expect(attempts[0]).toBe(attempts[1]);
  });

  it.each([
    ['the plan cannot buy credits', { ...packs, available: false }],
    ['no packs are sold', { ...packs, offers: [] }],
  ])('shows nothing when %s', async (_, response) => {
    const { container } = renderBuyCredits(response);

    expect(container).toBeEmptyDOMElement();
    await settleRequests();
    expect(apiClient.get).toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });

  it('shows an error when the backend answers with an unpaid subscription', async () => {
    vi.mocked(apiClient.post).mockResolvedValueOnce({
      status: 409,
      data: { code: 'UNPAID_SUBSCRIPTION', invoiceUrl: null },
    });
    renderBuyCredits();

    fireEvent.click(await screen.findByRole('button', { name: 'Buy 500 credits for $500' }));

    expect(await screen.findByText(/Could not open checkout/)).toBeInTheDocument();
  });

  it('keeps the error when the plan can no longer buy credits', async () => {
    renderBuyCredits();
    const button = await screen.findByRole('button', { name: 'Buy 500 credits for $500' });
    vi.mocked(apiClient.post).mockRejectedValueOnce(new Error('TOP_UP_UNAVAILABLE'));
    vi.mocked(apiClient.get).mockResolvedValue({ data: { ...packs, available: false } });

    fireEvent.click(button);
    await settleRequests();

    expect(screen.getByText(/Could not open checkout/)).toBeInTheDocument();
    expect(screen.queryByTestId('buy-credits')).not.toBeInTheDocument();
  });

  it('keeps the error when the packs could not be loaded again', async () => {
    renderBuyCredits();
    const button = await screen.findByRole('button', { name: 'Buy 500 credits for $500' });
    vi.mocked(apiClient.post).mockRejectedValueOnce(new Error('offline'));
    vi.mocked(apiClient.get).mockRejectedValue(new Error('offline'));

    fireEvent.click(button);

    expect(await screen.findByText('Could not load credit packs')).toBeInTheDocument();
    expect(screen.getByText(/Could not open checkout/)).toBeInTheDocument();
  });

  it('shows nothing when the backend does not sell packs yet', async () => {
    vi.mocked(apiClient.get).mockRejectedValue(
      new AxiosError('Not Found', 'ERR_BAD_REQUEST', undefined, undefined, {
        status: 404,
      } as AxiosResponse)
    );
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <BuyCredits origin='https://ib.example.test' hasMonthlyCredits />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await settleRequests();
    expect(apiClient.get).toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });

  it.each([
    ['a member who cannot edit', false, {}],
    ['a view-only session of an administrator', true, { viewOnly: true }],
  ])('shows the prices to %s and tells whom to ask', async (_, canEdit, session) => {
    vi.mocked(useCanEdit).mockReturnValue(canEdit);
    vi.mocked(useUser).mockReturnValue({ ...user, ...session });
    renderBuyCredits(withCustomAmount);

    const button = await screen.findByRole('button', { name: /^Buy 15 credits for/ });
    expect(button).toBeDisabled();
    const note = 'Your project role can’t buy credits. Ask a Project Admin.';
    expect(screen.getByRole('status')).toHaveTextContent(note);

    // An entered number does not replace the note or let them pay.
    await enterCredits('40');
    expect(screen.getByRole('button', { name: /^Buy 40 credits for/ })).toBeDisabled();
    await enterCredits('1');
    expect(screen.getByRole('status')).toHaveTextContent(note);
  });

  it('lets users retry loading the packs', async () => {
    vi.mocked(apiClient.get).mockRejectedValueOnce(new Error('offline'));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <BuyCredits origin='https://ib.example.test' hasMonthlyCredits />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await screen.findByText('Could not load credit packs')).toBeInTheDocument();
    vi.mocked(apiClient.get).mockResolvedValue({ data: packs });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(
      await screen.findByRole('button', { name: 'Buy 500 credits for $500' })
    ).toBeInTheDocument();
  });

  describe('when the buyer can enter the number of credits', () => {
    it('charges the price of one credit for each entered credit', async () => {
      vi.mocked(apiClient.post).mockRejectedValueOnce(new Error('offline'));
      renderBuyCredits(withCustomAmount);

      expect(await screen.findByRole('radio', { name: /^15 credits for \$50/ })).toBeChecked();
      // Three packs and "Other amount", without the amounts offered when no packs are sold.
      expect(screen.getAllByRole('radio')).toHaveLength(4);
      await enterCredits('20');
      expect(screen.getByRole('radio', { name: /^Other amount/ })).toBeChecked();
      fireEvent.click(screen.getByRole('button', { name: 'Buy 20 credits for $80' }));

      expect(await screen.findByText(/Could not open checkout/)).toBeInTheDocument();
      expect(apiClient.post).toHaveBeenCalledWith(
        '/api/stripe/app-top-up-sessions',
        {
          priceId: 'price_credit',
          credits: 20,
          billingAccount: 'billing@example.test',
          attemptId: expect.any(String) as string,
        },
        expect.anything()
      );
    });

    it('starts a new purchase attempt when the number changes', async () => {
      vi.mocked(apiClient.post).mockRejectedValue(new Error('offline'));
      renderBuyCredits(withCustomAmount);

      await enterCredits('20');
      fireEvent.click(screen.getByRole('button', { name: 'Buy 20 credits for $80' }));
      await screen.findByText(/Could not open checkout/);
      await enterCredits('21');
      fireEvent.click(await screen.findByRole('button', { name: 'Buy 21 credits for $84' }));
      await vi.waitFor(() => {
        expect(apiClient.post).toHaveBeenCalledTimes(2);
      });

      const attempts = vi
        .mocked(apiClient.post)
        .mock.calls.map(([, body]) => (body as { attemptId: string }).attemptId);
      expect(attempts[0]).not.toBe(attempts[1]);
    });

    it.each(['', '2', '2001', '7.5', '-20'])('does not sell "%s" credits', async credits => {
      renderBuyCredits(withCustomAmount);

      const input = await enterCredits(credits);
      fireEvent.click(input);
      expect(screen.getByRole('button', { name: 'Buy credits' })).toBeDisabled();
      expect(input.getAttribute('aria-invalid')).toBe(credits === '' ? null : 'true');
      expect(input).toHaveAccessibleName('Number of credits, from 3 to 2,000');
      expect(input).toHaveAccessibleDescription('Enter a whole number from 3 to 2,000.');
    });

    it('keeps the entered number when the price changes after a failed purchase', async () => {
      vi.mocked(apiClient.post).mockRejectedValueOnce(new Error('offline'));
      renderBuyCredits(withCustomAmount);

      await enterCredits('20');
      vi.mocked(apiClient.get).mockResolvedValue({
        data: {
          ...withCustomAmount,
          offers: [
            { ...withCustomAmount.offers[0], priceId: 'price_credit_new', amountMinor: 500 },
            ...withCustomAmount.offers.slice(1),
          ],
        },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Buy 20 credits for $80' }));

      expect(
        await screen.findByRole('button', { name: 'Buy 20 credits for $100' })
      ).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent(/^Could not open checkout/);
    });

    it('sells the entered number as a pack when there is one', async () => {
      vi.mocked(apiClient.post).mockRejectedValueOnce(new Error('offline'));
      renderBuyCredits(withCustomAmount);

      // The pack of 30 credits is sold in another currency.
      await enterCredits('30');
      expect(screen.getByRole('button', { name: 'Buy 30 credits for $120' })).toBeEnabled();
      await enterCredits('100');
      expect(screen.getByRole('radio', { name: /^Other amount/ })).toBeChecked();
      expect(screen.getAllByText('$3 per credit')).toHaveLength(2);
      fireEvent.click(screen.getByRole('button', { name: 'Buy 100 credits for $300' }));

      await screen.findByText(/Could not open checkout/);
      expect(apiClient.post).toHaveBeenCalledWith(
        '/api/stripe/app-top-up-sessions',
        expect.objectContaining({ priceId: 'price_pack_100', credits: undefined }),
        expect.anything()
      );
    });

    it('keeps the selected pack when the keyboard focus passes through the field', async () => {
      renderBuyCredits(withCustomAmount);

      const input = await enterCredits('20');
      fireEvent.click(screen.getByRole('radio', { name: /^100 credits for \$300/ }));
      act(() => {
        input.focus();
      });

      expect(input).toHaveFocus();
      expect(screen.getByRole('button', { name: 'Buy 100 credits for $300' })).toBeEnabled();
      fireEvent.click(input);
      expect(screen.getByRole('button', { name: 'Buy 20 credits for $80' })).toBeEnabled();
    });

    it('leaves the field on scroll so the number does not change', async () => {
      renderBuyCredits(withCustomAmount);

      const input = await enterCredits('100');
      act(() => {
        input.focus();
      });
      fireEvent.wheel(input, { deltaY: 100 });

      expect(input).not.toHaveFocus();
      expect(input).toHaveValue(100);
    });

    it('does not change the selection while checkout opens', async () => {
      vi.mocked(apiClient.post).mockReturnValue(new Promise(() => undefined));
      renderBuyCredits(withCustomAmount);

      await enterCredits('14');
      fireEvent.click(screen.getByRole('button', { name: 'Buy 14 credits for $56' }));

      expect(await screen.findByRole('button', { name: 'Opening checkout…' })).toBeDisabled();
      for (const radio of screen.getAllByRole('radio')) expect(radio).toBeDisabled();
    });

    it('shows how many runs the credits cover', async () => {
      renderBuyCredits(withCustomAmount);

      expect(
        await screen.findByRole('radio', { name: /^15 credits for \$50.*About 150 runs$/ })
      ).toBeChecked();
      expect(await enterCredits('2000')).toHaveAccessibleDescription(
        'About 20,000 runs. Taxes are calculated at checkout.'
      );
    });

    it('shows no runs when the project has no price of a run', async () => {
      renderBuyCredits(withCustomAmount, null);

      expect(await enterCredits('20')).toHaveAccessibleDescription(
        'Taxes are calculated at checkout.'
      );
      await settleRequests();
      expect(screen.queryByText(/runs/)).not.toBeInTheDocument();
    });
  });

  describe('when no packs are sold', () => {
    const only = (amountMinor: number, min: number, max: number): CreditPacks => ({
      available: true,
      offers: [{ ...withCustomAmount.offers[0], amountMinor, customCredits: { min, max } }],
    });
    const labels = async () => {
      await screen.findByRole('radio', { name: /^Other amount/ });
      return screen.getAllByRole('radio').map(radio => radio.closest('label')?.textContent);
    };

    it('offers credits for $30, $50 and $100 at the usual price', async () => {
      vi.mocked(apiClient.post).mockRejectedValueOnce(new Error('offline'));
      renderBuyCredits(only(200, 10, 2000), null);

      expect(await labels()).toEqual([
        expect.stringMatching(/^15 credits for \$30\$2 per credit/),
        expect.stringMatching(/^25 credits for \$50\$2 per credit/),
        expect.stringMatching(/^50 credits for \$100\$2 per credit/),
        expect.stringMatching(/^Other amount\$2 per credit/),
      ]);
      expect(screen.getByRole('button', { name: 'Buy 15 credits for $30' })).toBeEnabled();
      fireEvent.click(screen.getByRole('radio', { name: /^25 credits/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Buy 25 credits for $50' }));

      await screen.findByText(/Could not open checkout/);
      expect(apiClient.post).toHaveBeenCalledWith(
        '/api/stripe/app-top-up-sessions',
        expect.objectContaining({ priceId: 'price_credit', credits: 25 }),
        expect.anything()
      );
    });

    it.each([
      [
        'rounds the credits down',
        70,
        10,
        2000,
        ['42 credits for $29.40', '71 credits for $49.70', '142 credits for $99.40'],
      ],
      ['keeps the limits', 200, 20, 40, ['25 credits for $50']],
      ['does not repeat the same number', 3000, 1, 100, ['1 credit for $30', '3 credits for $90']],
      ['has nothing within the limits', 200, 100, 200, []],
    ])('%s', async (_, amountMinor, min, max, expected) => {
      renderBuyCredits(only(amountMinor, min, max), null);

      expect((await labels()).map(label => label?.split(/(?<=\d)\$/)[0])).toEqual([
        ...expected,
        expect.stringContaining('Other amount'),
      ]);
    });
  });
});
