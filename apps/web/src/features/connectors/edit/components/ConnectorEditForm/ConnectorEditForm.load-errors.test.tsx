import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { ConnectorEditForm } from './ConnectorEditForm';
import { ConnectorContextProvider } from '../../../shared/model/context';
import { DataStorageType } from '../../../../data-storage';

const getAvailableConnectors = vi.fn();
const getConnectorSpecification = vi.fn();
const getConnectorFields = vi.fn();
const getCustomConnectorSpecification = vi.fn();
const getCustomConnectorFields = vi.fn();

vi.mock('../../../shared/api/connector-api.service', () => ({
  ConnectorApiService: class {
    getAvailableConnectors = getAvailableConnectors;
    getConnectorSpecification = getConnectorSpecification;
    getConnectorFields = getConnectorFields;
    getCustomConnectorSpecification = getCustomConnectorSpecification;
    getCustomConnectorFields = getCustomConnectorFields;
  },
}));

const builderList = vi.fn();
const builderGetById = vi.fn();
const builderCredentialRequirement = vi.fn(() =>
  Promise.resolve({ hosts: ['api.example.com'], fieldList: [], keyParameters: [] })
);
vi.mock('../../../../connector-builder/shared/api/connector-builder-api.service', () => ({
  ConnectorBuilderApiService: class {
    list = builderList;
    getById = builderGetById;
    credentialRequirement = builderCredentialRequirement;
  },
}));

vi.mock('../../../../../shared/hooks/useProjectRoute', () => ({
  useProjectRoute: () => ({ navigate: vi.fn(), scope: (p: string) => p }),
}));

vi.mock('../../../../../app/permissions', () => ({
  usePermissions: () => ({ canEdit: true }),
}));

// The Configuration step reads the Credentials list, which needs the query and auth providers.
vi.mock('../../../../credentials/useCredentials', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../credentials/useCredentials')>()),
  useCredentials: () => ({ credentials: [] }),
}));

const bankOfCanada = {
  name: 'BankOfCanada',
  title: 'Bank of Canada',
  description: '',
  logoBase64: null,
  docUrl: null,
};

function lockedForm(mounted = true) {
  return (
    <MemoryRouter>
      <ConnectorContextProvider>
        {mounted && (
          <ConnectorEditForm
            onSubmit={vi.fn()}
            dataStorageType={DataStorageType.GOOGLE_BIGQUERY}
            preselectedConnector='BankOfCanada'
            initialStep={2}
            lockConnector
          />
        )}
      </ConnectorContextProvider>
    </MemoryRouter>
  );
}

function renderLocked() {
  return render(lockedForm());
}

const settle = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });

describe('ConnectorEditForm load errors', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    builderList.mockResolvedValue([]);
    getConnectorFields.mockResolvedValue([]);
  });

  it('requests a failed connector list once and keeps its error on screen', async () => {
    getAvailableConnectors.mockRejectedValue(new Error('Connectors are unavailable'));
    renderLocked();

    await waitFor(() => {
      expect(screen.getByTestId('locked-connector-error')).toHaveTextContent(
        'Connectors are unavailable'
      );
    });
    await settle();

    expect(getAvailableConnectors).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('locked-connector-error')).toBeInTheDocument();
  });

  it('requests the failed list again when the form mounts again', async () => {
    getAvailableConnectors.mockRejectedValue(new Error('Connectors are unavailable'));
    const { rerender } = renderLocked();
    await waitFor(() => {
      expect(screen.getByTestId('locked-connector-error')).toBeInTheDocument();
    });

    rerender(lockedForm(false));
    rerender(lockedForm());
    await settle();

    expect(getAvailableConnectors).toHaveBeenCalledTimes(2);
  });

  it('keeps the step 2 alert when a later fields fetch clears the error', async () => {
    getAvailableConnectors.mockResolvedValue([bankOfCanada]);
    getConnectorSpecification.mockRejectedValue(new Error('Specification failed'));
    let resolveFields: (fields: unknown[]) => void = () => undefined;
    getConnectorFields.mockReturnValue(
      new Promise(resolve => {
        resolveFields = resolve;
      })
    );
    const { container } = renderLocked();
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Specification failed');
    });

    await act(async () => {
      resolveFields([]);
      await Promise.resolve();
    });
    await settle();

    expect(screen.getByRole('alert')).toHaveTextContent('Could not load the connector settings.');
    expect(container.querySelector('[data-slot="wizard-step-loading"]')).toBeNull();
  });

  it('shows loading while the specification loads, then its error', async () => {
    getAvailableConnectors.mockResolvedValue([bankOfCanada]);
    let rejectSpecification: (error: Error) => void = () => undefined;
    getConnectorSpecification.mockReturnValue(
      new Promise((_, reject) => {
        rejectSpecification = reject;
      })
    );
    const { container } = renderLocked();

    await waitFor(() => {
      expect(getConnectorSpecification).toHaveBeenCalledWith('BankOfCanada');
    });
    await settle();
    expect(container.querySelector('[data-slot="wizard-step-loading"]')).not.toBeNull();

    await act(async () => {
      rejectSpecification(new Error('Specification failed'));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Specification failed');
    });
    expect(container.querySelector('[data-slot="wizard-step-loading"]')).toBeNull();
  });
});
