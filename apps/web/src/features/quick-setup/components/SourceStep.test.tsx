import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RequiredType } from '../../connectors/shared/api/types/types';
import type { ConnectorConfig } from '../../data-marts/edit/model/types/connector-definition-config';
import { dataStorageApiService } from '../../data-storage/shared/api';
import type { QuickSetupApi } from '../model/api';
import { useQuickSetupState } from '../model/state';
import type { QuickSetupGoal, QuickSetupState } from '../model/types';
import { SourceStep } from './SourceStep';

type Props = Record<string, unknown>;

const hook = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock('../../connectors/shared/model/hooks/useConnector', () => ({
  useConnector: () => hook.current,
}));

const recorded = vi.hoisted(() => ({ sheets: [] as Props[], configurations: [] as Props[] }));
vi.mock('../../connectors/edit', async importOriginal => ({
  ...(await importOriginal<typeof import('../../connectors/edit')>()),
  ConnectorEditSheet: (props: Props) => {
    recorded.sheets.push(props);
    return <div data-testid='connectorSheet' />;
  },
}));
vi.mock('../../connectors/edit/components/ConnectorEditForm/steps', async importOriginal => {
  const real =
    await importOriginal<
      typeof import('../../connectors/edit/components/ConnectorEditForm/steps')
    >();
  return {
    ...real,
    ConfigurationStep: (props: Parameters<typeof real.ConfigurationStep>[0]) => {
      recorded.configurations.push(props as unknown as Props);
      return <real.ConfigurationStep {...props} />;
    },
  };
});

const noCredentials = vi.hoisted(() => ({
  credentials: [],
  definitions: [],
  isLoading: false,
  isError: false,
  refetch: () => undefined,
}));
vi.mock('../../credentials/useCredentials', async importOriginal => ({
  ...(await importOriginal<typeof import('../../credentials/useCredentials')>()),
  useCredentials: () => noCredentials,
  useCredentialDefinitions: () => noCredentials,
}));

const sync = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../data-marts/edit/model/context', () => ({
  DataMartProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useDataMartContext: () => ({ syncDataMartFromResponse: sync }),
}));

vi.mock('@owox/ui/components/select', () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value: string;
    onValueChange: (v: string) => void;
    children: ReactNode;
  }) => (
    <select
      aria-label='Data'
      value={value}
      onChange={e => {
        onValueChange(e.target.value);
      }}
    >
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectGroup: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

const health = vi.hoisted(() => ({ status: 'valid', listeners: [] as (() => void)[] }));
vi.mock(
  '../../data-storage/shared/services/data-storage-health-status.service',
  async importOriginal => ({
    ...(await importOriginal<
      typeof import('../../data-storage/shared/services/data-storage-health-status.service')
    >()),
    invalidateDataStorageHealthStatus: vi.fn(),
    fetchAndCacheDataStorageHealthStatus: vi.fn(() => {
      health.listeners.forEach(l => {
        l();
      });
    }),
    getCachedDataStorageHealthStatus: () => ({ status: health.status }),
    subscribeToDataStorageHealthStatusUpdates: (listener: () => void) => {
      health.listeners.push(listener);
      return () => {
        health.listeners = health.listeners.filter(l => l !== listener);
      };
    },
  })
);

const settings = vi.hoisted(() => ({ opened: [] as string[] }));
// Monaco does not run in jsdom; a textarea stands in for the query editor
vi.mock(
  '../../data-marts/edit/components/DataMartDefinitionSettings/form/DataMartCodeEditor',
  () => ({
    DataMartCodeEditor: ({
      value,
      onChange,
    }: {
      value?: { sqlQuery: string };
      onChange: (config: { sqlQuery: string }) => void;
    }) => (
      <textarea
        aria-label='SQL query'
        value={value?.sqlQuery ?? ''}
        onChange={e => {
          onChange({ sqlQuery: e.target.value });
        }}
      />
    ),
  })
);
vi.mock('../../data-marts/edit/components/SqlValidator/SqlValidator', () => ({
  default: ({ sql, dataMartId }: { sql: string; dataMartId: string }) => (
    <p>
      Dry run of {sql} in {dataMartId}
    </p>
  ),
}));
vi.mock('./storages', () => ({
  StorageSettings: ({ storageId, open }: { storageId: string; open: boolean }) => {
    if (open) settings.opened.push(storageId);
    return null;
  },
}));

const KEY = 'owox.quick-setup.v1:p1:u1';
const stored = () => JSON.parse(localStorage.getItem(KEY) ?? '{}') as QuickSetupState;
const http = (status: number) =>
  new AxiosError('x', 'E', undefined, undefined, { status } as never);

const connector = (name: string, displayName: string) => ({
  name,
  displayName,
  description: '',
  logoBase64: null,
  docUrl: null,
});
const CONNECTORS = [
  connector('FacebookMarketing', 'Facebook Ads'),
  connector('TikTokAds', 'TikTok Ads'),
  connector('GoogleSheets', 'Google Sheets'),
];

const fbSpec = [
  { name: 'AccountIDs', title: 'Account IDs', requiredType: RequiredType.STRING, required: true },
];
const fbNodes = [
  {
    name: 'ad-account-user',
    overview: 'Ad Account User',
    destinationName: 'facebook_ads_ad_account_user',
    uniqueKeys: ['id'],
    defaultFields: ['name'],
    fields: [{ name: 'id' }, { name: 'name' }],
  },
  {
    name: 'ad-account/insights-by-campaign',
    overview: 'Insights by campaign',
    destinationName: 'facebook_ads_insights_by_campaign',
    uniqueKeys: ['campaign_id', 'date_start'],
    defaultFields: ['spend'],
    fields: [{ name: 'campaign_id' }, { name: 'date_start' }, { name: 'spend' }],
  },
];
const tiktokSpec = [
  {
    name: 'AdvertiserIDs',
    title: 'Advertiser IDs',
    requiredType: RequiredType.STRING,
    required: true,
  },
  {
    name: 'DataLevel',
    title: 'Data level',
    requiredType: RequiredType.STRING,
    default: 'AUCTION_CAMPAIGN',
  },
];
const tiktokNodes = [
  {
    name: 'ad_insights',
    destinationName: 'tiktok_ads_ad_insights',
    uniqueKeys: ['advertiser_id', 'stat_time_day'],
    uniqueKeysByDataLevel: {
      AUCTION_CAMPAIGN: ['campaign_id', 'stat_time_day'],
      AUCTION_AD: ['ad_id', 'stat_time_day'],
    },
    defaultFields: ['spend'],
    fields: [
      { name: 'campaign_id' },
      { name: 'ad_id' },
      { name: 'stat_time_day' },
      { name: 'spend' },
    ],
  },
];

function useHook(spec: unknown[] | null, nodes: unknown[] | null) {
  hook.current = {
    connectors: CONNECTORS,
    connectorSpecification: spec,
    connectorFields: nodes,
    loading: false,
    loadingSpecification: false,
    loadingFields: false,
    error: null,
    fetchAvailableConnectors: vi.fn(),
    fetchConnectorSpecification: vi.fn(),
    fetchConnectorFields: vi.fn(),
  };
}

const bigQuery = { id: 's1', type: 'GOOGLE_BIGQUERY', title: 'Warehouse' };
const owox = {
  id: 's1',
  type: 'GOOGLE_BIGQUERY',
  title: 'OWOX Storage',
  owoxStorage: { location: 'US', datasetId: 'owox_ds' },
};

function makeApi(storage: object = bigQuery, dataMart?: Props) {
  const log: string[] = [];
  const db: { dm?: Props } = {
    dm: dataMart && { id: 'dm1', status: 'DRAFT', storage, ...dataMart },
  };
  const api = {
    log,
    db,
    getStorage: vi.fn(async () => storage),
    getDataMart: vi.fn(async () => {
      if (!db.dm) throw http(404);
      return structuredClone(db.dm);
    }),
    createDataMart: vi.fn(async () => {
      log.push('create');
      db.dm = {
        id: 'dm1',
        title: 'New Data Mart',
        status: 'DRAFT',
        storage,
        definitionType: null,
        definition: null,
      };
      return { id: 'dm1', title: 'New Data Mart' };
    }),
    getConnectorTargetConflict: vi.fn<
      (
        id: string,
        fqn: string
      ) => Promise<{ conflict: boolean; dataMart: null | { id: string; title: string } }>
    >(async () => ({
      conflict: false,
      dataMart: null as null | { id: string; title: string },
    })),
    updateDataMartDefinition: vi.fn(
      async (_id: string, body: { definitionType: string; definition: unknown }) => {
        log.push('put');
        db.dm = { ...db.dm, ...body };
        return db.dm;
      }
    ),
    updateDataMartTitle: vi.fn(async (_id: string, title: string) => {
      db.dm = { ...db.dm, title };
      return db.dm;
    }),
    validateDefinition: vi.fn(
      async () => ({ valid: true }) as { valid: boolean; errorMessage?: string }
    ),
  };
  return api;
}

let api: ReturnType<typeof makeApi>;
const onDone = vi.fn();
let reason: string | undefined;
let accessLost: boolean | undefined;

function save(goal: QuickSetupGoal, more: Partial<QuickSetupState> = {}) {
  localStorage.setItem(
    KEY,
    JSON.stringify({
      goal,
      ids: { credentialIds: {}, destinationIds: {}, reportIds: {}, triggerIds: [] },
      handoffs: {},
      ...more,
    })
  );
}

function Harness() {
  const store = useQuickSetupState('p1', 'u1');
  return (
    <MemoryRouter>
      <SourceStep
        api={api as unknown as QuickSetupApi}
        store={store}
        lock={fn => fn()}
        onDone={onDone}
        reason={reason}
        accessLost={accessLost}
      />
    </MemoryRouter>
  );
}

const lastSheet = () => recorded.sheets[recorded.sheets.length - 1];
const putBody = (call = -1) =>
  api.updateDataMartDefinition.mock.calls.at(call)?.[1] as {
    definitionType: string;
    definition: { connector: ConnectorConfig } & Record<string, unknown>;
  };
const continueButton = () => screen.getByTestId('quickSetupSourceContinue');
const tableName = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Table name' });
const typeInto = (input: HTMLInputElement, text: string) => {
  for (const char of text) fireEvent.change(input, { target: { value: input.value + char } });
};

const fbGoal: QuickSetupGoal = {
  sourceKind: 'connector',
  connectorName: 'FacebookMarketing',
  storageId: 's1',
  destinationKinds: [],
};

beforeEach(() => {
  localStorage.clear();
  recorded.sheets.length = 0;
  recorded.configurations.length = 0;
  onDone.mockReset();
  reason = undefined;
  accessLost = undefined;
  health.status = 'valid';
  health.listeners = [];
  settings.opened.length = 0;
  useHook(fbSpec, fbNodes);
});

describe('SourceStep, connector', () => {
  it('shows why Start sent the setup back to Source', async () => {
    api = makeApi();
    save(fbGoal);
    reason = 'Account 123 is not accessible';
    render(<Harness />);

    expect(await screen.findByText('Account 123 is not accessible')).toBeInTheDocument();
    expect(await screen.findByTestId('quickSetupAdvancedSettings')).toBeInTheDocument();
  });

  it('offers Retry instead of loading forever when the connector does not load', async () => {
    useHook(fbSpec, null);
    hook.current.error = 'Request failed';
    api = makeApi();
    save(fbGoal);
    render(<Harness />);

    expect(await screen.findByText('Could not load the connector.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(hook.current.fetchAvailableConnectors).toHaveBeenCalledTimes(2);
  });

  it('shows only the required fields and More settings, and saves the defaults', async () => {
    useHook(
      [
        ...fbSpec,
        { name: 'Note', title: 'Note', requiredType: RequiredType.STRING, required: false },
      ],
      fbNodes
    );
    api = makeApi();
    save(fbGoal);
    render(<Harness />);
    typeInto(await screen.findByLabelText<HTMLInputElement>(/Account IDs/), '1');

    expect(recorded.configurations.at(-1)).toMatchObject({ requiredOnly: true });
    expect(screen.queryByLabelText(/Note/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Data')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Table name' })).not.toBeInTheDocument();
    expect(screen.getByTestId('quickSetupAdvancedSettings')).toBeInTheDocument();
    await waitFor(() => {
      expect(continueButton()).toBeEnabled();
    });
    fireEvent.click(continueButton());

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    const { source, storage } = putBody().definition.connector;
    expect(source.node).toBe('ad-account/insights-by-campaign');
    expect(source.fields).toEqual(expect.arrayContaining(['campaign_id', 'spend']));
    expect(storage.fullyQualifiedName).toBe('facebook_ads_owox.facebook_ads_insights_by_campaign');
  });

  it('renders a required field and leaves out an optional one', async () => {
    useHook(
      [
        ...fbSpec,
        { name: 'Note', title: 'Note', requiredType: RequiredType.STRING },
        {
          name: 'Extra',
          title: 'Extra',
          requiredType: RequiredType.STRING,
          attributes: ['ADVANCED'],
        },
      ],
      fbNodes
    );
    api = makeApi();
    save(fbGoal);
    render(<Harness />);

    expect(await screen.findByLabelText(/Account IDs/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Note/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Extra/)).not.toBeInTheDocument();
  });

  it('opens the connector sheet from More settings, prefilled with the defaults', async () => {
    api = makeApi();
    save(fbGoal);
    render(<Harness />);
    await screen.findByLabelText(/Account IDs/);
    fireEvent.click(screen.getByTestId('quickSetupAdvancedSettings'));

    await screen.findByTestId('connectorSheet');
    expect(lastSheet().existingConnector).toMatchObject({
      source: { node: 'ad-account/insights-by-campaign' },
      storage: { fullyQualifiedName: 'facebook_ads_owox.facebook_ads_insights_by_campaign' },
    });
  });

  it('saves a connector that needs no input with its defaults, without Continue', async () => {
    useHook([], fbNodes);
    api = makeApi();
    save(fbGoal);
    render(<Harness />);

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(putBody().definition.connector.source.node).toBe('ad-account/insights-by-campaign');
  });

  it('keeps Continue disabled without account IDs and saves typed IDs unchanged', async () => {
    api = makeApi();
    save(fbGoal);
    render(<Harness />);
    const input = await screen.findByLabelText<HTMLInputElement>(/Account IDs/);
    expect(continueButton()).toBeDisabled();

    typeInto(input, '123, 456');
    expect(input.value).toBe('123, 456');
    await waitFor(() => {
      expect(continueButton()).toBeEnabled();
    });
    fireEvent.click(continueButton());

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    const { connector } = putBody().definition;
    expect(connector.source.configuration[0].AccountIDs).toBe('123, 456');
    expect(connector.source).toMatchObject({
      name: 'FacebookMarketing',
      node: 'ad-account/insights-by-campaign',
      fields: ['campaign_id', 'date_start', 'spend'],
    });
    expect(api.log).toEqual(['create', 'put']);
    expect(api.updateDataMartTitle).toHaveBeenCalledWith(
      'dm1',
      'Facebook Ads · Insights by campaign'
    );
    expect(api.validateDefinition).toHaveBeenCalledWith('dm1');
    expect(stored().sourceCompletedAtMs).toEqual(expect.any(Number));
  });

  it('suffixes a taken table', async () => {
    api = makeApi();
    api.getConnectorTargetConflict.mockResolvedValueOnce({ conflict: true, dataMart: null });
    api.validateDefinition.mockResolvedValue({ valid: false, errorMessage: 'Check the IDs' });
    save(fbGoal);
    render(<Harness />);
    typeInto(await screen.findByLabelText<HTMLInputElement>(/Account IDs/), '1');
    await waitFor(() => {
      expect(continueButton()).toBeEnabled();
    });
    fireEvent.click(continueButton());

    expect(await screen.findByText('Check the IDs')).toBeInTheDocument();
    expect(putBody().definition.connector.storage.fullyQualifiedName).toBe(
      'facebook_ads_owox.facebook_ads_insights_by_campaign_2'
    );
  });

  it('keeps the other TikTok configuration and its unique keys on an adopted draft', async () => {
    useHook(tiktokSpec, tiktokNodes);
    const second = { _id: 'c2', AdvertiserIDs: '2', DataLevel: 'AUCTION_AD' };
    api = makeApi(bigQuery, {
      definitionType: 'CONNECTOR',
      definition: {
        connector: {
          source: {
            name: 'TikTokAds',
            node: 'ad_insights',
            fields: ['campaign_id', 'stat_time_day', 'spend'],
            configuration: [{ _id: 'c1', AdvertiserIDs: '1' }, second],
          },
          storage: { fullyQualifiedName: 'tiktok_ads_owox.tiktok_ads_ad_insights' },
        },
      },
    });
    save(
      { ...fbGoal, connectorName: 'TikTokAds' },
      { ids: { dataMartId: 'dm1' } as never, adoptedDraft: true }
    );
    render(<Harness />);
    await waitFor(() => {
      expect(continueButton()).toBeEnabled();
    });
    fireEvent.click(continueButton());

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    const { source } = putBody().definition.connector;
    expect(source.configuration).toHaveLength(2);
    expect(source.configuration[1]).toEqual(second);
    expect(source.fields).toContain('ad_id');
    expect(api.createDataMart).not.toHaveBeenCalled();
  });

  it('shows a saved configuration as stored and submits it unchanged', async () => {
    const saved = { _id: 'c1', AccountIDs: '42', Token: '**********' };
    api = makeApi(bigQuery, {
      definitionType: 'CONNECTOR',
      definition: {
        connector: {
          source: {
            name: 'FacebookMarketing',
            node: 'ad-account/insights-by-campaign',
            fields: ['campaign_id', 'date_start', 'spend'],
            configuration: [saved],
          },
          storage: { fullyQualifiedName: 'facebook_ads_owox.saved_table' },
        },
      },
    });
    save(fbGoal, { ids: { dataMartId: 'dm1' } as never });
    render(<Harness />);

    await screen.findByTestId('quickSetupAdvancedSettings');
    expect(recorded.configurations.at(-1)).toMatchObject({ isEditingExisting: true });
    await waitFor(() => {
      expect(continueButton()).toBeEnabled();
    });
    fireEvent.click(continueButton());

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(putBody().definition.connector.source.configuration[0]).toMatchObject(saved);
    expect(putBody().definition.connector.storage.fullyQualifiedName).toBe(
      'facebook_ads_owox.saved_table'
    );
  });
});

describe('SourceStep, saved target', () => {
  it('keeps a saved dataset that is not the default one', async () => {
    useHook(fbSpec, fbNodes);
    api = makeApi(bigQuery, {
      definitionType: 'CONNECTOR',
      definition: {
        connector: {
          source: {
            name: 'FacebookMarketing',
            node: 'ad-account/insights-by-campaign',
            fields: ['campaign_id', 'date_start', 'spend'],
            configuration: [{ _id: 'c1', AccountIDs: '42' }],
          },
          storage: { fullyQualifiedName: 'marketing_prod.fb_spend' },
        },
      },
    });
    save(fbGoal, { ids: { dataMartId: 'dm1' } as never });
    render(<Harness />);
    await waitFor(() => {
      expect(continueButton()).toBeEnabled();
    });
    fireEvent.click(continueButton());

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(putBody().definition.connector.storage.fullyQualifiedName).toBe(
      'marketing_prod.fb_spend'
    );
  });
});

describe('SourceStep, Advanced settings', () => {
  it('opens on the typed configuration, locked and without Save & Run', async () => {
    api = makeApi();
    save(fbGoal);
    render(<Harness />);
    typeInto(await screen.findByLabelText<HTMLInputElement>(/Account IDs/), '77');
    fireEvent.click(screen.getByTestId('quickSetupAdvancedSettings'));

    await screen.findByTestId('connectorSheet');
    expect(api.createDataMart).toHaveBeenCalledTimes(1);
    const props = lastSheet();
    expect(props).toMatchObject({
      mode: 'full',
      lockConnector: true,
      hideRunAfterSave: true,
      isEditingExisting: false,
      dataStorageType: 'GOOGLE_BIGQUERY',
    });
    expect(props).not.toHaveProperty('initialStep');
    expect(props).not.toHaveProperty('preselectedConnector');
    expect(props.existingConnector).toMatchObject({
      source: {
        name: 'FacebookMarketing',
        configuration: [{ AccountIDs: '77' }],
        node: 'ad-account/insights-by-campaign',
      },
      storage: { fullyQualifiedName: 'facebook_ads_owox.facebook_ads_insights_by_campaign' },
    });
    expect(sync).toHaveBeenCalledWith(expect.objectContaining({ id: 'dm1' }));
  });

  it('keeps the edited configuration when the save fails, and never re-saves the simple form', async () => {
    api = makeApi();
    save(fbGoal);
    render(<Harness />);
    fireEvent.click(await screen.findByTestId('quickSetupAdvancedSettings'));
    await screen.findByTestId('connectorSheet');
    const edited: ConnectorConfig = {
      source: {
        name: 'FacebookMarketing',
        configuration: [{ AccountIDs: '9' }],
        node: 'ad-account-user',
        fields: ['id'],
      },
      storage: { fullyQualifiedName: 'facebook_ads_owox.users' },
    };
    api.updateDataMartDefinition.mockRejectedValueOnce(new Error('Network down'));
    act(() => {
      (lastSheet().onSubmit as (c: ConnectorConfig) => void)(edited);
      (lastSheet().onClose as () => void)();
    });

    expect(await screen.findByText('Network down')).toBeInTheDocument();
    expect(stored().goal?.customSourceSettings).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    await screen.findByTestId('connectorSheet');
    expect(lastSheet().existingConnector).toEqual(edited);

    act(() => {
      (lastSheet().onSubmit as (c: ConnectorConfig) => void)(edited);
      (lastSheet().onClose as () => void)();
    });
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(putBody().definition.connector).toEqual(edited);
    expect(stored().goal?.customSourceSettings).toBe(true);
    expect(screen.queryByLabelText('Data')).not.toBeInTheDocument();
  });

  it('never saves the simple form over custom settings', async () => {
    const custom: ConnectorConfig = {
      source: {
        name: 'FacebookMarketing',
        configuration: [{ AccountIDs: '9' }],
        node: 'ad-account-user',
        fields: ['id'],
      },
      storage: { fullyQualifiedName: 'facebook_ads_owox.users' },
    };
    api = makeApi(bigQuery, { definitionType: 'CONNECTOR', definition: { connector: custom } });
    save({ ...fbGoal, customSourceSettings: true }, { ids: { dataMartId: 'dm1' } as never });
    render(<Harness />);

    await screen.findByTestId('connectorSheet');
    act(() => {
      (lastSheet().onClose as () => void)();
    });
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(screen.queryByLabelText('Data')).not.toBeInTheDocument();
    expect(api.updateDataMartDefinition).not.toHaveBeenCalled();
    expect(api.validateDefinition).toHaveBeenCalledWith('dm1');
  });

  it('reopens saved custom settings straight in the connector sheet', async () => {
    const custom: ConnectorConfig = {
      source: {
        name: 'FacebookMarketing',
        configuration: [{ AccountIDs: '9' }],
        node: 'ad-account-user',
        fields: ['id'],
      },
      storage: { fullyQualifiedName: 'facebook_ads_owox.users' },
    };
    api = makeApi(bigQuery, { definitionType: 'CONNECTOR', definition: { connector: custom } });
    save({ ...fbGoal, customSourceSettings: true }, { ids: { dataMartId: 'dm1' } as never });
    render(<Harness />);

    await screen.findByTestId('connectorSheet');
    expect(lastSheet()).toMatchObject({ existingConnector: custom, isEditingExisting: true });

    // A failed check leaves Edit, and closing the reopened sheet checks again
    api.validateDefinition.mockResolvedValueOnce({ valid: false, errorMessage: 'No access' });
    act(() => {
      (lastSheet().onClose as () => void)();
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    await screen.findByTestId('connectorSheet');
    act(() => {
      (lastSheet().onClose as () => void)();
    });
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(api.validateDefinition).toHaveBeenCalledTimes(2);
  });
});

describe('SourceStep, custom settings recovery', () => {
  it('keeps Edit after the sheet reopened from a failed save closes unchanged', async () => {
    const custom: ConnectorConfig = {
      source: {
        name: 'FacebookMarketing',
        configuration: [{ AccountIDs: '9' }],
        node: 'ad-account-user',
        fields: ['id'],
      },
      storage: { fullyQualifiedName: 'facebook_ads_owox.users' },
    };
    api = makeApi(bigQuery, { definitionType: 'CONNECTOR', definition: { connector: custom } });
    save({ ...fbGoal, customSourceSettings: true }, { ids: { dataMartId: 'dm1' } as never });
    render(<Harness />);

    await screen.findByTestId('connectorSheet');
    api.updateDataMartDefinition.mockRejectedValueOnce(new Error('Network down'));
    act(() => {
      (lastSheet().onSubmit as (c: ConnectorConfig) => void)(custom);
      (lastSheet().onClose as () => void)();
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    await screen.findByTestId('connectorSheet');
    act(() => {
      (lastSheet().onClose as () => void)();
    });

    expect(await screen.findByTestId('quickSetupSourceEdit')).toBeInTheDocument();
  });
});

describe('SourceStep, Google Sheets', () => {
  const sheetsGoal = { ...fbGoal, connectorName: 'GoogleSheets' };
  const sheetConfig: ConnectorConfig = {
    source: {
      name: 'GoogleSheets',
      configuration: [{ SpreadsheetId: 'x', SheetName: 'Ads' }],
      node: 'sheet',
      fields: ['a'],
    },
    storage: { fullyQualifiedName: 'owox_ds.ads' },
  };

  beforeEach(() => {
    useHook([], null);
  });

  it('creates the draft, then opens the connector sheet in the OWOX dataset', async () => {
    api = makeApi(owox);
    save(sheetsGoal);
    render(<Harness />);

    await screen.findByTestId('connectorSheet');
    expect(api.createDataMart).toHaveBeenCalledTimes(1);
    expect(lastSheet()).toMatchObject({
      fixedDatasetName: 'owox_ds',
      lockConnector: true,
      hideRunAfterSave: true,
      isEditingExisting: false,
      existingConnector: { source: { name: 'GoogleSheets' } },
    });
  });

  it('keeps a taken table name, and keeps the submitted config with Retry when the save fails', async () => {
    api = makeApi(owox);
    api.getConnectorTargetConflict.mockResolvedValue({ conflict: true, dataMart: null });
    api.updateDataMartDefinition.mockRejectedValueOnce(new Error('Server error'));
    save(sheetsGoal);
    render(<Harness />);
    await screen.findByTestId('connectorSheet');
    act(() => {
      (lastSheet().onSubmit as (c: ConnectorConfig) => void)(sheetConfig);
      (lastSheet().onClose as () => void)();
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(putBody().definition.connector).toEqual(sheetConfig);
    expect(api.updateDataMartDefinition.mock.calls[0][1]).toEqual(putBody());
    expect(api.getConnectorTargetConflict).not.toHaveBeenCalled();
  });

  it('keeps Retry and Edit when the saved definition does not validate', async () => {
    api = makeApi(owox);
    api.validateDefinition.mockResolvedValueOnce({ valid: false, errorMessage: 'No access' });
    save(sheetsGoal);
    render(<Harness />);
    await screen.findByTestId('connectorSheet');
    act(() => {
      (lastSheet().onSubmit as (c: ConnectorConfig) => void)(sheetConfig);
      (lastSheet().onClose as () => void)();
    });

    expect(await screen.findByText('No access')).toBeInTheDocument();
    expect(screen.getByText('Table: owox_ds.ads')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Edit' }).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
  });

  it('reopens from the saved definition', async () => {
    api = makeApi(owox, { definitionType: 'CONNECTOR', definition: { connector: sheetConfig } });
    save(sheetsGoal, { ids: { dataMartId: 'dm1' } as never });
    render(<Harness />);

    fireEvent.click(await screen.findByTestId('quickSetupSourceEdit'));
    await screen.findByTestId('connectorSheet');
    expect(lastSheet()).toMatchObject({ existingConnector: sheetConfig, isEditingExisting: true });
  });
});

describe('SourceStep, existing data', () => {
  const kindSelect = () => screen.queryByRole<HTMLSelectElement>('combobox', { name: 'Data' });
  const pickKind = (type: string) => {
    fireEvent.change(kindSelect()!, { target: { value: type } });
  };

  it('asks to finish the storage setup before it offers the kinds of data', async () => {
    health.status = 'unconfigured';
    api = makeApi();
    save({ sourceKind: 'table', storageId: 's1', destinationKinds: [] });
    render(<Harness />);

    expect(
      await screen.findByText('Finish setting up Warehouse so OWOX can read your data there.')
    ).toBeInTheDocument();
    expect(kindSelect()).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Table name' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Set up Warehouse' }));
    expect(settings.opened).toContain('s1');
  });

  it('offers the kinds of data in a storage with access', async () => {
    api = makeApi();
    save({ sourceKind: 'table', storageId: 's1', destinationKinds: [] });
    render(<Harness />);

    expect(
      await screen.findByText('Queries run with the access set up for Warehouse.')
    ).toBeInTheDocument();
    expect(Array.from(kindSelect()?.options ?? [], o => o.value)).toEqual([
      'SQL',
      'TABLE',
      'VIEW',
      'TABLE_PATTERN',
    ]);
  });

  it('saves another kind through the goal change', async () => {
    api = makeApi(bigQuery, { definitionType: 'TABLE', definition: { fullyQualifiedName: 'a.b' } });
    save(
      { sourceKind: 'table', storageId: 's1', destinationKinds: [] },
      {
        ids: {
          dataMartId: 'dm1',
          credentialIds: {},
          destinationIds: {},
          reportIds: {},
          triggerIds: [],
        },
        sourceCompletedAtMs: 1,
        scheduleCompletedAtMs: 2,
      }
    );
    render(<Harness />);
    await screen.findByRole('combobox', { name: 'Data' });
    pickKind('SQL');

    expect(await screen.findByRole('textbox', { name: 'SQL query' })).toBeInTheDocument();
    expect(stored().goal?.sourceKind).toBe('sql');
    expect(stored().sourceCompletedAtMs).toBeUndefined();
    expect(stored().scheduleCompletedAtMs).toBeUndefined();
  });

  it('shows the access item, not the raw message, when the storage config is missing', async () => {
    api = makeApi();
    api.validateDefinition.mockResolvedValue({
      valid: false,
      errorMessage: 'DataMart storage config not found',
      code: 'DATA_MART_STORAGE_CONFIG_NOT_FOUND',
    } as never);
    save({ sourceKind: 'table', storageId: 's1', destinationKinds: [] });
    render(<Harness />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Table name' }), {
      target: { value: 'project.ads.events' },
    });
    fireEvent.click(continueButton());

    expect(
      await screen.findByText(
        'OWOX cannot read Warehouse with its current access. Check its settings.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/config not found/)).not.toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('project.ads.events')).toBeInTheDocument();
  });

  it('shows the access item above the connector form for a storage without access', async () => {
    health.status = 'invalid';
    api = makeApi();
    save(fbGoal);
    render(<Harness />);

    expect(
      await screen.findByText(
        'OWOX cannot read Warehouse with its current access. Check its settings.'
      )
    ).toBeInTheDocument();
    expect(await screen.findByTestId('quickSetupAdvancedSettings')).toBeInTheDocument();
  });

  it('opens on the access item when Start lost the storage access', async () => {
    accessLost = true;
    api = makeApi();
    save({ sourceKind: 'table', storageId: 's1', destinationKinds: [] });
    render(<Harness />);

    expect(
      await screen.findByText(
        'OWOX cannot read Warehouse with its current access. Check its settings.'
      )
    ).toBeInTheDocument();
    expect(kindSelect()).not.toBeInTheDocument();
  });

  it('keeps the kind of data while the source saves', async () => {
    api = makeApi();
    let finish: () => void = () => undefined;
    api.validateDefinition.mockImplementation(
      () =>
        new Promise(resolve => {
          finish = () => {
            resolve({ valid: true });
          };
        })
    );
    save({ sourceKind: 'table', storageId: 's1', destinationKinds: [] });
    render(<Harness />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Table name' }), {
      target: { value: 'project.ads.events' },
    });
    fireEvent.click(continueButton());
    await waitFor(() => {
      expect(api.validateDefinition).toHaveBeenCalled();
    });
    pickKind('SQL');
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(stored().goal?.sourceKind).toBe('table');
    await act(async () => {
      finish();
    });
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
  });

  it('writes SQL in the Data Mart editor with its dry run, and goes on past a failed one', async () => {
    api = makeApi(owox, { definitionType: 'SQL', definition: { sqlQuery: '' } });
    save(
      { sourceKind: 'sql', storageId: 's1', destinationKinds: [] },
      { ids: { dataMartId: 'dm1' } as never }
    );
    render(<Harness />);

    expect(
      await screen.findByText('Write the query in GoogleSQL.', { exact: false })
    ).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'SQL query' }), {
      target: { value: 'select 1' },
    });
    expect(screen.getByText('Dry run of select 1 in dm1')).toBeInTheDocument();
    expect(continueButton()).toBeEnabled();
  });

  it('creates the draft once a query is typed, so the dry run can start, and keeps it', async () => {
    api = makeApi();
    save({ sourceKind: 'sql', storageId: 's1', destinationKinds: [] });
    render(<Harness />);

    fireEvent.change(await screen.findByRole('textbox', { name: 'SQL query' }), {
      target: { value: 'select 1' },
    });
    expect(await screen.findByText(/^Dry run of select 1 in /)).toBeInTheDocument();
    fireEvent.click(continueButton());
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(api.createDataMart).toHaveBeenCalledTimes(1);
  });

  it('says OWOX Storage has nothing to set up', async () => {
    api = makeApi(owox);
    save({ sourceKind: 'table', storageId: 's1', destinationKinds: [] });
    render(<Harness />);

    expect(
      await screen.findByText('OWOX Storage is ready. Nothing to set up.')
    ).toBeInTheDocument();
  });

  it('creates the draft again on Continue after it failed to create', async () => {
    api = makeApi();
    api.createDataMart.mockRejectedValueOnce(new Error('Network down'));
    save({ sourceKind: 'table', storageId: 's1', destinationKinds: [] });
    render(<Harness />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Table name' }), {
      target: { value: 'project.ads.events' },
    });
    fireEvent.click(continueButton());
    expect(await screen.findByText('Network down')).toBeInTheDocument();

    fireEvent.click(continueButton());
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(api.createDataMart).toHaveBeenCalledTimes(2);
  });

  it('waits for the storage before it saves the table', async () => {
    health.status = 'setting_up';
    api = makeApi();
    save({ sourceKind: 'table', storageId: 's1', destinationKinds: [] });
    render(<Harness />);

    expect(await screen.findByText('Checking access to Warehouse…')).toBeInTheDocument();
    health.status = 'valid';
    act(() => {
      health.listeners.forEach(l => {
        l();
      });
    });
    fireEvent.change(await screen.findByRole('textbox', { name: 'Table name' }), {
      target: { value: 'project.ads.events' },
    });
    fireEvent.click(continueButton());

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(putBody()).toEqual({
      definitionType: 'TABLE',
      definition: { fullyQualifiedName: 'project.ads.events' },
    });
    expect(api.updateDataMartTitle).toHaveBeenCalledWith('dm1', 'project.ads.events');
  });

  it('picks the table from the storage, with its only project and dataset open', async () => {
    vi.spyOn(dataStorageApiService, 'listStorageNamespaces').mockResolvedValue([{ id: 'project' }]);
    const resources = vi
      .spyOn(dataStorageApiService, 'listStorageResources')
      .mockResolvedValue([
        { id: 'events', groupId: 'ads', type: 'TABLE', fullyQualifiedName: 'project.ads.events' },
      ]);
    api = makeApi();
    save({ sourceKind: 'table', storageId: 's1', destinationKinds: [] });
    render(<Harness />);

    expect(await screen.findByRole('textbox', { name: 'Table name' })).toHaveAttribute(
      'placeholder',
      'project.dataset.table'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Select from storage' }));
    fireEvent.click(await screen.findByRole('button', { name: /^events/ }));

    await waitFor(() => {
      expect(tableName()).toHaveValue('project.ads.events');
    });
    expect(resources).toHaveBeenCalledWith('s1', 'project', 'TABLE');
    fireEvent.click(continueButton());
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(putBody()).toEqual({
      definitionType: 'TABLE',
      definition: { fullyQualifiedName: 'project.ads.events' },
    });
  });

  it('keeps free text without a picker for a storage the picker does not support', async () => {
    api = makeApi({ id: 's1', type: 'SNOWFLAKE', title: 'Warehouse' });
    save({ sourceKind: 'pattern', storageId: 's1', destinationKinds: [] });
    render(<Harness />);

    expect(await screen.findByRole('textbox', { name: 'Table pattern' })).toHaveAttribute(
      'placeholder',
      'database.schema.table_*'
    );
    expect(screen.queryByRole('button', { name: 'Select from storage' })).not.toBeInTheDocument();
  });

  it('keeps Continue disabled for an invalid table pattern', async () => {
    api = makeApi();
    save({ sourceKind: 'pattern', storageId: 's1', destinationKinds: [] });
    render(<Harness />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Table pattern' }), {
      target: { value: 'no_wildcard' },
    });

    expect(continueButton()).toBeDisabled();
  });
});
