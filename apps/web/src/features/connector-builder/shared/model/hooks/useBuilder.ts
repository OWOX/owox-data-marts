import { useCallback } from 'react';
import { toast } from 'react-hot-toast';
import { useBuilderContext } from '../context/useBuilderContext';
import {
  BuilderActionType,
  type BuilderState,
  type ManifestOrigin,
  type TestInputs,
} from '../context/types';
import { ConnectorBuilderApiService } from '../../api/connector-builder-api.service';
import { createEmptyManifest, createEmptyNode, type BuilderManifest } from '../manifest.types';
import { firstNonEmpty } from '../asText';
import { apiErrorMessage } from '../../../../../app/api/extract-api-error.util';
import type { StoppingReport } from '../../api/types';
import { describeApiFailure, trackCustomConnectorEvent } from '../analytics';

const STOPPING_SHOWN = 5;

/** Tells which Data Marts a new version leaves without a fitting Credential; nothing when none. */
function noticeStopping({
  stoppingDataMarts = [],
  hiddenStoppingCount = 0,
}: Partial<StoppingReport>): void {
  const shown = stoppingDataMarts.slice(0, STOPPING_SHOWN).map(({ title }) => title);
  const more = stoppingDataMarts.length - shown.length + hiddenStoppingCount;
  if (shown.length === 0 && more === 0) return;
  const rest = more === 0 ? '' : shown.length ? ` and ${more} more` : `${more} you cannot see`;
  toast(
    `These Data Marts stop until a fitting Credential is selected: ${shown.join(', ')}${rest}`,
    {
      icon: '⚠️',
      duration: 20000,
    }
  );
}

/**
 * The draft version a save from here would destroy, or null when nothing is at risk.
 *
 * `saveDraft` PUTs the manifest alone, and the server writes it into the newest DRAFT row
 * in place — it is never told which version the author opened. So reading an older version
 * to compare, tweaking it and saving replaces the newest draft's content with the older
 * one's, and there is no copy of what was there. A published newest version is not at risk:
 * that save opens a new version instead of overwriting one, which is why this narrows to
 * drafts rather than to "not the newest".
 *
 * `versions` is oldest-first (the detail endpoint orders by version ASC), the same
 * assumption `loadConnector` and the version popover already make.
 */
export function draftVersionAtRisk(
  state: Pick<BuilderState, 'versions' | 'loadedVersion'>
): number | null {
  const latest = state.versions.at(-1);
  if (latest?.status !== 'draft') return null;
  if (state.loadedVersion === null || state.loadedVersion >= latest.version) return null;
  return latest.version;
}

export function useBuilder() {
  const { state, dispatch, codeEdits } = useBuilderContext();

  /**
   * Code mode pushes typing into the builder a quarter second after the last keystroke, so an
   * action taken sooner reads the manifest from before it. Every action that sends or replaces
   * the manifest calls this first and uses what it returns: the push is a dispatch, and the
   * state this render closed over does not have it yet. Null when nothing was held back.
   */
  const flushCodeEdits = useCallback(
    (): BuilderManifest | null => codeEdits.current?.() ?? null,
    [codeEdits]
  );

  /** Whether a save would write the manifest. While Code mode is open, typing may be held back. */
  const manifestUnsaved = useCallback(
    (): boolean => state.manifest !== state.savedManifest || codeEdits.current !== null,
    [state.manifest, state.savedManifest, codeEdits]
  );

  const setPath = useCallback(
    (path: (string | number)[], value: unknown) => {
      dispatch({ type: BuilderActionType.SET_PATH, payload: { path, value } });
    },
    [dispatch]
  );

  const setManifest = useCallback(
    (next: BuilderManifest) => {
      dispatch({ type: BuilderActionType.SET_MANIFEST, payload: next });
      dispatch({ type: BuilderActionType.SET_DIRTY, payload: true });
    },
    [dispatch]
  );

  const setCodeInvalid = useCallback(
    (invalid: boolean) => {
      dispatch({ type: BuilderActionType.SET_CODE_INVALID, payload: invalid });
    },
    [dispatch]
  );

  const setSample = useCallback(
    (node: string, records: Record<string, unknown>[]) => {
      dispatch({ type: BuilderActionType.SET_SAMPLE, payload: { node, records } });
    },
    [dispatch]
  );

  const setTestInputs = useCallback(
    (inputs: Partial<TestInputs>) => {
      dispatch({ type: BuilderActionType.SET_TEST_INPUTS, payload: inputs });
    },
    [dispatch]
  );

  const credentialCreated = useCallback(() => {
    dispatch({ type: BuilderActionType.CREDENTIAL_CREATED });
  }, [dispatch]);

  const removeParameter = useCallback(
    (name: string) => {
      dispatch({ type: BuilderActionType.REMOVE_PARAMETER, payload: name });
    },
    [dispatch]
  );

  const addNode = useCallback(
    (name: string) => {
      dispatch({
        type: BuilderActionType.SET_PATH,
        payload: { path: ['nodes', name], value: createEmptyNode() },
      });
    },
    [dispatch]
  );
  const removeNode = useCallback(
    (name: string) => {
      dispatch({ type: BuilderActionType.REMOVE_NODE, payload: name });
    },
    [dispatch]
  );
  // Duplicate a node under a unique "<name>_copy" key (deep-cloned). Returns the new name.
  const cloneNode = useCallback(
    (name: string): string | null => {
      if (!(name in state.manifest.nodes)) return null;
      const src = state.manifest.nodes[name];
      let target = `${name}_copy`;
      let i = 2;
      while (target in state.manifest.nodes) target = `${name}_copy_${i++}`;
      const clone = JSON.parse(JSON.stringify(src)) as typeof src;
      dispatch({
        type: BuilderActionType.SET_PATH,
        payload: { path: ['nodes', target], value: clone },
      });
      return target;
    },
    [dispatch, state.manifest.nodes]
  );
  // Rename a node's key in place (preserving order). Returns the trimmed new name, or
  // null when it is empty, unchanged, the source is missing, or the target already exists.
  const renameNode = useCallback(
    (oldName: string, rawNew: string): string | null => {
      const newName = rawNew.trim();
      const nodes = state.manifest.nodes;
      if (!newName || newName === oldName || !(oldName in nodes) || newName in nodes) return null;
      const next: typeof nodes = {};
      for (const [k, v] of Object.entries(nodes)) next[k === oldName ? newName : k] = v;
      dispatch({ type: BuilderActionType.SET_PATH, payload: { path: ['nodes'], value: next } });
      return newName;
    },
    [dispatch, state.manifest.nodes]
  );

  const setManifestOrigin = useCallback(
    (origin: ManifestOrigin) => {
      dispatch({ type: BuilderActionType.SET_MANIFEST_ORIGIN, payload: origin });
    },
    [dispatch]
  );

  const setLogo = useCallback(
    (logo: string | null) => {
      dispatch({ type: BuilderActionType.SET_LOGO, payload: logo });
    },
    [dispatch]
  );

  const initNew = useCallback(() => {
    dispatch({ type: BuilderActionType.SET_MANIFEST, payload: createEmptyManifest() });
    dispatch({ type: BuilderActionType.MARK_LOADED, payload: null });
    dispatch({ type: BuilderActionType.SET_MANIFEST_ORIGIN, payload: 'form' });
    dispatch({
      type: BuilderActionType.SET_META,
      payload: {
        id: null,
        versions: [],
        activeVersionId: null,
        activeVersion: null,
        loadedVersion: null,
      },
    });
  }, [dispatch]);

  /** Opens a connector's version into the builder. Resolves to the error it failed with, if any. */
  const loadConnector = useCallback(
    async (id: string, version?: number): Promise<string | null> => {
      const api = new ConnectorBuilderApiService();
      try {
        const detail = await api.getById(id);
        // .at() is typed as possibly-undefined, unlike a bare index, so the
        // "no versions yet" fallback below is visible to the type checker.
        const latest = detail.versions.at(-1);
        const targetVersion = version ?? latest?.version ?? 1;
        const v = await api.getVersion(id, targetVersion);
        dispatch({ type: BuilderActionType.SET_MANIFEST, payload: v.manifest });
        dispatch({ type: BuilderActionType.MARK_LOADED, payload: detail.logo });
        dispatch({ type: BuilderActionType.SET_MANIFEST_ORIGIN, payload: 'form' });
        dispatch({
          type: BuilderActionType.SET_META,
          payload: {
            id: detail.id,
            versions: detail.versions,
            activeVersionId: detail.activeVersionId,
            activeVersion: detail.activeVersion ?? null,
            loadedVersion: targetVersion,
          },
        });
        return null;
      } catch (e) {
        const message = apiErrorMessage(e, 'Failed to load connector');
        dispatch({ type: BuilderActionType.SET_ERROR, payload: message });
        return message;
      }
    },
    [dispatch]
  );

  /**
   * `replaceNewerDraft` writes the manifest even when it is unchanged, which is what
   * "Replace & publish" promises for an older version open over a newer draft.
   */
  const persistDraft = useCallback(
    async (manifest: BuilderManifest, replaceNewerDraft = false): Promise<string | null> => {
      const api = new ConnectorBuilderApiService();
      dispatch({ type: BuilderActionType.SET_SAVING, payload: true });
      dispatch({ type: BuilderActionType.SET_ERROR, payload: null });
      // A failed read after the write is not a failed save, and a new connector has its id by
      // then, so both are tracked here rather than read back from the click-time state.
      let id = state.id;
      let written = false;
      try {
        if (!state.id) {
          const created = await api.create({
            name: manifest.name,
            title: firstNonEmpty(manifest.title, manifest.name),
            description: manifest.description,
            docUrl: manifest.docUrl,
            logo: state.logo ?? undefined,
            manifest,
          });
          id = created.id;
          written = true;
          dispatch({ type: BuilderActionType.MARK_LOGO_SAVED, payload: state.logo });
          // Commit the id before the read below, which only enriches it with version
          // metadata. create() has already taken the name, so a retry that re-POSTs it
          // 400s on the name check — dropping the id with a transient read failure leaves
          // the session holding edits it can never save anywhere.
          dispatch({
            type: BuilderActionType.SET_META,
            payload: {
              id: created.id,
              versions: [],
              activeVersionId: null,
              activeVersion: null,
              loadedVersion: null,
            },
          });
          // In the same update as the id: the id is what swaps the route from /new to /:id,
          // and create() has stored this manifest, so unless it was edited since there is
          // nothing unsaved to ask about.
          dispatch({ type: BuilderActionType.MARK_SAVED, payload: manifest });
          const detail = await api.getById(created.id);
          dispatch({
            type: BuilderActionType.SET_META,
            payload: {
              id: created.id,
              versions: detail.versions,
              activeVersionId: detail.activeVersionId,
              activeVersion: detail.activeVersion ?? null,
              loadedVersion: detail.versions[detail.versions.length - 1]?.version ?? null,
            },
          });
          dispatch({ type: BuilderActionType.MARK_SAVED, payload: manifest });
          toast.success('Connector created');
          return created.id;
        }
        const writeManifest = replaceNewerDraft || manifest !== state.savedManifest;
        if (writeManifest) await api.saveDraft(state.id, manifest);
        written = true;
        let logoError: string | null = null;
        if (state.logo !== state.savedLogo) {
          try {
            await api.updateLogo(state.id, state.logo);
            dispatch({ type: BuilderActionType.MARK_LOGO_SAVED, payload: state.logo });
          } catch (e) {
            logoError = apiErrorMessage(e, 'Failed to save the icon');
            trackCustomConnectorEvent(
              'custom_connector_error',
              { id, manifest, version: state.loadedVersion },
              { action: 'LogoSaveError', ...describeApiFailure(e) }
            );
          }
        }
        // The title, description and docs link reach the connector row, which every list and
        // picker reads, when a version is published: a draft is not theirs to show yet.
        if (writeManifest) {
          const detail = await api.getById(state.id);
          dispatch({
            type: BuilderActionType.SET_META,
            payload: {
              id: state.id,
              versions: detail.versions,
              activeVersionId: detail.activeVersionId,
              activeVersion: detail.activeVersion ?? null,
              loadedVersion: detail.versions[detail.versions.length - 1]?.version ?? null,
            },
          });
        }
        dispatch({ type: BuilderActionType.MARK_SAVED, payload: manifest });
        if (writeManifest) toast.success('Draft saved');
        else if (!logoError) toast.success('Icon saved');
        if (logoError) {
          dispatch({ type: BuilderActionType.SET_ERROR, payload: logoError });
          toast.error(`The icon was not saved: ${logoError}`);
        }
        return state.id;
      } catch (e) {
        const msg = apiErrorMessage(e, 'Failed to save');
        dispatch({ type: BuilderActionType.SET_ERROR, payload: msg });
        toast.error(msg);
        if (!written) {
          trackCustomConnectorEvent(
            'custom_connector_error',
            { id, manifest, version: state.loadedVersion },
            { action: state.id ? 'SaveError' : 'CreateError', ...describeApiFailure(e) }
          );
        }
        return null;
      } finally {
        dispatch({ type: BuilderActionType.SET_SAVING, payload: false });
      }
    },
    [dispatch, state.id, state.loadedVersion, state.logo, state.savedLogo, state.savedManifest]
  );

  const saveDraft = useCallback(
    (): Promise<string | null> => persistDraft(flushCodeEdits() ?? state.manifest),
    [persistDraft, flushCodeEdits, state.manifest]
  );

  const publish = useCallback(async (): Promise<boolean> => {
    const api = new ConnectorBuilderApiService();
    // Flagged before the save, not after it: on a never-saved connector the save is what
    // creates the connector and assigns its id, and that id is what swaps the route
    // /connectors/builder/new → /:id, which reloads the connector from the server.
    // The flag is what holds that swap back until the published version exists,
    // instead of reloading the draft under a "Published" toast (see ConnectorBuilderPage).
    dispatch({ type: BuilderActionType.SET_PUBLISHING, payload: true });
    dispatch({ type: BuilderActionType.SET_ERROR, payload: null });
    // Above the try: a first Publish creates the connector, and its failure belongs to that id.
    let id = state.id;
    let sent = state.manifest;
    let published = false;
    try {
      const typed = flushCodeEdits();
      sent = typed ?? state.manifest;
      // An older version open over a newer draft is saved over that draft first, edited or
      // not: that is what the "Replace & publish" confirmation said, and without the save the
      // publish releases the draft instead of the version on screen.
      const replaceNewerDraft = draftVersionAtRisk(state) !== null;
      id =
        !state.id || state.dirty || typed !== null || replaceNewerDraft
          ? await persistDraft(sent, replaceNewerDraft)
          : state.id;
      if (!id) return false;
      const { version, warnings, ...stopping } = await api.publish(id);
      published = true;
      trackCustomConnectorEvent(
        'custom_connector_published',
        { id, manifest: sent },
        { version, warningsCount: warnings.length }
      );
      const detail = await api.getById(id);
      dispatch({
        type: BuilderActionType.SET_META,
        payload: {
          id,
          versions: detail.versions,
          activeVersionId: detail.activeVersionId,
          activeVersion: detail.activeVersion ?? null,
          loadedVersion: detail.versions[detail.versions.length - 1]?.version ?? null,
        },
      });
      toast.success('Published');
      // Publishing does not refuse a manifest over these, chiefly a credential it could not
      // mark SECRET, so this is the only place the author learns of them.
      for (const warning of warnings) toast(warning, { id: warning, icon: '⚠️', duration: 20000 });
      noticeStopping(stopping);
      return true;
    } catch (e) {
      const msg = apiErrorMessage(e, 'Failed to publish');
      dispatch({ type: BuilderActionType.SET_ERROR, payload: msg });
      toast.error(msg);
      if (!published) {
        trackCustomConnectorEvent(
          'custom_connector_error',
          { id, manifest: sent, version: state.loadedVersion },
          { action: 'PublishError', ...describeApiFailure(e) }
        );
      }
      return false;
    } finally {
      dispatch({ type: BuilderActionType.SET_PUBLISHING, payload: false });
    }
  }, [dispatch, state, persistDraft, flushCodeEdits]);

  const softDelete = useCallback(async (): Promise<boolean> => {
    if (!state.id) return false;
    const api = new ConnectorBuilderApiService();
    try {
      await api.softDelete(state.id);
      // The edits went with the connector: nothing is left unsaved.
      dispatch({ type: BuilderActionType.SET_DIRTY, payload: false });
      toast.success('Connector deleted');
      trackCustomConnectorEvent(
        'custom_connector_deleted',
        { id: state.id, manifest: state.manifest, version: state.loadedVersion },
        { where: 'builder' }
      );
      return true;
    } catch (e) {
      const msg = apiErrorMessage(e, 'Failed to delete connector');
      dispatch({ type: BuilderActionType.SET_ERROR, payload: msg });
      toast.error(msg);
      trackCustomConnectorEvent(
        'custom_connector_error',
        { id: state.id, manifest: state.manifest, version: state.loadedVersion },
        { action: 'DeleteError', where: 'builder', ...describeApiFailure(e) }
      );
      return false;
    }
  }, [dispatch, state.id, state.manifest, state.loadedVersion]);

  const loadVersion = useCallback(
    async (version: number) => {
      if (!state.id) return;
      // Only the first open of a connector has a screen for its error; here the builder stays on
      // the version it had.
      const error = await loadConnector(state.id, version);
      if (error) toast.error(error);
    },
    [state.id, loadConnector]
  );

  const activateVersion = useCallback(
    async (version: number) => {
      if (!state.id) return;
      const api = new ConnectorBuilderApiService();
      try {
        const res = await api.activateVersion(state.id, version);
        dispatch({
          type: BuilderActionType.SET_META,
          payload: {
            id: state.id,
            versions: state.versions,
            activeVersionId: res.activeVersionId,
            activeVersion: res.activeVersion,
            loadedVersion: state.loadedVersion,
          },
        });
        toast.success(`Version ${version} is now active`);
        noticeStopping(res);
        trackCustomConnectorEvent(
          'custom_connector_version_activated',
          { id: state.id, manifest: state.manifest },
          { version, fromVersion: state.activeVersion }
        );
      } catch (e) {
        const msg = apiErrorMessage(e, 'Failed to activate version');
        dispatch({ type: BuilderActionType.SET_ERROR, payload: msg });
        toast.error(msg);
        trackCustomConnectorEvent(
          'custom_connector_error',
          { id: state.id, manifest: state.manifest },
          { action: 'ActivateError', version, ...describeApiFailure(e) }
        );
      }
    },
    [dispatch, state.id, state.versions, state.loadedVersion, state.activeVersion, state.manifest]
  );

  // Discard unsaved edits and restore the last saved state without a page reload:
  // re-fetch from the server for an existing connector, or reset to an empty manifest
  // for an unsaved one. Both paths clear the dirty flag (via SET_MANIFEST).
  const reset = useCallback(async (): Promise<void> => {
    // The version that is open, not the newest: the author discards edits, not their place.
    let error: string | null = null;
    if (state.id) error = await loadConnector(state.id, state.loadedVersion ?? undefined);
    else initNew();
    // A failed reload leaves the edits on screen, so it must not be reported as discarding them.
    if (error) toast.error(error);
    else toast.success('Changes discarded');
  }, [state.id, state.loadedVersion, loadConnector, initNew]);

  return {
    state,
    manifest: state.manifest,
    setPath,
    setManifest,
    setLogo,
    setCodeInvalid,
    setSample,
    testInputs: state.testInputs,
    setTestInputs,
    credentialsRevision: state.credentialsRevision,
    credentialCreated,
    removeParameter,
    addNode,
    removeNode,
    cloneNode,
    renameNode,
    initNew,
    loadConnector,
    setManifestOrigin,
    flushCodeEdits,
    manifestUnsaved,
    loadVersion,
    activateVersion,
    saveDraft,
    publish,
    softDelete,
    reset,
  };
}
