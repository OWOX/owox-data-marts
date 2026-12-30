import type {
  PluginErrorPayload,
  PluginHostContext,
  PluginHostThemeMessage,
  PluginRequest,
  PluginResponse,
} from './protocol';
import { OPAQUE_ORIGIN, PLUGIN_PROTOCOL_VERSION, isPluginHello, isPluginReady } from './protocol';
import { isValidPluginRoute } from './pluginRoute';

/** Supplied by the runtime authorization track. There is deliberately no default. */
export type FetchRuntimeToken = () => Promise<{ runtimeToken: string; expiresIn: number }>;

/** A mint the API refused with a body worth reporting to the plugin; any other failure stays opaque. */
export class RuntimeTokenRefused extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown
  ) {
    super('The runtime token was refused');
    this.name = 'RuntimeTokenRefused';
  }
}

export interface PluginHostBridgeOptions {
  iframe: HTMLIFrameElement;
  /** Assigned by the bridge, never by the markup -- see the note on ordering below. */
  src: string;
  apiOrigin: string;
  context: PluginHostContext;
  fetchRuntimeToken: FetchRuntimeToken;
  onOpenExternal: (url: string) => void;
  /** A page inside OWOX the plugin asks to go to. The host decides whether it may. */
  onNavigate: (path: string) => void;
  onRouteChange: (route: string) => void;
  /** A rejection declines the copy; the plugin gets a refusal without the reason. */
  onCopyLink: (route: string | undefined) => Promise<void> | void;
  /** The plugin's document scroll position in CSS pixels; `top` is already clamped to `[0, max]`. */
  onScroll?: (position: { top: number; max: number }) => void;
  /** The plugin's loading bar state; `progress` is a fraction from 0 to 1, or undefined for no amount. */
  onLoadingChange?: (state: { active: boolean; progress?: number }) => void;
  /** Whether the plugin's screen holds unsaved changes; `message` is the plugin's raw text. */
  onUnsavedChange?: (state: { dirty: boolean; message?: string }) => void;
  /**
   * The real origin a plugin is served from, when it is not sandboxed to the opaque one.
   * The announcement must come from it and host-init is addressed to it.
   */
  pluginOrigin?: string;
  /**
   * The bridge closed the channel on its own, and the frame is now inert.
   *
   * Not called for `dispose()`: an unmount already knows. This exists because a silently
   * dead plugin looks exactly like a slow one -- the frame stays painted and the SDK's
   * calls simply hang until they time out.
   */
  onBroken?: () => void;
}

const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const FORBIDDEN_FETCH_METHODS = new Set(['CONNECT', 'TRACE', 'TRACK']);
const API_PATH_PREFIX = '/api/';
/** Keeps brokered API paths within the same conservative URL size as API-key clients. */
const MAX_AUTHENTICATED_API_PATH_LENGTH = 2048;
/*
 * The host keeps this enforcement local because it validates hostile postMessage input
 * before any transport code runs and must return protocol errors, not API-client errors.
 * Its decisions are locked to the standalone API-client boundary by the package-neutral
 * conformance oracle in `test/contracts/authenticated-api-path-contract.mjs`.
 */
const INVALID_HEADER_VALUE_CHARACTER = /[\0\r\n]/;
const HTTP_TOKEN_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** Enough for any real plugin; the 33rd concurrent request is a runaway, not a workload. */
const MAX_IN_FLIGHT = 32;
const MAX_CREDENTIAL_HANDLE_LENGTH = 255;
const MAX_CREDENTIAL_BODY_BASE64_LENGTH = 1_500_000;
const MAX_CREDENTIAL_AI_BODY_LENGTH = 2 * 1024 * 1024;
/** Re-mint before the token lapses, so a long session never trips over an expiry. */
const REFRESH_MARGIN_MS = 60_000;
const IDP_RETRY_DELAY_MS = 1_000;
/** Everything else the backend returns is host detail the plugin has no use for. */
const FORWARDED_RESPONSE_HEADERS = ['content-type', 'x-owox-run-id', 'x-owox-total-row-count'];

const HOST_ONLY_KINDS = new Set([
  'openExternal',
  'navigate',
  'route',
  'copyLink',
  'loading',
  'scroll',
  'unsaved',
]);
const EXECUTION_START_PATH = /^\/api\/plugins\/runtime\/actions\/[^/?#]+\/executions$/;
const EXECUTION_PATH = /^\/api\/plugins\/runtime\/executions\/([^/?#]+)$/;
/** Locked to OWOX and the SDK by `test/contracts/plugin-action-contract.mjs`. */
export const FINAL_EXECUTION_STATUSES: ReadonlySet<string> = new Set([
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
  'TIMED_OUT',
]);

export interface PluginHostBridge {
  dispose(): void;
  setTheme(theme: 'light' | 'dark'): void;
}

/**
 * Brokers a plugin's API calls without ever handing it a credential.
 *
 * The runtime token lives in this closure. It is not React state, not context, not
 * storage, and never travels in a postMessage payload or a URL -- the plugin cannot
 * read it because it is never anywhere the plugin can look.
 */
export function createPluginHostBridge(options: PluginHostBridgeOptions): PluginHostBridge {
  const apiOrigin = new URL(options.apiOrigin, window.location.origin).origin;

  let runtimeToken: string | undefined;
  let tokenExpiresAt = 0;
  let port: MessagePort | undefined;
  let inFlight = 0;
  let disposed = false;
  let theme = options.context.theme;
  /** The nonce this host sent with host-init, and whether the frame has echoed it back. */
  let nonce: string | undefined;
  let greeted = false;
  const requestControllers = new Map<string, AbortController>();
  /** Executions an `invoke` started, by the start's request id; the host cancels them on close. */
  const cancelOnClose = new Map<string, string>();
  /** The token copy a start still on the wire at dispose cancels with; held while one may be. */
  let closingToken: { token: string; expiresAt: number } | undefined;
  /**
   * Cancels requests already on the wire when the channel goes down.
   *
   * Closing the port only silences the answer: without this, a request that was in
   * flight when the plugin failed the nonce check still reaches the backend carrying
   * the runtime token, and still runs. Teardown has to stop the plugin acting, not just
   * stop it hearing back.
   */
  const teardown = new AbortController();

  async function currentToken(force = false): Promise<string> {
    if (force || !runtimeToken || Date.now() >= tokenExpiresAt - REFRESH_MARGIN_MS) {
      const minted = await options.fetchRuntimeToken().catch((caught: unknown) => {
        // A refused mint is answered like a refused API call, so a suspension reads as SUSPENDED.
        throw caught instanceof RuntimeTokenRefused
          ? new PluginTransportRefusal(toErrorPayload(caught.status, caught.body))
          : caught;
      });
      runtimeToken = minted.runtimeToken;
      tokenExpiresAt = Date.now() + minted.expiresIn * 1000;
    }

    return runtimeToken;
  }

  // Gated on path and status as well as the SDK's mark, so a mark alone cannot aim a cancel.
  function trackCancelOnClose(
    request: Extract<PluginRequest, { kind: 'api' }>,
    response: PluginResponse,
    abandoned: boolean
  ): void {
    if (!response.ok || !('body' in response) || !isRecord(response.body)) {
      return;
    }
    const { body } = response;
    if (isInvokeStart(request) && response.status === 202 && typeof body.id === 'string') {
      if (disposed) {
        // The plugin closed: nothing is left to poll or cancel this execution.
        cancelExecution(body.id, closingToken?.token, closingToken?.expiresAt ?? 0);
        return;
      }
      cancelOnClose.set(body.id, request.id);
      if (abandoned) void cancelTracked(body.id);
      return;
    }
    const polled = request.method === 'GET' ? EXECUTION_PATH.exec(request.path) : null;
    if (polled && typeof body.status === 'string' && FINAL_EXECUTION_STATUSES.has(body.status)) {
      cancelOnClose.delete(polled[1]);
    }
  }

  function cancelExecution(id: string, token: string | undefined, expiresAt: number): void {
    // Minting is async and would outlive the closure, so an expired token sends nothing.
    if (!token || Date.now() >= expiresAt) {
      return;
    }
    void fetch(
      new URL(
        `/api/plugins/runtime/executions/${encodeURIComponent(id)}/cancel`,
        apiOrigin
      ).toString(),
      {
        method: 'POST',
        keepalive: true,
        redirect: 'error',
        headers: { 'x-owox-authorization': `Bearer ${token}` },
      }
    ).catch(() => undefined);
  }

  // The SDK gave up, so it never learns the id; claimed before the mint, so a flood mints once.
  async function cancelTracked(id: string): Promise<void> {
    const requestId = cancelOnClose.get(id);
    if (requestId === undefined) {
      return;
    }
    cancelOnClose.delete(id);
    const token = await currentToken().catch(() => undefined);
    if (token !== undefined) {
      cancelExecution(id, token, tokenExpiresAt);
    } else if (!disposed) {
      // A failed mint leaves it for the close; after dispose nothing is left to send it.
      cancelOnClose.set(id, requestId);
    }
  }

  function cancelInvokedExecutions(): void {
    for (const id of cancelOnClose.keys()) {
      cancelExecution(id, runtimeToken, tokenExpiresAt);
    }
    cancelOnClose.clear();
  }

  /**
   * The highest-severity check here.
   *
   * `new URL('//evil.example/x', origin)` resolves to `https://evil.example/x`, so a
   * string prefix test would let a plugin make the host send the runtime token to an
   * attacker. Resolving first and comparing origins is what closes that.
   */
  function resolvePath(request: Extract<PluginRequest, { kind: 'api' }>): URL {
    const pathBeforeQueryOrHash = request.path.split(/[?#]/, 1)[0];
    if (
      request.path.length > MAX_AUTHENTICATED_API_PATH_LENGTH ||
      !pathBeforeQueryOrHash.startsWith(API_PATH_PREFIX) ||
      pathBeforeQueryOrHash.includes('\\')
    ) {
      throw forbidden('Requests must target a root-relative path under /api/');
    }

    const decodedPath = decodePathForValidation(pathBeforeQueryOrHash);

    if (hasTraversalSegment(decodedPath)) {
      throw forbidden('Requests must target a root-relative path under /api/');
    }

    const url = new URL(request.path, apiOrigin);

    if (url.origin !== apiOrigin || !url.pathname.startsWith(API_PATH_PREFIX)) {
      throw forbidden('Requests must target a root-relative path under /api/');
    }

    const decodedUrlPath = decodePathForValidation(url.pathname);
    if (hasTraversalSegment(decodedUrlPath)) {
      throw forbidden('Requests must target a root-relative path under /api/');
    }

    // append, not set: the pairs arrive ordered and may repeat a key, which is how the
    // API client expresses a multi-column selection.
    for (const [key, value] of request.query ?? []) {
      url.searchParams.append(key, value);
    }

    return url;
  }

  async function forward(
    request: Extract<PluginRequest, { kind: 'api' }>,
    serializedBody: string | undefined,
    signal: AbortSignal,
    retryOnUnauthorized = true
  ): Promise<PluginResponse> {
    const url = resolvePath(request);
    const token = await currentToken();
    // An invoke's start is not aborted once it has left, so it must not leave after the abort.
    signal.throwIfAborted();

    // Deliberately bare fetch, not the app's shared axios client: that one attaches the
    // *member* token and drives the global refresh-and-logout flow, so a plugin-triggered
    // 401 would sign the real user out with full member authority already on the wire.
    const response = await fetchWithIdpRetry(signal, url.toString(), {
      method: request.method,
      // The server may hold the execution already; aborting would lose the id it answers with.
      signal: isInvokeStart(request) ? undefined : signal,
      // A redirect target has not passed resolvePath. Refuse it instead of letting fetch
      // carry the runtime bearer header to an attacker-controlled Location.
      redirect: 'error',
      headers: {
        'x-owox-authorization': `Bearer ${token}`,
        ...(serializedBody !== undefined ? { 'content-type': 'application/json' } : {}),
        ...('accept' in request && request.accept ? { accept: request.accept } : {}),
      },
      ...(serializedBody !== undefined ? { body: serializedBody } : {}),
    });

    if (response.status === 401 && retryOnUnauthorized) {
      await currentToken(true);
      return forward(request, serializedBody, signal, false);
    }

    const headers = pickHeaders(response);

    if ('stream' in request && request.stream === true) {
      if (!response.ok) {
        return { id: request.id, ok: false, error: await readError(response) };
      }

      return {
        id: request.id,
        ok: true,
        status: response.status,
        headers,
        stream: response.body ?? new ReadableStream<Uint8Array>(),
      };
    }

    const body: unknown = await response.json().catch(() => undefined);

    if (!response.ok) {
      return { id: request.id, ok: false, error: toErrorPayload(response.status, body) };
    }

    // Built field by field rather than by spreading anything that touched the request,
    // so the token cannot ride along by accident.
    return { id: request.id, ok: true, status: response.status, headers, body };
  }

  async function forwardCredential(
    request: Extract<PluginRequest, { kind: 'credentialFetch' }>,
    signal: AbortSignal,
    retryOnUnauthorized = true
  ): Promise<PluginResponse> {
    const path = `/api/plugins/runtime/credentials/${encodeURIComponent(request.handle)}/fetch`;
    const response = await fetchWithIdpRetry(signal, new URL(path, apiOrigin).toString(), {
      method: 'POST',
      signal,
      redirect: 'error',
      headers: {
        'x-owox-authorization': `Bearer ${await currentToken()}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        url: request.url,
        method: request.method,
        headers: request.headers,
        bodyBase64: request.bodyBase64,
      }),
    });

    if (response.status === 401 && retryOnUnauthorized) {
      await currentToken(true);
      return forwardCredential(request, signal, false);
    }

    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      return { id: request.id, ok: false, error: toErrorPayload(response.status, body) };
    }
    return {
      id: request.id,
      ok: true,
      status: response.status,
      headers: pickHeaders(response),
      body,
    };
  }

  async function forwardCredentialAi(
    request: Extract<PluginRequest, { kind: 'credentialAi' }>,
    signal: AbortSignal,
    retryOnUnauthorized = true
  ): Promise<PluginResponse> {
    const path = `/api/plugins/runtime/credentials/${encodeURIComponent(request.handle)}/ai/${request.operation}`;
    const response = await fetchWithIdpRetry(signal, new URL(path, apiOrigin).toString(), {
      method: 'POST',
      signal,
      redirect: 'error',
      headers: {
        'x-owox-authorization': `Bearer ${await currentToken()}`,
        'content-type': 'application/json',
        ...(request.operation === 'stream' ? { accept: 'application/x-ndjson' } : {}),
      },
      body: JSON.stringify({
        version: request.version,
        model: request.model,
        options: request.options,
      }),
    });

    if (response.status === 401 && retryOnUnauthorized) {
      await currentToken(true);
      return forwardCredentialAi(request, signal, false);
    }
    if (!response.ok) {
      return { id: request.id, ok: false, error: await readError(response) };
    }
    if (request.operation === 'stream') {
      return {
        id: request.id,
        ok: true,
        status: response.status,
        headers: pickHeaders(response),
        stream: response.body ?? new ReadableStream<Uint8Array>(),
      };
    }
    return {
      id: request.id,
      ok: true,
      status: response.status,
      headers: pickHeaders(response),
      body: await response.json(),
    };
  }

  async function handle(candidate: unknown): Promise<void> {
    // The ack for host-init, and the only message on this port that is not a request.
    //
    // A wrong nonce cannot be a race: the port was transferred to this frame and nowhere
    // else, so whoever answers holds it. Echoing something else means the other end
    // failed the one check it was given, and the channel is not worth keeping.
    if (isPluginHelloEnvelope(candidate)) {
      if (isPluginHello(candidate) && candidate.nonce === nonce) {
        greeted = true;
      } else {
        shutdown();
        options.onBroken?.();
      }
      return;
    }

    const id = usableRequestId(candidate);
    if (id === undefined) {
      return;
    }

    // MessagePort delivery is ordered and the SDK acks before it can issue anything, so a
    // request arriving first is not a slow handshake -- it is an end that never completed one.
    if (!greeted) {
      reply({
        id,
        ok: false,
        error: { code: 'PROTOCOL_ERROR', message: 'The plugin handshake is not complete' },
      });
      return;
    }

    if (isRecord(candidate) && candidate.kind === 'cancel') {
      if (typeof candidate.targetId === 'string') {
        requestControllers.get(candidate.targetId)?.abort();
        for (const [executionId, requestId] of cancelOnClose) {
          if (requestId === candidate.targetId) void cancelTracked(executionId);
        }
      }
      return;
    }

    // Handled before admission, so these keep working while API requests hold every slot.
    if (isRecord(candidate) && HOST_ONLY_KINDS.has(candidate.kind as string)) {
      try {
        const request = validateRequest(candidate);
        if (request.kind === 'openExternal') {
          options.onOpenExternal(request.url);
        } else if (request.kind === 'navigate') {
          options.onNavigate(request.path);
        } else if (request.kind === 'route') {
          options.onRouteChange(request.path);
        } else if (request.kind === 'loading') {
          options.onLoadingChange?.({ active: request.active, progress: request.progress });
        } else if (request.kind === 'scroll') {
          options.onScroll?.({ top: Math.min(request.top, request.max), max: request.max });
        } else if (request.kind === 'unsaved') {
          options.onUnsavedChange?.({ dirty: request.dirty, message: request.message });
        } else if (request.kind === 'copyLink') {
          try {
            await options.onCopyLink(request.path);
          } catch {
            throw forbidden('The link could not be copied');
          }
          reply({ id, ok: true, status: 200, headers: {}, body: null });
        }
      } catch (caught) {
        reply({ id, ok: false, error: asErrorPayload(caught) });
      }
      return;
    }

    if (inFlight >= MAX_IN_FLIGHT) {
      reply({
        id,
        ok: false,
        error: { code: 'PROTOCOL_ERROR', message: 'Too many requests in flight' },
      });
      return;
    }

    inFlight += 1;
    let requestController: AbortController | undefined;
    try {
      // Admission covers validation as well as I/O. In particular, JSON serialization
      // can be attacker-controlled work and must not remain unbounded at capacity.
      const request = validateRequest(candidate);
      requestController = new AbortController();
      requestControllers.set(request.id, requestController);
      const signal = AbortSignal.any([teardown.signal, requestController.signal]);

      if (request.kind === 'credentialFetch') {
        reply(await forwardCredential(request, signal));
        return;
      }

      if (request.kind === 'credentialAi') {
        const response = await forwardCredentialAi(request, signal);
        await replyAndHoldStream(response, signal);
        return;
      }

      // Host-only kinds were answered before admission; this narrows the rest to an API request.
      if (request.kind !== 'api') {
        throw protocolError('The request kind is not recognized');
      }

      // Serialize once, before currentToken, and reuse the immutable string for a 401
      // retry. This both bounds validation work and prevents a second serialization from
      // failing only after a credential has been minted.
      const serializedBody = serializeJsonBody(request);
      const response = await forward(request, serializedBody, signal);
      trackCancelOnClose(request, response, signal.aborted);
      await replyAndHoldStream(response, signal);
    } catch (caught) {
      reply({ id, ok: false, error: asErrorPayload(caught) });
    } finally {
      if (requestController) requestControllers.delete(id);
      inFlight -= 1;
      if (inFlight === 0) closingToken = undefined;
    }
  }

  function reply(response: PluginResponse, transfer: Transferable[] = []): void {
    port?.postMessage(response, transfer);
  }

  async function replyAndHoldStream(response: PluginResponse, signal: AbortSignal): Promise<void> {
    if (!('stream' in response)) {
      reply(response);
      return;
    }

    const relay = new TransformStream<Uint8Array, Uint8Array>();
    const completion = response.stream.pipeTo(relay.writable, { signal });
    const stream = relay.readable;
    reply({ ...response, stream }, [stream]);
    await completion.catch(() => undefined);
  }

  /** Teardown, whether the caller asked for it or the plugin failed the nonce check. */
  function shutdown(): void {
    if (disposed) {
      return;
    }
    disposed = true;
    window.removeEventListener('message', onWindowMessage);
    port?.close();
    port = undefined;
    // Before the token is dropped: an aborted request is one that never finishes
    // carrying it.
    teardown.abort();
    requestControllers.clear();
    cancelInvokedExecutions();
    if (inFlight > 0 && runtimeToken) {
      closingToken = { token: runtimeToken, expiresAt: tokenExpiresAt };
    }
    // The token dies with the closure.
    runtimeToken = undefined;
  }

  function onWindowMessage(event: MessageEvent<unknown>): void {
    // Identity first. A frame sandboxed to an opaque origin has nothing meaningful to
    // compare, so for it the origin check below is a tripwire for allow-same-origin creeping
    // into the sandbox. For a plugin with a real origin (`pluginOrigin`) that check is the
    // primary control: the announcement must come from exactly that origin.
    if (event.source !== options.iframe.contentWindow) {
      return;
    }

    if (!isPluginReady(event.data) || port) {
      return;
    }

    // The frame announced itself from somewhere else, for example after a cross-origin
    // redirect. That document would keep whatever the sandbox grants without ever being
    // the plugin this frame was opened for, so the frame is not worth keeping.
    if (event.origin !== (options.pluginOrigin ?? OPAQUE_ORIGIN)) {
      shutdown();
      options.onBroken?.();
      return;
    }

    const channel = new MessageChannel();
    port = channel.port1;
    port.onmessage = (message: MessageEvent<unknown>) => void handle(message.data);
    port.start();

    // Stop listening the moment the channel exists: after this, a window.postMessage
    // from the frame reaches nothing in this bridge, so its requests can only arrive on
    // the port.
    window.removeEventListener('message', onWindowMessage);

    nonce = crypto.randomUUID();
    options.iframe.contentWindow?.postMessage(
      {
        owox: 'host-init',
        v: PLUGIN_PROTOCOL_VERSION,
        nonce,
        context: { ...options.context, theme },
      },
      options.pluginOrigin ?? '*',
      [channel.port2]
    );
  }

  window.addEventListener('message', onWindowMessage);

  // Source is assigned only after the listener is attached. React commits an element's
  // src before effects run, so a declarative src would let a fast plugin announce itself
  // before anyone was listening -- and its announcement would be lost.
  options.iframe.src = options.src;

  function setTheme(next: 'light' | 'dark'): void {
    if (disposed || next === theme) {
      return;
    }
    theme = next;
    port?.postMessage({
      owox: 'host-theme',
      v: PLUGIN_PROTOCOL_VERSION,
      theme,
    } satisfies PluginHostThemeMessage);
  }

  return { dispose: shutdown, setTheme };
}

/** The one request the host must see answered: it cancels the execution the start creates. */
function isInvokeStart(request: Extract<PluginRequest, { kind: 'api' }>): boolean {
  return (
    request.method === 'POST' &&
    request.cancelOnClose === true &&
    EXECUTION_START_PATH.test(request.path)
  );
}

/**
 * Repeats a request once when OWOX could not check the member's current role.
 *
 * Safe for every method: the API answers `IDP_UNAVAILABLE` before the handler runs.
 */
async function fetchWithIdpRetry(
  signal: AbortSignal,
  url: string,
  init: RequestInit
): Promise<Response> {
  const response = await fetch(url, init);
  if (response.status !== 503) return response;

  const body: unknown = await response
    .clone()
    .json()
    .catch(() => undefined);
  if (!isRecord(body) || body.code !== 'IDP_UNAVAILABLE') return response;

  await new Promise(resolve => setTimeout(resolve, IDP_RETRY_DELAY_MS));
  signal.throwIfAborted();
  return fetch(url, init);
}

function pickHeaders(response: Response): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = response.headers.get(name);
    if (value !== null) {
      headers[name] = value;
    }
  }

  return headers;
}

async function readError(response: Response): Promise<PluginErrorPayload> {
  return toErrorPayload(response.status, await response.json().catch(() => undefined));
}

function toErrorPayload(status: number, body: unknown): PluginErrorPayload {
  const parsed = body as { code?: unknown; message?: string; errorDetails?: unknown } | undefined;

  return {
    // Suspension is distinct: the plugin is not broken and the member's installation is
    // intact, so the SDK can say so rather than reporting a generic failure.
    code: parsed?.code === 'PLUGIN_SUSPENDED' ? 'SUSPENDED' : 'HTTP_ERROR',
    status,
    message: parsed?.message ?? `Request failed with ${String(status)}`,
    details: parsed?.errorDetails,
    ...(typeof parsed?.code === 'string' ? { apiCode: parsed.code } : {}),
  };
}

function forbidden(message: string): PluginTransportRefusal {
  return new PluginTransportRefusal({ code: 'FORBIDDEN', message });
}

function protocolError(message: string): PluginTransportRefusal {
  return new PluginTransportRefusal({ code: 'PROTOCOL_ERROR', message });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPluginHelloEnvelope(value: unknown): boolean {
  return isRecord(value) && value.owox === 'plugin-hello';
}

function usableRequestId(value: unknown): string | undefined {
  if (!isRecord(value) || typeof value.id !== 'string' || value.id.length === 0) {
    return undefined;
  }

  return value.id;
}

type ValidatedPluginRequest = Exclude<PluginRequest, { kind: 'cancel' }>;

function validateRequest(candidate: unknown): ValidatedPluginRequest {
  if (!isRecord(candidate)) {
    throw protocolError('The request envelope is malformed');
  }

  if (candidate.kind === 'openExternal') {
    if (typeof candidate.url !== 'string') {
      throw protocolError('The external URL must be a string');
    }
    return candidate as unknown as ValidatedPluginRequest;
  }

  if (candidate.kind === 'navigate') {
    if (typeof candidate.path !== 'string') {
      throw protocolError('The navigation path must be a string');
    }
    return candidate as unknown as ValidatedPluginRequest;
  }

  if (candidate.kind === 'route') {
    if (!isValidPluginRoute(candidate.path)) {
      throw protocolError('The plugin route is invalid');
    }
    return candidate as unknown as ValidatedPluginRequest;
  }

  if (candidate.kind === 'loading') {
    const { active, progress } = candidate;
    if (
      typeof active !== 'boolean' ||
      (progress !== undefined && !(typeof progress === 'number' && progress >= 0 && progress <= 1))
    ) {
      throw protocolError('The loading state is invalid');
    }
    return candidate as unknown as ValidatedPluginRequest;
  }

  if (candidate.kind === 'scroll') {
    const { top, max } = candidate;
    if (!isNonNegativeFinite(top) || !isNonNegativeFinite(max)) {
      throw protocolError('The scroll position is invalid');
    }
    return candidate as unknown as ValidatedPluginRequest;
  }

  if (candidate.kind === 'unsaved') {
    const { dirty, message } = candidate;
    if (typeof dirty !== 'boolean' || (message !== undefined && typeof message !== 'string')) {
      throw protocolError('The unsaved state is invalid');
    }
    return candidate as unknown as ValidatedPluginRequest;
  }

  if (candidate.kind === 'copyLink') {
    if (candidate.path !== undefined && !isValidPluginRoute(candidate.path)) {
      throw protocolError('The plugin route is invalid');
    }
    return candidate as unknown as ValidatedPluginRequest;
  }

  if (candidate.kind === 'credentialFetch') {
    if (candidate.version !== 1) {
      throw protocolError('The Credential request version is not supported');
    }
    if (
      typeof candidate.handle !== 'string' ||
      candidate.handle.length === 0 ||
      candidate.handle.length > MAX_CREDENTIAL_HANDLE_LENGTH
    ) {
      throw protocolError('The Credential handle is invalid');
    }
    if (typeof candidate.url !== 'string' || candidate.url.length > 2048) {
      throw protocolError('The Credential URL is invalid');
    }
    try {
      const url = new URL(candidate.url);
      if (url.protocol !== 'https:') throw new Error('not https');
    } catch {
      throw forbidden('Credential requests must target an absolute HTTPS URL');
    }
    if (
      typeof candidate.method !== 'string' ||
      candidate.method.length === 0 ||
      candidate.method.length > 32 ||
      !HTTP_TOKEN_PATTERN.test(candidate.method) ||
      FORBIDDEN_FETCH_METHODS.has(candidate.method.toUpperCase())
    ) {
      throw forbidden('The Credential request method is not Fetch-compatible');
    }
    if (
      candidate.headers !== undefined &&
      (!isRecord(candidate.headers) ||
        Object.entries(candidate.headers).length > 100 ||
        Object.entries(candidate.headers).some(
          ([name, value]) =>
            name.length === 0 ||
            name.length > 255 ||
            !HTTP_TOKEN_PATTERN.test(name) ||
            typeof value !== 'string' ||
            value.length > 8192 ||
            INVALID_HEADER_VALUE_CHARACTER.test(value)
        ))
    ) {
      throw protocolError('The Credential request headers are invalid');
    }
    if (
      candidate.bodyBase64 !== undefined &&
      (typeof candidate.bodyBase64 !== 'string' ||
        candidate.bodyBase64.length > MAX_CREDENTIAL_BODY_BASE64_LENGTH ||
        !/^[A-Za-z0-9+/]*={0,2}$/.test(candidate.bodyBase64))
    ) {
      throw protocolError('The Credential request body is invalid');
    }
    return candidate as unknown as ValidatedPluginRequest;
  }

  if (candidate.kind === 'credentialAi') {
    if (candidate.version !== 1) {
      throw protocolError('The Credential AI request version is not supported');
    }
    if (
      typeof candidate.handle !== 'string' ||
      candidate.handle.length === 0 ||
      candidate.handle.length > MAX_CREDENTIAL_HANDLE_LENGTH
    ) {
      throw protocolError('The Credential handle is invalid');
    }
    if (
      candidate.operation !== 'generate' &&
      candidate.operation !== 'stream' &&
      candidate.operation !== 'embed' &&
      candidate.operation !== 'decide'
    ) {
      throw protocolError('The Credential AI operation is invalid');
    }
    if (
      candidate.model !== 'fast' &&
      candidate.model !== 'reasoning' &&
      candidate.model !== 'embedding' &&
      candidate.model !== 'decision'
    ) {
      throw protocolError('The Credential AI model mapping is invalid');
    }
    if (
      (candidate.operation === 'embed') !== (candidate.model === 'embedding') ||
      (candidate.operation === 'decide') !== (candidate.model === 'decision') ||
      (candidate.operation === 'stream') !== (candidate.stream === true)
    ) {
      throw protocolError('The Credential AI operation and model do not match');
    }
    if (!isRecord(candidate.options)) {
      throw protocolError('The Credential AI options are invalid');
    }
    try {
      const serialized = JSON.stringify(candidate.options);
      if (serialized.length > MAX_CREDENTIAL_AI_BODY_LENGTH) {
        throw protocolError('The Credential AI options are too large');
      }
    } catch (caught) {
      if (caught instanceof PluginTransportRefusal) throw caught;
      throw protocolError('The Credential AI options must be JSON-serializable');
    }
    return candidate as unknown as ValidatedPluginRequest;
  }

  if (candidate.kind !== 'api') {
    throw protocolError('The request kind is not recognized');
  }

  if (typeof candidate.method !== 'string') {
    throw protocolError('The API method must be a string');
  }

  if (!ALLOWED_METHODS.has(candidate.method)) {
    throw forbidden(`${candidate.method} is not allowed from a plugin`);
  }

  if (typeof candidate.path !== 'string') {
    throw protocolError('The API path must be a string');
  }

  if (
    candidate.query !== undefined &&
    (!Array.isArray(candidate.query) ||
      !candidate.query.every(
        pair =>
          Array.isArray(pair) &&
          pair.length === 2 &&
          typeof pair[0] === 'string' &&
          typeof pair[1] === 'string'
      ))
  ) {
    throw protocolError('The API query must contain string pairs');
  }

  if (candidate.accept !== undefined && typeof candidate.accept !== 'string') {
    throw protocolError('The API accept value must be a string');
  }

  if (candidate.accept !== undefined) {
    if (INVALID_HEADER_VALUE_CHARACTER.test(candidate.accept)) {
      throw protocolError('The API accept value is not a valid header value');
    }
    try {
      new Headers({ accept: candidate.accept });
    } catch {
      throw protocolError('The API accept value is not a valid header value');
    }
  }

  if (candidate.stream !== undefined && typeof candidate.stream !== 'boolean') {
    throw protocolError('The API stream flag must be a boolean');
  }

  if (candidate.stream === true && candidate.method !== 'GET') {
    throw protocolError('Only GET requests may stream');
  }

  if (candidate.stream === true && candidate.accept !== undefined) {
    throw protocolError('Streaming GET requests must not override accept');
  }

  if (candidate.method === 'GET' && candidate.body !== undefined) {
    throw protocolError('GET requests must not carry a body');
  }

  if (candidate.method === 'DELETE' && candidate.body !== undefined) {
    throw protocolError('DELETE requests must not carry a body');
  }

  if (candidate.method === 'PATCH' && candidate.body === undefined) {
    throw protocolError('PATCH requests must carry a JSON body');
  }

  return candidate as unknown as ValidatedPluginRequest;
}

function serializeJsonBody(request: Extract<PluginRequest, { kind: 'api' }>): string | undefined {
  if (request.method === 'GET' || request.method === 'DELETE' || request.body === undefined) {
    return undefined;
  }

  try {
    const serialized: unknown = JSON.stringify(request.body);
    if (typeof serialized !== 'string') {
      throw protocolError('The API body must be JSON-serializable');
    }
    return serialized;
  } catch (caught) {
    if (caught instanceof PluginTransportRefusal) {
      throw caught;
    }
    throw protocolError('The API body must be JSON-serializable');
  }
}

function hexDigitValue(code: number): number {
  if (code >= 48 && code <= 57) {
    return code - 48;
  }
  if (code >= 65 && code <= 70) {
    return code - 55;
  }
  if (code >= 97 && code <= 102) {
    return code - 87;
  }
  return -1;
}

/** Validates every escape once, then performs one bounded decode for traversal checks. */
function decodePathForValidation(path: string): string {
  for (let index = 0; index < path.length; index += 1) {
    if (path.charCodeAt(index) !== 37) {
      continue;
    }

    const high = hexDigitValue(path.charCodeAt(index + 1));
    const low = hexDigitValue(path.charCodeAt(index + 2));
    if (high === -1 || low === -1) {
      throw forbidden('Requests must target a root-relative path under /api/');
    }

    const encodedByte = high * 16 + low;
    if (encodedByte === 0x25 || encodedByte === 0x2f || encodedByte === 0x5c) {
      throw forbidden('Requests must target a root-relative path under /api/');
    }
    index += 2;
  }

  try {
    return decodeURIComponent(path);
  } catch {
    throw forbidden('Requests must target a root-relative path under /api/');
  }
}

function hasTraversalSegment(path: string): boolean {
  return (
    path.includes('\\') || path.split('/').some(segment => segment === '.' || segment === '..')
  );
}

class PluginTransportRefusal extends Error {
  constructor(readonly payload: PluginErrorPayload) {
    super(payload.message);
    this.name = 'PluginTransportRefusal';
  }
}

function asErrorPayload(caught: unknown): PluginErrorPayload {
  if (caught instanceof PluginTransportRefusal) {
    return caught.payload;
  }

  return {
    code: 'NETWORK_ERROR',
    // Fetch and token-provider errors are host-side details. Apart from being useless to
    // a plugin, echoing one can expose a URL or credential included by the failing layer.
    message: 'The request could not be completed',
  };
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}
