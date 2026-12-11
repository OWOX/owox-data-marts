import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { toast } from 'react-hot-toast';
import { ConfirmationDialog } from '../../../../shared/components/ConfirmationDialog';
import { ConnectorBuilderApiService } from '../../shared/api/connector-builder-api.service';
import { useBuilder } from '../../shared/model/hooks/useBuilder';
import { trackCustomConnectorEvent } from '../../shared/model/analytics';
import type { BuilderManifest } from '../../shared/model/manifest.types';
import {
  fetchLinkedManifest,
  LINK_INVALID_MESSAGE,
  sameManifest,
  type ManifestLink,
} from '../../shared/model/manifestLink';
import type { ImportSource } from './useManifestImport';
import {
  LinkedManifestBanner,
  LinkedManifestLoading,
  LinkedManifestSource,
} from './LinkedManifestBanner';

/**
 * Loads the manifest of an install link into the Builder. While the link loads, and until a
 * matched connector is open, `loading` is true and the Builder shows a loading view in place of the
 * form. The banner shows while the Builder holds a manifest from the link: the manifest the link
 * gave, or a version saved from it while the banner showed. Edits on top of such a manifest keep
 * the banner. Each time the Builder becomes clean (after a load, a Discard, a version switch or a
 * save), the banner shows only if the manifest it holds is one of these. Import JSON hides the
 * banner, which `dropBanner` reports.
 *
 * When the project has a custom connector with the manifest's name in any case, the Builder opens
 * that connector and asks before the manifest replaces it. The connector keeps its stored name.
 */
export function useLinkedManifest({
  link,
  id,
  onOpenConnector,
}: {
  link?: ManifestLink | 'invalid';
  id?: string;
  onOpenConnector?: (id: string) => void;
}): { banner: ReactNode; elements: ReactNode; dropBanner: () => void; loading: boolean } {
  const { state, setManifest, setManifestOrigin } = useBuilder();
  // StrictMode runs effects twice; one Builder fetches the link once.
  const started = useRef(false);
  // An answer that comes after the person left the Builder must not navigate or track.
  const mounted = useRef(false);
  // Cancels the fetch when the person leaves the Builder.
  const [leaving] = useState(() => new AbortController());
  const [loading, setLoading] = useState(typeof link === 'object');
  const [shown, setShown] = useState(false);
  // The manifest the link gave, and each manifest saved while the banner showed.
  const fromLink = useRef<BuilderManifest[]>([]);
  const seen = useRef({ saved: state.savedManifest, revision: state.manifestRevision });
  // The manifest waits until its connector is open and the person answers.
  const [pending, setPending] = useState<{ id: string; manifest: BuilderManifest }>();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // StrictMode mounts the Builder again at once. Only a real unmount cancels the fetch.
      queueMicrotask(() => {
        if (!mounted.current) leaving.abort();
      });
    };
  }, [leaving]);

  useEffect(() => {
    const before = seen.current;
    seen.current = { saved: state.savedManifest, revision: state.manifestRevision };
    if (fromLink.current.length === 0) return;
    // A save changes the saved manifest and keeps the revision; a load also replaces the manifest.
    const saved =
      state.savedManifest !== before.saved && state.manifestRevision === before.revision;
    if (shown && saved && state.savedManifest) fromLink.current.push(state.savedManifest);
    if (!state.dirty) setShown(fromLink.current.some(held => sameManifest(held, state.manifest)));
  }, [shown, state.dirty, state.manifest, state.savedManifest, state.manifestRevision]);

  const apply = useCallback(
    (manifest: BuilderManifest, from: ManifestLink) => {
      const where: ImportSource = 'link';
      fromLink.current.push(manifest);
      setManifest(manifest);
      setManifestOrigin('import');
      setShown(true);
      trackCustomConnectorEvent(
        'custom_connector_imported',
        { manifest },
        { where, result: 'success', trusted: from.trusted }
      );
    },
    [setManifest, setManifestOrigin]
  );

  useEffect(() => {
    if (started.current || !link) return;
    started.current = true;
    if (link === 'invalid') {
      toast.error(LINK_INVALID_MESSAGE);
      return;
    }
    const where: ImportSource = 'link';
    // A failed list counts as no match: the server still refuses a second connector with the name.
    const connectors = new ConnectorBuilderApiService()
      .list({ skipErrorToast: true })
      .catch(() => []);
    const fetched = fetchLinkedManifest(link, leaving.signal);
    void Promise.all([fetched, connectors])
      .then(([result, list]) => {
        if (!mounted.current) return;
        setLoading(false);
        if (!result.ok) {
          toast.error(result.error);
          trackCustomConnectorEvent(
            'custom_connector_imported',
            {},
            { where, result: 'invalid', trusted: link.trusted }
          );
          return;
        }
        // The server compares names without case, and a connector's name cannot change. A linked
        // manifest can hold any JSON value in `name`.
        const linkedName: unknown = result.manifest.name;
        const name = typeof linkedName === 'string' ? linkedName.toLowerCase() : undefined;
        const match = list.find(connector => connector.name.toLowerCase() === name);
        if (match) {
          setPending({ id: match.id, manifest: { ...result.manifest, name: match.name } });
          onOpenConnector?.(match.id);
        } else {
          apply(result.manifest, link);
        }
      })
      // fetchLinkedManifest does not reject. This keeps a defect in it from a stuck loading view.
      .catch(() => {
        if (!mounted.current) return;
        setLoading(false);
        toast.error(`Could not load the manifest from ${new URL(link.url).host}.`);
      });
  }, [link, apply, onOpenConnector, leaving]);

  const opened =
    pending && id === pending.id && state.id === pending.id && state.savedManifest
      ? pending
      : undefined;
  // A rollback can leave an older version active, and Data Marts run the active version.
  const newest = state.versions.at(-1);
  const upToDate =
    opened !== undefined &&
    sameManifest(opened.manifest, state.savedManifest) &&
    newest?.status === 'published' &&
    state.activeVersion === newest.version;

  // The matched connector opens after the answer. Until then the Builder holds an empty new form,
  // and an edit there would be lost when the connector loads.
  const busy = loading || (pending !== undefined && opened === undefined);

  useEffect(() => {
    if (!upToDate) return;
    toast.success('Already up to date');
    setPending(undefined);
  }, [upToDate]);

  let banner: ReactNode;
  if (typeof link === 'object' && busy) banner = <LinkedManifestLoading link={link} />;
  else if (typeof link === 'object' && shown) banner = <LinkedManifestBanner link={link} />;

  return {
    // Undefined, not false: the page shows the AI assistant card when there is no banner.
    banner,
    elements: typeof link === 'object' && (
      <ConfirmationDialog
        open={opened !== undefined && !upToDate}
        onOpenChange={open => {
          if (!open) setPending(undefined);
        }}
        title='Replace with the manifest from this link?'
        description={
          <div className='mt-2 space-y-2'>
            <LinkedManifestSource link={link} />
            <p>
              Nothing changes until you save or publish. Publishing makes this version active for
              the Data Marts that follow the active version, from their next run.
              {newest?.status === 'draft' && ` Save draft replaces draft v${newest.version}.`}
            </p>
          </div>
        }
        confirmLabel='Replace'
        cancelLabel='Cancel'
        variant='destructive'
        onConfirm={() => {
          if (!opened) return;
          setPending(undefined);
          apply(opened.manifest, link);
        }}
      />
    ),
    dropBanner: () => {
      setShown(false);
    },
    loading: busy,
  };
}
