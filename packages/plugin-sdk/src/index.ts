import { OWOXApiClient } from '@owox/api-client';
import { createPluginActions, type PluginActions } from './actions.js';
import { createPluginCollection, type PluginCollection } from './collections.js';
import { createPluginSchedules, type PluginSchedules } from './schedules.js';
export type {
  PluginActionError,
  PluginActionExecution,
  PluginActionStatus,
  PluginActions,
} from './actions.js';
import {
  createIframeRequester,
  createIframeTransport,
  PluginTransportError,
} from './iframe-transport.js';
import { createPluginCredentials, type PluginCredentials } from './credentials.js';
import { createPluginLoading, type PluginLoading } from './loading.js';
import { reportScroll } from './scroll.js';
import {
  isHostInit,
  isHostTheme,
  PLUGIN_PROTOCOL_VERSION,
  type PluginHostContext,
  type PluginHostInitMessage,
} from './protocol.js';

export { PLUGIN_PROTOCOL_VERSION } from './protocol.js';
export { exactCredential } from './credentials.js';
export type { PluginErrorCode, PluginErrorPayload, PluginHostContext } from './protocol.js';
export type {
  AiCredentialHandle,
  CredentialFetch,
  CredentialHandle,
  PluginCredentialHandleDescriptor,
  PluginCredentials,
} from './credentials.js';
export type {
  PluginCollection,
  PluginCollectionDocument,
  PluginCollectionListOptions,
  PluginCollectionPage,
  PluginCollectionPutOptions,
} from './collections.js';
export type { PluginSchedule, PluginScheduleReader, PluginSchedules } from './schedules.js';
export type { PluginLoading } from './loading.js';

/** Long enough for a slow host, short enough that a broken embed fails visibly. */
const HANDSHAKE_TIMEOUT_MS = 10_000;
/** The host may not be listening yet when we first announce, so keep announcing. */
const READY_RETRY_MS = 250;

/** The parts of a click that `PluginLink.onClick` reads; a DOM or React mouse event fits. */
export interface PluginLinkClickEvent {
  readonly button: number;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly defaultPrevented: boolean;
  preventDefault(): void;
}

/** Props for an `<a>` to an OWOX page: spread them, `<a {...link}>`. */
export interface PluginLink {
  readonly href: string;
  readonly onClick: (event: PluginLinkClickEvent) => void;
}

/** Host-mediated actions. Each is a request; the host validates and decides. */
export interface PluginUi {
  /** Opens an external URL in a new tab, because the sandbox denies you popups. */
  openExternal(url: string): Promise<void>;

  /**
   * Goes to a page inside OWOX Data Marts, in place of this plugin.
   *
   * `path` is absolute within the app, e.g. `/ui/${ctx.projectId}/data-marts/${id}`. The
   * host refuses anything that resolves off its own origin, so this cannot become a way
   * out of the app -- and your frame is unmounted when it does navigate.
   */
  navigate(path: string): void;

  /**
   * Gives `href` and `onClick` for an `<a>` to an OWOX page, e.g. `/ui/${ctx.projectId}/data-marts/${id}`.
   * A plain click opens the page in place; the browser handles its own new-tab click (Cmd on Apple
   * platforms, Ctrl elsewhere), Shift-click and other buttons. Throws a `TypeError` for a path that
   * does not start with a single `/` (`//host` and `/\host` fail) or has a tab or line break.
   * `undefined` when the host origin is unknown. For the plugin's own pages, use `setRoute`.
   */
  link(path: string): PluginLink | undefined;

  /** Tells the host which of your pages is showing, e.g. `/dashboards/42`, for its address bar. */
  setRoute(path: string): void;

  /** Asks the host to copy a link to `path`, or the current page; call it from a click handler — the host refuses outside a member's interaction, while another copy is pending, and on older hosts. */
  copyLink(path?: string): Promise<void>;

  /**
   * Shows the host's loading bar at the top of the page until you call `stop()` on the result.
   *
   * Start one for each piece of work: the bar stays while any of them runs. Call
   * `setProgress(fraction)` to show an amount. An older host shows nothing.
   */
  startLoading(): PluginLoading;

  /**
   * Tells the host that your screen has unsaved changes, so it asks before the member leaves.
   *
   * The host asks before the member leaves the plugin page, reloads or closes the tab. A
   * `setRoute` to another path clears the flag, so call this again after `setRoute`.
   * `message` is plain text, up to 200 characters. An older host ignores the call.
   */
  setUnsaved(dirty: boolean, message?: string): void;
}

export interface PluginContext extends Omit<PluginHostContext, 'actions' | 'schedules'> {
  /** The route the host opened this plugin at; undefined on a host without page links. */
  readonly route: string | undefined;

  /**
   * The origin of the page that runs this plugin, e.g. `https://app.owox.com`; `undefined` when it
   * is not an http or https origin. Use it to build links, not as proof that the host is OWOX Data Marts.
   */
  readonly appOrigin: string | undefined;

  /**
   * The host theme now. It changes when the member or the OS changes the theme.
   * A copy, such as a destructured `theme`, does not update.
   */
  readonly theme: 'light' | 'dark';

  /**
   * Calls `listener` with each new theme, not with the current one.
   *
   * Read `ctx.theme` and subscribe in one step. Returns a function that stops the calls.
   * An older host sends no changes.
   */
  readonly onThemeChange: (listener: (theme: 'light' | 'dark') => void) => () => void;

  /**
   * A real OWOX API client whose transport is owned by this SDK.
   *
   * Plugin code cannot construct, replace or inspect that transport, and no token ever
   * enters this document -- every call is brokered by the trusted host page.
   */
  readonly owox: OWOXApiClient;

  /** Project-owned Credentials selected for this installation. Secrets never enter the frame. */
  readonly credentials: PluginCredentials;

  /**
   * Opens a host-stored JSON collection declared by this plugin in plugin.json.
   *
   * The host resolves the collection's scope and entity authorization. Collection
   * documents are not suitable for credentials, tokens or other secrets.
   */
  collections<T>(name: string): PluginCollection<T>;
  /** Actions of this plugin's backend, run through OWOX; undefined on a host without backend actions. */
  readonly actions: PluginActions | undefined;
  /** Cron schedules that start your backend's actions; undefined on a host without schedules. */
  readonly schedules: PluginSchedules | undefined;

  /**
   * Things the sandbox forbids you, which the host will do on your behalf if it agrees.
   *
   * Grouped rather than spread across the context: each one is a request the host is free
   * to refuse, which is a different relationship from `owox`, where you are the one acting.
   */
  readonly ui: PluginUi;

  /** Aborts when the host tears this plugin down. */
  readonly signal: AbortSignal;
}

/**
 * The port, bound exactly once and unreachable from anything this module exports.
 *
 * Module scope rather than a field on the context: a plugin that could reach the port
 * could read every response the host sends, including ones it never asked for.
 */
let boundPort: MessagePort | undefined;
let connectPromise: Promise<PluginContext> | undefined;
/** Tears down an in-flight handshake: its listener, its announcer and its deadline. */
let abandonHandshake: (() => void) | undefined;
/** Stops the listeners of a completed binding. Only the test reset uses it. */
let boundTeardown: AbortController | undefined;

/**
 * Completes the host handshake and returns the plugin context.
 *
 * Idempotent: repeated calls return the same promise, so a plugin cannot open a second
 * channel by calling twice.
 */
export function connect(): Promise<PluginContext> {
  connectPromise ??= performHandshake();
  return connectPromise;
}

function performHandshake(): Promise<PluginContext> {
  return new Promise<PluginContext>((resolve, reject) => {
    // An unframed document has no host. Without this the identity check below is
    // vacuous -- window.parent === window -- and a page could hand itself a channel.
    if (typeof window === 'undefined' || window.parent === window) {
      reject(new Error('This page is not running inside an OWOX plugin frame'));
      return;
    }

    const teardown = new AbortController();

    const announce = () => {
      window.parent.postMessage(
        { owox: 'plugin-ready', v: PLUGIN_PROTOCOL_VERSION },
        // A concrete target origin never matches an opaque one, so the message would
        // be dropped silently. This carries no data precisely because of that.
        '*'
      );
    };

    const stop = () => {
      window.removeEventListener('message', onMessage);
      clearInterval(announcer);
      clearTimeout(deadline);
      abandonHandshake = undefined;
    };

    abandonHandshake = stop;

    function onMessage(event: MessageEvent<unknown>) {
      // Identity of the sending window, and deliberately nothing about its origin.
      //
      // The opaque origin belongs to *this* document, not to the host: a message coming
      // the other way carries the host's real origin, which this plugin has no way to
      // know and no business demanding. Requiring "null" here refused every genuine host
      // and left connect() timing out -- caught by running the packaged SDK against a
      // real host, because the unit tests delivered host-init as if the host were opaque
      // too.
      if (event.source !== window.parent) {
        return;
      }

      const [port] = event.ports;
      // Exactly one port: a host-init with none has no channel to offer, and one with
      // several is not a shape this protocol defines.
      if (!isHostInit(event.data) || event.ports.length !== 1 || !port) {
        return;
      }

      // Immutable for the document's lifetime: a second host-init, forged or genuine,
      // cannot redirect an already-running plugin onto another channel.
      if (boundPort) {
        return;
      }

      stop();
      resolve(bind(event.data, port, teardown, event.origin));
    }

    window.addEventListener('message', onMessage);
    announce();

    const announcer = setInterval(announce, READY_RETRY_MS);
    const deadline = setTimeout(() => {
      stop();
      reject(new Error('The OWOX host did not complete the plugin handshake'));
    }, HANDSHAKE_TIMEOUT_MS);
  });
}

function bind(
  init: PluginHostInitMessage,
  port: MessagePort,
  teardown: AbortController,
  hostOrigin: string
): PluginContext {
  boundPort = port;
  boundTeardown = teardown;
  port.start();
  port.postMessage({ owox: 'plugin-hello', v: PLUGIN_PROTOCOL_VERSION, nonce: init.nonce });

  window.addEventListener('pagehide', event => {
    teardown.abort();
    // A reloaded frame gets no new channel, so the host would otherwise wait for this page.
    port.postMessage({ id: crypto.randomUUID(), kind: 'loading', active: false });
    // The same reason: a bar that the last report hid must show again.
    port.postMessage({ id: crypto.randomUUID(), kind: 'scroll', top: 0, max: 0 });
    // A page in the back/forward cache comes back with its edits, so the flag stays.
    if (!event.persisted) {
      port.postMessage({ id: crypto.randomUUID(), kind: 'unsaved', dirty: false });
    }
  });

  reportScroll(position => {
    port.postMessage({ id: crypto.randomUUID(), kind: 'scroll', ...position });
  }, teardown.signal);

  let theme = init.context.theme;
  const themeListeners = new Set<(theme: 'light' | 'dark') => void>();
  // The requester owns port.onmessage. No pagehide teardown: a page back from the bfcache keeps its port.
  port.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (!isHostTheme(event.data) || event.data.theme === theme) return;
    theme = event.data.theme;
    for (const listener of [...themeListeners]) {
      // An earlier listener can unsubscribe a later one during this change.
      if (!themeListeners.has(listener)) continue;
      try {
        listener(theme);
      } catch (error) {
        // One failing listener must not keep the change from the others.
        queueMicrotask(() => {
          throw error;
        });
      }
    }
  });

  const requester = createIframeRequester(port);
  const owox = new OWOXApiClient({ transport: createIframeTransport(requester) });

  const appOrigin =
    hostOrigin.startsWith('https://') || hostOrigin.startsWith('http://') ? hostOrigin : undefined;
  const navigate = (path: string) => {
    port.postMessage({ id: crypto.randomUUID(), kind: 'navigate', path });
  };

  return {
    ...init.context,
    get theme() {
      return theme;
    },
    onThemeChange: (listener: (theme: 'light' | 'dark') => void) => {
      // A new wrapper per call keeps a repeated listener as its own subscription.
      const subscription = (next: 'light' | 'dark') => {
        listener(next);
      };
      themeListeners.add(subscription);
      return () => {
        themeListeners.delete(subscription);
      };
    },
    appOrigin,
    route: init.context.route,
    owox,
    credentials: createPluginCredentials(requester, init.context.credentialHandles ?? []),
    collections: <T>(name: string) => createPluginCollection<T>(owox, name),
    actions: init.context.actions ? createPluginActions(requester) : undefined,
    schedules: init.context.schedules ? createPluginSchedules(requester) : undefined,
    ui: {
      openExternal: (url: string) => {
        port.postMessage({ id: crypto.randomUUID(), kind: 'openExternal', url });
        return Promise.resolve();
      },
      navigate,
      link: (path: string) => {
        if (
          !path.startsWith('/') ||
          path.startsWith('//') ||
          path.startsWith('/\\') ||
          /[\t\n\r]/.test(path)
        ) {
          throw new TypeError(
            'A link path must start with a single "/", not "//" or "/\\", and have no tabs or line breaks'
          );
        }
        if (appOrigin === undefined) return undefined;
        return {
          href: appOrigin + path,
          onClick: event => {
            const apple = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
            if (
              event.defaultPrevented ||
              event.button !== 0 ||
              event.shiftKey ||
              (apple ? event.metaKey : event.ctrlKey)
            ) {
              return;
            }
            event.preventDefault();
            navigate(path);
          },
        };
      },
      setRoute: (path: string) => {
        port.postMessage({ id: crypto.randomUUID(), kind: 'route', path });
      },
      copyLink: async (path?: string) => {
        const response = await requester.send(
          path === undefined ? { kind: 'copyLink' } : { kind: 'copyLink', path }
        );
        if (!response.ok) throw new PluginTransportError(response.error);
      },
      startLoading: createPluginLoading(state => {
        port.postMessage({ id: crypto.randomUUID(), kind: 'loading', ...state });
      }),
      setUnsaved: (dirty: boolean, message?: string) => {
        port.postMessage({
          id: crypto.randomUUID(),
          kind: 'unsaved',
          dirty: Boolean(dirty),
          ...(typeof message === 'string' ? { message } : {}),
        });
      },
    },
    signal: teardown.signal,
  };
}

/**
 * Test seam only: the module-level binding is deliberately not resettable in production.
 *
 * Detaches any in-flight handshake as well. A reset that clears the flags but leaves the
 * message listener attached is not a reset -- the stale listener still answers the next
 * host-init, claims the binding, and silently starves the handshake that is actually
 * waiting for it.
 */
export function __resetForTests(): void {
  abandonHandshake?.();
  // A completed binding keeps document listeners that would answer the next test.
  boundTeardown?.abort();
  boundTeardown = undefined;
  boundPort = undefined;
  connectPromise = undefined;
}
