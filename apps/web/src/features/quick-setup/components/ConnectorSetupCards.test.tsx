import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  quickSetup: true,
  connectors: [] as { name: string; displayName: string; logoBase64: string | null }[],
  error: null as string | null,
  fetch: vi.fn(),
  customs: vi.fn(),
}));

vi.mock('../model/feature-flag', () => ({ useQuickSetupEnabled: () => mocks.quickSetup }));
vi.mock('../../../shared/hooks', () => ({
  useProjectRoute: () => ({ scope: (path: string) => `/ui/p1${path}` }),
}));
vi.mock('../../connectors/shared/model/hooks/useConnector', () => ({
  useConnector: () => ({
    connectors: mocks.connectors,
    loading: false,
    error: mocks.error,
    fetchAvailableConnectors: mocks.fetch,
  }),
}));

vi.mock('../../connectors/shared/utils', async importOriginal => ({
  ...(await importOriginal<typeof import('../../connectors/shared/utils')>()),
  loadCustomConnectors: mocks.customs,
}));

import type { CustomConnectorListItemDto } from '../../connector-builder/shared/api/types';
import { ConnectorSetupCards } from './ConnectorSetupCards';

const renderCards = (customs?: CustomConnectorListItemDto[]) =>
  render(
    <MemoryRouter>
      <ConnectorSetupCards from='connectors_page' customs={customs} />
    </MemoryRouter>
  );
const dto = (over: Partial<CustomConnectorListItemDto>): CustomConnectorListItemDto => ({
  id: 'c2',
  name: 'Crm',
  title: 'CRM',
  description: null,
  logo: null,
  docUrl: null,
  activeVersionId: 'v1',
  activeVersion: 1,
  ...over,
});
const href = (name: string) => screen.getByRole('link', { name }).getAttribute('href');

describe('ConnectorSetupCards', () => {
  beforeEach(() => {
    mocks.quickSetup = true;
    mocks.error = null;
    mocks.connectors = [
      { name: 'Shopify', displayName: 'Shopify', logoBase64: null },
      { name: 'GoogleAds', displayName: 'Google Ads', logoBase64: null },
    ];
    mocks.fetch.mockReset().mockResolvedValue(undefined);
    mocks.customs.mockReset().mockResolvedValue([
      {
        name: 'My API & co',
        displayName: 'My API',
        logoBase64: null,
        isCustom: true,
        id: 'c1',
        version: 1,
      },
    ]);
  });

  it('opens the quick setup with each bundled connector', async () => {
    renderCards();

    expect(await screen.findByRole('link', { name: 'Shopify' })).toHaveAttribute(
      'href',
      '/ui/p1/quick-setup?new&connector=Shopify&from=connectors_page'
    );
    expect(href('Google Ads')).toBe(
      '/ui/p1/quick-setup?new&connector=GoogleAds&from=connectors_page'
    );
  });

  it("creates a Data Mart by hand with the project's custom connector, which the setup has no choice for", async () => {
    renderCards();

    expect(await screen.findByRole('link', { name: 'My API' })).toHaveAttribute(
      'href',
      '/ui/p1/data-marts/create?connectorName=My%20API%20%26%20co&connectorTitle=My%20API'
    );
  });

  it('leaves out a custom connector that was never published, which cannot run', async () => {
    mocks.customs.mockResolvedValue([
      { name: 'Draft', displayName: 'Draft', logoBase64: null, isCustom: true, id: 'c3' },
    ]);
    renderCards();

    expect(await screen.findByRole('link', { name: 'Shopify' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Draft' })).toBeNull();
  });

  it('gives a custom connector without a logo the custom connector icon', async () => {
    renderCards();

    const card = await screen.findByRole('link', { name: 'My API' });
    expect(card.querySelector('[aria-label="Custom connector"]')).not.toBeNull();
  });

  it('names a card with a logo by its title alone', async () => {
    mocks.connectors = [
      { name: 'Shopify', displayName: 'Shopify', logoBase64: 'data:image/png;base64,AAAA' },
    ];
    renderCards();

    expect(await screen.findByRole('link', { name: 'Shopify' })).toBeInTheDocument();
  });

  it("shows the custom connectors the page passes, so a deleted one's card goes with it", async () => {
    const { rerender } = renderCards([dto({}), dto({ id: 'c4', name: 'Erp', title: 'ERP' })]);

    expect(await screen.findByRole('link', { name: 'CRM' })).toHaveAttribute(
      'href',
      '/ui/p1/data-marts/create?connectorName=Crm&connectorTitle=CRM'
    );
    expect(mocks.customs).not.toHaveBeenCalled();

    rerender(
      <MemoryRouter>
        <ConnectorSetupCards from='connectors_page' customs={[dto({})]} />
      </MemoryRouter>
    );
    expect(screen.queryByRole('link', { name: /ERP/ })).toBeNull();
  });

  it('shows the bundled connectors when the custom ones fail to load', async () => {
    mocks.customs.mockRejectedValue(new Error('down'));
    renderCards();

    expect(await screen.findByRole('link', { name: 'Shopify' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /My API/ })).toBeNull();
  });

  it('creates the Data Mart by hand while the quick setup is off', async () => {
    mocks.quickSetup = false;
    renderCards();

    expect(await screen.findByRole('link', { name: 'Shopify' })).toHaveAttribute(
      'href',
      '/ui/p1/data-marts/create?connectorName=Shopify&connectorTitle=Shopify'
    );
  });

  it('shows placeholders until the list loads', () => {
    mocks.fetch.mockReturnValue(new Promise(() => undefined));
    renderCards();

    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByTestId('connectorSetupCards')).toHaveAttribute('aria-busy', 'true');
  });

  it.each([
    ['fails to load', 'Failed', []],
    ['is empty', null, []],
  ])('leaves the connector picker when the list %s', async (_, error, connectors) => {
    mocks.error = error;
    mocks.connectors = connectors;
    mocks.customs.mockResolvedValue([]);
    const { unmount } = renderCards();
    expect(await screen.findByRole('link', { name: 'Choose a connector' })).toHaveAttribute(
      'href',
      '/ui/p1/quick-setup?new&preset=connector'
    );
    unmount();

    mocks.quickSetup = false;
    renderCards();
    expect(await screen.findByRole('link', { name: 'Choose a connector' })).toHaveAttribute(
      'href',
      '/ui/p1/data-marts/create?preset=connector'
    );
  });
});
