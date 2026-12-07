import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTheme } from 'next-themes';
import { useNavigate, type NavigateFunction } from 'react-router';
import {
  appendRoute,
  canonicalPluginRoute,
  createPluginHostBridge,
  type PluginHostBridge,
  createUserTokenChannel,
  fetchRuntimeToken,
  fetchUserToken,
  INITIAL_BAR_STATE,
  nextBarState,
  normalizeUnsavedMessage,
  PluginMobileBar,
  PluginPageMessage,
  pluginsService,
  routeFromLocation,
  useCopyLink,
} from '../../../features/plugins';
import { setPluginLoading } from '../../../app/api/api-loading';
import { useProject } from '../../../app/store/hooks';
import { useAuth } from '../../../features/idp';
import { useProjectId, useProjectRoute, useUnsavedChangesGuard } from '../../../shared/hooks';
import { UnsavedChangesConfirmationDialog } from '../../../shared/components/UnsavedChangesConfirmationDialog';
import { isSameOrNestedPath } from '../../../components/AppSidebar/menu-item-active';
import { useSuppressLayoutTrigger } from '../../../layouts/LayoutTriggerContext';

/**
 * Exactly two sandbox tokens for a plugin without the privileged mark, and never a third.
 *
 * Omitting allow-same-origin forces an opaque origin, which is what keeps the plugin
 * away from cookies, storage and this document. Adding it back while allow-scripts is
 * present is the classic sandbox escape, so the value is asserted in a test rather than
 * left to review.
 */
const SANDBOX = 'allow-scripts allow-downloads';
/**
 * allow-same-origin is acceptable here only because a privileged plugin runs on another
 * origin than this app: the backend never marks a plugin served from the deployment's own
 * host, and the page refuses the mark for one again before applying it.
 */
const PRIVILEGED_SANDBOX =
  'allow-scripts allow-downloads allow-same-origin allow-popups allow-popups-to-escape-sandbox';
const PRIVILEGED_ALLOW = 'clipboard-read; clipboard-write';
/** What `new URL(...).origin` yields for a file: or data: URL; never a plugin's real origin. */
const OPAQUE_ORIGIN = 'null';
/** Address updates trail a burst of route reports; WebKit allows only ~100 replaceState calls per 30 s. */
const ADDRESS_SYNC_DELAY_MS = 350;

export function PluginRuntime({
  installationId,
  initialRoute,
  openBase,
}: {
  installationId: string;
  initialRoute: string;
  openBase: string;
}) {
  const projectId = useProjectId();
  const { scope } = useProjectRoute();
  const { user } = useAuth();
  // A token refresh hands out a new user object; only the id may restart the plugin.
  const userId = user?.id;
  const navigate = useNavigate();
  // A non-data router hands out a new navigate on every location change; a ref keeps the bridge.
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const { resolvedTheme } = useTheme();
  const theme: 'light' | 'dark' = resolvedTheme === 'dark' ? 'dark' : 'light';
  // A theme change goes to the open plugin; it must not rebuild the bridge and reload the plugin.
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const bridgeRef = useRef<PluginHostBridge | undefined>(undefined);
  const { copyLink, fallbackDialog } = useCopyLink();
  const copyLinkRef = useRef(copyLink);
  copyLinkRef.current = copyLink;
  const frameRef = useRef<HTMLIFrameElement>(null);
  /** Set when the bridge closes the channel itself, e.g. a failed handshake. */
  const [broken, setBroken] = useState(false);
  const [bar, setBar] = useState(INITIAL_BAR_STATE);
  // The scroll anchor changes with each report. Only `hidden` and `padded` change the render.
  const barStateRef = useRef(INITIAL_BAR_STATE);
  // The plugin shows its own name, so the bar shows the project name, as the sidebar does.
  const { title: projectTitle } = useProject();
  useSuppressLayoutTrigger();

  const unsavedRef = useRef(false);
  const [unsaved, setUnsaved] = useState<{ dirty: boolean; message?: string }>({ dirty: false });
  const markUnsaved = useCallback((dirty: boolean, message?: string) => {
    unsavedRef.current = dirty;
    const shown = dirty ? normalizeUnsavedMessage(message) : undefined;
    setUnsaved(prev =>
      prev.dirty === dirty && prev.message === shown ? prev : { dirty, message: shown }
    );
  }, []);
  const guard = useUnsavedChangesGuard(
    () => unsavedRef.current && frameRef.current !== null,
    pathname => !isSameOrNestedPath(pathname, openBase)
  );
  const { blocked, confirmLeave } = guard;
  // A save, a route change or a closed frame leaves nothing to lose, so finish the member's leave.
  useEffect(() => {
    if (blocked && !unsaved.dirty) confirmLeave();
  }, [blocked, unsaved.dirty, confirmLeave]);
  // Any completed navigation resets the blocker, so the plugin's navigations wait while the member decides.
  const guardRef = useRef(guard);
  guardRef.current = guard;

  const lastRouteRef = useRef(initialRoute);
  const routeInstallationRef = useRef(installationId);
  if (routeInstallationRef.current !== installationId) {
    routeInstallationRef.current = installationId;
    lastRouteRef.current = initialRoute;
  }
  const addressTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(
    () => () => {
      clearTimeout(addressTimerRef.current);
      addressTimerRef.current = undefined;
    },
    [installationId]
  );

  const onRouteChange = useCallback(
    (reported: string) => {
      const route = canonicalPluginRoute(reported);
      if (route === null) {
        return;
      }
      // While the member decides, a cleared flag would finish the leave and lose the draft.
      if (
        routePath(route) !== routePath(lastRouteRef.current) &&
        !guardRef.current.isLeavePending()
      ) {
        markUnsaved(false);
      }
      lastRouteRef.current = route;
      if (addressTimerRef.current !== undefined) {
        return;
      }
      const sync = () => {
        if (guardRef.current.isLeavePending()) {
          addressTimerRef.current = setTimeout(sync, ADDRESS_SYNC_DELAY_MS);
          return;
        }
        addressTimerRef.current = undefined;
        void syncAddress(navigateRef.current, openBase, lastRouteRef.current);
      };
      addressTimerRef.current = setTimeout(sync, ADDRESS_SYNC_DELAY_MS);
    },
    [openBase, markUnsaved]
  );

  const onCopyLink = useCallback(
    (named: string | undefined) => {
      const route = named === undefined ? lastRouteRef.current : canonicalPluginRoute(named);
      if (route === null) {
        throw new Error('The plugin route is invalid');
      }
      return copyLinkRef.current(`${window.location.origin}${appendRoute(openBase, route)}`);
    },
    [openBase]
  );

  const { data, isLoading, error } = useQuery({
    queryKey: ['plugin-entry', projectId, installationId],
    queryFn: () => pluginsService.getEntryPoint(installationId),
    enabled: Boolean(projectId) && installationId.length > 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const openExternal = useCallback((url: string) => {
    // The default sandbox denies the plugin both navigation and popups, so it asks and the host
    // decides. Anything but https is not a link worth opening on its behalf.
    if (url.startsWith('https://')) {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }, []);

  const navigateInApp = useCallback((path: string) => {
    if (guardRef.current.isLeavePending()) {
      return;
    }
    // The leading slash is the only shape check worth making: a relative path resolves
    // against this origin and would pass the comparison below. Everything that reaches
    // for another host -- "//evil.example/x", "/\evil.example/x" -- resolves to that
    // host and is caught by comparing origins, so no second shape check earns its place.
    if (!path.startsWith('/')) {
      return;
    }

    let target: URL;
    try {
      target = new URL(path, window.location.origin);
    } catch {
      return;
    }

    if (target.origin !== window.location.origin) {
      return;
    }

    void navigateRef.current(`${target.pathname}${target.search}${target.hash}`);
  }, []);

  // One decision for the frame attributes and the bridge grants alike. The backend never
  // marks a plugin served from this app's host; the comparison repeats that guard here so
  // allow-same-origin can never reach a frame that would share this document's origin.
  const privilegedOrigin = data?.privileged === true ? deliveryOrigin(data.deliveryUrl) : undefined;
  const isPrivileged =
    privilegedOrigin !== undefined &&
    privilegedOrigin !== OPAQUE_ORIGIN &&
    privilegedOrigin !== window.location.origin;
  const pluginOrigin = isPrivileged ? privilegedOrigin : undefined;

  // One plugin's failed handshake says nothing about the next one, and this component
  // survives the switch between two installations.
  useEffect(() => {
    setBroken(false);
  }, [installationId]);

  useEffect(() => {
    const iframe = frameRef.current;
    if (!iframe || !data || !projectId || !userId) {
      return;
    }

    const bridge = createPluginHostBridge({
      iframe,
      // Assigned by the bridge once it is listening, never by the markup: React commits
      // src before effects run, so a fast plugin's single announcement would be lost.
      src: data.deliveryUrl,
      apiOrigin: window.location.origin,
      context: {
        pluginId: data.pluginId,
        installationId,
        projectId,
        userId,
        theme: themeRef.current,
        credentialHandles: data.credentialHandles,
        actions: true,
        schedules: true,
        // A rebuilt bridge resumes where the address bar already points.
        route: lastRouteRef.current,
      },
      pluginOrigin,
      fetchRuntimeToken: fetchRuntimeToken(installationId),
      onOpenExternal: openExternal,
      onNavigate: navigateInApp,
      onRouteChange,
      onCopyLink,
      onLoadingChange: setPluginLoading,
      onScroll: position => {
        const next = nextBarState(barStateRef.current, position);
        barStateRef.current = next;
        setBar(shown =>
          shown.hidden === next.hidden && shown.padded === next.padded ? shown : next
        );
      },
      onUnsavedChange: ({ dirty, message }) => {
        markUnsaved(dirty, message);
      },
      onBroken: () => {
        setBroken(true);
      },
    });

    bridgeRef.current = bridge;

    const userTokenChannel =
      pluginOrigin !== undefined
        ? createUserTokenChannel({
            iframe,
            pluginOrigin,
            session: { projectId, userId },
            fetchUserToken,
          })
        : undefined;

    return () => {
      userTokenChannel?.dispose();
      bridge.dispose();
      bridgeRef.current = undefined;
      // A closed plugin cannot stop its own loading, so the bar must not wait for it.
      setPluginLoading({ active: false });
      markUnsaved(false);
      // A new bridge starts at the top, and a closed plugin cannot show the bar again.
      barStateRef.current = INITIAL_BAR_STATE;
      setBar(INITIAL_BAR_STATE);
    };
    // `broken` is a dependency because it unmounts the frame: without it, clearing the
    // flag for the next installation would leave the remounted frame with no bridge.
  }, [
    data,
    projectId,
    installationId,
    userId,
    openExternal,
    navigateInApp,
    onRouteChange,
    onCopyLink,
    markUnsaved,
    broken,
    pluginOrigin,
  ]);

  useEffect(() => {
    bridgeRef.current?.setTheme(theme);
  }, [theme]);

  // SidebarInset has rounded-xl corners but does not clip. The frame paints a square page.
  const withBar = (content: ReactNode) => (
    <div className='relative h-full md:overflow-hidden md:rounded-xl'>
      <PluginMobileBar name={projectTitle ?? undefined} hidden={bar.hidden} />
      <div className={bar.padded ? 'h-full max-md:pt-11' : 'h-full'}>{content}</div>
    </div>
  );

  if (isLoading) {
    return withBar(<PluginPageMessage title='Loading…' />);
  }

  if (error || !data) {
    return withBar(
      <PluginPageMessage
        title={isSuspended(error) ? 'Temporarily unavailable' : 'This plugin could not be opened'}
        description={
          isSuspended(error)
            ? 'An administrator has suspended this plugin across the whole deployment. Your installation is untouched and will work again once it is resumed.'
            : 'It may have been removed, or you may no longer have access to it.'
        }
        // A release that needs a new Credential lands here; its settings page has the Credentials tab.
        settingsHref={openBase.replace(/\/open$/, '')}
        backHref={scope('/plugins')}
      />
    );
  }

  // Unmounting the frame is the point: the channel is already closed, so leaving it
  // painted shows a plugin that answers nothing and reads as merely slow.
  if (broken) {
    return withBar(
      <PluginPageMessage
        title='This plugin could not be opened'
        description='It did not complete the handshake with OWOX. Reload the page to try again, and tell the publisher if it keeps happening.'
        backHref={scope('/plugins')}
      />
    );
  }

  return (
    <>
      {withBar(
        <iframe
          ref={frameRef}
          sandbox={isPrivileged ? PRIVILEGED_SANDBOX : SANDBOX}
          allow={isPrivileged ? PRIVILEGED_ALLOW : ''}
          referrerPolicy='no-referrer'
          title={data.displayName}
          className='h-full w-full border-0'
        />
      )}
      {fallbackDialog}
      <UnsavedChangesConfirmationDialog
        open={blocked}
        onOpenChange={open => {
          if (!open) guard.cancelLeave();
        }}
        onConfirm={confirmLeave}
        description={unsaved.message}
      />
    </>
  );
}

function deliveryOrigin(deliveryUrl: string): string | undefined {
  try {
    return new URL(deliveryUrl).origin;
  } catch {
    return undefined;
  }
}

function routePath(route: string): string {
  return route.split(/[?#]/, 1)[0];
}

async function syncAddress(navigate: NavigateFunction, openBase: string, route: string) {
  if (!isSameOrNestedPath(window.location.pathname, openBase)) {
    return;
  }
  if (routeFromLocation(window.location, openBase) === route) {
    return;
  }
  try {
    await navigate(appendRoute(openBase, route), { replace: true });
  } catch {
    // Safari throws a SecurityError past its history rate limit; the next report retries.
  }
}

/**
 * Suspension is a distinct state, not a generic failure: the member's installation is
 * intact and will work again, which is worth saying rather than implying it is broken.
 */
function isSuspended(error: unknown): boolean {
  return (
    (error as { response?: { data?: { code?: string } } } | null)?.response?.data?.code ===
    'PLUGIN_SUSPENDED'
  );
}
