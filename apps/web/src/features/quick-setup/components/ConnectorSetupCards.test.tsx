import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  quickSetup: true,
  connectors: [] as { name: string; displayName: string; logoBase64: string | null }[],
  error: null as string | null,
  fetch: vi.fn(),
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

import { ConnectorSetupCards } from './ConnectorSetupCards';

const renderCards = () =>
  render(
    <MemoryRouter>
      <ConnectorSetupCards from='connectors_page' />
    </MemoryRouter>
  );
const href = (name: string) => screen.getByRole('link', { name }).getAttribute('href');

describe('ConnectorSetupCards', () => {
  beforeEach(() => {
    mocks.quickSetup = true;
    mocks.error = null;
    mocks.connectors = [
      { name: 'Shopify', displayName: 'Shopify', logoBase64: null },
      { name: 'My API & co', displayName: 'My API', logoBase64: null },
    ];
    mocks.fetch.mockReset().mockResolvedValue(undefined);
  });

  it('opens the quick setup with each listed connector, custom ones included', async () => {
    renderCards();

    expect(await screen.findByRole('link', { name: 'Shopify' })).toHaveAttribute(
      'href',
      '/ui/p1/quick-setup?new&connector=Shopify&from=connectors_page'
    );
    expect(href('My API')).toBe(
      '/ui/p1/quick-setup?new&connector=My%20API%20%26%20co&from=connectors_page'
    );
  });

  it('creates the Data Mart by hand while the quick setup is off', async () => {
    mocks.quickSetup = false;
    renderCards();

    expect(await screen.findByRole('link', { name: 'Shopify' })).toHaveAttribute(
      'href',
      '/ui/p1/data-marts/create?connectorName=Shopify'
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
