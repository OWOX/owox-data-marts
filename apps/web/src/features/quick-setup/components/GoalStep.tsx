import { useEffect, useReducer, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArchiveRestore,
  CodeIcon,
  DatabaseIcon,
  Loader2,
  Plug,
  Plus,
  Sparkles,
  Table2,
  TriangleAlert,
  Info,
} from 'lucide-react';
import { Alert, AlertDescription } from '@owox/ui/components/alert';
import { Button } from '@owox/ui/components/button';
import {
  AppWizardGrid,
  AppWizardGridItem,
  AppWizardStepItemOneOf,
  AppWizardStepLoading,
  AppWizardStepSection,
} from '@owox/ui/components/common/wizard';
import { apiErrorMessage } from '../../../app/api/extract-api-error.util';
import { ConfirmationDialog } from '../../../shared/components/ConfirmationDialog';
import {
  FacebookAdsIcon,
  GoogleAdsIcon,
  GoogleSheetsIcon,
  LinkedInAdsIcon,
  TikTokAdsIcon,
  AwsRedshiftIcon,
  type AppIcon,
} from '../../../shared/icons';
import { ConnectorContextProvider } from '../../connectors/shared/model/context';
import { useConnector } from '../../connectors/shared/model/hooks/useConnector';
import { getBrowserTimezone } from '../../data-marts/scheduled-triggers/utils/schedule-utils';
import type { OwoxStorageLocation } from '../../data-storage/shared/api/types/response/data-storage.response.dto';
import { DataStorageStatus } from '../../data-storage/shared/model/types';
import { DataStorageType } from '../../data-storage/shared/model/types/data-storage-type.enum';
import { DataStorageTypeModel } from '../../data-storage/shared/types/data-storage-type.model';
import {
  DataStorageHealthStatus,
  invalidateDataStorageHealthStatus,
} from '../../data-storage/shared/services/data-storage-health-status.service';
import type { QuickSetupApi } from '../model/api';
import { executeGoalChange, planGoalChange } from '../model/draft';
import { createOwoxStorage, owoxLocationFor } from '../model/owox-storage';
import {
  definitionKinds,
  NEW_OWOX_STORAGE,
  rememberStorage,
  useProjectStorages,
  type StorageChoice,
} from '../model/project-storages';
import {
  hintSourcesFor,
  markSiteHintUsed,
  readSetupHint,
  sameConnector,
  type SetupHint,
} from '../model/setup-hint';
import type { QuickSetupStore } from '../model/state';
import { isAiKind, type DestinationKind, type QuickSetupGoal } from '../model/types';
import {
  ConnectorLogo,
  DestinationFan,
  DestinationLogos,
  destinationOf,
  EntitySectionTitle,
  NO_DESTINATION,
  OK,
  PipelineArrow,
  PipelineSlot,
  SETTING_UP,
  StorageIcon,
  StorageItem,
  storageTitle,
  type GoalFocus,
  type PipelineSlotKey,
  useDestinationChoices,
} from './pipeline';
import { AddStorage, StorageSettings } from './storages';

type Source = 'connector' | 'existing';
type Slot = PipelineSlotKey;

const POPULAR_CONNECTORS = [
  { name: 'Facebook Ads', icon: FacebookAdsIcon },
  { name: 'Google Ads', icon: GoogleAdsIcon },
  { name: 'TikTok Ads', icon: TikTokAdsIcon },
  { name: 'LinkedIn Ads', icon: LinkedInAdsIcon },
  { name: 'Google Sheets', icon: GoogleSheetsIcon },
];

/** What a source can be, for a card with none chosen yet: services and warehouses alike */
const SOURCE_LOGOS = [
  { name: 'Facebook Ads', icon: FacebookAdsIcon },
  { name: 'TikTok Ads', icon: TikTokAdsIcon },
  { name: 'LinkedIn Ads', icon: LinkedInAdsIcon },
  { name: 'AWS Redshift', icon: AwsRedshiftIcon },
];

// Two kinds a newcomer tells apart: data from a service, or data already in a warehouse.
// Table or SQL is decided in the next step, where the storage's own naming applies.
const SOURCE_KINDS: {
  kind: Source;
  title: string;
  icon: AppIcon;
  logos: { name: string; icon: AppIcon }[];
  more: boolean;
}[] = [
  { kind: 'connector', title: 'Connector', icon: Plug, logos: POPULAR_CONNECTORS, more: true },
  {
    kind: 'existing',
    title: 'Existing data',
    icon: Table2,
    logos: DataStorageTypeModel.getAllTypes()
      .filter(t => t.status === DataStorageStatus.ACTIVE)
      .map(t => ({ name: t.displayName, icon: t.icon })),
    more: false,
  },
];

/** Storage types the setup creates for a user who came for one; DuckDB runs only where it is enabled */
const CREATABLE: (string | undefined)[] = DataStorageTypeModel.getAllTypes()
  .filter(t => t.status === DataStorageStatus.ACTIVE && t.type !== DataStorageType.DUCKDB)
  .map(t => t.type);

interface GoalStepProps {
  api: QuickSetupApi;
  store: QuickSetupStore;
  projectId: string;
  /** The hint is what the goal started from, empty when it started from none */
  onDone: (storageType: DataStorageType, hint: SetupHint) => void;
  /** The card the user clicked on the done goal: its choice opens first */
  focus?: GoalFocus;
}

export function GoalStep(props: GoalStepProps) {
  return (
    <ConnectorContextProvider>
      <Goal {...props} />
    </ConnectorContextProvider>
  );
}

function Goal({ api, store, projectId, onDone, focus }: GoalStepProps) {
  const goal = store.state.goal;
  // What the user came for is chosen for a new setup only, never over a draft or their own choice
  const [hint] = useState<SetupHint>(() =>
    goal || store.state.ids.dataMartId ? {} : readSetupHint(hintSourcesFor(projectId))
  );
  const project = useProjectStorages();
  const {
    connectors,
    loading: connectorsLoading,
    error: connectorsError,
    fetchAvailableConnectors,
  } = useConnector();
  const [source, setSource] = useState<Source | undefined>(
    goal && (goal.sourceKind === 'connector' ? 'connector' : 'existing')
  );
  // A newcomer picks the kind of source on purpose, so none is chosen for them
  const [chooser, setChooser] = useState<Source | undefined>(source);
  const [connectorName, setConnectorName] = useState(goal?.connectorName);
  const [pickedStorage, setStorage] = useState<StorageChoice>();
  const [pickedRegion, setRegion] = useState(goal?.owoxRegion as OwoxStorageLocation | undefined);
  const [regionAsked, setRegionAsked] = useState(false);
  const destinationChoices = useDestinationChoices();
  const [destinations, setDestinations] = useState<DestinationKind[]>(
    goal?.destinationKinds ??
      hint.destinations?.filter(k => destinationChoices.some(d => d.kind === k)) ??
      []
  );
  // A newcomer starts at the kinds of source, with none chosen for them, unless one was hinted
  const [open, setOpen] = useState<Slot | null>(
    focus?.slot ??
      (!goal && !store.state.ids.dataMartId && !hint.connector && !hint.source ? 'source' : null)
  );
  /** A newcomer is not told what is missing before touching anything */
  const [touched, setTouched] = useState(!!goal || open === 'source');
  /** Which destination the list replaces; null adds one */
  const [editing, setEditing] = useState<number | null>(focus?.index ?? null);
  const [adding, setAdding] = useState<Source | null>(null);
  // The type dialog closes before the new storage's settings are saved, so what it was for is kept
  const addedFor = useRef<Source | null>(null);
  if (adding !== null) addedFor.current = adding;
  const [settingsFor, setSettingsFor] = useState<string>();
  const [busy, setBusy] = useState<'saving' | 'creating'>();
  const [error, setError] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const confirmed = useRef<(ok: boolean) => void>(undefined);
  const [draftStorageId, setDraftStorageId] = useState<string>();

  useEffect(() => {
    void fetchAvailableConnectors();
  }, [fetchAvailableConnectors]);

  const hinted = useRef(false);
  const hintedKind = hint.source === 'sql' || hint.source === 'table' ? hint.source : undefined;
  useEffect(() => {
    if (hinted.current || hintedKind || source !== undefined) return;
    if (!(hint.connector || hint.source === 'connector') || !connectors.length) return;
    hinted.current = true;
    const hintedName = hint.connector;
    const match = hintedName && connectors.find(c => sameConnector(c.name, hintedName));
    if (match) {
      setSource('connector');
      setChooser('connector');
      setConnectorName(match.name);
      setTouched(true);
      choose();
    } else if (hint.source === 'connector') {
      // Any connector: the list is opened for the pick
      setChooser('connector');
      setOpen('source');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the connectors are known
  }, [connectors]);

  useEffect(() => {
    const { goal, ids } = store.current();
    if (goal || !ids.dataMartId) return;
    let active = true;
    api.getDataMart(ids.dataMartId).then(
      dataMart => {
        if (active) setDraftStorageId(dataMart.storage.id);
      },
      () => undefined
    );
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once per step
  }, []);

  // The storages are sorted by use, so the most used one of the type
  const hintedStorage =
    hint.storage === 'OWOX'
      ? project.connectorStorages.find(s => s.owox || s.id === null)
      : hint.storage && project.storages.find(s => !s.owox && s.type === hint.storage);
  const initialStorage =
    project.storages.find(s => s.id === (goal?.storageId ?? draftStorageId)) ??
    (goal?.owoxRegion
      ? (project.storages.find(s => s.owox && s.location === goal.owoxRegion) ??
        (project.offersNewOwox ? NEW_OWOX_STORAGE : undefined))
      : undefined) ??
    hintedStorage;
  const existing = source === 'existing';
  const among = (list: StorageChoice[], choice?: StorageChoice) =>
    choice && list.find(s => s.id === choice.id);
  const storage = existing
    ? (among(project.storages, pickedStorage ?? initialStorage) ?? null)
    : (among(project.connectorStorages, pickedStorage) ??
      among(project.connectorStorages, initialStorage) ??
      project.suggested);
  const creatingOwox = storage?.id === null;
  // OWOX Storage holds what connectors load, so data the user already has is never looked for there
  const usualForData = (preferred?: StorageChoice) => {
    const own = project.storages.filter(s => !s.owox);
    return among(own, preferred ?? initialStorage ?? project.suggested ?? undefined) ?? own.at(0);
  };
  const locations = project.owoxLocations;
  const browserLocation = owoxLocationFor(getBrowserTimezone());
  const region =
    pickedRegion && locations.includes(pickedRegion)
      ? pickedRegion
      : regionAsked && locations.length > 1
        ? undefined
        : locations.includes(browserLocation)
          ? browserLocation
          : locations.at(0);
  const status = storage ? project.statusOf(storage.id) : undefined;
  const ready = status === DataStorageHealthStatus.VALID;
  const owoxSettingUp =
    !existing && storage?.owox === true && status === DataStorageHealthStatus.SETTING_UP;
  const listed = connectors.find(c => c.name === connectorName);
  const complete =
    source !== undefined &&
    (existing || connectorName !== undefined) &&
    storage !== null &&
    (ready || owoxSettingUp) &&
    (!creatingOwox || region !== undefined);

  // With every list closed, the one card still to fill and what to do about it
  const missing: Slot | null =
    open !== null || busy || !touched
      ? null
      : source === undefined || (!existing && connectorName === undefined)
        ? 'source'
        : !existing && !storage
          ? 'storage'
          : null;

  /** Every choice saves the goal on its own once nothing is missing: the step has no Continue */
  const [choices, choose] = useReducer((n: number) => n + 1, 0);
  const saved = useRef(0);
  const picked = () => {
    setOpen(null);
    choose();
  };

  const needsSetup = (s: StorageChoice) => {
    const st = project.statusOf(s.id);
    return st !== undefined && st !== DataStorageHealthStatus.VALID;
  };
  const pickStorage = (s: StorageChoice, asSource: boolean) => {
    setStorage(s);
    if (asSource) setSource('existing');
    if (s.id === null) {
      setRegionAsked(true);
      setRegion(undefined);
    }
    if (s.id && needsSetup(s) && project.statusOf(s.id) !== DataStorageHealthStatus.SETTING_UP) {
      setSettingsFor(s.id);
    }
    setOpen(null);
    // A new OWOX Storage waits for its location, which cannot change later
    if (s.id !== null) choose();
    else if (locations.length <= 1) {
      const only = locations.at(0);
      if (only) void createOwoxNow(only);
    }
  };
  const toggle = (slot: Slot) => {
    setTouched(true);
    if (open === slot) picked();
    // With nothing to choose from, the storage chooser is the New Storage dialog itself
    else if (slot === 'storage' && project.connectorStorages.length === 0) setAdding('connector');
    else setOpen(slot);
  };
  const chooseDestination = (index: number | null) => {
    setTouched(true);
    setEditing(index);
    setOpen(open === 'destination' && editing === index ? null : 'destination');
  };

  const askToDelete = () =>
    new Promise<boolean>(resolve => {
      confirmed.current = resolve;
      setConfirming(true);
    });

  const createOwox = async (location: OwoxStorageLocation): Promise<string | undefined> => {
    setBusy('creating');
    try {
      return await createOwoxStorage(api, store, location);
    } catch (e) {
      setError(apiErrorMessage(e, 'Could not create OWOX Storage'));
      return undefined;
    } finally {
      // A failed refresh leaves the list as it was
      void Promise.resolve(project.refresh()).catch(() => undefined);
    }
  };

  /** A new OWOX Storage is created as soon as its location is known, before the rest is chosen */
  const createOwoxNow = async (location: OwoxStorageLocation) => {
    setError(undefined);
    try {
      const id = await createOwox(location);
      if (!id) return;
      await project.refresh();
      invalidateDataStorageHealthStatus(id);
      setStorage({ ...NEW_OWOX_STORAGE, id, location });
      choose();
    } catch (e) {
      setError(apiErrorMessage(e, 'Could not load your storages'));
    } finally {
      setBusy(undefined);
    }
  };

  const confirm = async () => {
    if (!complete) return;
    setError(undefined);
    const current = store.current();
    const kinds = definitionKinds(storage.type);
    const previous = current.goal?.storageId === storage.id ? current.goal.sourceKind : undefined;
    const next: QuickSetupGoal = {
      ...current.goal,
      sourceKind: !existing
        ? 'connector'
        : previous && previous !== 'connector' && kinds.includes(previous)
          ? previous
          : hintedKind && kinds.includes(hintedKind)
            ? hintedKind
            : kinds[0],
      connectorName: existing ? undefined : connectorName,
      storageId: storage.id ?? '',
      owoxRegion: creatingOwox ? region : current.goal?.owoxRegion,
      destinationKinds: destinations,
    };
    setBusy('saving');
    try {
      const change = await planGoalChange(api, store, next, ready);
      if (change === 'blocked') {
        setError(
          ready
            ? 'The Data Mart is already published, so only its source settings can change.'
            : 'The storage is still being set up. Try again when it is ready.'
        );
        return;
      }
      if (change === 'recreate' && current.adoptedDraft && !(await askToDelete())) return;
      if (creatingOwox && region) {
        store.setGoal(current.goal ? { owoxRegion: region } : { ...next, storageId: undefined });
        const id = await createOwox(region);
        if (!id) return;
        invalidateDataStorageHealthStatus(id);
        next.storageId = id;
      }
      await executeGoalChange(api, store, next, change);
      if (next.storageId) rememberStorage(next.storageId);
      if (hint.from?.includes('owox_com')) markSiteHintUsed(projectId);
      onDone(storage.type, hint);
    } catch (e) {
      setError(apiErrorMessage(e, 'Could not save your choice'));
    } finally {
      setBusy(undefined);
    }
  };

  // A project with no storage for a connector gets OWOX Storage at once, in the
  // browser's location, so it is ready by the time the setup needs it; it reads as chosen meanwhile.
  // A storage type the user came for is created instead, and is left for them to finish.
  const earlyOwox = useRef(false);
  const [owoxEarly, setOwoxEarly] = useState(false);
  const hasStorage = project.connectorStorages.some(s => s.id !== null);
  const createType =
    !hintedKind && hint.storage !== 'OWOX' && !hintedStorage && CREATABLE.includes(hint.storage)
      ? hint.storage
      : undefined;
  const wantsOwox = !hintedKind && (!hasStorage || hintedStorage?.id === null);

  // Data the user already has is taken from the usual storage, as a click on Existing data does
  useEffect(() => {
    if (hinted.current || !hintedKind || !project.loaded || source !== undefined) return;
    hinted.current = true;
    setTouched(true);
    setChooser('existing');
    const usual = usualForData();
    if (usual) pickStorage(usual, true);
    else setAdding('existing');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the storages are known
  }, [project.loaded]);
  useEffect(() => {
    if (earlyOwox.current || !project.loaded) return;
    if (!createType && !(wantsOwox && project.offersNewOwox && locations.includes(browserLocation)))
      return;
    earlyOwox.current = true;
    setOwoxEarly(true);
    (createType
      ? api.createStorage({ type: createType })
      : createOwoxStorage(api, store, browserLocation)
    )
      .then(
        () => Promise.resolve(project.refresh()).catch(() => undefined),
        (e: unknown) => {
          setError(
            apiErrorMessage(
              e,
              createType ? 'Could not create the storage' : 'Could not create OWOX Storage'
            )
          );
        }
      )
      .finally(() => {
        setOwoxEarly(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the storages are known
  }, [project.loaded, hasStorage]);

  useEffect(() => {
    if (choices === saved.current || open !== null || !complete || busy || owoxEarly) return;
    saved.current = choices;
    void confirm();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- saves after a choice, or once a chosen storage becomes ready
  }, [choices, open, complete, busy, owoxEarly]);

  if (!project.loaded) {
    if (!project.error) return <AppWizardStepLoading />;
    return (
      <>
        <Alert variant='destructive'>
          <AlertTriangle className='h-4 w-4' />
          <AlertDescription>{project.error}</AlertDescription>
        </Alert>
        <div className='flex justify-end'>
          <Button variant='outline' onClick={project.retry}>
            Retry
          </Button>
        </div>
      </>
    );
  }

  const sourceTitle = existing
    ? storage && storageTitle(storage)
    : source === 'connector'
      ? (listed?.displayName ?? connectorName)
      : undefined;
  // A storage type the user came for is created early in place of OWOX Storage
  const early = owoxEarly && creatingOwox;
  const earlyType =
    early && createType ? { ...NEW_OWOX_STORAGE, type: createType, owox: false } : null;
  const storageIcon = storage && <StorageIcon storage={earlyType ?? storage} />;

  return (
    <>
      <AppWizardStepSection className='mb-0'>
        <div className='flex flex-col gap-2 sm:flex-row sm:items-center'>
          <PipelineSlot
            entity='Source'
            entityIcon={CodeIcon}
            icon={
              existing ? (
                storageIcon
              ) : (
                <ConnectorLogo logo={listed?.logoBase64} name={listed?.name} />
              )
            }
            title={sourceTitle ?? 'No source'}
            state={
              sourceTitle
                ? OK
                : { kind: 'todo', hint: 'Required: a connector or the data you already have' }
            }
            hint={
              !sourceTitle && (
                <SourceLogos
                  onClick={() => {
                    toggle('source');
                  }}
                />
              )
            }
            active={open === 'source'}
            empty={!sourceTitle}
            missing={missing === 'source'}
            onChange={() => {
              toggle('source');
            }}
            onClear={
              source
                ? () => {
                    setSource(undefined);
                    setConnectorName(undefined);
                    setOpen('source');
                  }
                : undefined
            }
          />
          {/* For existing data the storage is the source itself */}
          {!existing && (
            <>
              <PipelineArrow />
              <PipelineSlot
                entity='Storage'
                entityIcon={DatabaseIcon}
                icon={storageIcon}
                title={
                  earlyType
                    ? DataStorageTypeModel.getInfo(earlyType.type).displayName
                    : early
                      ? `OWOX Storage · ${browserLocation}`
                      : storage
                        ? storageTitle(storage)
                        : 'Choose a storage'
                }
                state={
                  !storage
                    ? // The source is asked for first, so an empty storage waits for it
                      sourceTitle
                      ? { kind: 'todo', hint: 'Required: where the data is stored' }
                      : undefined
                    : status === DataStorageHealthStatus.SETTING_UP
                      ? SETTING_UP
                      : needsSetup(storage) && !creatingOwox
                        ? { kind: 'setup', hint: 'Finish the storage setup' }
                        : OK
                }
                active={open === 'storage'}
                empty={!storage}
                missing={missing === 'storage'}
                onChange={() => {
                  toggle('storage');
                }}
                onClear={
                  project.suggested && storage?.id !== project.suggested.id
                    ? () => {
                        setStorage(project.suggested ?? undefined);
                        choose();
                      }
                    : undefined
                }
              />
            </>
          )}
          <DestinationFan>
            {destinations.length === 0
              ? [
                  <PipelineSlot
                    key='none'
                    entity='Destination'
                    entityIcon={ArchiveRestore}
                    title='No destination'
                    state={NO_DESTINATION}
                    hint={
                      <DestinationLogos
                        onClick={() => {
                          chooseDestination(null);
                        }}
                      />
                    }
                    active={open === 'destination'}
                    empty
                    onChange={() => {
                      chooseDestination(null);
                    }}
                  />,
                ]
              : destinations.map((kind, i) => {
                  const { title, icon: Icon } = destinationOf(kind);
                  return (
                    <PipelineSlot
                      key={kind}
                      entity='Destination'
                      entityIcon={ArchiveRestore}
                      icon={<Icon size={20} />}
                      title={title}
                      active={open === 'destination' && editing === i}
                      onChange={() => {
                        chooseDestination(i);
                      }}
                      onClear={() => {
                        setDestinations(ds => ds.filter(d => d !== kind));
                        picked();
                      }}
                    />
                  );
                })}
          </DestinationFan>
        </div>
      </AppWizardStepSection>

      {open === 'source' && (
        <AppWizardStepSection className='mb-0'>
          <EntitySectionTitle icon={CodeIcon}>Choose Source Type</EntitySectionTitle>
          <AppWizardGrid>
            {SOURCE_KINDS.map(k => (
              <div key={k.kind} className='relative'>
                <AppWizardGridItem
                  selected={chooser === k.kind}
                  onClick={() => {
                    setChooser(k.kind);
                    if (k.kind !== 'existing' || existing) return;
                    // The storage is not a choice of its own here: the usual one is taken, and
                    // the source card offers the others. A built Data Mart waits for a storage
                    // picked on purpose, since the change rebuilds it
                    if (store.state.ids.dataMartId) return;
                    const usual = usualForData(pickedStorage);
                    if (usual) pickStorage(usual, true);
                    else setAdding('existing');
                  }}
                  icon={<k.icon className='size-5' />}
                  title={k.title}
                />
                <span className='text-muted-foreground pointer-events-none absolute inset-y-0 right-4 flex items-center gap-1.5 text-sm'>
                  {k.logos.map(({ name, icon: Icon }) => (
                    <span key={name} title={name} className='inline-flex'>
                      <Icon size={16} />
                    </span>
                  ))}
                  {k.more && '+'}
                </span>
              </div>
            ))}
          </AppWizardGrid>
        </AppWizardStepSection>
      )}

      {open === 'source' && chooser === 'connector' && (
        <AppWizardStepSection className='mb-0'>
          <EntitySectionTitle icon={Plug}>Choose Connector</EntitySectionTitle>
          {connectorsLoading ? (
            <AppWizardStepLoading variant='grid' />
          ) : connectorsError ? (
            <Alert variant='destructive'>
              <AlertTriangle className='h-4 w-4' />
              <AlertDescription>
                Failed to load available connectors. Please try again.
              </AlertDescription>
            </Alert>
          ) : (
            <AppWizardGrid>
              {connectors.map(c => (
                <AppWizardGridItem
                  key={c.name}
                  icon={<ConnectorLogo logo={c.logoBase64} name={c.name} />}
                  title={c.displayName}
                  selected={source === 'connector' && connectorName === c.name}
                  onClick={() => {
                    setSource('connector');
                    setConnectorName(c.name);
                    picked();
                    // A project with no storage goes straight on to adding one
                    if (!storage && project.connectorStorages.length === 0) setAdding('connector');
                  }}
                />
              ))}
            </AppWizardGrid>
          )}
        </AppWizardStepSection>
      )}

      {open === 'source' && chooser === 'existing' && (
        <AppWizardStepSection className='mb-0'>
          <EntitySectionTitle icon={DatabaseIcon}>Choose Storage</EntitySectionTitle>
          <AppWizardGrid>
            {project.storages.map(s => (
              <StorageItem
                key={s.id}
                storage={s}
                needsSetup={needsSetup(s)}
                settingUp={project.statusOf(s.id) === DataStorageHealthStatus.SETTING_UP}
                selected={existing && storage?.id === s.id}
                onClick={() => {
                  pickStorage(s, true);
                }}
              />
            ))}
            <AppWizardGridItem
              icon={<Plus className='size-5' />}
              title='Add storage'
              onClick={() => {
                setAdding('existing');
              }}
            />
          </AppWizardGrid>
        </AppWizardStepSection>
      )}

      {open === 'storage' && !existing && (
        <AppWizardStepSection className='mb-0'>
          <EntitySectionTitle icon={DatabaseIcon}>Choose Storage</EntitySectionTitle>
          <AppWizardGrid>
            {project.connectorStorages.map(s => (
              <StorageItem
                key={s.id ?? 'new-owox'}
                storage={s}
                needsSetup={needsSetup(s)}
                // One OWOX Storage is created at a time
                disabled={s.id === null && (busy === 'creating' || owoxEarly)}
                settingUp={project.statusOf(s.id) === DataStorageHealthStatus.SETTING_UP}
                selected={storage?.id === s.id}
                onClick={() => {
                  pickStorage(s, false);
                }}
              />
            ))}
            <AppWizardGridItem
              icon={<Plus className='size-5' />}
              title='Add storage'
              onClick={() => {
                setAdding('connector');
              }}
            />
          </AppWizardGrid>
        </AppWizardStepSection>
      )}

      {open === 'destination' &&
        [
          {
            title: editing === null ? 'Add Destination' : 'Choose Destination',
            icon: ArchiveRestore,
            choices: destinationChoices.filter(d => !isAiKind(d.kind)),
          },
          {
            title: 'AI assistants',
            icon: Sparkles,
            choices: destinationChoices.filter(d => isAiKind(d.kind)),
          },
        ]
          .filter(section => section.choices.length > 0)
          .map(section => (
            <AppWizardStepSection key={section.title} className='mb-0'>
              <EntitySectionTitle icon={section.icon}>{section.title}</EntitySectionTitle>
              <AppWizardGrid>
                {section.choices.map(({ kind, title, icon: Icon }) => {
                  const current = editing !== null && destinations[editing] === kind;
                  const taken = destinations.includes(kind) && !current;
                  return (
                    <AppWizardGridItem
                      key={kind}
                      selected={current}
                      disabled={taken}
                      disabledTooltip={null}
                      onClick={
                        taken
                          ? undefined
                          : () => {
                              setDestinations(ds =>
                                editing === null
                                  ? [...ds, kind]
                                  : ds.map((x, i) => (i === editing ? kind : x))
                              );
                              picked();
                            }
                      }
                      icon={<Icon size={20} />}
                      title={title}
                    />
                  );
                })}
              </AppWizardGrid>
            </AppWizardStepSection>
          ))}

      {creatingOwox && locations.length > 1 && busy !== 'creating' && !owoxEarly && (
        <AppWizardStepItemOneOf
          label='OWOX Storage location'
          tooltip='Where your data is stored. It cannot be changed later.'
          options={locations.map(l => ({ value: l, label: l }))}
          value={region ?? ''}
          onValueChange={value => {
            setRegion(value as OwoxStorageLocation);
            void createOwoxNow(value as OwoxStorageLocation);
          }}
        />
      )}

      {missing && (
        <p className='text-muted-foreground flex items-center gap-2 text-sm'>
          <Info className='size-4 shrink-0' />
          {missing === 'source'
            ? 'Choose a source to continue.'
            : 'Choose a storage for the data to continue.'}
        </p>
      )}

      {storage && status !== undefined && !ready && !owoxSettingUp && (
        <p className='flex items-start gap-2 text-sm'>
          <TriangleAlert className='mt-0.5 size-4 shrink-0 text-yellow-600 dark:text-yellow-400' />
          <span>
            {status === DataStorageHealthStatus.SETTING_UP ? (
              `${storageTitle(storage)} is still being set up.`
            ) : (
              <>
                <button
                  type='button'
                  className='text-primary font-medium underline-offset-4 hover:underline'
                  onClick={() => {
                    if (storage.id) setSettingsFor(storage.id);
                  }}
                >
                  Finish setting up {storage.title}
                </button>{' '}
                so OWOX can read your data there.
              </>
            )}
          </span>
        </p>
      )}

      {error && (
        <Alert variant='destructive'>
          <AlertTriangle className='h-4 w-4' />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {/* A choice made while the early storage is still created waits for it */}
      {(busy !== undefined || owoxEarly) && (
        <p className='text-muted-foreground flex items-center gap-2 text-sm'>
          <Loader2 className='h-4 w-4 shrink-0 animate-spin' />
          {busy === 'creating'
            ? `Creating OWOX Storage in ${region ?? browserLocation}…`
            : busy === 'saving'
              ? 'Saving your choices…'
              : `Creating ${
                  createType
                    ? `${DataStorageTypeModel.getInfo(createType).displayName} storage`
                    : `OWOX Storage in ${browserLocation}`
                }. ${
                  complete && choices !== saved.current
                    ? 'Your choices are saved as soon as it is ready.'
                    : 'This takes a moment; you can make your choices meanwhile.'
                }`}
        </p>
      )}

      <AddStorage
        open={adding !== null}
        onClose={() => {
          setAdding(null);
        }}
        onAdded={choice => {
          void Promise.resolve(project.refresh()).catch(() => undefined);
          pickStorage(choice, addedFor.current === 'existing');
          setAdding(null);
        }}
      />
      {settingsFor && (
        <StorageSettings
          storageId={settingsFor}
          open
          onClose={() => {
            setSettingsFor(undefined);
          }}
        />
      )}
      <ConfirmationDialog
        open={confirming}
        onOpenChange={open => {
          if (!open) {
            setConfirming(false);
            confirmed.current?.(false);
          }
        }}
        title='Delete the draft Data Mart?'
        description='This change needs a new Data Mart. The draft you continued is deleted.'
        confirmLabel='Delete'
        cancelLabel='Cancel'
        onConfirm={() => {
          setConfirming(false);
          confirmed.current?.(true);
        }}
      />
    </>
  );
}

function SourceLogos({ onClick }: { onClick: () => void }) {
  return (
    <button
      type='button'
      onClick={onClick}
      className='text-muted-foreground hover:text-foreground flex cursor-pointer items-center gap-1.5 rounded-sm text-sm'
      aria-label={`For example ${SOURCE_LOGOS.map(l => l.name).join(', ')}`}
    >
      {SOURCE_LOGOS.map(({ name, icon: Icon }) => (
        <span key={name} title={name} className='inline-flex'>
          <Icon size={16} />
        </span>
      ))}
      +
    </button>
  );
}
