import { render, screen } from '@testing-library/react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { useFlags } from '../../app/store/hooks';
import { RequestStatus } from '../../shared/types/request-status';
import { CloudBillingTab } from './CloudBillingTab';

vi.mock('../../app/store/hooks', () => ({ useFlags: vi.fn() }));
vi.mock('../../shared/hooks', () => ({
  useProjectRoute: () => ({ scope: (path: string) => `/project-1${path}` }),
}));

function renderTab(flags: Record<string, unknown>) {
  vi.mocked(useFlags).mockReturnValue({ flags, callState: RequestStatus.LOADED });
  const renderBilling = vi.fn((origin: string) => <p>Credits from {origin}</p>);
  render(
    <MemoryRouter initialEntries={['/project-1/project-settings/credit']}>
      <Routes>
        <Route path='project-1/project-settings' element={<Outlet />}>
          <Route index element={<p>Project overview</p>} />
          <Route path='credit' element={<CloudBillingTab>{renderBilling}</CloudBillingTab>} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
  return renderBilling;
}

describe('CloudBillingTab', () => {
  const origin = 'https://ib.example.test';

  it.each(['owox-better-auth', 'better-auth', undefined])(
    'opens native billing when enabled with IDP provider %s',
    provider => {
      renderTab({
        IDP_PROVIDER: provider,
        CLOUD_BILLING_ENABLED: 'true',
        CLOUD_BILLING_API_ORIGIN: `${origin}/`,
      });
      expect(screen.getByText(`Credits from ${origin}`)).toBeInTheDocument();
    }
  );

  it.each([
    ['owox-better-auth', undefined],
    ['owox-better-auth', 'false'],
    ['better-auth', 'false'],
  ])(
    'redirects deep links to the overview with IDP provider %s and flag %s',
    (provider, enabled) => {
      const renderBilling = renderTab({
        IDP_PROVIDER: provider,
        CLOUD_BILLING_ENABLED: enabled,
        CLOUD_BILLING_API_ORIGIN: origin,
      });
      expect(screen.getByText('Project overview')).toBeInTheDocument();
      expect(renderBilling).not.toHaveBeenCalled();
    }
  );
});
