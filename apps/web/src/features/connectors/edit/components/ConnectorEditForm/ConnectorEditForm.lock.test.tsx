import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { ConnectorEditForm } from './ConnectorEditForm';
import { DataStorageType } from '../../../../data-storage';
import type { ConnectorListItem } from '../../../shared/model/types/connector';
import type { ConnectorConfig } from '../../../../data-marts/edit/model/types';
import type { CustomConnectorListItemDto } from '../../../../connector-builder/shared/api/types';

interface SelectionProps {
  onConnectorSelect: (connector: ConnectorListItem) => void;
  onRetry?: () => void;
}
interface ConfigurationProps {
  initialConfiguration: Record<string, unknown>;
  isEditingExisting?: boolean;
}
interface NodesProps {
  selectedField: string;
  onFieldSelect: (fieldName: string) => void;
}
interface FieldsProps {
  selectedFields: string[];
}
interface TargetProps {
  target: { fullyQualifiedName: string; isValid: boolean } | null;
  hideSchedule?: boolean;
}
interface NavigationProps {
  currentStep: number;
  canGoBack: boolean;
  onNext: () => void;
  onBack: () => void;
  onFinish: (runAfterSave: boolean) => void;
}

const { connectorHook, customList, selection, configuration, nodes, fields, targets, navigation } =
  vi.hoisted(() => ({
    connectorHook: { current: {} as Record<string, unknown> },
    customList: { current: Promise.resolve([] as unknown[]) },
    selection: [] as SelectionProps[],
    configuration: [] as ConfigurationProps[],
    nodes: [] as NodesProps[],
    fields: [] as FieldsProps[],
    targets: [] as TargetProps[],
    navigation: [] as NavigationProps[],
  }));

vi.mock('react-hot-toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

vi.mock('./steps', () => ({
  ConnectorSelectionStep: (props: SelectionProps) => {
    selection.push(props);
    return null;
  },
  ConfigurationStep: (props: ConfigurationProps) => {
    configuration.push(props);
    return null;
  },
  NodesSelectionStep: (props: NodesProps) => {
    nodes.push(props);
    return null;
  },
  FieldsSelectionStep: (props: FieldsProps) => {
    fields.push(props);
    return null;
  },
  TargetSetupStep: (props: TargetProps) => {
    targets.push(props);
    return null;
  },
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

const tiktokAds: ConnectorListItem = {
  name: 'TikTokAds',
  displayName: 'TikTok Ads',
  description: '',
  logoBase64: null,
  docUrl: null,
};

const customDto: CustomConnectorListItemDto = {
  id: 'c-1',
  name: 'MyApi',
  title: 'My API',
  description: null,
  logo: null,
  docUrl: null,
  activeVersionId: 'v-1',
  activeVersion: 1,
} as CustomConnectorListItemDto;

const nodeFields = [
  {
    name: 'ad_account',
    destinationName: 'facebook_ads_ad_account',
    uniqueKeys: ['id'],
    fields: [{ name: 'id' }, { name: 'name' }, { name: 'currency' }],
  },
  {
    name: 'campaigns',
    destinationName: 'facebook_ads_campaigns',
    uniqueKeys: ['id'],
    fields: [{ name: 'id' }, { name: 'status' }],
  },
];

function createHook(connectors: ConnectorListItem[] = [facebookAds, tiktokAds]) {
  const hook = {
    connectors,
    connectorSpecification: null as unknown[] | null,
    connectorFields: null as typeof nodeFields | null,
    loading: false,
    loadingSpecification: false,
    loadingFields: false,
    error: null as string | null,
    fetchAvailableConnectors: vi.fn(),
    fetchConnectorSpecification: vi.fn().mockImplementation(async () => {
      hook.connectorSpecification = [];
    }),
    fetchConnectorFields: vi.fn().mockImplementation(async () => {
      hook.connectorFields = nodeFields;
    }),
    previewConnectorFields: vi.fn(),
  };
  return hook;
}

const existing = (name = facebookAds.name): ConnectorConfig => ({
  source: {
    name,
    configuration: [{ AccountIDs: '42' }],
    node: 'ad_account',
    fields: ['id', 'name'],
  },
  storage: { fullyQualifiedName: 'facebook_ads_owox.saved_table' },
});

interface FormProps {
  existingConnector?: ConnectorConfig | null;
  preselectedConnector?: string;
  initialStep?: number;
  lockConnector?: boolean;
  configurationOnly?: boolean;
  mode?: 'full' | 'configuration-only' | 'fields-only';
  hideRunAfterSave?: boolean;
  isEditingExisting?: boolean;
  onSubmit?: () => void;
}

function formElement({ onSubmit = vi.fn(), ...props }: FormProps) {
  return (
    <MemoryRouter>
      <ConnectorEditForm
        onSubmit={onSubmit}
        dataStorageType={DataStorageType.GOOGLE_BIGQUERY}
        {...props}
      />
    </MemoryRouter>
  );
}

const last = <T,>(items: T[]) => items[items.length - 1];
const next = () =>
  act(async () => {
    last(navigation).onNext();
  });
const back = () =>
  act(async () => {
    last(navigation).onBack();
  });

function resetRecorded() {
  for (const list of [selection, configuration, nodes, fields, targets, navigation]) {
    list.length = 0;
  }
}

describe('ConnectorEditForm connector change', () => {
  beforeEach(() => {
    resetRecorded();
    connectorHook.current = createHook();
    customList.current = Promise.resolve([]);
  });

  it('keeps the saved node, fields and target of an existing Data Mart', async () => {
    render(formElement({ existingConnector: existing() }));
    await next(); // step 2
    await next(); // step 3: nodes
    expect(last(nodes).selectedField).toBe('ad_account');
    await next(); // step 4: fields
    expect(last(fields).selectedFields).toEqual(['id', 'name']);
    await next(); // step 5: target
    expect(last(targets).target).toEqual({
      fullyQualifiedName: 'facebook_ads_owox.saved_table',
      isValid: true,
    });
  });

  it('keeps the saved node, fields and target when the same connector is clicked again', async () => {
    render(formElement({ existingConnector: existing() }));
    await waitFor(() => {
      expect(selection.length).toBeGreaterThan(0);
    });
    act(() => {
      last(selection).onConnectorSelect(facebookAds);
    });
    await next(); // step 2
    await next(); // step 3: nodes
    expect(last(nodes).selectedField).toBe('ad_account');
    await next(); // step 4: fields
    expect(last(fields).selectedFields).toEqual(['id', 'name']);
    await next(); // step 5: target
    expect(last(targets).target?.fullyQualifiedName).toBe('facebook_ads_owox.saved_table');
  });

  it('resets the node, fields and target when another connector is picked', async () => {
    render(formElement({ existingConnector: existing() }));
    await waitFor(() => {
      expect(selection.length).toBeGreaterThan(0);
    });
    act(() => {
      last(selection).onConnectorSelect(tiktokAds);
    });
    await next(); // step 2
    await next(); // step 3: nodes
    expect(last(nodes).selectedField).toBe('');
    act(() => {
      last(nodes).onFieldSelect('campaigns');
    });
    await next(); // step 4: fields
    expect(last(fields).selectedFields).toEqual([]);
    await next(); // step 5: target
    expect(last(targets).target).toBeNull();
  });

  it('keeps the target when only the node changes', async () => {
    render(formElement({ existingConnector: existing() }));
    await next();
    await next(); // step 3: nodes
    act(() => {
      last(nodes).onFieldSelect('campaigns');
    });
    await next(); // step 4: fields
    expect(last(fields).selectedFields).toEqual([]);
    await next(); // step 5: target
    expect(last(targets).target?.fullyQualifiedName).toBe('facebook_ads_owox.saved_table');
  });
});

describe('ConnectorEditForm lockConnector', () => {
  beforeEach(() => {
    resetRecorded();
    customList.current = Promise.resolve([]);
  });

  it('shows loading, then an error, instead of the connector step', async () => {
    const hook = createHook([]);
    hook.loading = true;
    connectorHook.current = hook;
    const { container, rerender } = render(
      formElement({ preselectedConnector: facebookAds.name, initialStep: 2, lockConnector: true })
    );
    await act(async () => {
      await Promise.resolve();
    });

    expect(container.querySelector('[data-slot="wizard-step-loading"]')).not.toBeNull();
    expect(selection).toHaveLength(0);

    connectorHook.current = { ...hook, loading: false, error: 'Connectors are unavailable' };
    rerender(
      formElement({ preselectedConnector: facebookAds.name, initialStep: 2, lockConnector: true })
    );

    expect(screen.getByTestId('locked-connector-error')).toHaveTextContent(
      'Connectors are unavailable'
    );
    expect(selection).toHaveLength(0);
  });

  it.each([
    { name: 'configuration-only', props: { configurationOnly: true } },
    { name: 'fields-only', props: { mode: 'fields-only' as const } },
  ])('keeps the only step of the $name editor for a saved connector', async ({ props }) => {
    const hook = createHook();
    connectorHook.current = hook;
    render(formElement({ existingConnector: existing(), lockConnector: true, ...props }));

    await waitFor(() => {
      expect(hook.fetchConnectorSpecification).toHaveBeenCalled();
    });
    expect(last(navigation).currentStep).toBe(1);
  });

  it('opens an existing preselected connector on step 2 without an initial step', async () => {
    connectorHook.current = createHook();
    render(
      formElement({
        existingConnector: existing(),
        preselectedConnector: facebookAds.name,
        lockConnector: true,
      })
    );

    await waitFor(() => {
      expect(last(navigation).currentStep).toBe(2);
    });
    expect(selection).toHaveLength(0);
  });

  it('shows the custom connectors error for a preselected custom connector', async () => {
    connectorHook.current = createHook();
    customList.current = Promise.reject(new Error('Builder is down'));
    const { container } = render(
      formElement({ preselectedConnector: customDto.name, initialStep: 2, lockConnector: true })
    );

    await waitFor(() => {
      expect(container.querySelector('[data-slot="wizard-step-loading"]')).toBeNull();
    });
    expect(screen.getByTestId('locked-connector-error')).toHaveTextContent('Builder is down');
    expect(selection).toHaveLength(0);
  });

  it('offers no way back from the configuration step', async () => {
    connectorHook.current = createHook();
    render(
      formElement({ preselectedConnector: facebookAds.name, initialStep: 2, lockConnector: true })
    );
    await waitFor(() => {
      expect(last(navigation).currentStep).toBe(2);
    });

    expect(last(navigation).canGoBack).toBe(false);
    await next();
    expect(last(navigation).canGoBack).toBe(true);
    await back();
    expect(last(navigation).canGoBack).toBe(false);
    expect(selection).toHaveLength(0);
  });

  it.each([true, false])(
    'passes isEditingExisting=%s to the configuration of a locked full setup',
    async isEditingExisting => {
      connectorHook.current = createHook();
      render(
        formElement({ existingConnector: existing(), lockConnector: true, isEditingExisting })
      );

      await waitFor(() => {
        expect(last(navigation).currentStep).toBe(2);
      });
      expect(last(configuration).isEditingExisting).toBe(isEditingExisting);
    }
  );

  it('passes hideSchedule to Target Setup with hideRunAfterSave', async () => {
    connectorHook.current = createHook();
    render(formElement({ existingConnector: existing(), hideRunAfterSave: true }));
    for (let step = 1; step < 5; step++) await next();

    expect(last(targets).hideSchedule).toBe(true);
  });
});

describe('ConnectorEditForm hydration of an existing connector', () => {
  const customSaved = existing(customDto.name);

  beforeEach(() => {
    resetRecorded();
  });

  async function openLockedAndSubmit(
    hook: ReturnType<typeof createHook>,
    rerender: (ui: React.ReactElement) => void,
    onSubmit: () => void
  ) {
    const props: FormProps = {
      existingConnector: customSaved,
      preselectedConnector: customDto.name,
      initialStep: 2,
      lockConnector: true,
      onSubmit,
    };
    rerender(formElement(props));
    await waitFor(() => {
      expect(last(navigation).currentStep).toBe(2);
    });
    await waitFor(() => {
      expect(configuration.length).toBeGreaterThan(0);
    });
    expect(last(configuration).initialConfiguration).toEqual({ AccountIDs: '42' });
    expect(hook.fetchConnectorSpecification).toHaveBeenCalledTimes(1);
    expect(hook.fetchConnectorFields).toHaveBeenCalledTimes(1);

    await next(); // step 3
    expect(last(nodes).selectedField).toBe('ad_account');
    await next(); // step 4
    expect(last(fields).selectedFields).toEqual(['id', 'name']);
    await next(); // step 5
    act(() => {
      last(navigation).onFinish(false);
    });
  }

  it('hydrates once when custom connectors load before the bundled ones', async () => {
    const hook = createHook([]);
    connectorHook.current = hook;
    customList.current = Promise.resolve([customDto]);
    const onSubmit = vi.fn();
    const { rerender } = render(
      formElement({
        existingConnector: customSaved,
        preselectedConnector: customDto.name,
        initialStep: 2,
        lockConnector: true,
        onSubmit,
      })
    );
    await act(async () => {
      await customList.current;
    });
    expect(hook.fetchConnectorSpecification).not.toHaveBeenCalled();

    hook.connectors = [facebookAds];
    await openLockedAndSubmit(hook, rerender, onSubmit);

    expect(onSubmit).toHaveBeenCalledWith(
      { source: customSaved.source, storage: customSaved.storage },
      false,
      undefined
    );
  });

  it('hydrates once when custom connectors load after the bundled ones', async () => {
    const hook = createHook([facebookAds]);
    connectorHook.current = hook;
    let resolveCustoms: (customs: unknown[]) => void = () => undefined;
    customList.current = new Promise(resolve => {
      resolveCustoms = resolve;
    });
    const onSubmit = vi.fn();
    const { rerender } = render(
      formElement({
        existingConnector: customSaved,
        preselectedConnector: customDto.name,
        initialStep: 2,
        lockConnector: true,
        onSubmit,
      })
    );
    await act(async () => {
      resolveCustoms([customDto]);
      await customList.current;
    });

    await openLockedAndSubmit(hook, rerender, onSubmit);

    expect(onSubmit).toHaveBeenCalledWith(
      { source: customSaved.source, storage: customSaved.storage },
      false,
      undefined
    );
  });
});

describe('ConnectorEditForm failed connector list', () => {
  beforeEach(() => {
    resetRecorded();
    customList.current = Promise.resolve([]);
  });

  const failedListHook = () => {
    const hook = createHook([]);
    hook.error = 'Connectors are unavailable';
    connectorHook.current = hook;
    return hook;
  };

  it('requests the list again from the connector step', async () => {
    const hook = failedListHook();
    render(formElement({}));
    await waitFor(() => {
      expect(last(selection).onRetry).toBeDefined();
    });
    expect(hook.fetchAvailableConnectors).toHaveBeenCalledTimes(1);

    act(() => {
      last(selection).onRetry?.();
    });

    expect(hook.fetchAvailableConnectors).toHaveBeenCalledTimes(2);
  });

  it('requests the list again from the locked connector error', async () => {
    const hook = failedListHook();
    render(
      formElement({ preselectedConnector: facebookAds.name, initialStep: 2, lockConnector: true })
    );
    await act(async () => {
      await customList.current;
    });
    expect(hook.fetchAvailableConnectors).toHaveBeenCalledTimes(1);

    act(() => {
      screen.getByRole('button', { name: 'Try again' }).click();
    });

    expect(hook.fetchAvailableConnectors).toHaveBeenCalledTimes(2);
  });

  it('opens a saved custom connector without the bundled list', async () => {
    const hook = failedListHook();
    customList.current = Promise.resolve([customDto]);
    render(
      formElement({
        existingConnector: existing(customDto.name),
        preselectedConnector: customDto.name,
        initialStep: 2,
        lockConnector: true,
      })
    );

    await waitFor(() => {
      expect(hook.fetchConnectorSpecification).toHaveBeenCalledWith(
        expect.objectContaining({ name: customDto.name, isCustom: true })
      );
    });
    expect(last(navigation).currentStep).toBe(2);
  });
});
