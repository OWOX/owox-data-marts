import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AxiosError } from 'axios';
import { useEffect, useRef, useState } from 'react';
import { apiErrorMessage } from '../../app/api/extract-api-error.util';
import { ConnectorBuilderApiService } from '../connector-builder/shared/api/connector-builder-api.service';
import { useProjectId } from '../../shared/hooks';
import { useAuth } from '../idp';
import { credentialSetupService } from './credential-setup.service';
import type {
  CreateCredentialRequest,
  Credential,
  CredentialSetup,
  UpdateCredentialRequest,
} from './types';
import {
  useCredential,
  useCredentialActions,
  useCredentialDefinitions,
  useGoogleOAuthSettings,
} from './useCredentials';

/**
 * `connectorId` names the custom connector that the Credential is for: a new Credential takes its
 * hosts and key fields, and both modes warn when it sends the keys over plain HTTP.
 */
export function useCredentialSetup(setupId: string, connectorId: string | null = null) {
  const projectId = useProjectId();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const queryKey = ['credential-setup', projectId, user?.id, setupId];
  const storageKey = `credential-setup:${projectId}:${user?.id}:${setupId}`;
  const [savedCredentialId, setSavedCredentialId] = useState(() => readSavedId(storageKey));
  const savedIdRef = useRef(savedCredentialId);
  const mounted = useRef(true);
  const busyRef = useRef(false);
  const [operation, setOperation] = useState<'saving' | 'completing' | 'cancelling' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const actions = useCredentialActions({ skipErrorToast: true });

  const query = useQuery({
    queryKey,
    queryFn: async () => {
      try {
        return await credentialSetupService.getById(setupId);
      } catch (error) {
        const cached = queryClient.getQueryData<CredentialSetup>(queryKey);
        // The cleanup deletes an expired setup; while the row exists, the server reports it as expired.
        // Only a 404 means the server cannot answer: other failures keep the form for a retry.
        if (
          (error as AxiosError).response?.status === 404 &&
          cached?.status === 'pending' &&
          Date.parse(cached.expiresAt) <= Date.now()
        ) {
          return { ...cached, status: 'expired' as const };
        }
        throw error;
      }
    },
    enabled: Boolean(projectId && setupId),
    retry: false,
    refetchOnWindowFocus: current => !current.state.error,
    refetchOnReconnect: current => !current.state.error,
    // Keep input after a failed read, and require an explicit retry before polling resumes.
    refetchInterval: current =>
      current.state.data?.status === 'pending' && !current.state.error ? 5_000 : false,
  });
  const setup = query.data;
  const needsForm = setup?.status === 'pending' && !savedCredentialId;
  const definitionsQuery = useCredentialDefinitions();
  const credentialQuery = useCredential(
    needsForm && setup.mode === 'update' ? setup.credentialId : null
  );
  const definition =
    setup?.mode === 'update'
      ? credentialQuery.credential?.definition
      : definitionsQuery.definitions.find(item => item.id === setup?.definitionId);
  const prefillQuery = useQuery({
    queryKey: ['credential-setup-prefill', projectId, setupId, connectorId],
    queryFn: () => readCustomConnector(connectorId ?? ''),
    enabled: Boolean(connectorId && needsForm && definition?.auth?.type === 'custom-connector'),
    retry: false,
    staleTime: Infinity,
    // After a failed read, a new one would show "Loading" and drop the form with its typed keys.
    refetchOnReconnect: false,
  });
  const oauthSettingsQuery = useGoogleOAuthSettings(
    definition?.auth?.type === 'oauth' ? definition.auth.client : undefined
  );
  const needsOAuthSettings =
    needsForm &&
    (definition?.auth?.type === 'oauth' ||
      (setup.mode === 'create' &&
        !setup.definitionId &&
        definitionsQuery.definitions.some(item => item.auth?.type === 'oauth')));

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (setup?.status === 'completed' && setup.credentialId === savedIdRef.current)
      storeSavedId(storageKey, null);
    else if (setup && setup.status !== 'pending') setSavedCredentialId(savedIdRef.current);
  }, [setup, storageKey]);

  const currentSetup = () => queryClient.getQueryData<CredentialSetup>(queryKey);
  const isSetupVerified = () => queryClient.getQueryState(queryKey)?.status === 'success';
  const rememberSavedId = (id: string) => {
    savedIdRef.current = id;
    if (mounted.current) setSavedCredentialId(id);
    storeSavedId(storageKey, id);
  };

  const recordOAuthSave = (id: string, interrupted: boolean) => {
    savedIdRef.current = id;
    storeSavedId(storageKey, id);
    // Keep any provider finish step mounted; recovery never invokes a stale completion callback.
    if (
      mounted.current &&
      (interrupted || !isSetupVerified() || currentSetup()?.status !== 'pending')
    ) {
      setSavedCredentialId(id);
    }
  };

  const completeSaved = async (credentialId: string) => {
    rememberSavedId(credentialId);
    if (!mounted.current || !isSetupVerified() || currentSetup()?.status !== 'pending') return;
    setOperation('completing');
    try {
      const completed = await credentialSetupService.complete(setupId, credentialId);
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, completed);
      if (completed.status === 'completed' && completed.credentialId === credentialId)
        storeSavedId(storageKey, null);
    } catch {
      setActionError('OWOX saved your Credential but could not complete setup. Retry completion.');
      // Completion can fail if another tab cancelled setup or the request expired.
      await query.refetch();
    }
  };

  const retryCompletion = async () => {
    if (
      !mounted.current ||
      busyRef.current ||
      !isSetupVerified() ||
      !savedIdRef.current ||
      currentSetup()?.status !== 'pending'
    )
      return;
    busyRef.current = true;
    setActionError(null);
    try {
      await completeSaved(savedIdRef.current);
    } finally {
      busyRef.current = false;
      setOperation(null);
    }
  };

  const save = async (input: CreateCredentialRequest | UpdateCredentialRequest) => {
    const current = currentSetup();
    if (busyRef.current || !isSetupVerified() || current?.status !== 'pending') return;
    if (savedIdRef.current) return retryCompletion();
    busyRef.current = true;
    setOperation('saving');
    setActionError(null);
    try {
      const saved =
        current.mode === 'update' && current.credentialId
          ? await actions.update({
              id: current.credentialId,
              input: input as UpdateCredentialRequest,
            })
          : await actions.create(input as CreateCredentialRequest);
      await completeSaved(saved.id);
    } catch (error) {
      setActionError(apiErrorMessage(error, 'OWOX could not save the Credential. Try again.'));
    } finally {
      busyRef.current = false;
      setOperation(null);
    }
  };

  const onOAuthConnected = async (saved: Credential) => {
    if (!mounted.current || currentSetup()?.status !== 'pending') return;
    // The OAuth flow already saved the Credential. Use only its ID to complete setup.
    rememberSavedId(saved.id);
    await retryCompletion();
  };

  const cancel = async () => {
    if (busyRef.current || currentSetup()?.status !== 'pending') return;
    busyRef.current = true;
    setOperation('cancelling');
    setActionError(null);
    try {
      const cancelled = await credentialSetupService.cancel(setupId);
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, cancelled);
    } catch {
      setActionError('OWOX could not cancel setup. Try again.');
      await query.refetch();
    } finally {
      busyRef.current = false;
      setOperation(null);
    }
  };

  const retryLoad = async () => {
    await Promise.all([
      query.refetch(),
      definitionsQuery.refetch(),
      oauthSettingsQuery.refetch(),
      ...(needsForm && setup.mode === 'update' && setup.credentialId
        ? [credentialQuery.refetch()]
        : []),
    ]);
  };

  return {
    setup,
    setupNotFound:
      query.isLoadingError && (query.error as AxiosError | null)?.response?.status === 404,
    credential: credentialQuery.credential,
    definitions: definitionsQuery.definitions,
    definition,
    oauthAvailable: oauthSettingsQuery.available,
    verificationError: setup?.status === 'pending' && query.isRefetchError ? query.error : null,
    isVerifying: query.isFetching,
    isLoading:
      query.isPending ||
      (needsForm &&
        (definitionsQuery.isLoading ||
          (setup.mode === 'update' && Boolean(setup.credentialId) && credentialQuery.isLoading))) ||
      (needsOAuthSettings && oauthSettingsQuery.isPending) ||
      // Without the prefill, the form opens empty.
      prefillQuery.isLoading,
    customConnectorPrefill: prefillQuery.data?.prefill,
    plainHttpHosts: prefillQuery.data?.plainHttpHosts ?? [],
    customConnectorReadFailed: prefillQuery.isError,
    // A temporary background error must not remove the form and its unsaved secrets.
    loadError:
      (query.isLoadingError ? query.error : null) ??
      (needsForm
        ? ((definitionsQuery.isLoadingError ? definitionsQuery.error : null) ??
          credentialQuery.error)
        : null) ??
      (needsOAuthSettings && oauthSettingsQuery.isLoadingError ? oauthSettingsQuery.error : null),
    savedCredentialId,
    operation,
    actionError,
    save,
    recordOAuthSave,
    onOAuthConnected,
    retryCompletion,
    cancel,
    retryLoad,
  };
}

/**
 * What the connector's newest draft, else its active version, needs from a Credential, and the
 * plain HTTP hosts of both: a test runs the draft, and a Data Mart runs the active version.
 */
async function readCustomConnector(connectorId: string) {
  const api = new ConnectorBuilderApiService();
  // The page says when the read fails; a toast would repeat it.
  const quiet = { skipErrorToast: true };
  const connector = await api.getById(connectorId, quiet);
  const draft = [...connector.versions].reverse().find(item => item.status === 'draft')?.version;
  const versions = [draft, connector.activeVersion].filter(version => version != null);
  if (versions.length === 0) return null;
  const requirements = await Promise.all(
    versions.map(async version => {
      const { manifest } = await api.getVersion(connector.id, version, quiet);
      return api.credentialRequirement({ manifest });
    })
  );
  const { hosts, fieldList, selectionParameter } = requirements[0];
  return {
    // A selective authentication keys the branch a configuration picks, so the user lists its fields.
    prefill:
      fieldList.length > 0 && selectionParameter === undefined ? { hosts, fieldList } : undefined,
    plainHttpHosts: [...new Set(requirements.flatMap(item => item.plainHttpHosts ?? []))],
  };
}

function readSavedId(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function storeSavedId(key: string, id: string | null): void {
  try {
    if (id) sessionStorage.setItem(key, id);
    else sessionStorage.removeItem(key);
  } catch {
    // The saved ID remains in memory if session storage is blocked.
  }
}
