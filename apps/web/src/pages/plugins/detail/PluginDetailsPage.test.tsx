import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  InstalledPlugin,
  PluginGalleryEntry,
  PluginPublication,
} from '../../../features/plugins';
import { describeVisibility as actualDescribeVisibility } from '../../../features/plugins/visibility';
import { repositoryPath as actualRepositoryPath } from '../../../features/plugins/repository';
import { safeHttpsUrl as actualSafeHttpsUrl } from '../../../features/plugins/safeHttpsUrl';
import { findReleaseIssues as actualFindReleaseIssues } from '../../../features/plugins/rejections';
import { PluginReleaseIssuesCard as ActualPluginReleaseIssuesCard } from '../../../features/plugins/components/PluginReleaseIssuesCard';
import { useUninstallConfirmation as actualUseUninstallConfirmation } from '../../../features/plugins/components/useUninstallConfirmation';

const publish = vi.fn();
const unpublish = vi.fn();
let publishableScopes: string[] = ['member'];
const install = vi.fn();
const uninstall = vi.fn();
const checkNow = vi.fn();
const navigate = vi.fn();
const copyLink = vi.fn(() => Promise.resolve());
const toastSuccess = vi.hoisted(() => vi.fn());

let publications: PluginPublication[] = [];
let installations: InstalledPlugin[] = [];
let plugin: PluginGalleryEntry;
let installationsLoading = false;
let grants: {
  credentialSelections: Record<string, string> | undefined;
  isLoading: boolean;
  isError: boolean;
} = { credentialSelections: undefined, isLoading: false, isError: false };
const usePluginCredentialSelections = vi.fn<(installationId: string | undefined) => typeof grants>(
  () => grants
);

vi.mock('react-router', async () => {
  const actual = await vi.importActual<typeof import('react-router')>('react-router');
  return { ...actual, useParams: () => ({ pluginId: 'p1' }), useNavigate: () => navigate };
});
vi.mock('../../../features/plugins', () => ({
  usePlugin: () => ({ plugin, isLoading: false }),
  usePluginActions: () => ({
    install,
    uninstall,
    checkNow,
    isInstalling: false,
    isUninstalling: false,
    isUpdating: false,
  }),
  // Only the history list holds an uninstalled installation.
  usePluginInstallations: (includeUninstalled = false) => ({
    installations: includeUninstalled
      ? installations
      : installations.filter(item => !item.uninstalledAt),
    isLoading: installationsLoading,
  }),
  usePluginCredentialSelections: (installationId: string | undefined) =>
    usePluginCredentialSelections(installationId),
  usePluginManageablePublications: () => publications,
  usePluginPublishing: () => ({ publish, unpublish, isPublishing: false, isUnpublishing: false }),
  usePublishableScopes: () => publishableScopes,
  useCopyLink: () => ({ copyLink, fallbackDialog: null }),
  describeVisibility: actualDescribeVisibility,
  repositoryPath: actualRepositoryPath,
  safeHttpsUrl: actualSafeHttpsUrl,
  findReleaseIssues: actualFindReleaseIssues,
  PluginReleaseIssuesCard: ActualPluginReleaseIssuesCard,
  // The real confirmation: the page's part of the contract is what it asks and when it closes.
  useUninstallConfirmation: actualUseUninstallConfirmation,
  AudienceIcon: () => null,
  PluginSchedulesCard: ({
    pluginId,
    installationId,
    hasBackend,
    uninstalled,
  }: {
    pluginId: string;
    installationId: string;
    hasBackend: boolean;
    uninstalled?: boolean;
  }) => (
    <div
      data-testid='schedules-card'
      data-plugin={pluginId}
      data-installation={installationId}
      data-backend={String(hasBackend)}
      data-uninstalled={String(Boolean(uninstalled))}
    />
  ),
  // The card's own behaviour has its own tests; the page owes it the grants and the save.
  PluginCredentialsCard: ({
    granted,
    grantsState,
    disabled,
    onSave,
  }: {
    granted: Record<string, string> | undefined;
    grantsState: string;
    disabled: boolean;
    onSave: (selections: Record<string, string | null>) => Promise<string>;
  }) => (
    <div
      data-testid='credentials-card'
      data-granted={JSON.stringify(granted ?? null)}
      data-state={grantsState}
      data-disabled={String(disabled)}
    >
      <button
        onClick={event => {
          const button = event.currentTarget;
          void onSave({ ai: 'credential-2' }).then(outcome => {
            button.dataset.outcome = outcome;
          });
        }}
      >
        Save Credentials
      </button>
    </div>
  ),
  InstallPluginDialog: ({
    plugin,
    open,
    onOpenChange,
    onConfirm,
  }: {
    plugin: PluginGalleryEntry;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onConfirm: (selections: Record<string, string | null>) => void;
  }) =>
    open ? (
      <div role='dialog' aria-label='Install this plugin?'>
        <span>{plugin.currentSemver}</span>
        <button
          onClick={() => {
            onConfirm({});
          }}
        >
          Confirm install
        </button>
        <button
          onClick={() => {
            onOpenChange(false);
          }}
        >
          Cancel
        </button>
      </div>
    ) : null,
}));
vi.mock('react-hot-toast', () => ({ default: { success: toastSuccess } }));
vi.mock('../../../shared/hooks', () => ({
  useProjectRoute: () => ({ scope: (path: string) => `/ui/project-1${path}` }),
}));
vi.mock('../../../features/idp', () => ({
  useAuth: () => ({ user: { id: 'u1', fullName: 'A Member' } }),
}));

import { formatDateShort } from '../../../utils/date-formatters';
import PluginDetailsPage from './PluginDetailsPage';
import { versionHint } from './versionHint';

const entry = (over: Partial<PluginGalleryEntry> = {}): PluginGalleryEntry => ({
  pluginId: 'p1',
  displayName: 'Example Plugin',
  description: 'Does something',
  currentSemver: '1.0.0',
  currentVersionId: 'v1',
  visibleViaScopes: ['member'],
  suspended: false,
  installationState: 'not_installed',
  source: {
    ownerName: 'owox',
    ownerUrl: 'https://github.com/owox',
    repositoryUrl: 'https://github.com/owox/example',
  },
  addedAt: '2026-07-01T00:00:00.000Z',
  ...over,
});

const publication = (over: Partial<PluginPublication> = {}): PluginPublication => ({
  publicationId: 'pub-1',
  pluginId: 'p1',
  repository: 'owox/example-plugin',
  scope: 'member',
  isActive: true,
  allProjects: false,
  audienceProjectIds: [],
  currentSemver: '1.0.0',
  ...over,
});

const renderPage = () =>
  render(
    <MemoryRouter>
      <PluginDetailsPage />
    </MemoryRouter>
  );

const PLUGIN_PATH = '/ui/project-1/plugins/p1';

/**
 * The Credentials tab under real routes. Overview is a marker by default, so leaving the tab
 * lands somewhere visible, or the real page, as in the app.
 */
const renderCredentialsTab = (overview = <p>Overview route</p>) =>
  render(
    <MemoryRouter initialEntries={[`${PLUGIN_PATH}/credentials`]}>
      <Routes>
        <Route
          path={`${PLUGIN_PATH}/credentials`}
          element={<PluginDetailsPage tab='credentials' />}
        />
        <Route path={PLUGIN_PATH} element={overview} />
      </Routes>
    </MemoryRouter>
  );

const installedWithAi = () => {
  plugin = entry({ installationState: 'installed', credentialRequirements: ['ai'] });
  installations = [
    {
      ...plugin,
      installationId: 'i1',
      installedAt: '2026-07-01T00:00:00.000Z',
      uninstalledAt: null,
    },
  ];
  grants = { credentialSelections: { ai: 'credential-1' }, isLoading: false, isError: false };
};

const card = () => screen.getByTestId('credentials-card');
const saveCredentials = async () => {
  const save = screen.getByRole('button', { name: 'Save Credentials' });
  fireEvent.click(save);
  await waitFor(() => {
    expect(save.dataset.outcome).toBeDefined();
  });
  return save.dataset.outcome;
};

const openMenu = () =>
  fireEvent.keyDown(screen.getByRole('button', { name: 'More plugin actions' }), { key: 'Enter' });

describe('PluginDetailsPage', () => {
  afterEach(() => {
    window.history.replaceState({}, '', '/');
  });

  beforeEach(() => {
    vi.clearAllMocks();
    publications = [];
    installations = [];
    publishableScopes = ['member'];
    publish.mockResolvedValue({ failure: null, pluginId: 'p1' });
    install.mockResolvedValue(null);
    uninstall.mockResolvedValue(undefined);
    unpublish.mockResolvedValue(undefined);
    plugin = entry();
    installationsLoading = false;
    grants = { credentialSelections: undefined, isLoading: false, isError: false };
  });

  it('opens the plugin once it is installed from its page', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm install' }));

    await waitFor(() => {
      expect(navigate).toHaveBeenCalledWith('/ui/project-1/plugins/p1/open');
    });
  });

  it('asks again with the newer version instead of opening the plugin', async () => {
    install.mockResolvedValueOnce(entry({ currentVersionId: 'v2', currentSemver: '1.1.0' }));
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm install' }));

    await waitFor(() => {
      expect(install).toHaveBeenCalled();
    });
    expect(navigate).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog', { name: 'Install this plugin?' });
    expect(within(dialog).getByText('1.1.0')).toBeInTheDocument();
  });

  it('does not open the plugin after the member left the page', async () => {
    let finish: (stale: null) => void = () => undefined;
    install.mockReturnValueOnce(
      new Promise<null>(resolve => {
        finish = resolve;
      })
    );
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm install' }));
    window.history.pushState({}, '', '/elsewhere');
    finish(null);

    await waitFor(() => {
      expect(install).toHaveBeenCalled();
    });
    await act(async () => {});
    expect(navigate).not.toHaveBeenCalled();
  });

  // Back, then Forward: a new page shows at the same address, without the dialog.
  it('does not open the plugin after the member left and came back', async () => {
    let finish: (stale: null) => void = () => undefined;
    install.mockReturnValueOnce(
      new Promise<null>(resolve => {
        finish = resolve;
      })
    );
    const { unmount } = renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm install' }));
    unmount();
    renderPage();
    finish(null);

    await waitFor(() => {
      expect(install).toHaveBeenCalled();
    });
    await act(async () => {});
    expect(navigate).not.toHaveBeenCalled();
  });

  it('keeps the dialog and does not navigate when the install fails', async () => {
    install.mockRejectedValueOnce(new Error('refused'));
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm install' }));

    await waitFor(() => {
      expect(install).toHaveBeenCalled();
    });
    await act(async () => {});
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Install this plugin?' })).toBeInTheDocument();
  });

  // Header owns Install; the version chip carries Check and Update regardless. An installed
  // plugin has nothing to install again -- OWOX neither hosts nor packages it -- so its
  // header offers no Reinstall that would only look like a lifecycle action.
  it('offers Install until the plugin is installed, and updating once installed', () => {
    renderPage();
    expect(screen.getByRole('button', { name: 'Install' })).toBeTruthy();
    cleanup();

    // Soft-uninstalled: same Install label + confirm path as a first install.
    plugin = entry({ installationState: 'uninstalled' });
    renderPage();
    expect(screen.getByRole('button', { name: 'Install' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reinstall' })).toBeNull();
    cleanup();

    plugin = entry({ installationState: 'installed' });
    renderPage();

    expect(screen.queryByRole('button', { name: 'Reinstall' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check now' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Check and Update' }));
    expect(checkNow).toHaveBeenCalledWith('p1', 'Example Plugin');
  });

  // The label is the point of the rename: the visible tooltip has to say what the button
  // does, not only its accessible name.
  it('labels the version action Check and Update in its tooltip', async () => {
    plugin = entry({ installationState: 'installed' });
    renderPage();

    act(() => {
      screen.getByRole('button', { name: 'Check and Update' }).focus();
    });

    expect(await screen.findByRole('tooltip')).toHaveTextContent('Check and Update');
  });

  it('shows the age of the current version and its local release time on focus', async () => {
    // Only Date is faked so the Radix tooltip timers keep running.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-04T12:00:00.000Z'));
    try {
      plugin = entry({ currentReleasedAt: '2026-11-25T13:07:00.000Z' });
      renderPage();

      const badge = screen.getByText('v1.0.0 · 8 days ago');
      const trigger = badge.closest<HTMLElement>('[tabindex="0"]');
      expect(trigger).not.toBeNull();
      act(() => {
        trigger?.focus();
      });

      expect(await screen.findByRole('tooltip')).toHaveTextContent(
        `Released ${formatDateShort('2026-11-25T13:07:00.000Z')}`
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['is absent', undefined],
    ['is null', null],
    ['is unparsable', 'nope'],
  ])('shows only the version when the release date %s', (_label, currentReleasedAt) => {
    plugin = entry(currentReleasedAt === undefined ? {} : { currentReleasedAt });
    renderPage();

    expect(screen.getByText('v1.0.0')).toBeTruthy();
    expect(screen.getByText('v1.0.0').closest('[tabindex="0"]')).toBeNull();
  });

  it('shows no age without an eligible release', () => {
    plugin = entry({
      currentSemver: null,
      currentVersionId: null,
      currentReleasedAt: '2026-11-25T13:07:00.000Z',
    });
    renderPage();

    expect(screen.getByText('No eligible release')).toBeTruthy();
    expect(screen.queryByText(/ ago$/)).toBeNull();
  });

  it('moves Credential configuration from the header to a Credentials tab', () => {
    installedWithAi();

    renderPage();

    expect(screen.queryByRole('button', { name: 'Configure Credentials' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reinstall' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Credentials' })).toHaveAttribute(
      'href',
      `${PLUGIN_PATH}/credentials`
    );
    // Grants are read for the tab that shows them, not for every Overview.
    expect(usePluginCredentialSelections).toHaveBeenCalledWith(undefined);
    expect(usePluginCredentialSelections).not.toHaveBeenCalledWith('i1');
  });

  it('offers no Credentials tab without Credential grants to change', () => {
    plugin = entry({ installationState: 'installed' });
    renderPage();
    expect(screen.queryByRole('link', { name: 'Credentials' })).toBeNull();
    cleanup();

    plugin = entry({ installationState: 'not_installed', credentialRequirements: ['ai'] });
    renderPage();
    expect(screen.queryByRole('link', { name: 'Credentials' })).toBeNull();
  });

  it('shows the Credentials tab with what the installation is granted now', () => {
    installedWithAi();

    renderCredentialsTab();

    expect(usePluginCredentialSelections).toHaveBeenCalledWith('i1');
    expect(screen.getByRole('link', { name: 'Credentials' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(card()).toHaveAttribute('data-granted', JSON.stringify({ ai: 'credential-1' }));
    expect(card()).toHaveAttribute('data-state', 'loaded');
    expect(card()).toHaveAttribute('data-disabled', 'false');
    expect(screen.queryByText('Description')).toBeNull();
  });

  it('waits for the grants, and for the installation they hang on', () => {
    installedWithAi();
    grants = { credentialSelections: undefined, isLoading: true, isError: false };
    renderCredentialsTab();
    expect(card()).toHaveAttribute('data-state', 'loading');
    cleanup();

    installationsLoading = true;
    installations = [];
    grants = { credentialSelections: undefined, isLoading: false, isError: false };
    renderCredentialsTab();
    expect(card()).toHaveAttribute('data-state', 'loading');
  });

  // An older backend answers 404; the member can still choose every Credential again.
  it('says the grants could not be loaded when the request fails', () => {
    installedWithAi();
    grants = { credentialSelections: undefined, isLoading: false, isError: true };

    renderCredentialsTab();

    expect(card()).toHaveAttribute('data-state', 'failed');
  });

  // TanStack keeps the last answer after a failed refetch; preselecting it would let Discard or
  // Save put back grants the member already changed.
  it('hands the card no grants when a refetch failed after an earlier answer', () => {
    installedWithAi();
    grants = { credentialSelections: { ai: 'credential-1' }, isLoading: false, isError: true };

    renderCredentialsTab();

    expect(card()).toHaveAttribute('data-state', 'failed');
    expect(card()).toHaveAttribute('data-granted', 'null');
  });

  it('refuses changes to a suspended plugin', () => {
    installedWithAi();
    plugin = { ...plugin, suspended: true };

    renderCredentialsTab();

    expect(card()).toHaveAttribute('data-disabled', 'true');
  });

  // No dialog: the tab saves through the install call, which on a live installation
  // changes only its grants.
  it('saves the Credentials through install, against the version on screen', async () => {
    installedWithAi();
    renderCredentialsTab();

    expect(await saveCredentials()).toBe('saved');
    expect(install).toHaveBeenCalledWith('p1', 'v1', { ai: 'credential-2' });
    expect(toastSuccess).toHaveBeenCalledWith('Credentials saved');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('tells the card a newer version arrived instead of claiming the save', async () => {
    installedWithAi();
    install.mockResolvedValueOnce(
      entry({ installationState: 'installed', currentVersionId: 'v2' })
    );
    renderCredentialsTab();

    expect(await saveCredentials()).toBe('stale');
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // The hook has already toasted the error; the card keeps the member's choices.
  it('reports a failed save to the card', async () => {
    installedWithAi();
    install.mockRejectedValueOnce(new Error('boom'));
    renderCredentialsTab();

    expect(await saveCredentials()).toBe('failed');
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it.each([
    ['is uninstalled', { installationState: 'uninstalled', credentialRequirements: ['ai'] }],
    ['no longer needs Credentials', { installationState: 'installed', credentialRequirements: [] }],
  ] as const)('leaves the Credentials tab for Overview once the plugin %s', (_case, over) => {
    plugin = entry({ ...over, credentialRequirements: [...over.credentialRequirements] });

    renderCredentialsTab();

    expect(screen.getByText('Overview route')).toBeTruthy();
  });

  // §6.3: Check and Update is open to any project member who can reach the page, not only
  // one who has installed the plugin -- an installation requirement would only delay a
  // check that is scheduled and inevitable anyway.
  it('offers Check and Update even without an installation', () => {
    plugin = entry({ installationState: 'not_installed' });
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'Check and Update' }));
    expect(checkNow).toHaveBeenCalledWith('p1', 'Example Plugin');
  });

  // The member never chose this version and cannot pin it, so the Version tooltip has to
  // say maintenance is automatic and shared, and when the next check falls.
  it('builds the version hint with the daily cadence, the next check and who it reaches', () => {
    const hint = versionHint('2026-08-04T03:15:00.000Z');

    expect(hint).toContain('Updates are checked daily');
    expect(hint).toContain('Next check:');
    expect(hint).toContain('applied automatically to everyone using this plugin');
  });

  // A plugin nothing publishes and nobody has installed carries no next check. The hint has
  // to survive that rather than render "Next check: —".
  it('drops only the next-check clause when the plugin is off daily maintenance', () => {
    const hint = versionHint(null);

    expect(hint).not.toContain('Next check:');
    expect(hint).toContain('applied automatically to everyone using this plugin');
  });

  it('reports who installed it and when', () => {
    plugin = entry({ installationState: 'installed' });
    installations = [
      {
        ...plugin,
        installationId: 'i1',
        installedAt: '2026-07-01T00:00:00.000Z',
        uninstalledAt: null,
      },
    ];
    renderPage();

    expect(screen.getByText('A Member')).toBeTruthy();
  });

  /**
   * §16: the owner is always disclosed; the repository only when it is public. Naming a
   * private repository would confirm that one specific private repository exists.
   */
  it('withholds the repository of a private source', () => {
    plugin = entry({ source: { ownerName: 'owox', ownerUrl: 'https://github.com/owox' } });
    renderPage();

    expect(screen.getByText('owox')).toBeTruthy();
    expect(screen.queryByText('owox/example')).toBeNull();
    expect(screen.getByText('Private repository')).toBeTruthy();
  });

  // The publisher refers to it as owner/name everywhere else, so the page does too.
  it('names a public repository as owner/name and links to it', () => {
    renderPage();

    expect(screen.getByText('owox/example')).toBeTruthy();
    expect(screen.getByRole('link', { name: /owox\/example/ })).toHaveAttribute(
      'href',
      'https://github.com/owox/example'
    );
  });

  /**
   * A long owner/name has to truncate to keep the three Source cards the same width, so
   * the full path must stay reachable some other way.
   */
  it('keeps a long repository path readable when it truncates', () => {
    const repositoryUrl = 'https://github.com/romandubovyi/owox-plugin-example-with-a-long-name';
    plugin = entry({
      source: {
        ownerName: 'romandubovyi',
        ownerUrl: 'https://github.com/romandubovyi',
        repositoryUrl,
      },
    });
    renderPage();

    const path = 'romandubovyi/owox-plugin-example-with-a-long-name';
    expect(screen.getByText(path).className).toContain('truncate');
    expect(screen.getByRole('link', { name: new RegExp(path) })).toHaveAttribute(
      'href',
      repositoryUrl
    );
  });

  it('copies a link to the plugin page for every member', async () => {
    renderPage();
    openMenu();

    fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy link' }));

    expect(copyLink).toHaveBeenCalledWith(`${window.location.origin}/ui/project-1/plugins/p1`);
  });

  it('swallows a copy the helper declines', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      copyLink.mockImplementationOnce(() => {
        const declined = Promise.reject(new Error('declined'));
        // Not a Promise instance, so the spy does not mark the rejection as handled.
        return {
          then: declined.then.bind(declined),
          catch: declined.catch.bind(declined),
        } as unknown as Promise<void>;
      });
      renderPage();
      openMenu();

      fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy link' }));
      await new Promise(resolve => setImmediate(resolve));

      expect(copyLink).toHaveBeenCalledTimes(1);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('offers nothing to withdraw when the caller manages no publication', () => {
    renderPage();
    openMenu();

    expect(screen.queryByRole('menuitem', { name: /^Unpublish/ })).toBeNull();
  });

  // The levels are independent, so a plugin listed both personally and project-wide has
  // to be withdrawable from either one without touching the other.
  it('offers one withdrawal per manageable publication, addressed by repository', () => {
    publications = [
      publication({ publicationId: 'pub-1', scope: 'member' }),
      publication({ publicationId: 'pub-2', scope: 'project' }),
    ];
    renderPage();
    openMenu();

    // Asserted before clicking: the menu closes on selection, taking its items with it.
    expect(screen.getByRole('menuitem', { name: 'Unpublish for me' })).toBeTruthy();

    fireEvent.click(screen.getByRole('menuitem', { name: 'Unpublish from project' }));

    expect(unpublish).toHaveBeenCalledTimes(1);
    expect(unpublish).toHaveBeenCalledWith('owox/example-plugin', 'project');
  });

  /**
   * §11 has no "move" between levels: publishing at another one only adds visibility.
   * Sharing is therefore publish-then-withdraw, and both halves have to happen.
   */
  it('shares a personal listing with the project, then withdraws the personal one', async () => {
    publishableScopes = ['project', 'member'];
    publications = [publication({ scope: 'member' })];
    renderPage();
    openMenu();

    fireEvent.click(screen.getByRole('menuitem', { name: 'Share with the project' }));

    await waitFor(() => {
      expect(publish).toHaveBeenCalledWith('owox/example-plugin', 'project');
    });
    // Quietly: "Plugin unpublished" right after widening the audience would say the opposite.
    await waitFor(() => {
      expect(unpublish).toHaveBeenCalledWith('owox/example-plugin', 'member', { silent: true });
    });
  });

  // Only a Project Admin may publish at project scope, so nobody else is offered it.
  it('offers sharing only to someone who may publish to the project', () => {
    publications = [publication({ scope: 'member' })];
    renderPage();
    openMenu();

    expect(screen.queryByRole('menuitem', { name: 'Share with the project' })).toBeNull();
  });

  // A failed publish must not withdraw the listing the member still has.
  it('keeps the personal listing when sharing fails', async () => {
    publishableScopes = ['project', 'member'];
    publications = [publication({ scope: 'member' })];
    publish.mockResolvedValue({ failure: { message: 'Nope' } });
    renderPage();
    openMenu();

    fireEvent.click(screen.getByRole('menuitem', { name: 'Share with the project' }));

    await waitFor(() => {
      expect(publish).toHaveBeenCalled();
    });
    expect(unpublish).not.toHaveBeenCalled();
  });

  it('says plainly that withdrawing a listing uninstalls nobody', () => {
    publications = [publication()];
    renderPage();

    expect(screen.getByText(/Nobody is uninstalled/)).toBeTruthy();
  });

  // Only an installer may uninstall, so it must not be offered to anyone else.
  it('offers uninstall only to a member who has it installed', async () => {
    renderPage();
    openMenu();
    expect(screen.queryByRole('menuitem', { name: 'Uninstall' })).toBeNull();

    plugin = entry({ installationState: 'installed' });
    renderPage();
    openMenu();

    fireEvent.click(screen.getAllByRole('menuitem', { name: 'Uninstall' })[0]);
    const dialog = screen.getByRole('dialog', { name: 'Uninstall this plugin?' });
    expect(uninstall).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Uninstall' }));
    await waitFor(() => {
      expect(uninstall).toHaveBeenCalledWith('p1');
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Uninstall this plugin?' })).toBeNull();
    });
  });

  // The same confirmation as the menu's: uninstalling ends the Credential access the member
  // granted, so a stray click in this menu should not do it either.
  it('keeps the plugin installed when the member cancels the uninstall', () => {
    plugin = entry({ installationState: 'installed' });
    renderPage();
    openMenu();

    fireEvent.click(screen.getByRole('menuitem', { name: 'Uninstall' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(uninstall).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Uninstall this plugin?' })).toBeNull();
  });

  // The action has already toasted the reason; closing would hide the retry.
  it('keeps the uninstall confirmation open when the uninstall fails', async () => {
    uninstall.mockRejectedValue(new Error('refused'));
    plugin = entry({ installationState: 'installed' });
    renderPage();
    openMenu();

    fireEvent.click(screen.getByRole('menuitem', { name: 'Uninstall' }));
    const dialog = screen.getByRole('dialog', { name: 'Uninstall this plugin?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Uninstall' }));

    await waitFor(() => {
      expect(uninstall).toHaveBeenCalledWith('p1');
    });
    expect(screen.getByRole('dialog', { name: 'Uninstall this plugin?' })).toBeTruthy();
  });

  // Unpublishing is not uninstalling: the page says why the plugin is still the member's.
  it('tells the installer of a plugin nothing lists that it stays until uninstalled', () => {
    plugin = entry({ installationState: 'installed', visibleViaScopes: [] });
    renderPage();

    expect(screen.getByText(/until you uninstall it/)).toBeTruthy();
    expect(screen.queryByText(/reachable only by direct link/)).toBeNull();
  });

  it('marks a suspended plugin and refuses to install it', () => {
    plugin = entry({ suspended: true });
    renderPage();

    expect(screen.getByText('Temporarily unavailable')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Install' })).toBeDisabled();
  });

  const diagnostics = (
    rejections: NonNullable<PluginPublication['diagnostics']>['rejections']
  ): NonNullable<PluginPublication['diagnostics']> => ({
    deliveryUrl: 'https://plugin.example.com',
    commitSha: 'abc',
    accessMode: 'app',
    syncedAt: '2026-08-17T13:00:12.933Z',
    acceptedSemvers: [],
    unchangedSemvers: [],
    rejections,
  });

  // The reported gap: a rejected release used to look exactly like "Check now did
  // nothing", with the reason stored in the database and shown nowhere.
  it('tells a publisher why a release was rejected', () => {
    publications = [
      publication({
        diagnostics: diagnostics([
          {
            tagName: 'v1.0.2',
            githubReleaseId: 'r2',
            code: 'COLLECTIONS_INCOMPATIBLE',
            detail: 'Collection "dashboards" cannot change entity binding',
          },
        ]),
      }),
    ];
    renderPage();

    expect(screen.getByText('Release issues')).toBeTruthy();
    expect(screen.getByText('v1.0.2')).toBeTruthy();
    expect(screen.getByText('COLLECTIONS_INCOMPATIBLE')).toBeTruthy();
    expect(screen.getByText('Collection "dashboards" cannot change entity binding')).toBeTruthy();
  });

  // Drafts and prereleases are out by design; repeating them here would bury the one
  // entry a publisher needs. And with no diagnostics at all -- a non-publisher -- the
  // card must not exist.
  it('shows no release issues for by-design rejections or without diagnostics', () => {
    publications = [
      publication({
        diagnostics: diagnostics([
          { tagName: 'v2.0.0-rc.1', githubReleaseId: 'r3', code: 'PRERELEASE_TAG', detail: '…' },
        ]),
      }),
    ];
    renderPage();
    expect(screen.queryByText('Release issues')).toBeNull();
    cleanup();

    publications = [publication()];
    renderPage();
    expect(screen.queryByText('Release issues')).toBeNull();
  });

  it('says where a plugin with a backend runs its code', () => {
    plugin = entry({ backendOrigin: 'https://acme.workers.dev' });
    renderPage();

    expect(
      screen.getByText(
        'Runs code on https://acme.workers.dev with your access, including when the plugin is closed.'
      )
    ).toBeTruthy();
  });

  it('says nothing about a backend the plugin does not have', () => {
    renderPage();

    expect(screen.queryByText(/Runs code on/)).toBeNull();
  });

  describe('Schedules card', () => {
    const installed = (over: Partial<PluginGalleryEntry> = {}) => {
      plugin = entry({ installationState: 'installed', ...over });
      installations = [
        {
          ...plugin,
          installationId: 'i1',
          installedAt: '2026-07-02T00:00:00.000Z',
          uninstalledAt: null,
        },
      ];
    };

    it('shows the card of the member installation between Source and Details', () => {
      installed({ backendOrigin: 'https://acme.workers.dev' });

      renderPage();

      const card = screen.getByTestId('schedules-card');
      expect(card.dataset.installation).toBe('i1');
      expect(card.dataset.plugin).toBe('p1');
      expect(card.dataset.backend).toBe('true');
      expect(
        screen.getByText('Source').compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      expect(
        screen.getByText('Details').compareDocumentPosition(card) & Node.DOCUMENT_POSITION_PRECEDING
      ).toBeTruthy();
    });

    it('still hands the card an installation of a plugin without a backend', () => {
      installed();

      renderPage();

      expect(screen.getByTestId('schedules-card').dataset.backend).toBe('false');
    });

    it('shows no card for a plugin the member has not installed', () => {
      plugin = entry({ backendOrigin: 'https://acme.workers.dev' });

      renderPage();

      expect(screen.queryByTestId('schedules-card')).toBeNull();
    });

    it('shows the card of an uninstalled plugin, marked uninstalled', () => {
      plugin = entry({
        installationState: 'uninstalled',
        backendOrigin: 'https://acme.workers.dev',
      });
      installations = [
        {
          ...plugin,
          installationId: 'i-old',
          installedAt: '2026-07-02T00:00:00.000Z',
          uninstalledAt: '2026-08-02T00:00:00.000Z',
        },
      ];

      renderPage();

      const card = screen.getByTestId('schedules-card');
      expect(card.dataset.installation).toBe('i-old');
      expect(card.dataset.uninstalled).toBe('true');
    });

    it('shows no card for an uninstalled plugin the member never installed', () => {
      plugin = entry({ installationState: 'uninstalled' });

      renderPage();

      expect(screen.queryByTestId('schedules-card')).toBeNull();
    });

    it('does not mark the card of an installed plugin uninstalled', () => {
      installed();

      renderPage();

      expect(screen.getByTestId('schedules-card').dataset.uninstalled).toBe('false');
    });
  });

  describe('install on open', () => {
    const renderOpen = () =>
      render(
        <MemoryRouter>
          <PluginDetailsPage installOnOpen />
        </MemoryRouter>
      );

    it('opens the install dialog by itself for a plugin the member lacks', () => {
      renderOpen();
      expect(screen.getByRole('dialog', { name: 'Install this plugin?' })).toBeInTheDocument();
      expect(screen.queryByText('Install to open this page')).toBeNull();
    });

    it('offers an unlisted plugin with a banner instead of opening the dialog', () => {
      plugin = entry({ visibleViaScopes: [] });
      renderOpen();

      expect(screen.queryByRole('dialog')).toBeNull();
      const banner = screen.getByRole('alert');
      expect(within(banner).getByText('Install to open this page')).toBeInTheDocument();
      expect(
        within(banner).getByText('The link you opened points to a page inside this plugin.')
      ).toBeInTheDocument();

      fireEvent.click(within(banner).getByRole('button', { name: 'Install' }));

      expect(screen.getByRole('dialog', { name: 'Install this plugin?' })).toBeInTheDocument();
    });

    it('keeps the banner Install secondary next to the primary header Install', () => {
      plugin = entry({ visibleViaScopes: [] });
      renderOpen();

      expect(screen.getAllByRole('button', { name: 'Install' })).toHaveLength(2);
      const banner = within(screen.getByRole('alert')).getByRole('button', { name: 'Install' });
      const header = screen
        .getAllByRole('button', { name: 'Install' })
        .find(button => button !== banner);
      expect(banner).not.toHaveClass('bg-primary');
      expect(banner).toHaveClass('border');
      expect(header).toHaveClass('bg-primary');
    });

    it.each([
      [
        'the banner',
        () => within(screen.getByRole('alert')).getByRole('button', { name: 'Install' }),
      ],
      ['the header', () => screen.getAllByRole('button', { name: 'Install' })[0]],
    ])(
      'keeps the link and the banner when a dialog opened from %s is cancelled',
      (_label, button) => {
        plugin = entry({ visibleViaScopes: [] });
        renderOpen();

        fireEvent.click(button());
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

        expect(navigate).not.toHaveBeenCalled();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(
          within(screen.getByRole('alert')).getByText('Install to open this page')
        ).toBeInTheDocument();
      }
    );

    it('installs an unlisted plugin from the banner', async () => {
      plugin = entry({ visibleViaScopes: [] });
      renderOpen();

      fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Install' }));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm install' }));

      await waitFor(() => {
        expect(install).toHaveBeenCalledWith('p1', 'v1', {});
      });
      expect(navigate).not.toHaveBeenCalled();
    });

    it.each([
      ['already installed', { installationState: 'installed' as const }],
      ['suspended', { suspended: true }],
      ['without an eligible version', { currentVersionId: null }],
    ])('shows no banner for an unlisted plugin %s', (_label, over) => {
      plugin = entry({ visibleViaScopes: [], ...over });
      renderOpen();

      expect(screen.queryByText('Install to open this page')).toBeNull();
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('shows no banner on the ordinary plugin page', () => {
      plugin = entry({ visibleViaScopes: [] });
      renderPage();

      expect(screen.queryByText('Install to open this page')).toBeNull();
    });

    it('confirms the install for an uninstalled plugin and closes the dialog', async () => {
      plugin = entry({ installationState: 'uninstalled' });
      renderOpen();

      fireEvent.click(screen.getByRole('button', { name: 'Confirm install' }));

      await waitFor(() => {
        expect(install).toHaveBeenCalledWith('p1', 'v1', {});
      });
      expect(navigate).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('does not open the dialog for an already installed plugin', () => {
      plugin = entry({ installationState: 'installed' });
      renderOpen();
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('does not open the dialog when there is no eligible version to install', () => {
      plugin = entry({ currentVersionId: null });
      renderOpen();
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('replaces the deep link with the plugin page on cancel', () => {
      renderOpen();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(navigate).toHaveBeenCalledWith('/ui/project-1/plugins/p1', { replace: true });
    });

    it('leaves the link only once, for the dialog it opened by itself', () => {
      renderOpen();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      fireEvent.click(screen.getByRole('button', { name: 'Install' }));
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(navigate).toHaveBeenCalledTimes(1);
    });

    it('does not open the dialog for a suspended plugin', () => {
      plugin = entry({ suspended: true });
      renderOpen();
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('does not open the dialog on the ordinary plugin page', () => {
      renderPage();
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });
});
