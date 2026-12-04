import { SidebarProvider } from '@owox/ui/components/sidebar';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createContext, useContext, type ReactNode } from 'react';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginMobileBar as ActualPluginMobileBar } from '../../../features/plugins/components/PluginMobileBar';
import { PluginPageMessage as ActualPluginPageMessage } from '../../../features/plugins/components/PluginPageMessage';
import { LayoutTriggerContext } from '../../../layouts/LayoutTriggerContext';

const navigate = vi.fn();
vi.mock('react-router', async () => {
  const actual = await vi.importActual<typeof import('react-router')>('react-router');
  return {
    ...actual,
    useNavigate: () => navigate,
  };
});
vi.mock('../../../shared/hooks', async () => ({
  ...(await vi.importActual<typeof import('../../../shared/hooks/useUnsavedChangesGuard')>(
    '../../../shared/hooks/useUnsavedChangesGuard'
  )),
  useProjectId: () => 'project-1',
  useProjectRoute: () => ({ scope: (path: string) => `/ui/project-1${path}` }),
}));
const user = { id: 'u1', fullName: 'A Member' };
let authUser = user;
let resolvedTheme: string | undefined = 'light';
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme }) }));
vi.mock('../../../app/store/hooks', () => ({
  useProject: () => ({ title: 'Acme Project' }),
}));

vi.mock('../../../features/idp', () => ({
  useAuth: () => ({ user: authUser }),
}));
interface CapturedBridgeOptions {
  context?: { route?: string; actions?: true; schedules?: true; theme?: 'light' | 'dark' };
  pluginOrigin?: string;
  onBroken?: () => void;
  onOpenExternal?: (url: string) => void;
  onNavigate?: (path: string) => void;
  onRouteChange?: (route: string) => void;
  onCopyLink?: (route: string | undefined) => Promise<void> | void;
  onLoadingChange?: (state: { active: boolean; progress?: number }) => void;
  onScroll?: (position: { top: number; max: number }) => void;
  onUnsavedChange?: (state: { dirty: boolean; message?: string }) => void;
}
const bridgeOptions: CapturedBridgeOptions = {};
let bridgeCreations = 0;
const bridgeSetTheme = vi.fn();
interface CapturedTokenChannel {
  pluginOrigin: string;
  session: { projectId: string; userId: string };
  fetchUserToken: unknown;
  dispose: ReturnType<typeof vi.fn>;
}
const tokenChannels: CapturedTokenChannel[] = [];
const copyLink = vi.fn(() => Promise.resolve());
const setTriggerSuppressed = vi.fn();

vi.mock('../../../features/plugins', async () => ({
  ...(await vi.importActual<typeof import('../../../features/plugins/runtime/pluginRoute')>(
    '../../../features/plugins/runtime/pluginRoute'
  )),
  ...(await vi.importActual<typeof import('../../../features/plugins/runtime/pluginMessage')>(
    '../../../features/plugins/runtime/pluginMessage'
  )),
  ...(await vi.importActual<typeof import('../../../features/plugins/runtime/pluginBarState')>(
    '../../../features/plugins/runtime/pluginBarState'
  )),
  pluginsService: { getEntryPoint: vi.fn() },
  // The bridge has its own suite; here it only needs to not explode, so the page's
  // sandbox attributes stay the thing under test.
  createPluginHostBridge: (options: CapturedBridgeOptions) => {
    bridgeCreations += 1;
    bridgeOptions.context = options.context;
    bridgeOptions.pluginOrigin = options.pluginOrigin;
    bridgeOptions.onBroken = options.onBroken;
    bridgeOptions.onOpenExternal = options.onOpenExternal;
    bridgeOptions.onNavigate = options.onNavigate;
    bridgeOptions.onRouteChange = options.onRouteChange;
    bridgeOptions.onCopyLink = options.onCopyLink;
    bridgeOptions.onLoadingChange = options.onLoadingChange;
    bridgeOptions.onScroll = options.onScroll;
    bridgeOptions.onUnsavedChange = options.onUnsavedChange;
    return { dispose: () => undefined, setTheme: bridgeSetTheme };
  },
  createUserTokenChannel: (options: Omit<CapturedTokenChannel, 'dispose'>) => {
    const dispose = vi.fn();
    tokenChannels.push({ ...options, dispose });
    return { dispose };
  },
  fetchUserToken: () => Promise.resolve('user-token'),
  fetchRuntimeToken: () => () => Promise.resolve({ runtimeToken: 't', expiresIn: 900 }),
  useCopyLink: () => ({ copyLink, fallbackDialog: null }),
  PluginPageMessage: ActualPluginPageMessage,
  PluginMobileBar: ActualPluginMobileBar,
}));

import { getLoadingProgress, isApiLoading } from '../../../app/api/api-loading';
import { fetchUserToken, pluginsService } from '../../../features/plugins';
import { PluginRuntime } from './PluginRuntimePage';

const getEntryPoint = vi.mocked(pluginsService.getEntryPoint);

const ENTRY = {
  deliveryUrl: 'https://plugin.example.com',
  displayName: 'Example Plugin',
  pluginId: 'p1',
  versionId: 'v1',
  credentialHandles: [],
};
const OPEN_BASE = '/ui/project-1/plugins/p1/open';
// One router per render; its route shows the wrapper's children, so `rerender` still works.
const RenderedChildrenContext = createContext<ReactNode>(null);
function RenderedChildren() {
  return useContext(RenderedChildrenContext);
}
function renderPage(initialRoute = '/', initialEntries = [OPEN_BASE]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '*', element: <RenderedChildren /> }], {
    initialEntries,
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <SidebarProvider>
        <LayoutTriggerContext.Provider value={setTriggerSuppressed}>
          <RenderedChildrenContext.Provider value={children}>
            <RouterProvider router={router} />
          </RenderedChildrenContext.Provider>
        </LayoutTriggerContext.Provider>
      </SidebarProvider>
    </QueryClientProvider>
  );
  const view = render(
    <PluginRuntime installationId='i1' initialRoute={initialRoute} openBase={OPEN_BASE} />,
    {
      wrapper,
    }
  );
  return Object.assign(view, { client, router });
}

async function mountWithBridge(initialRoute = '/') {
  const view = renderPage(initialRoute);
  await waitFor(() => {
    expect(bridgeCreations).toBe(1);
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  return view;
}

describe('PluginRuntimePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    navigate.mockReset();
    bridgeCreations = 0;
    tokenChannels.length = 0;
    authUser = user;
    resolvedTheme = 'light';
    getEntryPoint.mockResolvedValue(ENTRY);
    window.history.replaceState(null, '', OPEN_BASE);
  });

  afterEach(() => {
    vi.useRealTimers();
    window.history.replaceState(null, '', '/');
  });

  /**
   * The single most important assertion in the web app.
   *
   * Omitting allow-same-origin forces an opaque origin, which is what keeps the plugin
   * away from cookies, storage and this document. Adding it back alongside allow-scripts
   * is the classic sandbox escape, and it is exactly the kind of thing someone reaches
   * for when debugging a plugin that will not load.
   */
  it('sandboxes the plugin with exactly two tokens', async () => {
    renderPage();

    const frame = await screen.findByTitle('Example Plugin');

    expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-downloads');
    expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
  });

  it('relaxes the sandbox for a privileged plugin and delegates the clipboard', async () => {
    getEntryPoint.mockResolvedValue({ ...ENTRY, privileged: true });
    renderPage();

    const frame = await screen.findByTitle('Example Plugin');

    expect(frame).toHaveAttribute(
      'sandbox',
      'allow-scripts allow-downloads allow-same-origin allow-popups allow-popups-to-escape-sandbox'
    );
    expect(frame).toHaveAttribute('allow', 'clipboard-read; clipboard-write');
    expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer');
  });

  it('gives a privileged plugin its origin and a user token channel of its own', async () => {
    getEntryPoint.mockResolvedValue({
      ...ENTRY,
      deliveryUrl: 'https://plugin.example.com/app/index.html',
      privileged: true,
    });
    const { unmount } = renderPage();
    await waitFor(() => {
      expect(bridgeCreations).toBe(1);
    });

    expect(bridgeOptions.pluginOrigin).toBe('https://plugin.example.com');
    expect(bridgeOptions.context).not.toHaveProperty('userToken');
    expect(tokenChannels).toHaveLength(1);
    expect(tokenChannels[0]).toMatchObject({
      pluginOrigin: 'https://plugin.example.com',
      session: { projectId: 'project-1', userId: 'u1' },
      fetchUserToken,
    });

    unmount();
    expect(tokenChannels[0].dispose).toHaveBeenCalledTimes(1);
  });

  // The backend already refuses the mark for its own origin; the page does not rely on it.
  it('grants nothing to a marked plugin served from this app origin', async () => {
    getEntryPoint.mockResolvedValue({
      ...ENTRY,
      deliveryUrl: `${window.location.origin}/plugin/`,
      privileged: true,
    });
    renderPage();

    const frame = await screen.findByTitle('Example Plugin');
    await waitFor(() => {
      expect(bridgeCreations).toBe(1);
    });

    expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-downloads');
    expect(frame).toHaveAttribute('allow', '');
    expect(bridgeOptions.pluginOrigin).toBeUndefined();
    expect(tokenChannels).toHaveLength(0);
  });

  it.each([{}, { privileged: false }])(
    'grants nothing when the entry carries no mark %j',
    async mark => {
      getEntryPoint.mockResolvedValue({ ...ENTRY, ...mark });
      renderPage();

      const frame = await screen.findByTitle('Example Plugin');
      await waitFor(() => {
        expect(bridgeCreations).toBe(1);
      });

      expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-downloads');
      expect(frame).toHaveAttribute('allow', '');
      expect(bridgeOptions.pluginOrigin).toBeUndefined();
      expect(tokenChannels).toHaveLength(0);
    }
  );

  it('shows the plugin loading in the app loading bar until the plugin closes', async () => {
    const view = await mountWithBridge();

    act(() => {
      bridgeOptions.onLoadingChange?.({ active: true, progress: 0.4 });
    });
    expect(isApiLoading()).toBe(true);
    expect(getLoadingProgress()).toBe(0.4);

    view.unmount();
    expect(isApiLoading()).toBe(false);
    expect(getLoadingProgress()).toBeUndefined();
  });

  it('clears the previous plugin loading when another installation opens', async () => {
    const view = renderPage();
    await waitFor(() => {
      expect(bridgeCreations).toBe(1);
    });
    act(() => {
      bridgeOptions.onLoadingChange?.({ active: true, progress: 0.4 });
    });

    view.rerender(<PluginRuntime installationId='i2' initialRoute='/' openBase={OPEN_BASE} />);
    await waitFor(() => {
      expect(bridgeCreations).toBe(2);
    });

    expect(isApiLoading()).toBe(false);
  });

  it('delegates no permissions and leaks no referrer', async () => {
    renderPage();

    const frame = await screen.findByTitle('Example Plugin');

    // An empty allow denies every delegable Permissions Policy feature at once.
    expect(frame).toHaveAttribute('allow', '');
    // Our path carries the project id; the vendor has no business learning it.
    expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer');
  });

  // Suspension leaves the installation intact, so saying so is different from reporting
  // a broken plugin -- the member does not need to reinstall anything.
  it('explains a suspension rather than reporting a generic failure', async () => {
    getEntryPoint.mockRejectedValue({ response: { data: { code: 'PLUGIN_SUSPENDED' } } });

    renderPage();

    await waitFor(() => {
      expect(screen.getByText('Temporarily unavailable')).toBeInTheDocument();
    });
    expect(screen.getByText(/Your installation is untouched/)).toBeInTheDocument();
  });

  /**
   * A bridge that closed its own channel leaves a frame that answers nothing. Painted, it
   * reads as a slow plugin rather than a broken one, and the member waits on a page that
   * will never do anything.
   */
  it('replaces the frame when the bridge closes the channel itself', async () => {
    renderPage();
    await screen.findByTitle('Example Plugin');

    act(() => {
      bridgeOptions.onBroken?.();
    });

    expect(screen.queryByTitle('Example Plugin')).not.toBeInTheDocument();
    expect(screen.getByText('This plugin could not be opened')).toBeInTheDocument();
    expect(screen.getByText(/did not complete the handshake/)).toBeInTheDocument();
  });

  describe('the menu bar on a phone', () => {
    const bar = () => screen.getByRole('button', { name: 'Toggle Sidebar' }).parentElement;
    const frameBox = () => screen.getByTitle('Example Plugin').parentElement;
    const scroll = (top: number, max = 1000) => {
      act(() => {
        bridgeOptions.onScroll?.({ top, max });
      });
    };

    it('takes the menu button from the layout while the plugin is open', () => {
      const view = renderPage();
      expect(setTriggerSuppressed).toHaveBeenLastCalledWith(true);

      view.unmount();

      expect(setTriggerSuppressed).toHaveBeenLastCalledWith(false);
    });

    it('shows the bar with the project name while the plugin loads', () => {
      getEntryPoint.mockReturnValue(new Promise(() => undefined));
      renderPage();

      expect(screen.getByText('Loading…')).toBeInTheDocument();
      expect(bar()).toHaveTextContent('Acme Project');
    });

    it('shows the bar when the plugin cannot be opened', async () => {
      getEntryPoint.mockRejectedValue({ response: { status: 404 } });
      renderPage();

      await screen.findByText('This plugin could not be opened');
      expect(bar()).not.toHaveAttribute('inert');
    });

    it('shows the bar when the bridge breaks after the bar was hidden', async () => {
      await mountWithBridge();
      scroll(120);
      expect(bar()).toHaveAttribute('inert');

      act(() => {
        bridgeOptions.onBroken?.();
      });

      expect(bar()).not.toHaveAttribute('inert');
    });

    it('keeps the same frame and bridge while the bar hides, shows and resets', async () => {
      await mountWithBridge();
      const frame = screen.getByTitle('Example Plugin');

      scroll(120);
      scroll(60);
      scroll(0);

      expect(screen.getByTitle('Example Plugin')).toBe(frame);
      expect(bridgeCreations).toBe(1);
    });

    it('shows the project name, not the plugin name, and puts the plugin below the bar', async () => {
      await mountWithBridge();

      expect(bar()).toHaveTextContent('Acme Project');
      expect(bar()).not.toHaveTextContent('Example Plugin');
      expect(bar()).not.toHaveAttribute('inert');
      expect(frameBox()).toHaveClass('max-md:pt-11');
    });

    it('hides the bar on scroll down and gives the plugin the full height', async () => {
      await mountWithBridge();

      scroll(120);

      expect(bar()).toHaveAttribute('inert');
      expect(frameBox()).not.toHaveClass('max-md:pt-11');
    });

    it('shows the bar over the plugin on scroll up', async () => {
      await mountWithBridge();
      scroll(120);

      scroll(60);

      expect(bar()).not.toHaveAttribute('inert');
      expect(frameBox()).not.toHaveClass('max-md:pt-11');
    });

    it('follows the scroll position while the bar is hidden', async () => {
      await mountWithBridge();
      scroll(120);
      scroll(300);

      scroll(280);

      expect(bar()).not.toHaveAttribute('inert');
    });

    it('puts the plugin below the bar again at the top', async () => {
      await mountWithBridge();
      scroll(120);

      scroll(0);

      expect(bar()).not.toHaveAttribute('inert');
      expect(frameBox()).toHaveClass('max-md:pt-11');
    });

    it('shows the bar again for the next installation', async () => {
      const view = renderPage();
      await waitFor(() => {
        expect(bridgeCreations).toBe(1);
      });
      scroll(120);

      view.rerender(<PluginRuntime installationId='i2' initialRoute='/' openBase={OPEN_BASE} />);
      await waitFor(() => {
        expect(bridgeCreations).toBe(2);
      });

      expect(bar()).not.toHaveAttribute('inert');
      expect(frameBox()).toHaveClass('max-md:pt-11');
    });
  });

  /**
   * The plugin can neither navigate nor open a window itself -- the sandbox denies both --
   * so it asks, and the host answers by rules that differ per ask: one leaves the app in a
   * new tab, the other replaces the page the plugin is running on.
   */
  describe('what the plugin asks the host to open', () => {
    const mount = async () => {
      renderPage();
      await screen.findByTitle('Example Plugin');
      return vi.spyOn(window, 'open').mockReturnValue(null);
    };

    it('opens an external https link in a new tab with the opener severed', async () => {
      const open = await mount();

      act(() => {
        bridgeOptions.onOpenExternal?.('https://docs.example.test/page');
      });

      expect(open).toHaveBeenCalledWith(
        'https://docs.example.test/page',
        '_blank',
        'noopener,noreferrer'
      );
      expect(navigate).not.toHaveBeenCalled();
    });

    it.each([
      ['an insecure link', 'http://insecure.example.test/'],
      ['a javascript url', 'javascript:alert(1)'],
      // An in-app path is not an external link, and openExternal is not the way to ask.
      ['an app path', '/ui/project-1/data-marts/dm-1'],
    ])('does not open %s', async (_label, url) => {
      const open = await mount();

      act(() => {
        bridgeOptions.onOpenExternal?.(url);
      });

      expect(open).not.toHaveBeenCalled();
    });

    it('routes an app path in place', async () => {
      const open = await mount();

      act(() => {
        bridgeOptions.onNavigate?.('/ui/project-1/data-marts/dm-1?tab=overview');
      });

      expect(navigate).toHaveBeenCalledWith('/ui/project-1/data-marts/dm-1?tab=overview');
      expect(open).not.toHaveBeenCalled();
    });

    /**
     * `//evil.example/x` is not a path: resolved against this origin it becomes another
     * host entirely, and `/\evil.example/x` becomes one through URL parsing's treatment
     * of backslashes. Neither may turn navigation into a way out of the app.
     */
    it.each([
      ['a protocol-relative host', '//evil.example/x'],
      ['a backslash that URL parsing turns into a host', '/\\evil.example/x'],
      ['an absolute foreign url', 'https://evil.example/x'],
      ['a relative path', 'data-marts/dm-1'],
    ])('refuses to navigate to %s', async (_label, path) => {
      await mount();

      act(() => {
        bridgeOptions.onNavigate?.(path);
      });

      expect(navigate).not.toHaveBeenCalled();
    });
  });

  it('offers a way back when the plugin cannot be opened at all', async () => {
    getEntryPoint.mockRejectedValue({ response: { status: 404 } });

    renderPage();

    await waitFor(() => {
      expect(screen.getByText('This plugin could not be opened')).toBeInTheDocument();
    });
    expect(screen.getByRole('link', { name: 'Back to plugins' })).toHaveAttribute(
      'href',
      '/ui/project-1/plugins'
    );
    expect(screen.getByRole('link', { name: 'Plugin settings' })).toHaveAttribute(
      'href',
      '/ui/project-1/plugins/p1'
    );
  });

  it('hands the route it was opened at to the plugin', async () => {
    renderPage('/d/42?tab=2');
    await waitFor(() => {
      expect(bridgeOptions.context?.route).toBe('/d/42?tab=2');
    });
  });

  // The SDK reads an absent route as a host without page links, so the root is sent too.
  it('hands the root route to the plugin as well', async () => {
    renderPage('/');
    await waitFor(() => {
      expect(bridgeCreations).toBe(1);
    });

    expect(bridgeOptions.context).toHaveProperty('route', '/');
  });

  it('tells the plugin this host brokers backend actions', async () => {
    renderPage('/');
    await waitFor(() => {
      expect(bridgeCreations).toBe(1);
    });

    expect(bridgeOptions.context).toHaveProperty('actions', true);
  });

  it('tells the plugin this host brokers installation schedules', async () => {
    renderPage('/');
    await waitFor(() => {
      expect(bridgeCreations).toBe(1);
    });

    expect(bridgeOptions.context).toHaveProperty('schedules', true);
  });

  it('keeps one bridge and replaces the address once for reports in quick succession', async () => {
    await mountWithBridge();

    act(() => {
      bridgeOptions.onRouteChange?.('/d/1');
      bridgeOptions.onRouteChange?.('/d/2');
    });
    vi.advanceTimersByTime(349);
    expect(navigate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(`${OPEN_BASE}/d/2`, { replace: true });
    expect(bridgeCreations).toBe(1);
  });

  it('schedules nothing for a refused report', async () => {
    await mountWithBridge();

    act(() => bridgeOptions.onRouteChange?.('/../settings'));

    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ['the same page', `${OPEN_BASE}/d/1`, ['/d/1']],
    ['the page under campaign tags', `${OPEN_BASE}/d/1?utm_source=owox.com`, ['/d/1']],
    [
      'the root under campaign tags',
      `${OPEN_BASE}?utm_source=owox.com&utm_medium=site`,
      ['/d/1', '/'],
    ],
    ['the encoded form of a raw route', `${OPEN_BASE}/d/a%20b`, ['/d/a b']],
  ])('leaves the address alone when it already shows %s', async (_label, address, reports) => {
    await mountWithBridge();
    window.history.replaceState(null, '', address);

    act(() => {
      for (const route of reports) bridgeOptions.onRouteChange?.(route);
    });
    vi.runOnlyPendingTimers();

    expect(navigate).not.toHaveBeenCalled();
  });

  it('does not pull the member back after they leave the plugin', async () => {
    await mountWithBridge();

    act(() => bridgeOptions.onRouteChange?.('/d/1'));
    window.history.replaceState(null, '', '/ui/project-1/data-marts');
    act(() => bridgeOptions.onRouteChange?.('/d/2'));
    vi.runOnlyPendingTimers();

    expect(navigate).not.toHaveBeenCalled();
  });

  it.each([
    [
      'rejects',
      () => {
        const rejected = Promise.reject(new DOMException('Too many calls', 'SecurityError'));
        // Not a Promise instance, so the spy does not mark the rejection as handled.
        return { then: rejected.then.bind(rejected) };
      },
    ],
    [
      'throws',
      () => {
        throw new DOMException('Too many calls', 'SecurityError');
      },
    ],
  ])('survives a navigation that %s and keeps the address in step', async (_label, fail) => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      await mountWithBridge();
      navigate.mockImplementationOnce(fail);

      act(() => bridgeOptions.onRouteChange?.('/d/1'));
      vi.runOnlyPendingTimers();
      await new Promise(resolve => setImmediate(resolve));
      act(() => bridgeOptions.onRouteChange?.('/d/2'));
      vi.runOnlyPendingTimers();

      expect(unhandled).not.toHaveBeenCalled();
      expect(navigate).toHaveBeenLastCalledWith(`${OPEN_BASE}/d/2`, { replace: true });
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('drops a pending address update when another installation takes over', async () => {
    const view = await mountWithBridge();

    act(() => bridgeOptions.onRouteChange?.('/d/1'));
    view.rerender(<PluginRuntime installationId='i2' initialRoute='/x' openBase={OPEN_BASE} />);
    vi.runOnlyPendingTimers();

    expect(navigate).not.toHaveBeenCalled();
  });

  it('still schedules and syncs the address for a later report after an installation change', async () => {
    const view = renderPage();
    await waitFor(() => {
      expect(bridgeCreations).toBe(1);
    });

    view.rerender(<PluginRuntime installationId='i2' initialRoute='/x' openBase={OPEN_BASE} />);
    await waitFor(() => {
      expect(bridgeCreations).toBe(2);
    });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => bridgeOptions.onRouteChange?.('/d/9'));
    vi.runOnlyPendingTimers();

    expect(navigate).toHaveBeenCalledWith(`${OPEN_BASE}/d/9`, { replace: true });
  });

  it('drops a pending address update on unmount', async () => {
    const view = await mountWithBridge();

    act(() => bridgeOptions.onRouteChange?.('/d/1'));
    view.unmount();
    vi.runOnlyPendingTimers();

    expect(navigate).not.toHaveBeenCalled();
  });

  it('copies a link to the page the plugin names', async () => {
    renderPage('/');
    await waitFor(() => {
      expect(bridgeCreations).toBe(1);
    });

    await act(() => bridgeOptions.onCopyLink?.('/d/9'));

    expect(copyLink).toHaveBeenCalledWith(`${window.location.origin}${OPEN_BASE}/d/9`);
  });

  it('passes a declined copy back to the plugin', async () => {
    copyLink.mockRejectedValueOnce(new Error('declined'));
    await mountWithBridge();

    await expect(bridgeOptions.onCopyLink?.('/d/9')).rejects.toThrow();
  });

  it('copies the last reported page when the plugin names none', async () => {
    renderPage('/');
    await waitFor(() => {
      expect(bridgeCreations).toBe(1);
    });

    act(() => bridgeOptions.onRouteChange?.('/d/5'));
    await act(() => bridgeOptions.onCopyLink?.(undefined));

    expect(copyLink).toHaveBeenCalledWith(`${window.location.origin}${OPEN_BASE}/d/5`);
  });

  it('copies the initial route when the plugin never reported one', async () => {
    renderPage('/d/3');
    await waitFor(() => {
      expect(bridgeCreations).toBe(1);
    });

    await act(() => bridgeOptions.onCopyLink?.(undefined));

    expect(copyLink).toHaveBeenCalledWith(`${window.location.origin}${OPEN_BASE}/d/3`);
  });

  it('puts the encoded form of a raw route in the address and the copied link', async () => {
    await mountWithBridge();

    act(() => bridgeOptions.onRouteChange?.('/d/a b'));
    vi.runOnlyPendingTimers();
    await bridgeOptions.onCopyLink?.(undefined);

    expect(navigate).toHaveBeenCalledWith(`${OPEN_BASE}/d/a%20b`, { replace: true });
    expect(copyLink).toHaveBeenCalledWith(`${window.location.origin}${OPEN_BASE}/d/a%20b`);
  });

  it('copies the encoded form of a raw route the plugin names', async () => {
    await mountWithBridge();

    await bridgeOptions.onCopyLink?.('/d/a b');

    expect(copyLink).toHaveBeenCalledWith(`${window.location.origin}${OPEN_BASE}/d/a%20b`);
  });

  it('drops a campaign tag from a route the plugin reports, keeping the other parameters', async () => {
    await mountWithBridge();

    act(() => bridgeOptions.onRouteChange?.('/d?utm_source=x&a=1'));
    vi.runOnlyPendingTimers();

    expect(navigate).toHaveBeenCalledWith(`${OPEN_BASE}/d?a=1`, { replace: true });
  });

  it('drops a campaign tag from a route the plugin names to copyLink', async () => {
    await mountWithBridge();

    await bridgeOptions.onCopyLink?.('/d?utm_medium=y');

    expect(copyLink).toHaveBeenCalledWith(`${window.location.origin}${OPEN_BASE}/d`);
  });

  it('keeps the last valid route when a report is refused', async () => {
    await mountWithBridge();

    act(() => {
      bridgeOptions.onRouteChange?.('/d/5');
      bridgeOptions.onRouteChange?.('/../settings');
    });
    vi.runOnlyPendingTimers();
    await bridgeOptions.onCopyLink?.(undefined);

    expect(copyLink).toHaveBeenCalledWith(`${window.location.origin}${OPEN_BASE}/d/5`);
    expect(navigate).not.toHaveBeenCalledWith(`${OPEN_BASE}/../settings`, { replace: true });
  });

  it('keeps the plugin on its page when the member token refreshes', async () => {
    const view = renderPage('/');
    await waitFor(() => {
      expect(bridgeCreations).toBe(1);
    });

    act(() => bridgeOptions.onRouteChange?.('/d/5'));
    authUser = { ...user };
    view.rerender(<PluginRuntime installationId='i1' initialRoute='/' openBase={OPEN_BASE} />);
    await act(() => bridgeOptions.onCopyLink?.(undefined));

    expect(bridgeCreations).toBe(1);
    expect(copyLink).toHaveBeenCalledWith(`${window.location.origin}${OPEN_BASE}/d/5`);
  });

  it('hands the current theme to a new bridge', async () => {
    resolvedTheme = 'dark';
    await mountWithBridge();
    expect(bridgeOptions.context?.theme).toBe('dark');
  });

  it('treats an unresolved theme as light', async () => {
    resolvedTheme = undefined;
    await mountWithBridge();
    expect(bridgeOptions.context?.theme).toBe('light');
  });

  it('sends a theme change to the open plugin without a new bridge', async () => {
    const view = await mountWithBridge();
    resolvedTheme = 'dark';
    view.rerender(<PluginRuntime installationId='i1' initialRoute='/' openBase={OPEN_BASE} />);
    expect(bridgeSetTheme).toHaveBeenLastCalledWith('dark');
    expect(bridgeCreations).toBe(1);
  });

  it('gives a bridge rebuilt in the same render as a theme change the new theme', async () => {
    const view = renderPage('/');
    await waitFor(() => {
      expect(bridgeCreations).toBe(1);
    });
    resolvedTheme = 'dark';
    authUser = { ...user, id: 'u2' };
    view.rerender(<PluginRuntime installationId='i1' initialRoute='/' openBase={OPEN_BASE} />);
    await waitFor(() => {
      expect(bridgeCreations).toBe(2);
    });
    expect(bridgeOptions.context?.theme).toBe('dark');
  });

  it('starts a rebuilt bridge at the last reported page', async () => {
    const view = renderPage('/');
    await waitFor(() => {
      expect(bridgeCreations).toBe(1);
    });

    act(() => bridgeOptions.onRouteChange?.('/d/7'));
    getEntryPoint.mockResolvedValue({ ...ENTRY, versionId: 'v2' });
    await act(() => view.client.invalidateQueries({ queryKey: ['plugin-entry'] }));

    await waitFor(() => {
      expect(bridgeCreations).toBe(2);
    });
    expect(bridgeOptions.context?.route).toBe('/d/7');
  });

  it('does not reload the frame when the browser reconnects', async () => {
    renderPage();
    await waitFor(() => {
      expect(bridgeCreations).toBe(1);
    });

    try {
      await act(async () => {
        onlineManager.setOnline(false);
        onlineManager.setOnline(true);
        await Promise.resolve();
      });

      expect(getEntryPoint).toHaveBeenCalledTimes(1);
      expect(bridgeCreations).toBe(1);
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('starts another installation at its own route, not the last one reported', async () => {
    const view = renderPage('/');
    await waitFor(() => {
      expect(bridgeCreations).toBe(1);
    });

    act(() => bridgeOptions.onRouteChange?.('/d/7'));
    view.rerender(<PluginRuntime installationId='i2' initialRoute='/x' openBase={OPEN_BASE} />);

    await waitFor(() => {
      expect(bridgeCreations).toBe(2);
    });
    expect(bridgeOptions.context?.route).toBe('/x');
  });

  describe('unsaved changes', () => {
    const HOST_PAGE = '/ui/project-1/data-marts';

    async function mountPage(initialRoute = '/', initialEntries?: string[]) {
      const view = renderPage(initialRoute, initialEntries);
      await waitFor(() => {
        expect(bridgeCreations).toBe(1);
      });
      return view;
    }

    function reportUnsaved(state: { dirty: boolean; message?: string } = { dirty: true }) {
      act(() => {
        bridgeOptions.onUnsavedChange?.(state);
      });
    }

    async function goTo(router: ReturnType<typeof renderPage>['router'], path = HOST_PAGE) {
      await act(async () => {
        await router.navigate(path);
      });
    }

    function forwardNavigation(router: ReturnType<typeof renderPage>['router']) {
      navigate.mockImplementation((to: string, options?: { replace?: boolean }) =>
        router.navigate(to, options)
      );
    }

    it('asks before leaving the plugin page while unsaved', async () => {
      const { router } = await mountPage();
      reportUnsaved();

      await goTo(router);

      expect(screen.getByText('Unsaved Changes')).toBeInTheDocument();
      expect(router.state.location.pathname).toBe(OPEN_BASE);
    });

    it('leaves after the member confirms', async () => {
      const { router } = await mountPage();
      reportUnsaved();
      await goTo(router);

      fireEvent.click(screen.getByRole('button', { name: 'Yes, leave now' }));

      await waitFor(() => {
        expect(router.state.location.pathname).toBe(HOST_PAGE);
      });
    });

    it('stays after the member cancels', async () => {
      const { router } = await mountPage();
      reportUnsaved();
      await goTo(router);

      fireEvent.click(screen.getByRole('button', { name: 'No, stay here' }));

      await waitFor(() => {
        expect(screen.queryByText('Unsaved Changes')).not.toBeInTheDocument();
      });
      expect(router.state.location.pathname).toBe(OPEN_BASE);
    });

    it('finishes the leave when the plugin clears the flag while the dialog is open', async () => {
      const { router } = await mountPage();
      reportUnsaved();
      await goTo(router);
      expect(screen.getByText('Unsaved Changes')).toBeInTheDocument();

      reportUnsaved({ dirty: false });

      await waitFor(() => {
        expect(router.state.location.pathname).toBe(HOST_PAGE);
      });
      expect(screen.queryByText('Unsaved Changes')).not.toBeInTheDocument();
    });

    it('finishes the leave when the frame closes while the dialog is open', async () => {
      const { router } = await mountPage();
      reportUnsaved();
      await goTo(router);
      expect(screen.getByText('Unsaved Changes')).toBeInTheDocument();

      act(() => bridgeOptions.onBroken?.());

      await waitFor(() => {
        expect(router.state.location.pathname).toBe(HOST_PAGE);
      });
    });

    it('asks before a browser Back while unsaved', async () => {
      const { router } = await mountPage('/', [HOST_PAGE, OPEN_BASE]);
      reportUnsaved();

      await act(async () => {
        await router.navigate(-1);
      });
      expect(screen.getByText('Unsaved Changes')).toBeInTheDocument();
      expect(router.state.location.pathname).toBe(OPEN_BASE);

      fireEvent.click(screen.getByRole('button', { name: 'Yes, leave now' }));

      await waitFor(() => {
        expect(router.state.location.pathname).toBe(HOST_PAGE);
      });
    });

    it('shows the plugin message in the dialog', async () => {
      const { router } = await mountPage();
      reportUnsaved({ dirty: true, message: 'Two choices are not saved.' });

      await goTo(router);

      expect(screen.getByText('Two choices are not saved.')).toBeInTheDocument();
    });

    it('shows the plugin message as plain text', async () => {
      const { router } = await mountPage();
      reportUnsaved({ dirty: true, message: '<b>bold</b>' });

      await goTo(router);

      expect(screen.getByText('<b>bold</b>')).toBeInTheDocument();
    });

    it('drops an earlier message when the plugin sets none', async () => {
      const { router } = await mountPage();
      reportUnsaved({ dirty: true, message: 'Old' });
      reportUnsaved({ dirty: true });

      await goTo(router);

      expect(screen.queryByText('Old')).not.toBeInTheDocument();
      expect(
        screen.getByText('You have unsaved changes. Exit without saving?')
      ).toBeInTheDocument();
    });

    it('does not ask while clean', async () => {
      const { router } = await mountPage();

      await goTo(router);

      expect(screen.queryByText('Unsaved Changes')).not.toBeInTheDocument();
      expect(router.state.location.pathname).toBe(HOST_PAGE);
    });

    it('does not ask for a navigation inside the plugin address', async () => {
      const { router } = await mountPage();
      reportUnsaved();

      await goTo(router, `${OPEN_BASE}/d/2`);

      expect(screen.queryByText('Unsaved Changes')).not.toBeInTheDocument();
      expect(router.state.location.pathname).toBe(`${OPEN_BASE}/d/2`);
    });

    it('does not ask after the plugin clears the flag in the same tick', async () => {
      const { router } = await mountPage();
      reportUnsaved();

      await act(async () => {
        bridgeOptions.onUnsavedChange?.({ dirty: false });
        await router.navigate(HOST_PAGE);
      });

      expect(screen.queryByText('Unsaved Changes')).not.toBeInTheDocument();
      expect(router.state.location.pathname).toBe(HOST_PAGE);
    });

    it('asks before a plugin navigation to a host page', async () => {
      const { router } = await mountPage();
      forwardNavigation(router);
      reportUnsaved();

      await act(async () => {
        bridgeOptions.onNavigate?.(HOST_PAGE);
      });

      expect(await screen.findByText('Unsaved Changes')).toBeInTheDocument();
      expect(router.state.location.pathname).toBe(OPEN_BASE);
    });

    it('clears the flag when the plugin reports another path', async () => {
      const { router } = await mountPage();
      reportUnsaved();

      act(() => bridgeOptions.onRouteChange?.('/d/9'));
      await goTo(router);

      expect(screen.queryByText('Unsaved Changes')).not.toBeInTheDocument();
      expect(router.state.location.pathname).toBe(HOST_PAGE);
    });

    it('keeps the flag through a path change while the dialog is open', async () => {
      const { router } = await mountPage();
      reportUnsaved();
      await goTo(router);

      act(() => bridgeOptions.onRouteChange?.('/d/2'));
      reportUnsaved();

      expect(screen.getByText('Unsaved Changes')).toBeInTheDocument();
      expect(router.state.location.pathname).toBe(OPEN_BASE);
    });

    it('stays when the member cancels as the plugin clears the flag', async () => {
      const { router } = await mountPage();
      reportUnsaved();
      await goTo(router);

      act(() => {
        fireEvent.click(screen.getByRole('button', { name: 'No, stay here' }));
        bridgeOptions.onUnsavedChange?.({ dirty: false });
      });

      await waitFor(() => {
        expect(screen.queryByText('Unsaved Changes')).not.toBeInTheDocument();
      });
      expect(router.state.location.pathname).toBe(OPEN_BASE);
      expect(screen.getByTitle('Example Plugin')).toBeInTheDocument();
    });

    it.each(['/d/9?tab=2', '/d/9#top'])(
      'keeps the flag when only the query or hash changes: %s',
      async route => {
        const { router } = await mountPage('/d/9');
        reportUnsaved();

        act(() => bridgeOptions.onRouteChange?.(route));
        await goTo(router);

        expect(screen.getByText('Unsaved Changes')).toBeInTheDocument();
      }
    );

    it('keeps the flag when the plugin reports an invalid route', async () => {
      const { router } = await mountPage();
      reportUnsaved();

      act(() => bridgeOptions.onRouteChange?.('/../settings'));
      await goTo(router);

      expect(screen.getByText('Unsaved Changes')).toBeInTheDocument();
    });

    it('keeps the dialog open through an address sync', async () => {
      const { router } = await mountWithBridge('/d/9');
      forwardNavigation(router);
      reportUnsaved();
      await goTo(router);
      expect(screen.getByText('Unsaved Changes')).toBeInTheDocument();

      act(() => bridgeOptions.onRouteChange?.('/d/9'));
      await act(async () => {
        vi.advanceTimersByTime(400);
      });

      expect(screen.getByText('Unsaved Changes')).toBeInTheDocument();
      expect(router.state.location.pathname).toBe(OPEN_BASE);
    });

    it('applies the held address sync after the member cancels', async () => {
      const { router } = await mountWithBridge('/d/9');
      forwardNavigation(router);
      reportUnsaved();
      await goTo(router);
      act(() => bridgeOptions.onRouteChange?.('/d/9'));
      await act(async () => {
        vi.advanceTimersByTime(350);
      });
      expect(router.state.location.pathname).toBe(OPEN_BASE);

      fireEvent.click(screen.getByRole('button', { name: 'No, stay here' }));
      await act(async () => {
        vi.advanceTimersByTime(350);
      });

      expect(router.state.location.pathname).toBe(`${OPEN_BASE}/d/9`);
    });

    it('drops a plugin navigation while the member decides', async () => {
      const { router } = await mountPage();
      reportUnsaved();
      await goTo(router);
      expect(screen.getByText('Unsaved Changes')).toBeInTheDocument();
      forwardNavigation(router);

      await act(async () => {
        bridgeOptions.onNavigate?.(`${OPEN_BASE}/d/3`);
      });

      expect(screen.getByText('Unsaved Changes')).toBeInTheDocument();
      expect(navigate).not.toHaveBeenCalledWith(`${OPEN_BASE}/d/3`);
    });

    it('cancels beforeunload while unsaved', async () => {
      await mountPage();
      reportUnsaved();

      const whileUnsaved = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(whileUnsaved);
      expect(whileUnsaved.defaultPrevented).toBe(true);

      reportUnsaved({ dirty: false });
      const whileClean = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(whileClean);
      expect(whileClean.defaultPrevented).toBe(false);
    });

    it('clears the flag when the frame closes', async () => {
      const view = await mountPage();
      reportUnsaved();

      act(() => bridgeOptions.onBroken?.());
      // A new frame must not inherit the flag of the closed one.
      view.rerender(<PluginRuntime installationId='i2' initialRoute='/' openBase={OPEN_BASE} />);
      await screen.findByTitle('Example Plugin');
      await goTo(view.router);

      expect(screen.queryByText('Unsaved Changes')).not.toBeInTheDocument();
      expect(view.router.state.location.pathname).toBe(HOST_PAGE);
    });

    it('does not ask when the frame is gone', async () => {
      const view = await mountPage();
      reportUnsaved();

      getEntryPoint.mockRejectedValueOnce(new Error('gone'));
      await act(() => view.client.invalidateQueries({ queryKey: ['plugin-entry'] }));
      await screen.findByText('This plugin could not be opened');
      await goTo(view.router);

      expect(screen.queryByText('Unsaved Changes')).not.toBeInTheDocument();
      expect(view.router.state.location.pathname).toBe(HOST_PAGE);
    });

    it('does not rebuild the bridge for the unsaved state', async () => {
      await mountPage();

      reportUnsaved({ dirty: true, message: 'x' });

      expect(bridgeCreations).toBe(1);
    });
  });
});
