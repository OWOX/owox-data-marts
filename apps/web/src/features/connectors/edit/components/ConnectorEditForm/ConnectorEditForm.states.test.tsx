import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { ConnectorEditForm } from './ConnectorEditForm';
import { DataStorageType } from '../../../../data-storage';
import { GOOGLE_SHEETS_CONNECTOR_NAME } from '../../../shared/utils/google-sheets-fields.utils';
import type { ConnectorListItem } from '../../../shared/model/types/connector';
import type { ConnectorConfig } from '../../../../data-marts/edit/model/types';

interface SelectionProps {
  error: string | null;
}
interface NavigationProps {
  currentStep: number;
  totalSteps: number;
  canRunAfterSave: boolean;
  onNext: () => void;
}

const { connectorHook, customList, selection, navigation, rendered } = vi.hoisted(() => ({
  connectorHook: { current: {} as Record<string, unknown> },
  customList: { current: Promise.resolve([] as unknown[]) },
  selection: [] as SelectionProps[],
  navigation: [] as NavigationProps[],
  rendered: [] as string[],
}));

// Records every step body the form renders, including one a later render replaces at once.
vi.mock('@owox/ui/components/common/wizard', async importOriginal => {
  const original = await importOriginal<typeof import('@owox/ui/components/common/wizard')>();
  const { renderToStaticMarkup } = await import('react-dom/server');
  return {
    ...original,
    AppWizardLayout: ({ children }: { children: React.ReactNode }) => {
      rendered.push(renderToStaticMarkup(<>{children}</>));
      return <div>{children}</div>;
    },
  };
});

vi.mock('react-hot-toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

vi.mock('./steps', () => ({
  ConnectorSelectionStep: (props: SelectionProps) => {
    selection.push(props);
    return null;
  },
  ConfigurationStep: () => <div data-testid='configuration-step' />,
  NodesSelectionStep: () => null,
  FieldsSelectionStep: () => <div data-testid='fields-step' />,
  TargetSetupStep: () => null,
}));

vi.mock('./components', () => ({
  Stepper: () => null,
  StepNavigation: (props: NavigationProps) => {
    navigation.push(props);
    return null;
  },
  StepperHeroBlock: () => null,
  OpenIssueLink: () => null,
}));

vi.mock('../../../../data-marts/edit', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../data-marts/edit')>()),
  useRunAfterSave: () => ({ canRunAfterSave: true, canScheduleAfterSave: false, isDraft: false }),
}));

vi.mock('../../../../../app/permissions', () => ({
  usePermissions: () => ({ canEdit: true }),
}));

vi.mock('../../../../../shared/hooks/useProjectRoute', () => ({
  useProjectRoute: () => ({ navigate: vi.fn(), scope: (p: string) => p }),
}));

vi.mock('../../../../connector-builder/shared/api/connector-builder-api.service', () => ({
  ConnectorBuilderApiService: class {
    list = () => customList.current;
  },
}));

vi.mock('../../../shared/model/hooks/useConnectorTargetConflict', () => ({
  useConnectorTargetConflict: () => ({ conflict: null, isPending: false }),
}));

vi.mock('../../../shared/model/hooks/useConnector', () => ({
  useConnector: () => connectorHook.current,
}));

const facebookAds: ConnectorListItem = {
  name: 'FacebookMarketing',
  displayName: 'Facebook Ads',
  description: '',
  logoBase64: null,
  docUrl: null,
};

const googleSheets: ConnectorListItem = { ...facebookAds, name: GOOGLE_SHEETS_CONNECTOR_NAME };

const nodeFields = [
  {
    name: 'ad_account',
    destinationName: 'ad_account',
    uniqueKeys: ['id'],
    fields: [{ name: 'id' }],
  },
];

function createHook(connectors: ConnectorListItem[] = [facebookAds]) {
  return {
    connectors,
    connectorSpecification: null as unknown[] | null,
    connectorFields: null as typeof nodeFields | null,
    loading: false,
    loadingSpecification: false,
    loadingFields: false,
    error: null as string | null,
    fetchAvailableConnectors: vi.fn(),
    fetchConnectorSpecification: vi.fn(),
    fetchConnectorFields: vi.fn(),
    previewConnectorFields: vi
      .fn()
      .mockResolvedValue([{ name: 'Sheet', defaultFields: ['A'], fields: [{ name: 'A' }] }]),
  };
}

const existing = (name = facebookAds.name): ConnectorConfig => ({
  source: { name, configuration: [{}], node: 'ad_account', fields: ['id'] },
  storage: { fullyQualifiedName: 'ds.table' },
});

interface FormProps {
  existingConnector?: ConnectorConfig | null;
  preselectedConnector?: string;
  initialStep?: number;
  lockConnector?: boolean;
  hideRunAfterSave?: boolean;
  configurationOnly?: boolean;
  mode?: 'full' | 'configuration-only' | 'fields-only';
}

const formElement = (props: FormProps) => (
  <MemoryRouter>
    <ConnectorEditForm
      onSubmit={vi.fn()}
      dataStorageType={DataStorageType.GOOGLE_BIGQUERY}
      {...props}
    />
  </MemoryRouter>
);

const last = <T,>(items: T[]) => items[items.length - 1];
const next = () =>
  act(async () => {
    last(navigation).onNext();
  });
const isLoading = (container: HTMLElement) =>
  container.querySelector('[data-slot="wizard-step-loading"]') !== null;

beforeEach(() => {
  selection.length = 0;
  navigation.length = 0;
  rendered.length = 0;
  customList.current = Promise.resolve([]);
});

describe('ConnectorEditForm configuration-only loading', () => {
  it('shows the list error instead of a blank sheet', async () => {
    const hook = createHook([]);
    hook.error = 'Connectors are unavailable';
    connectorHook.current = hook;
    const { container } = render(formElement({ configurationOnly: true }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Connectors are unavailable');
    });
    expect(isLoading(container)).toBe(false);
  });

  it('shows loading while the specification loads', async () => {
    const hook = createHook();
    connectorHook.current = hook;
    const props = {
      configurationOnly: true,
      preselectedConnector: facebookAds.name,
      initialStep: 1,
    };
    const { container, rerender } = render(formElement(props));
    await waitFor(() => {
      expect(hook.fetchConnectorSpecification).toHaveBeenCalledTimes(1);
    });

    connectorHook.current = { ...hook, loadingSpecification: true };
    rerender(formElement(props));

    expect(isLoading(container)).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the specification error once loading finished without it', async () => {
    const hook = createHook();
    hook.error = 'Specification failed';
    connectorHook.current = hook;
    const { container } = render(
      formElement({
        configurationOnly: true,
        preselectedConnector: facebookAds.name,
        initialStep: 1,
      })
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Specification failed');
    });
    expect(isLoading(container)).toBe(false);
  });
});

describe('ConnectorEditForm fields-only loading', () => {
  it('shows the fields error instead of a blank sheet', async () => {
    const hook = createHook();
    hook.error = 'Fields failed';
    connectorHook.current = hook;
    render(formElement({ mode: 'fields-only', existingConnector: existing() }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Fields failed');
    });
  });
});

describe('ConnectorEditForm lockConnector without a connector', () => {
  it('reports a connector missing from both lists', async () => {
    connectorHook.current = createHook();
    const { container } = render(
      formElement({ preselectedConnector: 'Nope', initialStep: 2, lockConnector: true })
    );

    await waitFor(() => {
      expect(screen.getByTestId('locked-connector-error')).toHaveTextContent(
        'Connector not found.'
      );
    });
    expect(isLoading(container)).toBe(false);
  });

  it('reports the custom list error for an existing connector without a preselection', async () => {
    connectorHook.current = createHook();
    customList.current = Promise.reject(new Error('Builder is down'));
    const { container } = render(
      formElement({ existingConnector: existing('MyApi'), lockConnector: true })
    );

    await waitFor(() => {
      expect(screen.getByTestId('locked-connector-error')).toHaveTextContent('Builder is down');
    });
    expect(isLoading(container)).toBe(false);
  });
});

describe('ConnectorEditForm empty connector lists', () => {
  it.each([
    [
      'configuration-only',
      { configurationOnly: true, preselectedConnector: 'Nope', initialStep: 1 },
    ],
    ['locked', { preselectedConnector: 'Nope', initialStep: 2, lockConnector: true }],
  ])('reports a missing connector when both lists are empty (%s)', async (_name, props) => {
    connectorHook.current = createHook([]);
    const { container } = render(formElement(props));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Connector not found.');
    });
    expect(isLoading(container)).toBe(false);
  });
});

describe('ConnectorEditForm lockConnector with a saved connector', () => {
  it('opens the configuration step without a preselection or initial step', async () => {
    connectorHook.current = createHook();
    render(formElement({ existingConnector: existing(), lockConnector: true }));

    await waitFor(() => {
      expect(last(navigation).currentStep).toBe(2);
    });
  });
});

describe('ConnectorEditForm connector list request', () => {
  it('requests a failed list once per mount and shows the error on step 1', async () => {
    const hook = createHook([]);
    hook.error = 'Connectors are unavailable';
    connectorHook.current = hook;
    const { rerender } = render(formElement({}));
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        await Promise.resolve();
      });
      rerender(formElement({}));
    }

    expect(hook.fetchAvailableConnectors).toHaveBeenCalledTimes(1);
    expect(last(selection).error).toBe('Connectors are unavailable');
  });
});

describe('ConnectorEditForm hideRunAfterSave', () => {
  async function lastStep(connector: ConnectorListItem, hide: boolean) {
    const hook = createHook([connector]);
    hook.connectorFields = nodeFields;
    connectorHook.current = hook;
    render(formElement({ existingConnector: existing(connector.name), hideRunAfterSave: hide }));
    await waitFor(() => {
      expect(navigation.length).toBeGreaterThan(0);
    });
    while (last(navigation).currentStep < last(navigation).totalSteps) await next();
    return last(navigation);
  }

  it.each([
    ['a regular connector', facebookAds, 5],
    ['Google Sheets', googleSheets, 4],
  ])('offers no Save & Run on the last step of %s', async (_name, connector, steps) => {
    const hidden = await lastStep(connector, true);
    expect(hidden.totalSteps).toBe(steps);
    expect(hidden.canRunAfterSave).toBe(false);
  });

  it.each([
    ['a regular connector', facebookAds],
    ['Google Sheets', googleSheets],
  ])('offers Save & Run on the last step of %s without the prop', async (_name, connector) => {
    expect((await lastStep(connector, false)).canRunAfterSave).toBe(true);
  });
});

describe('ConnectorEditForm saved connector hydration', () => {
  it.each([
    ['configuration-only', { configurationOnly: true }],
    ['fields-only', { mode: 'fields-only' as const }],
  ])('never reports a listed connector as missing in %s mode', async (_name, props) => {
    const hook = createHook([]);
    hook.loading = true;
    connectorHook.current = hook;
    const { rerender } = render(formElement({ ...props, existingConnector: existing() }));
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    connectorHook.current = { ...hook, loading: false, connectors: [facebookAds] };
    rerender(formElement({ ...props, existingConnector: existing() }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(rendered.join('|')).not.toContain('Connector not found.');
    expect(screen.queryByText('Connector not found.')).toBeNull();
  });
});
