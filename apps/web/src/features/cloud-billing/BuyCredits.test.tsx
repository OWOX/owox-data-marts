import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AxiosError, type AxiosResponse } from 'axios';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import apiClient from '../../app/api/apiClient';
import { useCanEdit } from '../idp/hooks/useRole';
import type { CreditPacks } from './app-pricing';
import { BuyCredits } from './BuyCredits';

vi.mock('../../app/api/apiClient', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../../app/api/token-provider', () => ({
  getTokenProvider: () => ({ getProjectId: () => 'project-1', getUserId: () => 'user-1' }),
}));
vi.mock('../idp/hooks/useAuthState', () => ({
  useUser: () => ({ id: 'user-1', projectId: 'project-1', email: 'billing@example.test' }),
}));
vi.mock('../idp/hooks/useRole', () => ({ useCanEdit: vi.fn(() => true) }));

const packs: CreditPacks = {
  available: true,
  offers: [
    { priceId: 'price_pack_500', currency: 'usd', amountMinor: 50000, credits: 500 },
    { priceId: 'price_pack_1000', currency: 'usd', amountMinor: 90000, credits: 1000 },
  ],
};

function renderBuyCredits(response: CreditPacks = packs) {
  vi.mocked(apiClient.get).mockResolvedValue({ data: response });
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
    { priceId: 'price_pack_15_eur', currency: 'eur', amountMinor: 100, credits: 15 },
    { priceId: 'price_pack_100', currency: 'usd', amountMinor: 30000, credits: 100 },
  ],
};

async function enterCredits(credits: string) {
  const input = await screen.findByRole('spinbutton', { name: 'Number of credits' });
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

    expect(await screen.findByText(/Could not open checkout/)).toBeInTheDocument();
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

  it('is not offered to members who cannot manage billing', () => {
    vi.mocked(useCanEdit).mockReturnValue(false);
    const { container } = renderBuyCredits();

    expect(container).toBeEmptyDOMElement();
    expect(apiClient.get).not.toHaveBeenCalled();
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
      await enterCredits('20');
      expect(screen.getByRole('radio', { name: /^Other amount/ })).toBeChecked();
      expect(screen.getByText('$4 per credit · $80 total')).toBeInTheDocument();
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
      expect(screen.getByText('From 3 to 2,000 credits')).toBeInTheDocument();
      expect(screen.getByText('$4 per credit')).toBeInTheDocument();
    });

    it('suggests a pack that gives at least as many credits for no more money', async () => {
      renderBuyCredits(withCustomAmount);

      await enterCredits('14');
      expect(screen.getByRole('button', { name: 'Buy 14 credits for $56' })).toBeEnabled();
      expect(screen.getByRole('status')).toHaveTextContent('15 credits cost $50 as a pack.');
      fireEvent.click(screen.getByRole('button', { name: 'Choose this pack' }));
      expect(screen.getByRole('button', { name: 'Buy 15 credits for $50' })).toBeEnabled();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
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
      expect(screen.getByRole('button', { name: 'Choose this pack' })).toBeDisabled();
      for (const radio of screen.getAllByRole('radio')) expect(radio).toBeDisabled();
    });

    it.each(['12', '16'])('suggests nothing when %s credits are the better deal', async credits => {
      renderBuyCredits(withCustomAmount);

      await enterCredits(credits);
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    it('works without packs', async () => {
      renderBuyCredits({ available: true, offers: [withCustomAmount.offers[0]] });

      expect(await screen.findByRole('radio', { name: /^Other amount/ })).toBeChecked();
      expect(screen.getByRole('button', { name: 'Buy credits' })).toBeDisabled();
    });
  });
});
