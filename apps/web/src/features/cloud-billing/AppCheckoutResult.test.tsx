import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { expect, it, vi } from 'vitest';
import apiClient from '../../app/api/apiClient';
import { AppCheckoutResult } from './AppCheckoutResult';
import type { CheckoutSession } from './app-pricing';

vi.mock('../../app/api/apiClient', () => ({ default: { get: vi.fn() } }));
vi.mock('../idp/hooks/useAuthState', () => ({
  useUser: () => ({ id: 'user-1', projectId: 'project-1' }),
}));
vi.mock('../../shared/hooks/useProjectId', () => ({ useProjectId: () => 'project-1' }));

function renderResult(session: Partial<CheckoutSession>) {
  vi.mocked(apiClient.get).mockResolvedValueOnce({
    data: { id: 'cs_test_result', checkoutUrl: null, ...session },
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/ui/project-1/checkout/success?session_id=cs_test_result']}>
        <Routes>
          <Route
            path='/ui/:projectId/checkout/success'
            element={<AppCheckoutResult origin='https://ib.example.test' />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

it('tells users that purchased credits arrive shortly', async () => {
  renderResult({ status: 'complete', paymentStatus: 'paid', mode: 'payment' });

  expect(await screen.findByText('Your credits may take a moment to appear.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'View subscription' })).toHaveAttribute(
    'href',
    '/ui/project-1/project-settings/subscription'
  );
});

it('returns an unfinished credit purchase to the subscription page', async () => {
  renderResult({ status: 'expired', paymentStatus: 'unpaid', mode: 'payment' });

  expect(await screen.findByText('Checkout expired')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to subscription' })).toHaveAttribute(
    'href',
    '/ui/project-1/project-settings/subscription'
  );
});

it('keeps plan checkouts on the pricing page when the backend omits the mode', async () => {
  renderResult({ status: 'expired', paymentStatus: 'unpaid' });

  expect(await screen.findByText('Return to pricing to start a new checkout.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to pricing' })).toHaveAttribute(
    'href',
    '/ui/project-1/pricing'
  );
});
