import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { OwoxStorageLocation } from '../../data-storage/shared/api/types/response/data-storage.response.dto';
import { AxiosError } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataStorageType } from '../../data-storage/shared/model/types/data-storage-type.enum';
import { DataStorageHealthStatus } from '../../data-storage/shared/services/data-storage-health-status.service';
import type { QuickSetupApi } from '../model/api';
import type { StorageChoice } from '../model/project-storages';
import { resumeStep } from '../model/resume';
import { useQuickSetupState } from '../model/state';
import type { QuickSetupState } from '../model/types';
import type { GoalFocus } from './pipeline';
import { GoalStep } from './GoalStep';

const project = vi.hoisted(() => ({
  storages: [] as StorageChoice[],
  offersNewOwox: true,
  status: {} as Record<string, string>,
  refresh: vi.fn(),
  error: undefined as string | undefined,
  retry: vi.fn(),
}));
vi.mock('../model/project-storages', async importOriginal => {
  const real = await importOriginal<typeof import('../model/project-storages')>();
  return {
    ...real,
    useProjectStorages: () => {
      const statusOf = (id: string | null) => (id ? project.status[id] : 'valid');
      const forConnectors = project.storages.filter(
        s => s.type !== DataStorageType.LEGACY_GOOGLE_BIGQUERY
      );
      const owox = project.storages.find(s => s.owox);
      const owoxLocations = real.OWOX_LOCATIONS.filter(
        l => !project.storages.some(s => s.owox && s.location === l)
      );
      const offers = project.offersNewOwox && owoxLocations.length > 0;
      return {
        loaded: !project.error,
        error: project.error,
        retry: project.retry,
        storages: project.storages,
        connectorStorages: offers
          ? owox
            ? [...forConnectors, real.NEW_OWOX_STORAGE]
            : [real.NEW_OWOX_STORAGE, ...forConnectors]
          : forConnectors,
        suggested: forConnectors.at(0) ?? (offers ? real.NEW_OWOX_STORAGE : null),
        offersNewOwox: offers,
        owoxLocations,
        statusOf,
        refresh: project.refresh,
      };
    },
  };
});
vi.mock('../../data-marts/scheduled-triggers/utils/schedule-utils', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../data-marts/scheduled-triggers/utils/schedule-utils')
  >()),
  getBrowserTimezone: () => 'Europe/Kyiv',
}));
const addedTypes = vi.hoisted(() => [] as string[]);
const adder = vi.hoisted(() => ({
  close: (): void => undefined,
  add: undefined as ((storage: unknown) => void) | undefined,
}));
const settings = vi.hoisted(() => ({
  opened: [] as string[],
  close: (): void => undefined,
}));
vi.mock('./storages', () => ({
  AddStorage: ({
    open,
    onClose,
    onAdded,
  }: {
    open: boolean;
    onClose: () => void;
    onAdded: (storage: unknown) => void;
  }) => {
    if (open) addedTypes.push('dialog');
    adder.close = onClose;
    adder.add = onAdded;
    return null;
  },
  StorageSettings: ({
    storageId,
    open,
    onClose,
  }: {
    storageId: string;
    open: boolean;
    onClose: () => void;
  }) => {
    if (open) settings.opened.push(storageId);
    settings.close = onClose;
    return null;
  },
}));
const mcp = vi.hoisted(() => ({ available: true }));
vi.mock('../../mcp-promo/hooks', async importOriginal => ({
  ...(await importOriginal<typeof import('../../mcp-promo/hooks')>()),
  useIsMcpPromoAvailable: () => mcp.available,
}));
vi.mock('../../connectors/shared/model/hooks/useConnector', () => ({
  useConnector: () => ({
    connectors: [
      { name: 'FacebookMarketing', displayName: 'Facebook Ads', logoBase64: null },
      { name: 'TikTokAds', displayName: 'TikTok Ads', logoBase64: null },
    ],
    loading: false,
    error: null,
    fetchAvailableConnectors: vi.fn(),
  }),
}));

const KEY = 'owox.quick-setup.v1:p1:u1';
const stored = () => JSON.parse(localStorage.getItem(KEY) ?? '{}') as QuickSetupState;
const save = (state: Partial<QuickSetupState>) => {
  localStorage.setItem(KEY, JSON.stringify({ handoffs: {}, ...state }));
};
const ids = (more: object = {}) => ({
  credentialIds: {},
  destinationIds: {},
  reportIds: {},
  triggerIds: [],
  ...more,
});
const conflict = (message: string) =>
  new AxiosError('x', 'E', undefined, undefined, {
    status: 400,
    data: { message },
  } as never);

const bigQuery: StorageChoice = {
  id: 'bq',
  type: DataStorageType.GOOGLE_BIGQUERY,
  title: 'Warehouse',
  owox: false,
};
const legacy: StorageChoice = {
  id: 'legacy',
  type: DataStorageType.LEGACY_GOOGLE_BIGQUERY,
  title: 'Old BigQuery',
  owox: false,
};
const owoxUs: StorageChoice = {
  id: 'owox-us',
  type: DataStorageType.GOOGLE_BIGQUERY,
  title: 'OWOX Storage',
  owox: true,
  location: 'US',
};

function makeApi() {
  return {
    getDataMart: vi.fn(async (id: string) => ({ id, status: 'DRAFT' })),
    deleteDataMart: vi.fn(async () => undefined),
    createOwoxStorage: vi.fn(async () => ({ id: 'owox-new' })),
    createStorage: vi.fn(async () => ({ id: 'created' })),
    listStorages: vi.fn(async () => [] as unknown[]),
  };
}

let api: ReturnType<typeof makeApi>;
const onDone = vi.fn();

function Harness({ focus }: { focus?: GoalFocus }) {
  const store = useQuickSetupState('p1', 'u1');
  return (
    <GoalStep
      api={api as unknown as QuickSetupApi}
      store={store}
      projectId='p1'
      onDone={onDone}
      focus={focus}
    />
  );
}

const click = (text: string | RegExp) => {
  fireEvent.click(screen.getByText(text));
};
const tab = (name: string) => {
  fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 });
};
const settle = () => act(async () => undefined);
/** The storage list shows a created OWOX Storage once refreshed */
const owoxAppears = (id: string, location: OwoxStorageLocation) => {
  project.refresh.mockImplementation(() => {
    project.storages = [...project.storages, { ...owoxUs, id, location }];
    project.status[id] = DataStorageHealthStatus.SETTING_UP;
  });
};
const done = () => {
  changeCard('Source');
  changeCard('Source');
};
const changeCard = (entity: 'Source' | 'Storage' | 'Destination') => {
  const card =
    screen.getByText(entity, { selector: 'h3' }).closest("[data-slot='wizard-step-item']") ??
    document;
  fireEvent.click(
    within(card as HTMLElement).getByRole('button', { name: /^(Choose|Change|Done)$/ })
  );
};
const cards = (entity: string) => screen.queryAllByText(entity, { selector: 'h3' });
// A newcomer's setup opens with the source list open, a hinted or saved one with every list closed
const openSource = () => {
  if (!screen.queryByText('Choose Source Type')) changeCard('Source');
};
const connector = (name: string) => {
  openSource();
  click('Connector');
  click(name);
};
const existingData = (title: string | RegExp) => {
  openSource();
  click('Existing data');
  // Existing data takes the usual storage at once; another one is picked from the source card
  if (!screen.queryByText('Add storage')) changeCard('Source');
  const matches = screen.getAllByText(title);
  fireEvent.click(matches[matches.length - 1]);
};
const addDestination = (title: string) => {
  changeCard('Destination');
  click(title);
};

describe('GoalStep', () => {
  beforeEach(() => {
    localStorage.clear();
    api = makeApi();
    onDone.mockReset();
    settings.opened.length = 0;
    addedTypes.length = 0;
    mcp.available = true;
    project.storages = [bigQuery, legacy];
    project.offersNewOwox = true;
    project.status = { bq: DataStorageHealthStatus.VALID, legacy: DataStorageHealthStatus.VALID };
    project.refresh.mockReset();
    project.error = undefined;
  });

  it('offers a retry instead of an empty project when the storages fail to load', async () => {
    project.storages = [];
    project.error = 'Could not load your storages';
    render(<Harness />);
    await settle();
    expect(screen.getByText('Could not load your storages')).toBeInTheDocument();
    expect(api.createOwoxStorage).not.toHaveBeenCalled();
    click('Retry');
    expect(project.retry).toHaveBeenCalled();
  });

  it('stops showing the creation when the list fails to refresh after OWOX Storage is created', async () => {
    project.refresh.mockReturnValueOnce(undefined).mockRejectedValueOnce(new Error('offline'));
    render(<Harness />);
    changeCard('Storage');
    click('New OWOX Storage');
    tab('US');
    await settle();

    expect(api.createOwoxStorage).toHaveBeenCalled();
    expect(screen.queryByText(/^Creating OWOX Storage in US/)).toBeNull();
  });

  it('saves the suggested storage when the chosen one is cleared from the Storage card', async () => {
    project.storages = [bigQuery, owoxUs];
    project.status['owox-us'] = DataStorageHealthStatus.VALID;
    save({
      goal: {
        sourceKind: 'connector',
        connectorName: 'FacebookMarketing',
        storageId: 'owox-us',
        destinationKinds: [],
      } as never,
      ids: ids(),
    });
    render(<Harness />);
    await settle();
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove storage' })[0]);

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(stored().goal?.storageId).toBe('bq');
  });

  it('keeps the storage of a draft continued without a definition and reports its type', async () => {
    localStorage.setItem(
      'owox.quick-setup.v1:p1:u1',
      JSON.stringify({ handoffs: {}, adoptedDraft: true, ids: { dataMartId: 'dm1' } })
    );
    api.getDataMart.mockResolvedValue({
      id: 'dm1',
      status: 'DRAFT',
      storage: { id: 'bq' },
    } as never);
    render(<Harness />);
    addDestination('Email');
    changeCard('Source');
    existingData('Warehouse');

    await waitFor(() => {
      expect(onDone).toHaveBeenCalledWith(bigQuery.type, {});
    });
    expect(api.deleteDataMart).not.toHaveBeenCalled();
  });

  it.each([
    [{ slot: 'storage' } as GoalFocus, 'Choose Storage'],
    [{ slot: 'destination' } as GoalFocus, 'Add Destination'],
    [{ slot: 'destination', index: 0 } as GoalFocus, 'Choose Destination'],
  ])('opens the choice of the clicked card %o', (focus, heading) => {
    render(<Harness focus={focus} />);

    expect(screen.getByText(heading)).toBeTruthy();
    expect(screen.queryByText('Choose Source Type')).toBeNull();
  });

  it('opens the kinds of source for a newcomer, with none chosen for them', () => {
    render(<Harness />);

    expect(screen.getByText('Choose Source Type')).toBeTruthy();
    expect(screen.queryByText('Choose Connector')).toBeNull();
    expect(screen.queryByText('Choose Storage')).toBeNull();
    expect(screen.getByText('No source')).toBeTruthy();
    expect(screen.queryByText('Choose a source to continue.')).toBeNull();
    expect(screen.getByLabelText('Optional: add one to get the data delivered')).toBeTruthy();
  });

  it('shows what a destination can be while none is chosen', () => {
    render(<Harness />);

    expect(
      screen.getByLabelText(/^For example Google Sheets, Claude, ChatGPT, Email, /)
    ).toBeTruthy();
    expect(screen.getByText('+5')).toBeTruthy();

    fireEvent.click(screen.getByLabelText(/^For example Google Sheets/));
    expect(screen.getByText('Add Destination')).toBeTruthy();
  });

  it('offers Claude and ChatGPT as AI assistants and saves Claude as the destination', async () => {
    render(<Harness />);
    connector('Facebook Ads');
    addDestination('Claude');

    expect(screen.queryByText('AI assistants')).toBeNull();
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(stored().goal?.destinationKinds).toEqual(['claude']);
    changeCard('Destination');
    expect(screen.getByText('AI assistants')).toBeTruthy();
    expect(screen.getByText('ChatGPT')).toBeTruthy();
  });

  it('hides AI assistants where MCP is not offered', () => {
    mcp.available = false;
    render(<Harness />);

    expect(screen.getByLabelText(/^For example Google Sheets, Email, Looker Studio/)).toBeTruthy();
    expect(screen.getByText('+5')).toBeTruthy();
    changeCard('Destination');
    expect(screen.getByText('Add Destination')).toBeTruthy();
    expect(screen.queryByText('AI assistants')).toBeNull();
    expect(screen.queryByText('Claude')).toBeNull();
    expect(screen.queryByText('ChatGPT')).toBeNull();
  });

  it('shows Existing data as the source without a Storage card and saves a table', async () => {
    render(<Harness />);
    expect(cards('Storage')).toHaveLength(1);
    existingData('Warehouse');

    expect(cards('Storage')).toHaveLength(0);
    expect(cards('Source')).toHaveLength(1);

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(stored().goal).toMatchObject({
      sourceKind: 'table',
      storageId: 'bq',
      destinationKinds: [],
    });
  });

  it('saves an unchanged complete goal when its reopened chooser is closed with Done', async () => {
    save({
      goal: { sourceKind: 'table', storageId: 'bq', destinationKinds: [] },
      ids: ids({ dataMartId: 'dm1' }),
    });
    render(<Harness />);
    await settle();
    expect(onDone).not.toHaveBeenCalled();
    done();

    await waitFor(() => {
      expect(onDone).toHaveBeenCalledWith(bigQuery.type, {});
    });
  });

  it('saves a connector at once even though the destination is still to come', async () => {
    render(<Harness />);
    connector('Facebook Ads');

    await waitFor(() => {
      expect(onDone).toHaveBeenCalledWith(bigQuery.type, {});
    });
    expect(stored().goal).toMatchObject({ connectorName: 'FacebookMarketing', storageId: 'bq' });
  });

  it('offers a new OWOX Storage only for a connector', () => {
    render(<Harness />);

    openSource();
    click('Existing data');
    expect(screen.queryByText('New OWOX Storage')).not.toBeInTheDocument();

    changeCard('Source');
    connector('Facebook Ads');
    changeCard('Storage');
    expect(screen.getByText('New OWOX Storage')).toBeInTheDocument();
    expect(screen.queryByText('Old BigQuery')).not.toBeInTheDocument();
  });

  it('takes a connector without destinations and the suggested storage', async () => {
    render(<Harness />);
    connector('Facebook Ads');
    expect(screen.getByText('No destination')).toBeInTheDocument();

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(stored().goal).toMatchObject({
      sourceKind: 'connector',
      connectorName: 'FacebookMarketing',
      storageId: 'bq',
      destinationKinds: [],
    });
  });

  it('goes on to adding a storage when the project has none', () => {
    project.storages = [];
    project.offersNewOwox = false;
    render(<Harness />);
    connector('Facebook Ads');

    expect(addedTypes).toContain('dialog');
  });

  it('says a storage is still to be chosen while every list is closed', () => {
    project.storages = [];
    project.offersNewOwox = false;
    render(<Harness />);
    expect(screen.queryByText('Choose a storage for the data to continue.')).toBeNull();
    connector('Facebook Ads');

    expect(screen.getByText('Choose a storage for the data to continue.')).toBeInTheDocument();
  });

  it('opens the settings of a storage that needs setup and does not save the goal', async () => {
    project.status.bq = DataStorageHealthStatus.UNCONFIGURED;
    render(<Harness />);
    existingData('Warehouse');

    await settle();
    expect(settings.opened).toContain('bq');
    expect(onDone).not.toHaveBeenCalled();
    expect(api.createOwoxStorage).not.toHaveBeenCalled();
    expect(stored().goal).toBeUndefined();
    expect(screen.getByText(/so OWOX can read your data there/)).toBeInTheDocument();
  });

  it('opens the New Storage dialog at once when there is no storage to choose', () => {
    project.storages = [];
    project.offersNewOwox = false;
    render(<Harness />);
    openSource();
    click('Existing data');

    expect(addedTypes).toContain('dialog');
  });

  it('takes a storage of the project, not OWOX Storage, for existing data', async () => {
    project.storages = [{ ...owoxUs, id: 'owox-us' }, bigQuery];
    project.status['owox-us'] = DataStorageHealthStatus.VALID;
    render(<Harness />);
    openSource();
    click('Existing data');
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(stored().goal).toMatchObject({ sourceKind: 'table', storageId: 'bq' });
  });

  it('uses a storage added for existing data as the source once its settings are saved', async () => {
    project.storages = [];
    project.offersNewOwox = false;
    render(<Harness />);
    openSource();
    click('Existing data');
    expect(addedTypes).toContain('dialog');

    // The type dialog closes first; the storage is added when its settings sheet is saved
    act(() => {
      adder.close();
    });
    const lake = { ...bigQuery, id: 'lake', title: 'Lake' };
    project.refresh.mockImplementation(() => {
      project.storages = [lake];
      project.status.lake = DataStorageHealthStatus.VALID;
    });
    act(() => {
      adder.add?.(lake);
    });

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(stored().goal).toMatchObject({ sourceKind: 'table', storageId: 'lake' });
  });

  it('takes the usual storage for existing data at once, without the storage list', async () => {
    render(<Harness />);
    openSource();
    click('Existing data');

    expect(screen.queryByText('Add storage')).not.toBeInTheDocument();
    expect(addedTypes).not.toContain('dialog');
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(stored().goal).toMatchObject({ sourceKind: 'table', storageId: 'bq' });
  });

  it('waits for a storage picked on purpose before it rebuilds a Data Mart as existing data', async () => {
    save({
      goal: {
        sourceKind: 'connector',
        connectorName: 'FacebookMarketing',
        storageId: 'bq',
        destinationKinds: [],
      },
      ids: ids({ dataMartId: 'dm1' }),
    });
    render(<Harness />);
    changeCard('Source');
    click('Existing data');

    expect(screen.getByText('Add storage')).toBeInTheDocument();
    await settle();
    expect(stored().goal?.sourceKind).toBe('connector');
    expect(api.deleteDataMart).not.toHaveBeenCalled();
  });

  it('opens the settings again from the setup message', async () => {
    project.status.bq = DataStorageHealthStatus.UNCONFIGURED;
    render(<Harness />);
    existingData('Warehouse');
    await settle();
    act(() => {
      settings.close();
    });
    settings.opened.length = 0;

    fireEvent.click(screen.getByRole('button', { name: 'Finish setting up Warehouse' }));

    expect(settings.opened).toContain('bq');
  });

  it('opens the settings of a needs-setup storage from the Storage card too', async () => {
    project.status.bq = DataStorageHealthStatus.INVALID;
    project.storages = [bigQuery, owoxUs];
    project.status['owox-us'] = DataStorageHealthStatus.VALID;
    render(<Harness />);
    changeCard('Storage');
    fireEvent.click(screen.getAllByText('Warehouse').at(-1)!);
    changeCard('Source');
    connector('Facebook Ads');

    await settle();
    expect(settings.opened).toContain('bq');
    expect(onDone).not.toHaveBeenCalled();
    expect(stored().goal).toBeUndefined();
  });

  it('creates a new OWOX Storage as soon as its location is picked, before a source', async () => {
    owoxAppears('owox-new', 'US');
    api.createOwoxStorage.mockResolvedValue({ id: 'owox-new' });
    render(<Harness />);
    changeCard('Storage');
    click('New OWOX Storage');
    tab('US');
    await settle();

    expect(api.createOwoxStorage).toHaveBeenCalledWith({ title: 'OWOX Storage', location: 'US' });
    expect(screen.getByText('OWOX Storage · US')).toBeInTheDocument();
    expect(screen.getByText('Choose a source to continue.')).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('asks for the source before an empty storage', () => {
    project.storages = [];
    project.offersNewOwox = false;
    render(<Harness />);
    expect(screen.queryByLabelText('Required: where the data is stored')).toBeNull();
    connector('Facebook Ads');
    expect(screen.getByLabelText('Required: where the data is stored')).toBeInTheDocument();
  });

  it('does not offer another new OWOX Storage while one is created', async () => {
    api.createOwoxStorage.mockImplementation(() => new Promise(() => undefined));
    render(<Harness />);
    changeCard('Storage');
    click('New OWOX Storage');
    tab('EU');
    await settle();
    changeCard('Storage');

    expect(screen.getByText('Creating')).toBeInTheDocument();
    fireEvent.click(screen.getAllByText('New OWOX Storage').at(-1)!);
    expect(api.createOwoxStorage).toHaveBeenCalledTimes(1);
  });

  it('tells a storage setting up its access apart from one to finish', () => {
    project.storages = [owoxUs, bigQuery];
    project.status = {
      'owox-us': DataStorageHealthStatus.SETTING_UP,
      bq: DataStorageHealthStatus.UNCONFIGURED,
    };
    render(<Harness />);
    expect(
      screen.getByLabelText('Setting up access… This usually takes 1 to 5 minutes.')
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Finish the storage setup')).toBeNull();
    changeCard('Storage');
    expect(screen.getByText('Setting up')).toBeInTheDocument();
    expect(screen.getByText('Needs setup')).toBeInTheDocument();
  });

  it('stops pulsing the icon of a storage to finish after its pulses', () => {
    project.storages = [bigQuery];
    project.status.bq = DataStorageHealthStatus.UNCONFIGURED;
    render(<Harness />);
    const ping = document.querySelector('.motion-safe\\:animate-ping')!;
    fireEvent.animationEnd(ping);
    expect(document.querySelector('.motion-safe\\:animate-ping')).toBeNull();
    expect(screen.getByLabelText('Finish the storage setup')).toBeInTheDocument();
  });

  it('pulses the corner icon of a chosen storage still to be finished, and not of an empty one', () => {
    const storageCard = () =>
      screen.getByText('Storage', { selector: 'h3' }).closest("[data-slot='wizard-step-item']");
    project.storages = [];
    project.offersNewOwox = false;
    const { unmount } = render(<Harness />);
    expect(storageCard()?.querySelector('.motion-safe\\:animate-ping')).toBeNull();
    unmount();

    project.storages = [bigQuery];
    project.status.bq = DataStorageHealthStatus.UNCONFIGURED;
    render(<Harness />);
    expect(storageCard()?.querySelector('.motion-safe\\:animate-ping')).not.toBeNull();
    expect(screen.getByLabelText('Finish the storage setup')).toBeInTheDocument();
  });

  it('saves a connector goal while its OWOX Storage is still being set up', async () => {
    project.storages = [owoxUs];
    project.status = { 'owox-us': DataStorageHealthStatus.SETTING_UP };
    render(<Harness />);
    expect(screen.getByText('OWOX Storage · US')).toBeInTheDocument();
    connector('Facebook Ads');

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(stored().goal?.storageId).toBe('owox-us');
  });

  it('does not save existing data in an OWOX Storage still being set up', async () => {
    project.storages = [owoxUs];
    project.status = { 'owox-us': DataStorageHealthStatus.SETTING_UP };
    render(<Harness />);
    existingData(/^OWOX Storage · US/);

    await settle();
    expect(onDone).not.toHaveBeenCalled();
    expect(api.createOwoxStorage).not.toHaveBeenCalled();
    expect(settings.opened).toHaveLength(0);
  });

  it('creates OWOX Storage in the browser location as soon as an empty project opens', async () => {
    let finish: (value: { id: string }) => void = () => undefined;
    api.createOwoxStorage.mockImplementationOnce(() => new Promise(resolve => (finish = resolve)));
    project.storages = [];
    render(<Harness />);

    await waitFor(() => {
      expect(api.createOwoxStorage).toHaveBeenCalledWith({ title: 'OWOX Storage', location: 'EU' });
    });
    expect(screen.getByText('OWOX Storage · EU')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Creating OWOX Storage in EU. This takes a moment; you can make your choices meanwhile.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'US' })).toBeNull();
    connector('Facebook Ads');
    expect(
      screen.getByText(
        'Creating OWOX Storage in EU. Your choices are saved as soon as it is ready.'
      )
    ).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
    finish({ id: 'owox-new' });
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(stored().goal?.storageId).toBe('owox-new');
  });

  it('creates no OWOX Storage on open where OWOX Storage is not offered', async () => {
    project.storages = [];
    project.offersNewOwox = false;
    render(<Harness />);

    await settle();
    expect(api.createOwoxStorage).not.toHaveBeenCalled();
  });

  it('creates no OWOX Storage when the goal keeps a storage of the project', async () => {
    render(<Harness />);
    expect(screen.queryByRole('tab', { name: 'EU' })).not.toBeInTheDocument();
    connector('Facebook Ads');

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(api.createOwoxStorage).not.toHaveBeenCalled();
    expect(stored().goal?.storageId).toBe('bq');
  });

  it('creates OWOX Storage in the chosen location and shows the progress meanwhile', async () => {
    let finish: (value: { id: string }) => void = () => undefined;
    api.createOwoxStorage.mockImplementation(() => new Promise(resolve => (finish = resolve)));
    owoxAppears('owox-new', 'EU');
    render(<Harness />);
    connector('Facebook Ads');
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    onDone.mockClear();
    changeCard('Storage');
    click('New OWOX Storage');
    tab('EU');

    expect(await screen.findByText('Creating OWOX Storage in EU…')).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
    await act(async () => {
      finish({ id: 'owox-new' });
    });

    expect(api.createOwoxStorage).toHaveBeenCalledWith({ title: 'OWOX Storage', location: 'EU' });
    expect(stored().ids.storageId).toBe('owox-new');
    expect(stored().goal).toMatchObject({
      sourceKind: 'connector',
      connectorName: 'FacebookMarketing',
      storageId: 'owox-new',
      destinationKinds: [],
    });
    expect(onDone).toHaveBeenCalled();
  });

  it('offers only the other region next to an existing OWOX Storage', async () => {
    project.storages = [owoxUs];
    project.status = { 'owox-us': DataStorageHealthStatus.VALID };
    render(<Harness />);
    connector('Facebook Ads');
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(screen.queryByRole('tab', { name: 'EU' })).not.toBeInTheDocument();
    changeCard('Storage');
    click('New OWOX Storage');

    expect(screen.queryByRole('tab', { name: 'US' })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(api.createOwoxStorage).toHaveBeenCalledWith({ title: 'OWOX Storage', location: 'EU' });
    });
  });

  it('adopts the listed OWOX Storage when Create says it already exists', async () => {
    api.createOwoxStorage.mockRejectedValue(conflict('already has an OWOX Storage in EU'));
    api.listStorages.mockResolvedValue([{ id: 'owox-us', owoxStorage: { location: 'EU' } }]);
    owoxAppears('owox-us', 'EU');
    render(<Harness />);
    connector('Facebook Ads');
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    onDone.mockClear();
    changeCard('Storage');
    click('New OWOX Storage');
    tab('EU');

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(stored().goal?.storageId).toBe('owox-us');
    expect(stored().ids.storageId).toBe('owox-us');
  });

  it('shows the backend message for an OWOX Storage the user cannot see', async () => {
    api.createOwoxStorage.mockRejectedValue(conflict('ask its owner to share it with you'));
    render(<Harness />);
    connector('Facebook Ads');
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    onDone.mockClear();
    changeCard('Storage');
    click('New OWOX Storage');
    tab('EU');

    expect(await screen.findByText(/ask its owner to share it/)).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
    expect(stored().goal?.storageId).toBe('bq');
  });

  it('preselects the stored location and adopts the OWOX Storage there', async () => {
    project.storages = [bigQuery, owoxUs];
    project.status['owox-us'] = DataStorageHealthStatus.VALID;
    project.offersNewOwox = false;
    save({
      goal: {
        sourceKind: 'connector',
        connectorName: 'TikTokAds',
        owoxRegion: 'US',
        destinationKinds: [],
      },
      ids: ids(),
    });
    render(<Harness />);
    done();

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(stored().goal?.storageId).toBe('owox-us');
    expect(api.createOwoxStorage).not.toHaveBeenCalled();
  });

  it('deletes an adopted draft only after a confirmation', async () => {
    save({
      goal: { sourceKind: 'table', storageId: 'bq', destinationKinds: [] },
      ids: ids({ dataMartId: 'dm1' }),
      adoptedDraft: true,
    });
    render(<Harness />);
    changeCard('Source');
    connector('Facebook Ads');

    expect(await screen.findByText('Delete the draft Data Mart?')).toBeInTheDocument();
    expect(api.deleteDataMart).not.toHaveBeenCalled();
    expect(api.createOwoxStorage).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(api.deleteDataMart).toHaveBeenCalledWith('dm1');
    expect(stored().ids.dataMartId).toBeUndefined();
  });

  it('keeps an adopted draft when the deletion is cancelled', async () => {
    save({
      goal: { sourceKind: 'table', storageId: 'bq', destinationKinds: [] },
      ids: ids({ dataMartId: 'dm1' }),
      adoptedDraft: true,
    });
    render(<Harness />);
    changeCard('Source');
    connector('Facebook Ads');
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

    await waitFor(() => {
      expect(screen.queryByText('Saving your choices…')).not.toBeInTheDocument();
    });
    expect(api.deleteDataMart).not.toHaveBeenCalled();
    expect(stored().goal?.sourceKind).toBe('table');
  });

  it('keeps the kind the Source step refined only while the storage stays', async () => {
    save({
      goal: { sourceKind: 'view', storageId: 'bq', destinationKinds: [] },
      ids: ids({ dataMartId: 'dm1' }),
    });
    render(<Harness />);
    done();

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(stored().goal?.sourceKind).toBe('view');
  });

  it('resets a refined kind when existing data moves to another storage', async () => {
    project.storages = [bigQuery, legacy, { ...bigQuery, id: 'bq2', title: 'Second' }];
    project.status.bq2 = DataStorageHealthStatus.VALID;
    save({
      goal: { sourceKind: 'view', storageId: 'bq', destinationKinds: [] },
      ids: ids(),
    });
    render(<Harness />);
    changeCard('Source');
    existingData('Second');

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(stored().goal).toMatchObject({ sourceKind: 'table', storageId: 'bq2' });
  });

  describe('clears custom source settings', () => {
    const customFb = () => {
      save({
        goal: {
          sourceKind: 'connector',
          connectorName: 'FacebookMarketing',
          storageId: 'bq',
          customSourceSettings: true,
          destinationKinds: [],
        },
        ids: ids({ dataMartId: 'dm1' }),
      });
    };
    const confirmed = async () => {
      await waitFor(() => {
        expect(onDone).toHaveBeenCalled();
      });
      expect(stored().goal?.customSourceSettings).toBeUndefined();
    };

    it('when the draft is recreated on another storage', async () => {
      customFb();
      owoxAppears('owox-new', 'EU');
      render(<Harness />);
      changeCard('Storage');
      click('New OWOX Storage');
      tab('EU');
      await confirmed();
      expect(api.deleteDataMart).toHaveBeenCalledWith('dm1');
    });

    it('when another connector reuses the draft', async () => {
      customFb();
      render(<Harness />);
      changeCard('Source');
      connector('TikTok Ads');
      await confirmed();
      expect(stored().goal?.connectorName).toBe('TikTokAds');
    });

    it('when the draft is gone', async () => {
      customFb();
      api.getDataMart.mockRejectedValue(
        new AxiosError('x', 'E', undefined, undefined, { status: 404 } as never)
      );
      render(<Harness />);
      done();
      await confirmed();
      expect(stored().ids.dataMartId).toBeUndefined();
    });
  });

  describe('asks again for the steps a goal edit affects', () => {
    const completed = (destinationKinds: string[]) => {
      save({
        goal: {
          sourceKind: 'connector',
          connectorName: 'FacebookMarketing',
          storageId: 'bq',
          destinationKinds,
        } as never,
        ids: ids({ dataMartId: 'dm1' }),
        sourceCompletedAtMs: 1,
        destinationsCompletedAtMs: 2,
        scheduleCompletedAtMs: 3,
      });
    };
    const confirmed = async () => {
      await waitFor(() => {
        expect(onDone).toHaveBeenCalled();
      });
    };

    it('offers no Add destination once a destination is chosen', () => {
      completed(['email']);
      render(<Harness />);
      expect(screen.queryByRole('button', { name: 'Add destination' })).not.toBeInTheDocument();
    });

    it('routes back to Destinations when the destination changes', async () => {
      completed(['email']);
      render(<Harness />);
      changeCard('Destination');
      click('Google Sheets');
      await confirmed();

      expect(stored().goal?.destinationKinds).toEqual(['google-sheets']);
      expect(stored().destinationsCompletedAtMs).toBeUndefined();
      expect(stored().scheduleCompletedAtMs).toBeUndefined();
      expect(resumeStep(stored(), { dataMartStatus: 'DRAFT', runs: [], reports: [] })).toBe(
        'destinations'
      );
    });

    it('drops a destination with its remove button', async () => {
      completed(['email', 'slack']);
      render(<Harness />);
      fireEvent.click(screen.getAllByRole('button', { name: 'Remove destination' })[0]);
      await confirmed();

      expect(stored().goal?.destinationKinds).toEqual(['slack']);
    });

    it('does not take a destination already chosen for another card', async () => {
      completed(['email', 'slack']);
      render(<Harness focus={{ slot: 'destination', index: 0 }} />);
      const before = screen.getAllByRole('button', { name: 'Remove destination' }).length;
      const slack = screen.getAllByText('Slack');
      fireEvent.click(slack[slack.length - 1]);
      await settle();

      expect(onDone).not.toHaveBeenCalled();
      expect(screen.getAllByRole('button', { name: 'Remove destination' })).toHaveLength(before);
    });

    it('keeps both when nothing they depend on changes', async () => {
      completed(['email']);
      render(<Harness />);
      done();
      await confirmed();

      expect(stored().destinationsCompletedAtMs).toBe(2);
      expect(stored().scheduleCompletedAtMs).toBe(3);
    });
  });

  describe('with the pick on the empty Data Marts page', () => {
    const preset = (key: string) => {
      window.history.replaceState(null, '', `/?preset=${key}`);
    };
    afterEach(() => {
      window.history.replaceState(null, '', '/');
      document.cookie = 'app_source=; Max-Age=0';
    });

    it('saves SQL on the usual storage for a newcomer who picked a SQL query', async () => {
      preset('sql');
      render(<Harness />);
      await waitFor(() => {
        expect(onDone).toHaveBeenCalledWith(bigQuery.type, {
          source: 'sql',
          from: ['empty_state'],
        });
      });
      expect(stored().goal).toMatchObject({ sourceKind: 'sql', storageId: 'bq' });
    });

    it('neither creates nor takes OWOX Storage for data the user already has', async () => {
      preset('sql');
      project.storages = [{ ...owoxUs, id: 'owox-us' }];
      project.status['owox-us'] = DataStorageHealthStatus.VALID;
      render(<Harness />);
      await settle();
      expect(addedTypes).toContain('dialog');
      expect(onDone).not.toHaveBeenCalled();
      expect(api.createOwoxStorage).not.toHaveBeenCalled();
    });

    it('creates no OWOX Storage in an empty project for data the user already has', async () => {
      preset('table');
      project.storages = [];
      render(<Harness />);
      await settle();
      expect(api.createOwoxStorage).not.toHaveBeenCalled();
      expect(addedTypes).toContain('dialog');
    });

    it('creates no storage the user came for while the New Storage dialog adds one', async () => {
      preset('sql');
      document.cookie = 'app_storage=snowflake';
      project.storages = [];
      render(<Harness />);
      await settle();
      document.cookie = 'app_storage=; Max-Age=0';
      expect(addedTypes).toContain('dialog');
      expect(api.createStorage).not.toHaveBeenCalled();
    });

    it('takes the connector picked there over the one from owox.com', async () => {
      preset('facebook');
      document.cookie = 'app_source=tik-tok-ads';
      render(<Harness />);
      await waitFor(() => {
        expect(onDone).toHaveBeenCalled();
      });
      expect(stored().goal).toMatchObject({ connectorName: 'FacebookMarketing' });
    });

    it('opens the connector list for any other connector and saves nothing', async () => {
      preset('connector');
      render(<Harness />);
      await settle();
      expect(screen.getByText('Choose Connector')).toBeInTheDocument();
      expect(onDone).not.toHaveBeenCalled();
    });
  });

  describe('with what the user came for from owox.com', () => {
    const cookies = (value: string) => {
      for (const pair of value.split('; ')) document.cookie = pair;
    };
    beforeEach(() => {
      for (const name of ['app_source', 'app_storage', 'app_destination'])
        document.cookie = `${name}=; Max-Age=0`;
    });

    it('chooses the connector, storage and destination and saves the goal with its hint', async () => {
      const athena = { ...bigQuery, id: 'athena', type: DataStorageType.AWS_ATHENA, title: 'Lake' };
      project.storages = [bigQuery, athena];
      project.status.athena = DataStorageHealthStatus.VALID;
      cookies('app_source=tik-tok-ads; app_storage=aws-athena; app_destination=data-studio');
      render(<Harness />);
      await waitFor(() => {
        expect(onDone).toHaveBeenCalledWith(DataStorageType.AWS_ATHENA, {
          connector: 'tik-tok-ads',
          storage: DataStorageType.AWS_ATHENA,
          destinations: ['looker-studio'],
          from: ['owox_com'],
        });
      });
      expect(stored().goal).toMatchObject({
        connectorName: 'TikTokAds',
        storageId: 'athena',
        destinationKinds: ['looker-studio'],
      });
      expect(api.createStorage).not.toHaveBeenCalled();
    });

    it('chooses nothing from owox.com for a later setup in the project', async () => {
      cookies('app_source=tik-tok-ads');
      const first = render(<Harness />);
      await waitFor(() => {
        expect(onDone).toHaveBeenCalled();
      });
      first.unmount();
      localStorage.removeItem('owox.quick-setup.v1:p1:u1');
      onDone.mockClear();

      render(<Harness />);
      await settle();
      expect(onDone).not.toHaveBeenCalled();
      expect(screen.queryByText('TikTok Ads')).not.toBeInTheDocument();
    });

    it('creates the storage the user came for, instead of OWOX Storage, for them to finish', async () => {
      let finish: (value: { id: string }) => void = () => undefined;
      api.createStorage.mockImplementationOnce(() => new Promise(resolve => (finish = resolve)));
      project.storages = [];
      cookies('app_storage=snowflake');
      render(<Harness />);
      await settle();
      expect(api.createStorage).toHaveBeenCalledWith({ type: DataStorageType.SNOWFLAKE });
      expect(screen.getByText(/^Creating Snowflake storage\./)).toBeInTheDocument();
      expect(screen.getByText('Snowflake')).toBeInTheDocument();
      expect(screen.queryByText(/OWOX Storage/)).toBeNull();
      await act(async () => {
        finish({ id: 'created' });
      });
      expect(api.createOwoxStorage).not.toHaveBeenCalled();
      expect(project.refresh).toHaveBeenCalled();
    });

    it('keeps the created storage quiet when the list fails to refresh after it', async () => {
      const unhandled = vi.fn();
      process.on('unhandledRejection', unhandled);
      project.refresh.mockRejectedValueOnce(new Error('offline'));
      project.storages = [];
      cookies('app_storage=snowflake');
      render(<Harness />);
      await settle();
      await new Promise(resolve => setTimeout(resolve, 0));
      process.off('unhandledRejection', unhandled);

      expect(project.refresh).toHaveBeenCalled();
      expect(unhandled).not.toHaveBeenCalled();
    });

    it('creates OWOX Storage the user came for beside the storages the project has', async () => {
      cookies('app_storage=owox-storage');
      render(<Harness />);
      await settle();
      expect(api.createOwoxStorage).toHaveBeenCalledWith({ title: 'OWOX Storage', location: 'EU' });
      expect(api.createStorage).not.toHaveBeenCalled();
    });

    it('ignores a connector it does not list and a hint for a goal already chosen', async () => {
      cookies('app_source=shopify');
      const { unmount } = render(<Harness />);
      await settle();
      expect(screen.getByText('No source')).toBeTruthy();
      unmount();

      cookies('app_source=tik-tok-ads; app_storage=snowflake');
      save({
        goal: {
          sourceKind: 'connector',
          connectorName: 'FacebookMarketing',
          storageId: 'bq',
          destinationKinds: [],
        },
        ids: ids(),
      });
      render(<Harness />);
      await settle();
      expect(screen.getByText('Facebook Ads')).toBeTruthy();
      expect(api.createStorage).not.toHaveBeenCalled();
    });
  });
});
