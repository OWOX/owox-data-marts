import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useFlags } from '../../app/store/hooks';
import { trackEvent } from '../../utils/data-layer';
import { projectSettingsApiService } from '../project-settings/overview/services';
import { CREDITS_CHECK_STALE_TIME_MS } from './cloud-billing';
import { CreditConsumptionText, UPGRADE_PLAN_WORDS } from './CreditConsumptionLink';

vi.mock('../project-settings/overview/services', () => ({
  projectSettingsApiService: { getCreditsStatus: vi.fn() },
}));
vi.mock('../../shared/hooks/useProjectId', () => ({ useProjectId: () => 'cloud-project' }));
vi.mock('../../app/store/hooks', () => ({ useFlags: vi.fn() }));
vi.mock('../../utils/data-layer', () => ({ trackEvent: vi.fn() }));

const billingFlags = {
  CLOUD_BILLING_ENABLED: 'true',
  CLOUD_BILLING_API_ORIGIN: 'https://billing.example.test',
};

const CREDITS_ERROR =
  'You’ve reached the credit limit for this OWOX Data Marts project. Upgrade your plan to get more credits.';

function renderMessage(client = new QueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <p>
          <CreditConsumptionText
            text={CREDITS_ERROR}
            words={UPGRADE_PLAN_WORDS}
            source='run_history'
          />
        </p>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

async function creditsCheckSettled(client: QueryClient) {
  await waitFor(() => {
    const state = client
      .getQueryCache()
      .find({ queryKey: ['cloud-billing', 'credits-status'], exact: false })?.state;
    expect(state?.fetchStatus).toBe('idle');
    expect(state?.status).not.toBe('pending');
  });
}

describe('CreditConsumptionText', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(useFlags).mockReturnValue({ flags: billingFlags } as unknown as ReturnType<
      typeof useFlags
    >);
  });

  it('links the words to Credit consumption in a new tab while the project is blocked for credits', async () => {
    vi.mocked(projectSettingsApiService.getCreditsStatus).mockResolvedValue({
      creditsUsedUp: true,
    });
    renderMessage();

    const link = await screen.findByRole('link', { name: 'Upgrade your plan' });
    expect(link).toHaveAttribute('href', '/ui/cloud-project/project-settings/credit');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveClass('text-muted-foreground', 'underline');
    expect(link.closest('p')).toHaveTextContent(CREDITS_ERROR);
  });

  it('sends credits_link_clicked with the source', async () => {
    vi.mocked(projectSettingsApiService.getCreditsStatus).mockResolvedValue({
      creditsUsedUp: true,
    });
    renderMessage();

    fireEvent.click(await screen.findByRole('link', { name: 'Upgrade your plan' }));

    expect(trackEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'credits_link_clicked',
        category: 'Billing',
        action: 'CreditsLinkClicked',
        label: 'run_history',
        context: null,
        value: null,
        error: null,
        details: JSON.stringify({ source: 'run_history' }),
      })
    );
  });

  it('keeps the words as text while the project has credits', async () => {
    vi.mocked(projectSettingsApiService.getCreditsStatus).mockResolvedValue({
      creditsUsedUp: false,
    });
    const client = new QueryClient();
    const { container } = renderMessage(client);

    await creditsCheckSettled(client);
    expect(screen.queryByRole('link')).toBeNull();
    expect(container).toHaveTextContent(CREDITS_ERROR);
  });

  it('keeps the words as text when the check fails', async () => {
    vi.mocked(projectSettingsApiService.getCreditsStatus).mockRejectedValue(new Error('boom'));
    const client = new QueryClient();
    renderMessage(client);

    await creditsCheckSettled(client);
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('checks again after the cache time when the first check failed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.mocked(projectSettingsApiService.getCreditsStatus).mockRejectedValueOnce(
        new Error('boom')
      );
      const client = new QueryClient();
      const first = renderMessage(client);
      await creditsCheckSettled(client);
      expect(screen.queryByRole('link')).toBeNull();
      first.unmount();

      vi.setSystemTime(Date.now() + CREDITS_CHECK_STALE_TIME_MS + 1);
      vi.mocked(projectSettingsApiService.getCreditsStatus).mockResolvedValue({
        creditsUsedUp: true,
      });
      renderMessage(client);

      expect(await screen.findByRole('link', { name: 'Upgrade your plan' })).toBeInTheDocument();
      expect(projectSettingsApiService.getCreditsStatus).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { ...billingFlags, CLOUD_BILLING_ENABLED: 'false' },
    { ...billingFlags, CLOUD_BILLING_API_ORIGIN: 'http://billing.example.test' },
  ])('does not call the endpoint without native billing', async flags => {
    vi.mocked(useFlags).mockReturnValue({ flags } as unknown as ReturnType<typeof useFlags>);
    renderMessage();

    await new Promise(r => setTimeout(r, 20));
    expect(projectSettingsApiService.getCreditsStatus).not.toHaveBeenCalled();
    expect(screen.queryByRole('link')).toBeNull();
  });
});
