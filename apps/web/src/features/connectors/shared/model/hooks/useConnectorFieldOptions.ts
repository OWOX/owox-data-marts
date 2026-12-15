import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ConnectorApiService } from '../../api/connector-api.service';
import { extractApiError } from '../../../../../app/api';
import { DataMartContext } from '../../../../data-marts/edit/model/context/context';
import type { ConnectorFieldOptionResponseApiDto } from '../../api/types/response';
import {
  areDynamicOptionDependenciesReady,
  getDynamicOptionsDependencyKey,
  type DynamicOptionsWaitRules,
} from '../../utils/dynamic-options.utils';

export const DYNAMIC_OPTIONS_DEBOUNCE_MS = 400;

/** The pause before the one more try after a refusal that a moment can clear. */
export const DYNAMIC_OPTIONS_RETRY_MS = 2000;

/** A full test slot or a Credential busy with another request: both clear in a moment. */
const RETRYABLE_CODES: ReadonlySet<string> = new Set([
  'CONNECTOR_TEST_CONCURRENCY_LIMIT',
  'SOURCE_CREDENTIAL_BUSY',
]);

const errorKindOf = (error: unknown): ConnectorFieldOptionsErrorKind =>
  RETRYABLE_CODES.has(extractApiError(error).code ?? '') ? 'retryable' : 'other';

/** Runs the requests given to it one at a time, in order. */
export type RequestQueue = <T>(run: () => Promise<T>) => Promise<T>;

export function createRequestQueue(): RequestQueue {
  let tail: Promise<unknown> = Promise.resolve();
  return run => {
    const result = tail.then(run);
    tail = result.catch(() => undefined);
    return result;
  };
}

interface UseConnectorFieldOptionsParams {
  connectorName: string;
  field: string;
  configuration: Record<string, unknown>;
  dependsOn?: string[];
  waitFor?: DynamicOptionsWaitRules;
  /** A custom connector's pinned version: the request sends it, and a change reloads the list. */
  version?: number;
  /** Shared by the lists of one form that must not load at the same time. */
  queue?: RequestQueue;
}

export type ConnectorFieldOptionsStatus = 'waiting' | 'loading' | 'loaded' | 'error';

export type ConnectorFieldOptionsErrorKind = 'retryable' | 'other';

export interface ConnectorFieldOptionsState {
  status: ConnectorFieldOptionsStatus;
  options: ConnectorFieldOptionResponseApiDto[];
  /** The source has more values than the list holds. */
  truncated: boolean;
  error: string | null;
  errorKind: ConnectorFieldOptionsErrorKind | null;
  /** Dependency key the current `options` were loaded for. */
  loadedKey: string | null;
  reload: () => void;
}

/**
 * Loads the allowed values of a DYNAMIC_OPTIONS configuration field from the
 * backend once every field it waits for is filled. Reloads only when its
 * dependencies change, debounces typing, and drops stale responses.
 */
export function useConnectorFieldOptions({
  connectorName,
  field,
  configuration,
  dependsOn,
  waitFor,
  version,
  queue,
}: UseConnectorFieldOptionsParams): ConnectorFieldOptionsState {
  const dataMartId = useContext(DataMartContext)?.dataMart?.id;
  const dependencyKey = getDynamicOptionsDependencyKey(configuration, dependsOn, version);
  const dependenciesReady = areDynamicOptionDependenciesReady(configuration, dependsOn, waitFor);

  const [status, setStatus] = useState<ConnectorFieldOptionsStatus>('waiting');
  const [options, setOptions] = useState<ConnectorFieldOptionResponseApiDto[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<ConnectorFieldOptionsErrorKind | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const requestIdRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const configurationRef = useRef(configuration);
  configurationRef.current = configuration;

  const reload = useCallback(() => {
    setReloadToken(token => token + 1);
  }, []);

  useEffect(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;

    if (!dependenciesReady) {
      requestIdRef.current += 1;
      setStatus('waiting');
      setOptions([]);
      setTruncated(false);
      setError(null);
      setErrorKind(null);
      setLoadedKey(null);
      return;
    }

    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    setStatus('loading');
    setError(null);
    setErrorKind(null);

    const timeout = setTimeout(() => {
      const abortController = new AbortController();
      abortControllerRef.current = abortController;
      const { signal } = abortController;

      const send = () => {
        // A queued request may wait past its list's next change.
        signal.throwIfAborted();
        return new ConnectorApiService().previewConnectorFieldOptions(
          connectorName,
          field,
          configurationRef.current,
          {
            signal,
            // The field renders the failure inline; a background lookup must not
            // toast or flash the global loading indicator while the user types.
            skipErrorToast: true,
            skipLoadingIndicator: true,
          },
          dataMartId,
          version
        );
      };
      const load = async () => {
        try {
          return await send();
        } catch (requestError) {
          if (signal.aborted || errorKindOf(requestError) !== 'retryable') throw requestError;
          await new Promise<void>(resolve => {
            const retryTimeout = setTimeout(resolve, DYNAMIC_OPTIONS_RETRY_MS);
            signal.addEventListener(
              'abort',
              () => {
                clearTimeout(retryTimeout);
                resolve();
              },
              { once: true }
            );
          });
          return send();
        }
      };

      void (queue ? queue(load) : load())
        .then(response => {
          if (requestId !== requestIdRef.current) return;
          setOptions(response.options);
          setTruncated(response.truncated);
          setLoadedKey(dependencyKey);
          setStatus('loaded');
        })
        .catch((requestError: unknown) => {
          if (requestId !== requestIdRef.current || signal.aborted) return;
          setOptions([]);
          setTruncated(false);
          setLoadedKey(null);
          setError(
            extractApiError(requestError).message ??
              (requestError instanceof Error ? requestError.message : 'Unknown error')
          );
          setErrorKind(errorKindOf(requestError));
          setStatus('error');
        })
        .finally(() => {
          if (requestId === requestIdRef.current) {
            abortControllerRef.current = null;
          }
        });
    }, DYNAMIC_OPTIONS_DEBOUNCE_MS);

    return () => {
      clearTimeout(timeout);
    };
    // `configuration` is intentionally read through a ref: only the dependency
    // values (folded into `dependencyKey`) may trigger a new request.
  }, [
    connectorName,
    field,
    dependencyKey,
    dependenciesReady,
    reloadToken,
    dataMartId,
    version,
    queue,
  ]);

  useEffect(
    () => () => {
      requestIdRef.current += 1;
      abortControllerRef.current?.abort();
    },
    []
  );

  return { status, options, truncated, error, errorKind, loadedKey, reload };
}
