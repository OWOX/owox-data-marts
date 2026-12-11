import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Upload } from 'lucide-react';
import { Button } from '@owox/ui/components/button';
import { BuilderProvider } from '../shared/model/context/BuilderProvider';
import { useBuilder } from '../shared/model/hooks/useBuilder';
import { BuilderTopBar } from './components/BuilderTopBar';
import { BuilderModeTabs } from './components/BuilderModeTabs';
import { BuilderNavRail, type BuilderSelection } from './components/BuilderNavRail';
import { GeneralEditor } from './components/GeneralEditor';
import { ParametersEditor } from './components/ParametersEditor';
import { AuthenticationEditor } from './components/AuthenticationEditor';
import { NodeEditor } from './components/node/NodeEditor';
import { NodeEditorBoundary } from './components/node/NodeEditorBoundary';
import { ResultsDock } from './components/ResultsDock';
import { CodeModeEditor } from './components/CodeModeEditor';
import { useManifestImport } from './components/useManifestImport';
import { useLinkedManifest } from './components/useLinkedManifest';
import { ConfirmationDialog } from '../../../shared/components/ConfirmationDialog';
import { CardSkeleton } from '../../../shared/components/CardSkeleton';
import { trackCustomConnectorEvent } from '../shared/model/analytics';
import type { BuilderTestPrefill } from '../shared/model/testLink';
import type { ManifestLink } from '../shared/model/manifestLink';

/** Where the author came to the builder from, for analytics. */
export type BuilderEntryPoint = 'connectors_list' | 'data_mart_wizard';

function BuilderCenter({
  selection,
  onSelect,
}: {
  selection: BuilderSelection;
  onSelect: (s: BuilderSelection) => void;
}) {
  const { manifest } = useBuilder();
  let content;
  if (selection.kind === 'node' && selection.name in manifest.nodes) {
    // Only the node pane is wrapped: the top bar, the nav rail and the Builder/Code switch
    // are mounted above this and stay usable, so a node the form cannot render is still
    // repairable in Code mode.
    content = (
      <NodeEditorBoundary nodeName={selection.name}>
        <NodeEditor
          // Remount on every node switch. Parts of the node pane are uncontrolled
          // (`defaultValue` on the path inputs, which cannot be controlled while a
          // half-typed value has nothing to persist to), and PaginationEditor reads the
          // stop-condition path back out of the DOM to write it atomically with `equals`.
          // Updating in place would leave the previous node's DOM values in those inputs
          // and let one node's path be written into another's manifest.
          key={selection.name}
          nodeName={selection.name}
          onRemoved={() => {
            const remaining = Object.keys(manifest.nodes).filter(n => n !== selection.name);
            onSelect(
              remaining[0]
                ? { kind: 'node', name: remaining[0] }
                : { kind: 'global', section: 'general' }
            );
          }}
          onRenamed={newName => {
            onSelect({ kind: 'node', name: newName });
          }}
          onCloned={newName => {
            onSelect({ kind: 'node', name: newName });
          }}
        />
      </NodeEditorBoundary>
    );
  } else if (selection.kind === 'global' && selection.section === 'parameters') {
    content = <ParametersEditor />;
  } else if (selection.kind === 'global' && selection.section === 'authentication') {
    content = <AuthenticationEditor />;
  } else {
    content = <GeneralEditor />;
  }
  // The editor blocks sit on muted CollapsibleCards; force form controls to a solid white
  // surface so transparent inputs/selects/textarea don't read as grey through the card.
  return (
    <div
      data-testid='builder-center'
      className='[&_[data-slot=select-trigger]]:bg-card [&_input]:bg-card [&_textarea]:bg-card'
    >
      {content}
    </div>
  );
}

function BuilderShell({
  id,
  entryPoint,
  testPrefill,
  onBack,
  onDeleted,
  onCreated,
  onDirtyChange,
  promo,
  manifestLink,
  onOpenConnector,
}: {
  id?: string;
  entryPoint?: BuilderEntryPoint;
  testPrefill?: BuilderTestPrefill;
  onBack?: () => void;
  onDeleted?: () => void;
  onCreated?: (id: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
  /** Shown above the form in Builder mode, once the loaded connector matches `id`. */
  promo?: ReactNode;
  manifestLink?: ManifestLink | 'invalid';
  onOpenConnector?: (id: string) => void;
}) {
  const { state, manifest, addNode, cloneNode, initNew, loadConnector, setCodeInvalid } =
    useBuilder();
  const [selection, setSelection] = useState<BuilderSelection>({
    kind: 'global',
    section: 'general',
  });
  const [dockOpen, setDockOpen] = useState(Boolean(testPrefill));
  const [mode, setMode] = useState<'builder' | 'code'>('builder');
  const [confirmDropCode, setConfirmDropCode] = useState(false);
  const announcedCreate = useRef(false);
  const trackedOpen = useRef(false);
  const trackedCreate = useRef(false);
  const showedPrefilledNode = useRef(false);

  const switchMode = (next: 'builder' | 'code') => {
    if (next === mode) return;
    setMode(next);
    trackCustomConnectorEvent(
      'custom_connector_mode_switched',
      { id: state.id, manifest, version: state.loadedVersion },
      { to: next }
    );
  };

  // Leaving Code mode unmounts the editor, and its buffer with it. Anything that parsed is
  // pushed on the way out, so the only thing at stake is text that does not — which is
  // exactly what the author is in the middle of fixing. Ask rather than drop it silently.
  const requestMode = (next: 'builder' | 'code') => {
    if (next === 'builder' && state.codeInvalid) setConfirmDropCode(true);
    else switchMode(next);
  };

  useEffect(() => {
    if (id) void loadConnector(id);
    else initNew();
  }, [id, initNew, loadConnector]);

  // Declared after the load effect, so initNew cannot clear the linked manifest.
  const linkedManifest = useLinkedManifest({ link: manifestLink, id, onOpenConnector });
  // An imported file replaces the linked manifest, so the banner no longer names its source.
  const manifestImport = useManifestImport(linkedManifest.dropBanner);

  // A test link from an AI assistant opens on its node once the connector has loaded.
  useEffect(() => {
    if (
      showedPrefilledNode.current ||
      !testPrefill ||
      !Object.keys(manifest.nodes).includes(testPrefill.node)
    )
      return;
    showedPrefilledNode.current = true;
    setSelection({ kind: 'node', name: testPrefill.node });
  }, [testPrefill, manifest.nodes]);

  // Once per visit, and for an existing connector only after it has loaded, so the event names it.
  useEffect(() => {
    if (trackedOpen.current || (id && state.id !== id)) return;
    trackedOpen.current = true;
    trackCustomConnectorEvent(
      'custom_connector_builder_opened',
      { id: state.id, manifest, version: state.loadedVersion },
      { mode: id ? 'edit' : 'new', entryPoint: entryPoint ?? 'direct' }
    );
  }, [id, state.id, state.loadedVersion, manifest, entryPoint]);

  useEffect(() => {
    if (id || !state.id || trackedCreate.current) return;
    trackedCreate.current = true;
    trackCustomConnectorEvent(
      'custom_connector_created',
      { id: state.id, manifest, version: state.loadedVersion },
      { origin: state.manifestOrigin }
    );
  }, [id, state.id, state.loadedVersion, state.manifestOrigin, manifest]);

  // Report unsaved edits to the route, which is where navigation can be held back
  // (`useBlocker` needs a data router, and this component is also rendered standalone).
  //
  // Declared BEFORE the onCreated effect on purpose: the save that creates a connector
  // clears `dirty` and assigns the id in the same commit, and the route navigates from
  // within onCreated. Effects run in declaration order, so reporting the cleared flag
  // first is what stops that navigation being mistaken for leaving unsaved work.
  useEffect(() => {
    onDirtyChange?.(state.dirty);
  }, [state.dirty, onDirtyChange]);

  // First successful "Save draft" on a brand-new connector assigns an id. Hand it
  // back so the page can swap /connectors/builder/new → /connectors/builder/:id.
  //
  // Held back while a publish is in flight. Publish on a never-saved connector creates it
  // first, so the id arrives mid-publish — and announcing it there hands this page the id,
  // which reloads the connector before the publish has landed: the author would be shown
  // the draft under a "Published" toast.
  useEffect(() => {
    if (!id && state.id && !state.publishing && !announcedCreate.current) {
      announcedCreate.current = true;
      onCreated?.(state.id);
    }
  }, [id, state.id, state.publishing, onCreated]);

  const handleAddNode = (name: string) => {
    addNode(name);
    setSelection({ kind: 'node', name });
  };
  const handleCloneNode = (name: string) => {
    const cloned = cloneNode(name);
    if (cloned) setSelection({ kind: 'node', name: cloned });
  };
  const selectedNode = selection.kind === 'node' ? selection.name : undefined;

  // Opening an existing connector failed. The builder would be empty, and a Save from it
  // creates a second connector, so there is nothing to edit until it opens.
  if (id && !state.id && state.error) {
    return (
      <div
        className='flex h-full items-center justify-center p-8'
        data-testid='builder-load-failed'
      >
        <div className='bg-card flex max-w-[460px] flex-col items-start gap-3 rounded-[10px] border p-[18px]'>
          <h3 className='text-foreground text-base font-medium'>
            This connector could not be opened
          </h3>
          <p className='text-muted-foreground text-[13px] leading-relaxed'>{state.error}</p>
          <div className='flex gap-2'>
            <Button
              variant='outline'
              className='h-[34px]'
              onClick={() => {
                void loadConnector(id);
              }}
            >
              Try again
            </Button>
            {onBack && (
              <Button variant='ghost' className='h-[34px]' onClick={onBack}>
                Back
              </Button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    // Pin the shell to the (relative) sidebar inset so it fills exactly the
    // available area and never grows the document — the inner panes scroll on
    // their own. Anchoring to 100dvh let the page scroll past the viewport.
    <div className='bg-muted/30 absolute inset-0 flex flex-col overflow-hidden'>
      <BuilderTopBar
        onToggleTest={() => {
          setDockOpen(v => !v);
        }}
        onImportJson={() => {
          manifestImport.openFilePicker('menu');
        }}
        onBack={onBack}
        onDeleted={onDeleted}
        loading={linkedManifest.loading}
      />

      {/* Body: left config column + work area (form region above results dock) */}
      <div className='flex min-h-0 flex-1'>
        {/* While a linked manifest loads, nothing here can change the manifest it replaces. */}
        {mode === 'builder' && !linkedManifest.loading && (
          <div className='flex w-[236px] shrink-0 flex-col border-r'>
            {/* Builder / Code switch sits above the configuration tree */}
            <BuilderModeTabs mode={mode} onSetMode={requestMode} />
            <div className='min-h-0 flex-1 overflow-y-auto'>
              <BuilderNavRail
                manifest={manifest}
                selection={selection}
                onSelect={setSelection}
                onAddNode={handleAddNode}
                onCloneNode={handleCloneNode}
              />
            </div>
          </div>
        )}

        <div className='flex min-h-0 min-w-0 flex-1 flex-col'>
          {mode === 'builder' ? (
            <div className='min-h-0 flex-1 overflow-y-auto' data-testid='builder-scroll-pane'>
              {(!id || state.id === id) && (linkedManifest.banner ?? promo)}
              {linkedManifest.loading ? (
                <div className='px-6 py-[18px]'>
                  <CardSkeleton />
                </div>
              ) : (
                <BuilderCenter
                  // Remounted when the whole manifest is replaced: inputs that read it only on
                  // mount would otherwise keep, and on the next keystroke write back, what was
                  // discarded.
                  key={state.manifestRevision}
                  selection={selection}
                  onSelect={setSelection}
                />
              )}
            </div>
          ) : (
            <div className='flex min-h-0 flex-1 flex-col'>
              {/* In Code mode the switch heads the editor column so it stays reachable */}
              <BuilderModeTabs
                mode={mode}
                onSetMode={requestMode}
                actions={
                  <Button
                    variant='outline'
                    size='sm'
                    className='h-7 gap-1.5'
                    onClick={() => {
                      manifestImport.openFilePicker('code_tab');
                    }}
                    data-testid='codeImportJson'
                  >
                    <Upload className='h-3.5 w-3.5' />
                    Import JSON
                  </Button>
                }
              />
              <div className='min-h-0 flex-1'>
                <CodeModeEditor />
              </div>
            </div>
          )}

          <ResultsDock
            selectedNode={selectedNode}
            prefill={testPrefill}
            open={dockOpen}
            onToggleOpen={() => {
              setDockOpen(v => !v);
            }}
          />
        </div>
      </div>

      {manifestImport.elements}
      {linkedManifest.elements}

      <ConfirmationDialog
        open={confirmDropCode}
        onOpenChange={open => {
          if (!open) setConfirmDropCode(false);
        }}
        title='Discard the invalid JSON?'
        description={
          <p className='mt-2'>
            The JSON in Code mode doesn't parse, so it can't be applied. Switching to the Builder
            discards everything typed since it was last valid.
          </p>
        }
        confirmLabel='Discard & switch'
        cancelLabel='Cancel'
        variant='destructive'
        onConfirm={() => {
          setConfirmDropCode(false);
          setCodeInvalid(false);
          switchMode('builder');
        }}
      />
    </div>
  );
}

export function ConnectorBuilderPage({
  id,
  entryPoint,
  testPrefill,
  onBack,
  onDeleted,
  onCreated,
  onDirtyChange,
  promo,
  manifestLink,
  onOpenConnector,
}: {
  id?: string;
  entryPoint?: BuilderEntryPoint;
  testPrefill?: BuilderTestPrefill;
  onBack?: () => void;
  onDeleted?: () => void;
  onCreated?: (id: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
  promo?: ReactNode;
  manifestLink?: ManifestLink | 'invalid';
  onOpenConnector?: (id: string) => void;
}) {
  return (
    <BuilderProvider>
      <BuilderShell
        id={id}
        entryPoint={entryPoint}
        testPrefill={testPrefill}
        onBack={onBack}
        onDeleted={onDeleted}
        onCreated={onCreated}
        onDirtyChange={onDirtyChange}
        promo={promo}
        manifestLink={manifestLink}
        onOpenConnector={onOpenConnector}
      />
    </BuilderProvider>
  );
}
