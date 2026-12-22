import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, TriangleAlert } from 'lucide-react';
import { Alert, AlertDescription } from '@owox/ui/components/alert';
import { Button } from '@owox/ui/components/button';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@owox/ui/components/input-group';
import { ExternalAnchor } from '@owox/ui/components/common/external-anchor';
import { AppWizardStepItem, AppWizardStepLoading } from '@owox/ui/components/common/wizard';
import { apiErrorMessage } from '../../../app/api/extract-api-error.util';
import { ConnectorEditSheet } from '../../connectors/edit';
import { ConfigurationStep } from '../../connectors/edit/components/ConnectorEditForm/steps';
import { resolveEffectiveDataLevel } from '../../connectors/shared/constants/connector-config';
import { ConnectorContextProvider } from '../../connectors/shared/model/context';
import { useConnector } from '../../connectors/shared/model/hooks/useConnector';
import { getDefaultFields, getUniqueKeys } from '../../connectors/shared/utils/default-fields';
import { GOOGLE_SHEETS_CONNECTOR_NAME } from '../../connectors/shared/utils/google-sheets-fields.utils';
import { mergeFullConnectorDefinition } from '../../connectors/shared/utils/merge-connector-configuration';
import {
  buildTargetFqn,
  getDefaultTarget,
  getDestinationName,
  parseTargetFqn,
  validateTarget,
  type TargetParts,
} from '../../connectors/shared/utils/target-defaults';
import { DataMartCodeEditor } from '../../data-marts/edit/components/DataMartDefinitionSettings/form/DataMartCodeEditor';
import { FillFromStorageButton } from '../../data-marts/edit/components/DataMartDefinitionSettings/form/FillFromStorageButton';
import SqlValidator from '../../data-marts/edit/components/SqlValidator/SqlValidator';
import { DataMartProvider } from '../../data-marts/edit/model/context';
import type {
  ConnectorConfig,
  ConnectorDefinitionConfig,
} from '../../data-marts/edit/model/types/connector-definition-config';
import { DataMartDefinitionType } from '../../data-marts/shared/enums';
import { DataMartDefinitionTypeSelector } from '../../data-marts/edit/components/DataMartDefinitionSettings/form/DataMartDefinitionTypeSelector';
import type {
  DataMartResponseDto,
  UpdateDataMartDefinitionRequestDto,
} from '../../data-marts/shared/types/api';
import {
  getFullyQualifiedNamePlaceholder,
  getTablePatternError,
  getTablePatternPlaceholder,
  isValidTablePattern,
} from '../../data-marts/shared/utils/validation';
import type { DataStorageResponseDto } from '../../data-storage/shared/api/types/response/data-storage.response.dto';
import {
  DataStorageHealthStatus,
  invalidateDataStorageHealthStatus,
} from '../../data-storage/shared/services/data-storage-health-status.service';
import { DataStorageTypeModel } from '../../data-storage/shared/types/data-storage-type.model';
import type { QuickSetupApi } from '../model/api';
import { defaultNode } from '../model/default-node';
import {
  ensureDraft,
  executeGoalChange,
  freeTarget,
  planGoalChange,
  saveSource,
} from '../model/draft';
import { definitionKinds, useStorageStatus, type DefinitionKind } from '../model/project-storages';
import { isStorageAccessError, SourceInvalidError, waitForStorage } from '../model/start';
import type { StartLock } from '../model/start-lock';
import type { QuickSetupStore } from '../model/state';
import type { QuickSetupGoal } from '../model/types';
import { StorageSettings } from './storages';
import { SyncDataMart } from './SyncDataMart';
import { BlockTitle } from './GuideStep';
import { ConnectorLogo } from './pipeline';
import { SummaryItem } from './StepSummary';
import { fieldsText } from '../model/fields-text';

interface StepProps {
  api: QuickSetupApi;
  store: QuickSetupStore;
  lock: StartLock;
  onDone: () => void;
  onAccessError: () => void;
}

interface Loaded {
  storage: DataStorageResponseDto;
  dataMart?: DataMartResponseDto;
}

const savedConnector = (dataMart: DataMartResponseDto | undefined, name: string) => {
  if (dataMart?.definitionType !== DataMartDefinitionType.CONNECTOR) return undefined;
  const connector = (dataMart.definition as ConnectorDefinitionConfig | null)?.connector;
  return connector?.source.name === name ? connector : undefined;
};

/** Runs a save inside the setup lock and keeps its error for the step to show */
function useRun(lock: StartLock, onAccessError: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = useCallback(
    async (fn: () => Promise<void>) => {
      setBusy(true);
      setError(undefined);
      try {
        if ((await lock(fn)) === 'busy') setError('Setup is running in another tab.');
      } catch (e) {
        if (isStorageAccessError(e)) onAccessError();
        else setError(apiErrorMessage(e, 'Could not save the source'));
      } finally {
        setBusy(false);
      }
    },
    [lock, onAccessError]
  );
  return { busy, error, run };
}

function ErrorAlert({ error, children }: { error?: string; children?: React.ReactNode }) {
  if (!error) return null;
  return (
    <Alert variant='destructive'>
      <AlertTriangle className='h-4 w-4' />
      <AlertDescription>
        {error}
        {children}
      </AlertDescription>
    </Alert>
  );
}

const KIND_TYPES: Record<DefinitionKind, DataMartDefinitionType> = {
  table: DataMartDefinitionType.TABLE,
  view: DataMartDefinitionType.VIEW,
  pattern: DataMartDefinitionType.TABLE_PATTERN,
  sql: DataMartDefinitionType.SQL,
};

function StorageAccess({
  storage,
  status,
  lost,
  onSetUp,
}: {
  storage: DataStorageResponseDto;
  status?: DataStorageHealthStatus;
  lost: boolean;
  onSetUp: () => void;
}) {
  const { icon: Icon } = DataStorageTypeModel.getStorageInfo(storage);
  const owox = Boolean(storage.owoxStorage);
  const title = owox ? 'OWOX Storage' : storage.title;
  return (
    <AppWizardStepItem>
      <BlockTitle tooltip='OWOX runs queries in your storage with this access. Data is not copied.'>
        {title} access
      </BlockTitle>
      {status === DataStorageHealthStatus.VALID && !lost ? (
        <div className='flex items-center gap-3'>
          <Icon size={20} />
          <span className='flex-1 text-sm'>
            {owox
              ? 'OWOX Storage is ready. Nothing to set up.'
              : `Queries run with the access set up for ${title}.`}
          </span>
          {!owox && (
            <Button variant='ghost' size='sm' onClick={onSetUp}>
              Change
            </Button>
          )}
        </div>
      ) : !lost && (status === undefined || status === DataStorageHealthStatus.SETTING_UP) ? (
        <p className='text-muted-foreground flex items-center gap-2 text-sm'>
          <Loader2 className='h-4 w-4 animate-spin' />
          Checking access to {title}…
        </p>
      ) : (
        <>
          <p className='flex items-start gap-2 text-sm'>
            <TriangleAlert className='mt-0.5 size-4 shrink-0 text-yellow-600 dark:text-yellow-400' />
            <span>
              {status === DataStorageHealthStatus.UNCONFIGURED
                ? `Finish setting up ${title} so OWOX can read your data there.`
                : `OWOX cannot read ${title} with its current access. Check its settings.`}
            </span>
          </p>
          <div>
            <Button variant='outline' onClick={onSetUp}>
              <Icon size={16} />
              Set up {title}
            </Button>
          </div>
        </>
      )}
    </AppWizardStepItem>
  );
}

export function SourceStep({
  reason,
  accessLost = false,
  ...props
}: Omit<StepProps, 'onAccessError'> & { reason?: string; accessLost?: boolean }) {
  const { api, store } = props;
  const goal = store.state.goal;
  const [loaded, setLoaded] = useState<Loaded>();
  const [loadError, setLoadError] = useState<string>();
  const status = useStorageStatus(goal?.storageId);
  const [lost, setLost] = useState(accessLost);
  const [settings, setSettings] = useState(false);
  const [kindError, setKindError] = useState<string>();
  const [definitionShown, setDefinitionShown] = useState(false);
  const storageId = goal?.storageId;
  const onAccessError = useCallback(() => {
    setLost(true);
    if (storageId) invalidateDataStorageHealthStatus(storageId);
  }, [storageId]);

  useEffect(() => {
    const { ids, goal } = store.current();
    if (!goal?.storageId) return;
    let active = true;
    Promise.all([
      api.getStorage(goal.storageId),
      ids.dataMartId ? api.getDataMart(ids.dataMartId).catch(() => undefined) : undefined,
    ]).then(
      ([storage, dataMart]) => {
        if (active) setLoaded({ storage, dataMart });
      },
      (e: unknown) => {
        if (active) setLoadError(apiErrorMessage(e, 'Could not load the storage'));
      }
    );
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loaded once per step
  }, []);

  if (loadError) return <ErrorAlert error={loadError} />;
  if (!goal || !loaded) return <AppWizardStepLoading />;

  const ready = status === DataStorageHealthStatus.VALID && !lost;
  if (ready && !definitionShown) setDefinitionShown(true);
  const connector = goal.sourceKind === 'connector';
  const owoxSettingUp =
    Boolean(loaded.storage.owoxStorage) && status === DataStorageHealthStatus.SETTING_UP;
  const showAccess = !connector || lost || (status !== undefined && !ready && !owoxSettingUp);
  const kind = goal.sourceKind as DefinitionKind;

  const changeKind = async (next: DefinitionKind) => {
    setKindError(undefined);
    const current = store.current().goal;
    if (!current) return;
    const nextGoal = { ...current, sourceKind: next };
    try {
      const change = await planGoalChange(api, store, nextGoal, true);
      if (change === 'blocked') {
        setKindError('The Data Mart is already published, so only its source settings can change.');
        return;
      }
      await executeGoalChange(api, store, nextGoal, change);
    } catch (e) {
      setKindError(apiErrorMessage(e, 'Could not save your choice'));
    }
  };

  return (
    <>
      <ErrorAlert error={reason} />
      {showAccess && (
        <StorageAccess
          storage={loaded.storage}
          status={status}
          lost={lost}
          onSetUp={() => {
            setSettings(true);
          }}
        />
      )}
      <StorageSettings
        storageId={loaded.storage.id}
        open={settings}
        onClose={() => {
          setSettings(false);
          setLost(false);
        }}
      />
      {connector ? (
        <ConnectorContextProvider>
          <ConnectorSource {...props} onAccessError={onAccessError} goal={goal} loaded={loaded} />
        </ConnectorContextProvider>
      ) : (
        definitionShown && (
          // A failed access check hides the source but keeps what was typed in it
          <div className={ready ? 'contents' : 'hidden'}>
            <DefinitionSource
              key={kind}
              {...props}
              onAccessError={onAccessError}
              goal={goal}
              loaded={loaded}
              kindChooser={busy => (
                <>
                  <AppWizardStepItem>
                    <BlockTitle
                      tooltip={`OWOX reads the data in ${loaded.storage.title} each time it is needed. Nothing is copied.`}
                    >
                      Definition Type
                    </BlockTitle>
                    <DataMartDefinitionTypeSelector
                      bare
                      initialType={KIND_TYPES[kind]}
                      excludedTypes={(Object.keys(KIND_TYPES) as DefinitionKind[])
                        .filter(k => !definitionKinds(loaded.storage.type).includes(k))
                        .map(k => KIND_TYPES[k])
                        .concat(DataMartDefinitionType.CONNECTOR)}
                      onTypeSelect={type => {
                        const next = (Object.keys(KIND_TYPES) as DefinitionKind[]).find(
                          k => KIND_TYPES[k] === type
                        );
                        if (next && !busy) void changeKind(next);
                      }}
                    />
                  </AppWizardStepItem>
                  <ErrorAlert error={kindError} />
                </>
              )}
            />
          </div>
        )
      )}
    </>
  );
}

const DEFINITION: Record<
  Exclude<QuickSetupGoal['sourceKind'], 'connector'>,
  { label: string; toBody: (value: string) => UpdateDataMartDefinitionRequestDto }
> = {
  table: {
    label: 'Table name',
    toBody: fullyQualifiedName => ({
      definitionType: DataMartDefinitionType.TABLE,
      definition: { fullyQualifiedName },
    }),
  },
  view: {
    label: 'View name',
    toBody: fullyQualifiedName => ({
      definitionType: DataMartDefinitionType.VIEW,
      definition: { fullyQualifiedName },
    }),
  },
  pattern: {
    label: 'Table pattern',
    toBody: pattern => ({
      definitionType: DataMartDefinitionType.TABLE_PATTERN,
      definition: { pattern },
    }),
  },
  sql: {
    label: 'SQL query',
    toBody: sqlQuery => ({ definitionType: DataMartDefinitionType.SQL, definition: { sqlQuery } }),
  },
};

const RESOURCE = { table: 'TABLE', view: 'VIEW', pattern: 'TABLE_PATTERN' } as const;

const OWOX_STORAGE_SQL_DOCS =
  'https://docs.owox.com/docs/storages/supported-storages/owox-storage/' +
  '?utm_source=owox_data_marts&utm_medium=quick_setup&utm_campaign=sql_query_editor' +
  '#sql-data-marts';

function savedDefinitionValue(dataMart: DataMartResponseDto | undefined): string {
  const definition = dataMart?.definition as Record<string, unknown> | null | undefined;
  const value = definition?.sqlQuery ?? definition?.pattern ?? definition?.fullyQualifiedName ?? '';
  return typeof value === 'string' ? value : '';
}

function DefinitionSource({
  api,
  store,
  lock,
  onDone,
  onAccessError,
  goal,
  loaded,
  kindChooser,
}: StepProps & {
  goal: QuickSetupGoal;
  loaded: Loaded;
  kindChooser: (busy: boolean) => React.ReactNode;
}) {
  const kind = goal.sourceKind as keyof typeof DEFINITION;
  const { label, toBody } = DEFINITION[kind];
  const sameType = loaded.dataMart?.definitionType === toBody('').definitionType;
  const [value, setValue] = useState(sameType ? savedDefinitionValue(loaded.dataMart) : '');
  const [waiting, setWaiting] = useState(false);
  const { busy, error, run } = useRun(lock, onAccessError);
  const trimmed = value.trim();
  // The dry run runs against the Data Mart, so a query creates the draft Continue would create
  const [dataMartId, setDataMartId] = useState(store.state.ids.dataMartId);
  const draft = useRef<Promise<string>>(undefined);
  const draftId = () =>
    (draft.current ??= ensureDraft(api, store).catch((e: unknown) => {
      draft.current = undefined;
      throw e;
    }));
  const wantsDryRun = kind === 'sql' && !!trimmed && !dataMartId;
  useEffect(() => {
    if (!wantsDryRun) return;
    draftId().then(setDataMartId, () => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once a query is typed
  }, [wantsDryRun]);
  const patternError =
    kind === 'pattern' && trimmed && !isValidTablePattern(trimmed, loaded.storage.type)
      ? getTablePatternError(trimmed, loaded.storage.type)
      : undefined;

  const save = () =>
    run(async () => {
      const id = await draftId();
      setWaiting(true);
      try {
        await waitForStorage(loaded.storage.id);
      } finally {
        setWaiting(false);
      }
      await saveSource(api, store, id, toBody(trimmed), kind === 'sql' ? label : trimmed);
      onDone();
    });

  return (
    <>
      {kindChooser(busy)}
      <AppWizardStepItem>
        <BlockTitle>{label}</BlockTitle>
        {kind === 'sql' ? (
          <>
            {/* The Data Mart page's editor and dry run; a failed dry run does not stop Continue */}
            <DataMartCodeEditor
              value={{ sqlQuery: value }}
              onChange={config => {
                setValue(config.sqlQuery);
              }}
            />
            {loaded.storage.owoxStorage && (
              <p className='text-muted-foreground text-xs'>
                Write the query in GoogleSQL.{' '}
                <ExternalAnchor href={OWOX_STORAGE_SQL_DOCS}>Learn more</ExternalAnchor>
              </p>
            )}
            {trimmed && dataMartId && <SqlValidator sql={value} dataMartId={dataMartId} />}
          </>
        ) : (
          <InputGroup>
            <InputGroupAddon align='inline-start'>
              <FillFromStorageButton
                storageId={loaded.storage.id}
                storageType={loaded.storage.type}
                resourceType={RESOURCE[kind]}
                onSelect={setValue}
                hasValue={Boolean(value)}
                expandSingle
              />
            </InputGroupAddon>
            <InputGroupInput
              aria-label={label}
              className='font-mono text-xs'
              placeholder={
                kind === 'pattern'
                  ? getTablePatternPlaceholder(loaded.storage.type)
                  : getFullyQualifiedNamePlaceholder(loaded.storage.type)
              }
              value={value}
              onChange={e => {
                setValue(e.target.value);
              }}
            />
          </InputGroup>
        )}
        {patternError && <p className='text-destructive text-xs'>{patternError}</p>}
      </AppWizardStepItem>
      {waiting && (
        <p className='text-muted-foreground flex items-center gap-2 text-sm'>
          <Loader2 className='h-4 w-4 animate-spin' />
          Preparing your storage
        </p>
      )}
      <ErrorAlert error={error} />
      <div className='flex justify-end'>
        <Button
          disabled={!trimmed || Boolean(patternError) || busy}
          onClick={() => {
            void save();
          }}
          data-testid='quickSetupSourceContinue'
        >
          Continue
        </Button>
      </div>
    </>
  );
}

interface SheetState {
  dataMart: DataMartResponseDto;
  existing: ConnectorConfig;
  fromServer: boolean;
}

function SetupSheet({
  sheet,
  onClose,
  onSubmit,
}: {
  sheet: SheetState;
  onClose: () => void;
  onSubmit: (config: ConnectorConfig) => void;
}) {
  const { storage } = sheet.dataMart;
  return (
    <DataMartProvider>
      <SyncDataMart dataMart={sheet.dataMart} />
      <ConnectorContextProvider>
        <ConnectorEditSheet
          isOpen
          onClose={onClose}
          mode='full'
          dataStorageType={storage.type}
          fixedDatasetName={storage.owoxStorage?.datasetId}
          existingConnector={sheet.existing}
          isEditingExisting={sheet.fromServer}
          lockConnector
          hideRunAfterSave
          onSubmit={config => {
            onSubmit(config);
          }}
        />
      </ConnectorContextProvider>
    </DataMartProvider>
  );
}

function ConnectorSource({
  api,
  store,
  lock,
  onDone,
  onAccessError,
  goal,
  loaded,
}: StepProps & { goal: QuickSetupGoal; loaded: Loaded }) {
  const name = goal.connectorName ?? '';
  const sheets = name === GOOGLE_SHEETS_CONNECTOR_NAME;
  const custom = sheets || Boolean(goal.customSourceSettings);
  const storageType = loaded.storage.type;
  const fixedDatasetName = loaded.storage.owoxStorage?.datasetId;
  const saved = savedConnector(loaded.dataMart, name);
  const {
    connectors,
    connectorSpecification: specification,
    connectorFields: nodes,
    loading,
    loadingSpecification,
    loadingFields,
    error: loadError,
    fetchAvailableConnectors,
    fetchConnectorSpecification,
    fetchConnectorFields,
  } = useConnector();
  const listed = connectors.find(c => c.name === name);
  const [configuration, setConfiguration] = useState<Record<string, unknown>>(
    () => saved?.source.configuration[0] ?? {}
  );
  const [valid, setValid] = useState(false);
  const [node, setNode] = useState(saved?.source.node);
  const [fields, setFields] = useState<string[]>(saved?.source.fields ?? []);
  const [target, setTarget] = useState<TargetParts>();
  const [sheet, setSheet] = useState<SheetState>();
  const [pending, setPending] = useState<{ config: ConnectorConfig; fromServer: boolean }>();
  const autoOpened = useRef(false);
  const { busy, error, run } = useRun(lock, onAccessError);
  // Every request clears the shared error, so a missing result once they settle is the failure
  const [requested, setRequested] = useState(false);
  const loadFailed =
    !loading &&
    !loadingSpecification &&
    !loadingFields &&
    (requested
      ? !specification || !nodes?.length
      : Boolean(loadError) || (connectors.length > 0 && !listed));

  useEffect(() => {
    void fetchAvailableConnectors();
  }, [fetchAvailableConnectors]);
  useEffect(() => {
    if (!listed || sheets) return;
    setRequested(true);
    void fetchConnectorSpecification(listed);
    void fetchConnectorFields(listed);
  }, [listed, sheets, fetchConnectorSpecification, fetchConnectorFields]);

  const dataLevel = resolveEffectiveDataLevel(configuration, specification);
  const defaultTarget = (nodeName: string): TargetParts =>
    getDefaultTarget({
      connectorDisplayName: listed?.displayName ?? name,
      destinationName: getDestinationName(nodes, nodeName),
      storageType,
      fixedDatasetName,
    });

  useEffect(() => {
    if (custom || target || !listed || !nodes?.length) return;
    const nodeName = node ?? defaultNode(name, nodes);
    if (!nodeName) return;
    const parts = defaultTarget(nodeName);
    const savedParts = saved && parseTargetFqn(saved.storage.fullyQualifiedName, storageType);
    const initial = savedParts
      ? { ...savedParts, ...(fixedDatasetName ? { datasetName: fixedDatasetName } : {}) }
      : parts;
    if (!node) {
      setNode(nodeName);
      setFields(getDefaultFields(nodes, nodeName, dataLevel));
    }
    setTarget(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seeds once the connector's nodes load
  }, [custom, listed, nodes]);

  const simplifiedConfig = (fullyQualifiedName: string): ConnectorConfig => {
    const nodeFields = nodes?.find(n => n.name === node);
    return {
      source: {
        name,
        configuration: [configuration],
        node: node ?? '',
        fields: [...new Set([...fields, ...getUniqueKeys(nodeFields, dataLevel)])],
      },
      storage: { fullyQualifiedName },
    };
  };

  const titleOf = ({ source }: ConnectorConfig) => {
    const connector = connectors.find(c => c.name === source.name)?.displayName ?? source.name;
    const data = nodes?.find(n => n.name === source.node)?.overview ?? source.node;
    return data.startsWith(connector) ? data : `${connector} · ${data}`;
  };

  const put = async (id: string, config: ConnectorConfig, onSaved?: () => void) => {
    const dataMart = await api.getDataMart(id);
    const server =
      dataMart.definitionType === DataMartDefinitionType.CONNECTOR
        ? (dataMart.definition as ConnectorDefinitionConfig)
        : undefined;
    await saveSource(
      api,
      store,
      id,
      {
        definitionType: DataMartDefinitionType.CONNECTOR,
        definition: mergeFullConnectorDefinition(server, config, nodes, specification),
      },
      titleOf(config),
      onSaved
    );
  };

  const save = () =>
    run(async () => {
      if (!target) return;
      const id = await ensureDraft(api, store);
      const free = await freeTarget(api, id, target, storageType);
      const { fullyQualifiedName, ...parts } = free;
      setTarget(parts);
      await put(id, simplifiedConfig(fullyQualifiedName));
      onDone();
    });

  const openSheet = () =>
    run(async () => {
      const id = await ensureDraft(api, store);
      const dataMart = await api.getDataMart(id);
      const server = savedConnector(dataMart, name);
      setSheet(
        pending
          ? { dataMart, existing: pending.config, fromServer: pending.fromServer }
          : {
              dataMart,
              existing:
                server ?? simplifiedConfig(target ? buildTargetFqn(target, storageType) : ''),
              fromServer: Boolean(server),
            }
      );
    });

  /** Keeps the saved source as it is and marks the step done once it validates */
  const finish = () =>
    run(async () => {
      const id = await ensureDraft(api, store);
      const validation = await api.validateDefinition(id);
      if (!validation.valid) {
        throw new SourceInvalidError(
          validation.errorMessage ?? 'The source is not valid',
          validation.code
        );
      }
      store.setTimes({ sourceCompletedAtMs: Date.now() });
      onDone();
    });

  const putCustom = (config: ConnectorConfig) =>
    run(async () => {
      const id = await ensureDraft(api, store);
      await put(id, config, () => {
        store.setGoal({ connectorName: config.source.name, customSourceSettings: true });
      });
      setPending(undefined);
      onDone();
    });

  useEffect(() => {
    if (sheets && !saved && !autoOpened.current) {
      autoOpened.current = true;
      void openSheet();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new Google Sheets source opens its sheet once
  }, []);

  // A saved connector with nothing to fill in on the step reopens straight in its full settings,
  // and closing them unchanged takes the step back to its summary
  const direct = useRef(false);
  const submitted = useRef(false);
  useEffect(() => {
    if (autoOpened.current || sheets || !saved || !specification) return;
    const asks = specification.some(s => s.required && !s.attributes?.includes('ADVANCED'));
    if (custom || !asks) {
      autoOpened.current = true;
      direct.current = true;
      void openSheet();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the specification is known
  }, [specification]);

  const targetErrors = target ? validateTarget(target, storageType) : {};
  // Settings valid before the user typed anything need no input: a new source saves with them at once
  const typed = useRef(false);
  const autoSaved = useRef(Boolean(saved));
  /** Only a save the user did not ask for hides the form; Continue keeps it in place */
  const autoSaving = useRef(false);
  useEffect(() => {
    if (typed.current) autoSaved.current = true;
    const ready = valid && node && fields.length && Object.keys(targetErrors).length === 0;
    if (autoSaved.current || custom || !target || !ready) return;
    autoSaved.current = true;
    autoSaving.current = true;
    void save().finally(() => {
      autoSaving.current = false;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the defaults are complete
  }, [valid, target, node, fields]);
  const sheetElement = sheet && (
    <SetupSheet
      sheet={sheet}
      onClose={() => {
        setSheet(undefined);
        if (direct.current && !submitted.current) void finish();
        direct.current = false;
        submitted.current = false;
      }}
      onSubmit={config => {
        submitted.current = true;
        setPending({ config, fromServer: sheet.fromServer });
        void putCustom(config);
      }}
    />
  );
  const retry = pending && error && (
    <div className='mt-2 flex gap-2'>
      <Button
        size='sm'
        variant='outline'
        disabled={busy}
        onClick={() => {
          void putCustom(pending.config);
        }}
      >
        Retry
      </Button>
      <Button
        size='sm'
        variant='outline'
        disabled={busy}
        onClick={() => {
          void openSheet();
        }}
      >
        Edit
      </Button>
    </div>
  );

  if (sheets) {
    const shown = pending?.config ?? saved;
    return (
      <>
        <div className='flex'>
          <SummaryItem
            testId='quickSetupSourceEdit'
            icon={<ConnectorLogo logo={listed?.logoBase64} name={listed?.name} />}
            title={listed?.displayName ?? 'Google Sheets'}
            details={
              shown
                ? [
                    `Fields: ${fieldsText(shown.source.fields)}`,
                    `Table: ${shown.storage.fullyQualifiedName}`,
                  ]
                : ['Choose the sheet to load']
            }
            onOpen={() => {
              if (!busy) void openSheet();
            }}
          />
        </div>
        <ErrorAlert error={error}>{retry}</ErrorAlert>
        {saved && !pending && (
          <div className='flex justify-end'>
            <Button
              disabled={busy}
              onClick={() => {
                void finish();
              }}
              data-testid='quickSetupSourceContinue'
            >
              Continue
            </Button>
          </div>
        )}
        {sheetElement}
      </>
    );
  }

  if (custom) {
    // Custom settings live in the connector sheet alone; closing it unchanged keeps them
    const opening = busy || (Boolean(saved) && !autoOpened.current && !loadFailed);
    const edit = (
      <div className='mt-2'>
        <Button
          size='sm'
          variant='outline'
          disabled={busy}
          onClick={() => {
            direct.current = true;
            void openSheet();
          }}
          data-testid='quickSetupSourceEdit'
        >
          Edit
        </Button>
      </div>
    );
    return (
      <>
        {!error && !sheet && (opening ? <AppWizardStepLoading /> : edit)}
        <ErrorAlert error={error}>{retry ?? edit}</ErrorAlert>
        {sheetElement}
      </>
    );
  }

  if (loadFailed) {
    return (
      <ErrorAlert error='Could not load the connector.'>
        <div className='mt-2'>
          <Button
            size='sm'
            variant='outline'
            onClick={() => {
              setRequested(false);
              void fetchAvailableConnectors();
            }}
          >
            Retry
          </Button>
        </div>
      </ErrorAlert>
    );
  }

  if (!listed || !specification || !nodes || !target || !node || (busy && autoSaving.current)) {
    return <AppWizardStepLoading />;
  }

  return (
    <>
      <ConfigurationStep
        connector={listed}
        connectorSpecification={specification}
        onConfigurationChange={(next, automatic) => {
          if (!automatic) typed.current = true;
          setConfiguration(next);
        }}
        onValidationChange={setValid}
        initialConfiguration={configuration}
        isEditingExisting={Boolean(saved)}
        requiredOnly
      />
      {targetErrors.tableName && (
        <p className='text-destructive text-sm'>
          {targetErrors.tableName} Change the table in More settings.
        </p>
      )}
      <ErrorAlert error={error}>{retry}</ErrorAlert>
      <div className='flex flex-wrap gap-2'>
        <Button
          variant='outline'
          disabled={busy}
          onClick={() => {
            void openSheet();
          }}
          data-testid='quickSetupAdvancedSettings'
        >
          More settings
        </Button>
        <Button
          className='ml-auto'
          disabled={!valid || fields.length === 0 || Object.keys(targetErrors).length > 0 || busy}
          onClick={() => {
            void save();
          }}
          data-testid='quickSetupSourceContinue'
        >
          Continue
        </Button>
      </div>
      {sheetElement}
    </>
  );
}
