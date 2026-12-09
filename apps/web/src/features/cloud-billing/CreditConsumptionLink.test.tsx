import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useFlags } from '../../app/store/hooks';
import { trackEvent } from '../../utils/data-layer';
import { projectSettingsApiService } from '../project-settings/overview/services';
import { CREDITS_CHECK_STALE_TIME_MS } from './cloud-billing';
import { CreditConsumptionText, UpgradePlanText } from './CreditConsumptionLink';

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
const LICENSE_PRICING_URL = 'https://app.owox.com/ui/license-project/pricing';
const licenseFlags = {
  LICENSE_CLOUD_ORIGIN: 'https://app.owox.com',
  LICENSE_BILLING_PROJECT_ID: 'license-project',
};
const noLicenseFlags = {
  LICENSE_CLOUD_ORIGIN: 'https://app.owox.com',
  LICENSE_BILLING_PROJECT_ID: '',
};

const CREDITS_ERROR =
  'You’ve reached the credit limit for this OWOX Data Marts project. Upgrade your plan to get more credits.';
const DATA_QUALITY_TEXT = 'The project has no available credits.';

function setFlags(flags: Record<string, string>) {
  vi.mocked(useFlags).mockReturnValue({ flags } as unknown as ReturnType<typeof useFlags>);
}

function setStatus(creditsUsedUp: boolean) {
  vi.mocked(projectSettingsApiService.getCreditsStatus).mockResolvedValue({ creditsUsedUp });
}

function renderText(node: ReactNode, client = new QueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <p>{node}</p>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const renderUpgradePlan = (client?: QueryClient) =>
  renderText(<UpgradePlanText text={CREDITS_ERROR} source='run_history' />, client);

const renderCreditConsumption = (client?: QueryClient) =>
  renderText(
    <CreditConsumptionText
      text={DATA_QUALITY_TEXT}
      words='available credits'
      source='data_quality'
    />,
    client
  );

async function creditsCheckSettled(client: QueryClient) {
  await waitFor(() => {
    const state = client
      .getQueryCache()
      .find({ queryKey: ['cloud-billing', 'credits-status'], exact: false })?.state;
    expect(state?.fetchStatus).toBe('idle');
    expect(state?.status).not.toBe('pending');
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  setFlags(billingFlags);
});

describe('UpgradePlanText', () => {
  it('links the words to Pricing of the license key project in a new tab', () => {
    setFlags(licenseFlags);
    renderUpgradePlan();

    const link = screen.getByRole('link', { name: 'Upgrade your plan' });
    expect(link).toHaveAttribute('href', LICENSE_PRICING_URL);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveClass('underline');
    expect(link).not.toHaveClass('text-muted-foreground');
    expect(link.closest('p')).toHaveTextContent(CREDITS_ERROR);
  });

  it('keeps the OWOX Cloud path of Pricing when this build uses another path prefix', () => {
    vi.stubEnv('VITE_APP_PATH_PREFIX', '/console');
    try {
      setFlags(licenseFlags);
      renderUpgradePlan();

      expect(screen.getByRole('link', { name: 'Upgrade your plan' })).toHaveAttribute(
        'href',
        LICENSE_PRICING_URL
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('links the words to Pricing of this project in OWOX Cloud', () => {
    setFlags({ ...billingFlags, ...noLicenseFlags });
    renderUpgradePlan();

    expect(screen.getByRole('link', { name: 'Upgrade your plan' })).toHaveAttribute(
      'href',
      '/ui/cloud-project/pricing'
    );
  });

  it('sends credits_link_clicked with the source', () => {
    setFlags(licenseFlags);
    renderUpgradePlan();

    fireEvent.click(screen.getByRole('link', { name: 'Upgrade your plan' }));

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

  it('keeps the words as text without a license key', () => {
    setFlags(noLicenseFlags);
    const { container } = renderUpgradePlan();

    expect(screen.queryByRole('link')).toBeNull();
    expect(container).toHaveTextContent(CREDITS_ERROR);
    expect(projectSettingsApiService.getCreditsStatus).not.toHaveBeenCalled();
  });
});

describe('CreditConsumptionText', () => {
  it('links the words to Credit consumption while the project is blocked for credits', async () => {
    setStatus(true);
    renderCreditConsumption();

    const link = await screen.findByRole('link', { name: 'available credits' });
    expect(link).toHaveAttribute('href', '/ui/cloud-project/project-settings/credit');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveClass('text-muted-foreground', 'underline');
  });

  it('sends credits_link_clicked with the Data Quality source', async () => {
    setStatus(true);
    renderCreditConsumption();

    fireEvent.click(await screen.findByRole('link', { name: 'available credits' }));

    expect(trackEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'credits_link_clicked',
        label: 'data_quality',
        details: JSON.stringify({ source: 'data_quality' }),
      })
    );
  });

  it('keeps the words as text while the project has credits', async () => {
    setStatus(false);
    const client = new QueryClient();
    const { container } = renderCreditConsumption(client);

    await creditsCheckSettled(client);
    expect(screen.queryByRole('link')).toBeNull();
    expect(container).toHaveTextContent(DATA_QUALITY_TEXT);
  });

  it('checks again after the cache time when the first check failed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.mocked(projectSettingsApiService.getCreditsStatus).mockRejectedValueOnce(
        new Error('boom')
      );
      const client = new QueryClient();
      const first = renderCreditConsumption(client);
      await creditsCheckSettled(client);
      expect(screen.queryByRole('link')).toBeNull();
      first.unmount();

      vi.setSystemTime(Date.now() + CREDITS_CHECK_STALE_TIME_MS + 1);
      setStatus(true);
      renderCreditConsumption(client);

      expect(await screen.findByRole('link', { name: 'available credits' })).toBeInTheDocument();
      expect(projectSettingsApiService.getCreditsStatus).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { ...billingFlags, CLOUD_BILLING_ENABLED: 'false' },
    { ...billingFlags, CLOUD_BILLING_API_ORIGIN: 'http://billing.example.test' },
  ])('does not call the endpoint without native billing', async flags => {
    setFlags(flags);
    renderCreditConsumption();

    await new Promise(r => setTimeout(r, 20));
    expect(projectSettingsApiService.getCreditsStatus).not.toHaveBeenCalled();
    expect(screen.queryByRole('link')).toBeNull();
  });
});
