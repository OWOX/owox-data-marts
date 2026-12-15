import { useConnector } from '../../../shared/model/hooks/useConnector';
import type { ConnectorListItem } from '../../../shared/model/types/connector';
import { useContext, useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { DataStorageType } from '../../../../data-storage';
import {
  ConnectorSelectionStep,
  ConfigurationStep,
  NodesSelectionStep,
  FieldsSelectionStep,
  TargetSetupStep,
} from './steps';
import { StepNavigation } from './components';
import {
  useRunAfterSave,
  type ConnectorConfig,
  type ConnectorRunSchedules,
} from '../../../../data-marts/edit';
import {
  fetchScheduleItems,
  newScheduleItem,
  type ScheduleItem,
} from '../../../../data-marts/scheduled-triggers';
import { ScheduledTriggerType } from '../../../../data-marts/scheduled-triggers/enums';
import type { ConnectorFieldsResponseApiDto } from '../../../shared/api';
import {
  AppWizard,
  AppWizardLayout,
  AppWizardActions,
  AppWizardStepLoading,
} from '@owox/ui/components/common/wizard';
import { trackEvent } from '../../../../../utils';
import { isMultipleField } from '../../../shared/utils/dynamic-options.utils';
import {
  connectorSetupProperties,
  changedListFields,
  trackFieldOptionsSet,
  type ListValueCounts,
} from '../../../shared/model/connector-setup-analytics';
import { resolveEffectiveDataLevel } from '../../../shared/constants/connector-config';
import { toast } from 'react-hot-toast';
import { Button } from '@owox/ui/components/button';
import { RefreshCw } from 'lucide-react';
import { apiErrorMessage } from '../../../../../app/api/extract-api-error.util';
import {
  GOOGLE_SHEETS_CONNECTOR_NAME,
  getAvailableGoogleSheetsSelectedFields,
  getGoogleSheetsPreviewConfigurationKey,
  isGoogleSheetsSystemField,
  resolveGoogleSheetsPreviewSelection,
  withoutGoogleSheetsSystemFields,
  withGoogleSheetsImportAllColumns,
} from '../../../shared/utils/google-sheets-fields.utils';
import { ConnectorBuilderApiService } from '../../../../connector-builder/shared/api/connector-builder-api.service';
import type { CustomConnectorListItemDto } from '../../../../connector-builder/shared/api/types';
import { useProjectRoute } from '../../../../../shared/hooks/useProjectRoute';
import { usePermissions } from '../../../../../app/permissions';
import { isUnpublishedCustomConnector } from '../../../shared/utils/custom-connector-publish.utils';
import { suggestGoogleSheetsTableName } from '../../../shared/utils/google-sheets-table-name.utils';
import { useConnectorTargetConflict } from '../../../shared/model/hooks/useConnectorTargetConflict';
import { DataMartContext } from '../../../../data-marts/edit/model/context/context';

const connectorKey = (c: ConnectorListItem) =>
  c.isCustom && c.id ? `custom:${c.id}` : `bundled:${c.name}`;

const NO_SCHEDULES: ScheduleItem[] = [];

/** Tells the builder, for analytics, that it was opened from the Data Mart wizard. */
const BUILDER_STATE = { builderEntryPoint: 'data_mart_wizard' };

interface ConnectorEditFormProps {
  onSubmit: (
    connector: ConnectorConfig,
    runAfterSave: boolean,
    schedules?: ConnectorRunSchedules
  ) => void;
  dataStorageType: DataStorageType;
  fixedDatasetName?: string;
  configurationOnly?: boolean;
  existingConnector?: ConnectorConfig | null;
  mode?: 'full' | 'configuration-only' | 'fields-only';
  initialStep?: number;
  preselectedConnector?: string | null;
  onDirtyChange?: (dirty: boolean) => void;
  isOpen?: boolean;
  /** Offers no Save & Run and no "Schedule updates" section; the caller schedules runs. */
  hideRunAfterSave?: boolean;
  /** Keeps the preselected connector: no way back to Select Connector. */
  lockConnector?: boolean;
}

export function ConnectorEditForm({
  onSubmit,
  dataStorageType,
  fixedDatasetName,
  configurationOnly = false,
  existingConnector = null,
  mode = 'full',
  initialStep,
  preselectedConnector,
  onDirtyChange,
  isOpen = true,
  hideRunAfterSave = false,
  lockConnector = false,
}: ConnectorEditFormProps) {
  const { navigate } = useProjectRoute();
  const { canEdit } = usePermissions();
  // Lets an editor of this Data Mart preview a configuration bound to a Credential.
  const dataMartId = useContext(DataMartContext)?.dataMart?.id;
  const { canRunAfterSave, canScheduleAfterSave, isDraft } = useRunAfterSave();
  const [schedules, setSchedules] = useState<ScheduleItem[]>(NO_SCHEDULES);
  const [initialSchedules, setInitialSchedules] = useState<ScheduleItem[]>(NO_SCHEDULES);
  // Until the existing schedules load, the section cannot tell them from none; a new one
  // added then would duplicate them, so the setup points to the Triggers tab instead.
  const [schedulesLoaded, setSchedulesLoaded] = useState(false);
  const setsUpNewConnector = mode === 'full' && !configurationOnly && !existingConnector;
  // The sheet shows the Data Mart's connector run schedules, so a repeated setup edits them.
  useEffect(() => {
    if (!isOpen || !dataMartId || !canScheduleAfterSave || hideRunAfterSave) return;
    let cancelled = false;
    fetchScheduleItems(dataMartId, t => t.type === ScheduledTriggerType.CONNECTOR_RUN, {
      skipErrorToast: true,
    })
      .then(items => {
        if (cancelled) return;
        setInitialSchedules(items);
        // A new connector starts with a daily schedule; the user turns it off if not needed.
        setSchedules(items.length || !setsUpNewConnector ? items : [newScheduleItem()]);
        setSchedulesLoaded(true);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [isOpen, dataMartId, canScheduleAfterSave, hideRunAfterSave, setsUpNewConnector]);
  const [customConnectors, setCustomConnectors] = useState<CustomConnectorListItemDto[]>([]);
  const [isDirty, setIsDirty] = useState(false);
  const [selectedConnector, setSelectedConnector] = useState<ConnectorListItem | null>(null);
  const [selectedNode, setSelectedNode] = useState<string>('');
  const [selectedFields, setSelectedFields] = useState<string[]>([]);
  const [currentStep, setCurrentStep] = useState<number>(1);
  const [spreadsheetName, setSpreadsheetName] = useState<string | undefined>();
  // Kept past the step's unmount: Save comes on a later step.
  const listValueCountsRef = useRef<Record<string, ListValueCounts>>({});
  const handleListValueCounts = useCallback((counts: Record<string, ListValueCounts>) => {
    listValueCountsRef.current = counts;
  }, []);
  const handleOptionLabelChange = useCallback((field: string, label: string | undefined) => {
    if (field === 'SpreadsheetId') setSpreadsheetName(label);
  }, []);
  const [connectorConfiguration, setConnectorConfiguration] = useState<Record<string, unknown>>({});
  const [configurationIsValid, setConfigurationIsValid] = useState<boolean>(false);
  const [loadedSpecifications, setLoadedSpecifications] = useState<Set<string>>(new Set());
  const [loadedFields, setLoadedFields] = useState<Set<string>>(new Set());
  const [previewConfigurationKey, setPreviewConfigurationKey] = useState<string | null>(null);
  const [autoSelectPreviewDefaults, setAutoSelectPreviewDefaults] = useState(true);
  const [fieldsOnlyPreviewError, setFieldsOnlyPreviewError] = useState<string | null>(null);
  const fieldsOnlyPreviewStartedForOpenRef = useRef(false);
  // The pin submitted for a custom connector's source `version`. `undefined` means
  // "follow active" (the default for a fresh setup); a number pins that exact
  // published version. Kept separate from `selectedConnector.version`, which stays
  // the connector's active-version snapshot — needed by ConnectorVersionControl's
  // own staleness math — and must not be overwritten by the user's pin choice.
  const [pinnedVersion, setPinnedVersion] = useState<number | undefined>(undefined);
  const {
    connectors,
    connectorSpecification,
    connectorFields,
    loading,
    loadingSpecification,
    loadingFields,
    error,
    fetchAvailableConnectors,
    fetchConnectorSpecification,
    fetchConnectorFields,
    previewConnectorFields,
  } = useConnector();

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  // A failure is shown, not swallowed: without the list a saved custom connector cannot be
  // found, and the form had nothing to show and no way to change the configuration.
  const [customConnectorsError, setCustomConnectorsError] = useState<string | null>(null);
  const [customConnectorsSettled, setCustomConnectorsSettled] = useState(false);
  const loadCustomConnectors = useCallback(() => {
    setCustomConnectorsError(null);
    setCustomConnectorsSettled(false);
    new ConnectorBuilderApiService()
      .list()
      .then(setCustomConnectors)
      .catch((error: unknown) => {
        setCustomConnectors([]);
        setCustomConnectorsError(apiErrorMessage(error, 'The request failed'));
      })
      .finally(() => {
        setCustomConnectorsSettled(true);
      });
  }, []);
  useEffect(() => {
    loadCustomConnectors();
  }, [loadCustomConnectors]);

  const [target, setTarget] = useState<{ fullyQualifiedName: string; isValid: boolean } | null>(
    null
  );
  // Only the full wizard shows Target Setup; other modes must not ask for a conflict.
  const { conflict, isPending: isConflictPending } = useConnectorTargetConflict(
    dataMartId,
    mode === 'full' && !configurationOnly ? target : null
  );
  const isGoogleSheetsConnector = selectedConnector?.name === GOOGLE_SHEETS_CONNECTOR_NAME;
  const isUnpublishedConnector = selectedConnector
    ? isUnpublishedCustomConnector(selectedConnector)
    : false;
  const currentConfigurationKey = useMemo(
    () => getGoogleSheetsPreviewConfigurationKey(connectorConfiguration),
    [connectorConfiguration]
  );

  const steps = useMemo(() => {
    if (configurationOnly) {
      if (isGoogleSheetsConnector) {
        return [
          { id: 1, title: 'Configuration', description: 'Set up connector parameters' },
          { id: 2, title: 'Select Columns', description: 'Pick sheet columns' },
        ];
      }
      return [{ id: 1, title: 'Configuration', description: 'Set up connector parameters' }];
    }

    if (mode === 'fields-only') {
      return [{ id: 1, title: 'Select Fields', description: 'Pick specific fields' }];
    }

    if (isGoogleSheetsConnector) {
      return [
        { id: 1, title: 'Select Connector', description: 'Choose a data source' },
        { id: 2, title: 'Configuration', description: 'Set up connector parameters' },
        { id: 3, title: 'Select Columns', description: 'Pick sheet columns' },
        { id: 4, title: 'Target Setup', description: 'Configure destination' },
      ];
    }

    return [
      { id: 1, title: 'Select Connector', description: 'Choose a data source' },
      { id: 2, title: 'Configuration', description: 'Set up connector parameters' },
      { id: 3, title: 'Select Nodes', description: 'Choose data nodes' },
      { id: 4, title: 'Select Fields', description: 'Pick specific fields' },
      { id: 5, title: 'Target Setup', description: 'Configure destination' },
    ];
  }, [configurationOnly, isGoogleSheetsConnector, mode]);

  const totalSteps = steps.length;

  const customAsListItems = useMemo<ConnectorListItem[]>(
    () =>
      customConnectors.map(c => ({
        name: c.name,
        displayName: c.title || c.name,
        description: c.description ?? '',
        logoBase64: c.logo,
        docUrl: c.docUrl,
        isCustom: true,
        id: c.id,
        version: c.activeVersion ?? undefined,
      })),
    [customConnectors]
  );

  const allConnectors = useMemo(
    () => [...connectors, ...customAsListItems],
    [connectors, customAsListItems]
  );

  const loadSpecificationSafely = useCallback(
    async (connector: ConnectorListItem) => {
      const key = connectorKey(connector);
      if (!loadedSpecifications.has(key) && !loadingSpecification) {
        setLoadedSpecifications(prev => new Set(prev).add(key));
        await fetchConnectorSpecification(connector);
      }
    },
    [loadedSpecifications, loadingSpecification, fetchConnectorSpecification]
  );

  const loadFieldsSafely = useCallback(
    async (connector: ConnectorListItem) => {
      const key = connectorKey(connector);
      if (!loadedFields.has(key)) {
        setLoadedFields(prev => new Set(prev).add(key));
        await fetchConnectorFields(connector);
      }
    },
    [loadedFields, fetchConnectorFields]
  );

  useEffect(() => {
    if (!preselectedConnector) return;
    // An existing connector is hydrated by the effect below, which also applies initialStep.
    if (existingConnector) return;
    if (selectedConnector) return;
    if (allConnectors.length === 0) return;

    const found = allConnectors.find(c => c.name === preselectedConnector);
    if (found) {
      setSelectedConnector(found);
      setCurrentStep(initialStep ?? 2);
      // A never-published custom connector has no manifest to serve: both the
      // specification and the fields endpoints 404. Selecting it still tells the
      // step which connector to name in the "publish it first" notice, but the
      // requests are skipped so the step is not left blank by the failed fetch.
      if (isUnpublishedCustomConnector(found)) return;
      // if in full flow ensure fields/spec are loaded:
      void loadSpecificationSafely(found);
      if (
        !configurationOnly &&
        mode !== 'fields-only' &&
        found.name !== GOOGLE_SHEETS_CONNECTOR_NAME
      ) {
        void loadFieldsSafely(found);
      }
    }
  }, [
    preselectedConnector,
    existingConnector,
    allConnectors,
    selectedConnector,
    initialStep,
    configurationOnly,
    mode,
    loadSpecificationSafely,
    loadFieldsSafely,
  ]);

  const [connectorsRequested, setConnectorsRequested] = useState(false);
  const bundledSettled = (connectors.length > 0 || connectorsRequested) && !loading;
  const bundledListFailed = connectors.length === 0 && bundledSettled && Boolean(error);

  // Regular modes initialization
  useEffect(() => {
    // Load connectors if needed
    // Once per mount: a failed list is retried when the sheet opens again, never in a loop.
    if (connectors.length === 0 && !loading && !connectorsRequested) {
      setConnectorsRequested(true);
      void fetchAvailableConnectors();
    }

    // Setup existing connector
    // A pinned custom connector does not wait for the bundled list; an unpinned name does,
    // unless that list failed, so a bundled connector of the same name is not passed over.
    if (
      existingConnector &&
      allConnectors.length > 0 &&
      (connectors.length > 0 ||
        bundledListFailed ||
        existingConnector.source.version !== undefined) &&
      !selectedConnector
    ) {
      const { source, storage } = existingConnector;

      setSelectedNode(source.node);
      setSelectedFields(source.fields);
      setConnectorConfiguration(source.configuration[0] || {});
      setTarget({ fullyQualifiedName: storage.fullyQualifiedName, isValid: true });

      const matchedConnectorDef =
        source.version !== undefined
          ? allConnectors.find(c => c.name === source.name && c.isCustom)
          : allConnectors.find(c => c.name === source.name);
      if (matchedConnectorDef) {
        // For pinned custom connectors, carry the saved version so the spec/fields
        // for that exact published version are loaded. The selected connector itself
        // stays the active-version snapshot the version control compares the pin with.
        const existingConnectorDef =
          matchedConnectorDef.isCustom && source.version !== undefined
            ? { ...matchedConnectorDef, version: source.version }
            : matchedConnectorDef;
        setSelectedConnector(matchedConnectorDef);
        setPinnedVersion(source.version);
        const lockedFullSetup = lockConnector && mode === 'full' && !configurationOnly;
        const step = initialStep ?? (preselectedConnector || lockedFullSetup ? 2 : undefined);
        if (step !== undefined) setCurrentStep(step);

        void loadSpecificationSafely(existingConnectorDef);
        if (existingConnectorDef.name !== GOOGLE_SHEETS_CONNECTOR_NAME) {
          // Fields power both the Fields step and the data-level reconciliation at save.
          void loadFieldsSafely(existingConnectorDef);
        }
      }
    }

    // Configuration-only mode setup. Skipped when a preselectedConnector is
    // active — that case is owned entirely by the preselect effect above.
    // Without this guard, both effects read `selectedConnector === null` in
    // the same commit once the connector list populates, and this one (being
    // declared second) wins — overwriting the deep-linked connector with
    // `connectors[0]` (the alphabetically-first bundled connector).
    if (
      configurationOnly &&
      connectors.length > 0 &&
      !selectedConnector &&
      !existingConnector &&
      !preselectedConnector
    ) {
      const firstConnector = connectors[0];
      setSelectedConnector(firstConnector);
      void loadSpecificationSafely(firstConnector);
    }
  }, [
    mode,
    existingConnector,
    connectors,
    connectorsRequested,
    bundledListFailed,
    allConnectors,
    configurationOnly,
    loading,
    fetchAvailableConnectors,
    loadSpecificationSafely,
    loadFieldsSafely,
    selectedConnector,
    preselectedConnector,
    initialStep,
    lockConnector,
  ]);

  const effectiveDataLevel = useMemo(
    () => resolveEffectiveDataLevel(connectorConfiguration, connectorSpecification),
    [connectorConfiguration, connectorSpecification]
  );
  const availableSelectedNodeFields = useMemo(
    () =>
      connectorFields
        ?.find(field => field.name === selectedNode)
        ?.fields?.map(field => field.name) ?? [],
    [connectorFields, selectedNode]
  );

  // Union the persisted fields with whatever the effective DataLevel requires (e.g. TikTok
  // ad_insights needs ad_id at AUCTION_AD). No-op for nodes without uniqueKeysByDataLevel.
  // Falls back to the unchanged fields if connectorFields hasn't loaded yet, but that
  // window isn't user-reachable: loadFieldsSafely is always triggered for an existing
  // connector, and the Save button is disabled via isLoading={... || loadingFields} at
  // the <StepNavigation> call site below until that fetch settles.
  const fieldsForSave = useMemo(() => {
    const fields = existingConnector?.source.fields ?? selectedFields;
    if (!effectiveDataLevel) return fields;

    const node = existingConnector?.source.node ?? selectedNode;
    const required = connectorFields?.find(f => f.name === node)?.uniqueKeysByDataLevel?.[
      effectiveDataLevel
    ];
    return required?.length ? Array.from(new Set([...fields, ...required])) : fields;
  }, [existingConnector, selectedFields, selectedNode, effectiveDataLevel, connectorFields]);

  /**
   * Loads the schema of a connector the user has just picked, or of the version they pinned.
   *
   * Not through loadSpecificationSafely/loadFieldsSafely: their guards read this render's
   * loaded sets, where a connector picked before is still marked loaded (the key ignores the
   * version, and deleting it only lands on the next render), so they skipped exactly the fetch
   * a new pick needs and left the previous connector's or version's schema on screen. Both
   * fetches keep only the newest response, so a repeated click costs a request, not a mix-up.
   */
  const fetchSchemaFor = (connector: ConnectorListItem) => {
    const key = connectorKey(connector);
    setLoadedSpecifications(prev => new Set(prev).add(key));
    void fetchConnectorSpecification(connector);
    if (connector.name === GOOGLE_SHEETS_CONNECTOR_NAME) return;
    setLoadedFields(prev => new Set(prev).add(key));
    void fetchConnectorFields(connector);
  };

  // The sheet the target table is suggested from. When it changes while creating a
  // Google Sheets Data Mart, the target seeded from the previous sheet is dropped, so
  // going Back, picking another sheet and returning suggests a name for the new sheet
  // instead of keeping the old one.
  const googleSheetsSourceKeyRef = useRef<string | null>(null);

  const handleConnectorSelect = (connector: ConnectorListItem) => {
    setSelectedConnector(connector);
    setConnectorConfiguration({});
    setSpreadsheetName(undefined);
    setConfigurationIsValid(false);
    if (!selectedConnector || connectorKey(selectedConnector) !== connectorKey(connector)) {
      // The node, fields and target of the previous connector (or its sheet) must not
      // survive a connector change; the steps re-seed from the new connector. Re-clicking
      // the selected connector keeps whatever the user typed there.
      setSelectedNode('');
      setSelectedFields([]);
      setTarget(null);
      googleSheetsSourceKeyRef.current = null;
    }
    if (
      connector.name === GOOGLE_SHEETS_CONNECTOR_NAME ||
      selectedConnector?.name === GOOGLE_SHEETS_CONNECTOR_NAME
    ) {
      setSelectedNode('');
      setSelectedFields([]);
    }
    setPinnedVersion(undefined);
    setIsDirty(true);
    fetchSchemaFor(connector);
  };

  const handleChangeVersion = (version?: number) => {
    if (!selectedConnector) return;
    setPinnedVersion(version);
    setIsDirty(true);
    fetchSchemaFor({ ...selectedConnector, version });
  };

  const handleFieldSelect = (fieldName: string) => {
    setSelectedNode(fieldName);
    setSelectedFields([]);
    setIsDirty(true);
  };

  const handleFieldToggle = (fieldName: string, isChecked: boolean) => {
    const nextSelectedFields = isChecked
      ? selectedFields.includes(fieldName)
        ? selectedFields
        : [...selectedFields, fieldName]
      : selectedFields.filter(field => field !== fieldName);

    setSelectedFields(nextSelectedFields);
    if (isGoogleSheetsConnector) {
      setConnectorConfiguration(configuration =>
        withGoogleSheetsImportAllColumns(
          configuration,
          nextSelectedFields,
          availableSelectedNodeFields,
          selectedFields
        )
      );
    }
    setIsDirty(true);
  };

  const handleSelectAllFields = (fieldNames: string[], isSelected: boolean) => {
    const nextSelectedFields = isSelected
      ? [...selectedFields, ...fieldNames.filter(fieldName => !selectedFields.includes(fieldName))]
      : selectedFields.filter(fieldName => !fieldNames.includes(fieldName));

    setSelectedFields(nextSelectedFields);
    if (isGoogleSheetsConnector) {
      setConnectorConfiguration(configuration =>
        withGoogleSheetsImportAllColumns(
          configuration,
          nextSelectedFields,
          availableSelectedNodeFields,
          selectedFields
        )
      );
    }
    setIsDirty(true);
  };

  const handleTargetChange = (
    newTarget: { fullyQualifiedName: string; isValid: boolean } | null
  ) => {
    setTarget(newTarget);
    setIsDirty(true);
  };

  // Stores the object by reference on purpose, and `initialConfiguration` hands that
  // same reference back to ConfigurationStep. That step compares it against the last
  // value it reported (see its `lastEchoedConfigRef`) to tell its own echo apart from
  // a genuine outside change, and skips re-seeding the form on an echo.
  // Do not clone or normalise here (`{ ...configuration }`, structuredClone, etc.):
  // every echo would become a new reference, the step would re-seed on each keystroke,
  // and typed characters would be dropped again.
  const handleConfigurationChange = useCallback(
    (configuration: Record<string, unknown>, automatic?: boolean) => {
      setConnectorConfiguration(configuration);
      if (isGoogleSheetsConnector) {
        setPreviewConfigurationKey(null);
        if (!existingConnector) {
          const asText = (value: unknown) => (typeof value === 'string' ? value : '');
          const sourceKey = `${asText(configuration.SpreadsheetId)}\u0000${asText(configuration.SheetName)}`;
          if (
            googleSheetsSourceKeyRef.current !== null &&
            googleSheetsSourceKeyRef.current !== sourceKey
          ) {
            setTarget(null);
          }
          googleSheetsSourceKeyRef.current = sourceKey;
        }
      }
      // A preselected Credential or a filled-in value alone does not make the form dirty.
      if (!automatic) setIsDirty(true);
    },
    [existingConnector, isGoogleSheetsConnector]
  );

  const handleConfigurationValidationChange = useCallback((isValid: boolean) => {
    setConfigurationIsValid(isValid);
  }, []);

  useEffect(() => {
    if (connectorSpecification) {
      const hasRequiredFields = connectorSpecification.some(
        spec => spec.required && spec.name !== 'Fields'
      );
      if (!hasRequiredFields) {
        setConfigurationIsValid(true);
      }
    }
  }, [connectorSpecification]);

  useEffect(() => {
    const step = steps[currentStep - 1];
    if (selectedConnector) {
      trackEvent({
        event: 'connector_setup',
        category: selectedConnector.name,
        action: `step`,
        label: step.title,
        ...connectorSetupProperties(selectedConnector, pinnedVersion),
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentStep]);
  const loadGoogleSheetsPreviewFields = useCallback(
    async (options?: {
      connectorName?: string;
      configuration?: Record<string, unknown>;
      selectedFields?: string[];
    }) => {
      const connectorName = options?.connectorName ?? selectedConnector?.name;
      if (connectorName !== GOOGLE_SHEETS_CONNECTOR_NAME) {
        return false;
      }

      const configuration = options?.configuration ?? connectorConfiguration;
      const configurationKey = getGoogleSheetsPreviewConfigurationKey(configuration);
      setPreviewConfigurationKey(null);
      setFieldsOnlyPreviewError(null);

      try {
        const previewFields = await previewConnectorFields(
          connectorName,
          configuration,
          dataMartId
        );
        if (!previewFields) {
          if (mode === 'fields-only') {
            setFieldsOnlyPreviewError('Failed to load Google Sheets columns');
          }
          return false;
        }
        if (previewFields.length === 0) {
          throw new Error('No columns were found in the selected Google Sheets tab');
        }

        const sheetNode = previewFields[0];
        const availableFieldNames = sheetNode.fields?.map(field => field.name) ?? [];
        const availableUserFieldNames = withoutGoogleSheetsSystemFields(availableFieldNames);
        const defaultFields = (
          sheetNode.defaultFields?.length ? sheetNode.defaultFields : availableFieldNames
        ).filter(fieldName => availableFieldNames.includes(fieldName));

        if (availableUserFieldNames.length === 0) {
          throw new Error('No columns were found in the selected Google Sheets tab');
        }

        const selectedFieldsToPreserve = options?.selectedFields ?? selectedFields;
        const hasPreviousSelection = selectedFieldsToPreserve.length > 0;
        const nextSelectedFields = resolveGoogleSheetsPreviewSelection(
          configuration,
          options?.selectedFields ?? selectedFields,
          availableFieldNames,
          defaultFields
        );

        setSelectedNode(sheetNode.name);
        setSelectedFields(nextSelectedFields);
        setAutoSelectPreviewDefaults(!hasPreviousSelection);
        setPreviewConfigurationKey(configurationKey);

        return true;
      } catch (error) {
        const message = apiErrorMessage(error, 'Failed to load Google Sheets columns');
        if (mode === 'fields-only') {
          setFieldsOnlyPreviewError(message);
        }
        const status = (error as { response?: { status?: number } }).response?.status;
        const handledByGlobalInterceptor = status === 400 || status === 403 || status === 404;
        if (mode !== 'fields-only' && !handledByGlobalInterceptor) {
          toast.error(message);
        }
        return false;
      }
    },
    [
      connectorConfiguration,
      dataMartId,
      mode,
      previewConnectorFields,
      selectedConnector?.name,
      selectedFields,
    ]
  );

  useEffect(() => {
    if (!isOpen) {
      fieldsOnlyPreviewStartedForOpenRef.current = false;
      setFieldsOnlyPreviewError(null);
      return;
    }

    if (mode !== 'fields-only') {
      return;
    }

    if (!existingConnector || selectedConnector?.name !== GOOGLE_SHEETS_CONNECTOR_NAME) {
      return;
    }

    if (fieldsOnlyPreviewStartedForOpenRef.current) return;
    fieldsOnlyPreviewStartedForOpenRef.current = true;

    void loadGoogleSheetsPreviewFields({
      connectorName: existingConnector.source.name,
      configuration: existingConnector.source.configuration[0] || {},
      selectedFields: existingConnector.source.fields,
    });
  }, [existingConnector, isOpen, loadGoogleSheetsPreviewFields, mode, selectedConnector?.name]);

  const handleNext = async () => {
    const shouldPreviewGoogleSheetsFields =
      isGoogleSheetsConnector &&
      ((!configurationOnly && currentStep === 2) || (configurationOnly && currentStep === 1));
    if (shouldPreviewGoogleSheetsFields) {
      const loadedPreview = await loadGoogleSheetsPreviewFields();
      if (!loadedPreview) {
        return;
      }
    }

    if (currentStep < totalSteps) {
      setCurrentStep(currentStep + 1);
    }
  };

  const handleBack = () => {
    if (currentStep > 1) {
      setCurrentStep(currentStep - 1);
    }
  };

  const canGoNext = () => {
    if (configurationOnly) {
      if (currentStep === 1) {
        return selectedConnector !== null && configurationIsValid;
      }
      return (
        isGoogleSheetsConnector &&
        previewConfigurationKey === currentConfigurationKey &&
        selectedNode !== '' &&
        selectedFields.some(fieldName => !isGoogleSheetsSystemField(fieldName))
      );
    }

    if (mode === 'fields-only') {
      switch (currentStep) {
        case 1:
          if (isGoogleSheetsConnector) {
            const hasPreviewedSheetColumns = connectorFields?.some(field => {
              return (
                field.name === selectedNode &&
                field.fields?.some(sheetField => !isGoogleSheetsSystemField(sheetField.name))
              );
            });

            return (
              previewConfigurationKey === currentConfigurationKey &&
              Boolean(hasPreviewedSheetColumns) &&
              selectedFields.some(fieldName => !isGoogleSheetsSystemField(fieldName))
            );
          }

          return selectedFields.length > 0;
        default:
          return false;
      }
    }

    switch (currentStep) {
      case 1:
        return selectedConnector !== null;
      case 2:
        return configurationIsValid;
      case 3:
        if (isGoogleSheetsConnector) {
          return (
            previewConfigurationKey === currentConfigurationKey &&
            selectedNode !== '' &&
            selectedFields.some(fieldName => !isGoogleSheetsSystemField(fieldName))
          );
        }
        return selectedNode !== '';
      case 4:
        if (isGoogleSheetsConnector) {
          return target !== null && target.fullyQualifiedName !== '' && target.isValid;
        }
        return selectedFields.length > 0;
      case 5:
        return target !== null && target.fullyQualifiedName !== '' && target.isValid;
      default:
        return false;
    }
  };

  const canGoBack = () => {
    if (lockConnector && mode === 'full' && !configurationOnly && currentStep === 2) return false;
    return currentStep > 1;
  };

  const getDestinationName = (
    connectorFields: ConnectorFieldsResponseApiDto[] | null,
    selectedNode: string
  ): string => {
    if (!connectorFields) return selectedNode;

    const field = connectorFields.find(field => field.name === selectedNode);
    return field?.destinationName ?? selectedNode;
  };

  // The Configuration step is driven by `connectorSpecification`, which stays null
  // for a connector with no published version — the backend serves published
  // manifests only. Say so instead of rendering an empty step.
  const renderUnpublishedNotice = () => {
    const builderPath = selectedConnector?.id
      ? `/connectors/builder/${selectedConnector.id}`
      : null;
    return (
      <div
        role='alert'
        className='flex min-h-48 flex-col items-center justify-center gap-3 text-center'
      >
        <p className='text-sm font-medium'>{selectedConnector?.displayName}</p>
        <p className='text-muted-foreground text-sm'>
          Not published yet — publish it in the builder first.
        </p>
        {builderPath && (
          <Button
            type='button'
            size='sm'
            variant='outline'
            onClick={() => {
              navigate(builderPath, { state: BUILDER_STATE });
            }}
          >
            Open in builder
          </Button>
        )}
      </div>
    );
  };

  const retryConnectors = () => {
    void fetchAvailableConnectors();
  };

  const renderLoadError = (message: string, testId?: string) => (
    <div
      role='alert'
      data-testid={testId}
      className='flex min-h-48 flex-col items-center justify-center gap-3 text-center'
    >
      <p className='text-destructive text-sm'>{message}</p>
      {bundledListFailed && (
        <Button type='button' size='sm' variant='outline' onClick={retryConnectors}>
          <RefreshCw className='h-4 w-4' />
          Try again
        </Button>
      )}
    </div>
  );

  // Both lists have answered and none holds the connector this form was opened for.
  const targetName = preselectedConnector ?? existingConnector?.source.name;
  const targetIsListed = allConnectors.some(
    c =>
      c.name === targetName &&
      (Boolean(preselectedConnector) ||
        existingConnector?.source.version === undefined ||
        c.isCustom)
  );
  const connectorNotFound =
    !selectedConnector &&
    bundledSettled &&
    customConnectorsSettled &&
    (targetName ? !targetIsListed : allConnectors.length === 0);

  const renderPendingOrError = (pending: boolean, fallback: string) =>
    pending ? <AppWizardStepLoading /> : renderLoadError(error ?? fallback);

  const renderCurrentStep = () => {
    if (configurationOnly && currentStep === 1) {
      if (isUnpublishedConnector) {
        return renderUnpublishedNotice();
      }
      // Editing a saved configuration may re-pick the source's version; adding another
      // configuration to the source may not.
      const isEditingExisting = Boolean(existingConnector?.source.configuration.length);
      if (!connectorSpecification || !selectedConnector) {
        if (connectorNotFound) {
          return renderLoadError(error ?? customConnectorsError ?? 'Connector not found.');
        }
        return renderPendingOrError(
          loading ||
            loadingSpecification ||
            (selectedConnector
              ? !loadedSpecifications.has(connectorKey(selectedConnector))
              : !error),
          'Could not load the connector settings.'
        );
      }
      return (
        <ConfigurationStep
          connector={selectedConnector}
          connectorSpecification={connectorSpecification}
          onConfigurationChange={handleConfigurationChange}
          onOptionLabelChange={handleOptionLabelChange}
          onListValueCounts={handleListValueCounts}
          onValidationChange={handleConfigurationValidationChange}
          initialConfiguration={connectorConfiguration}
          loading={loadingSpecification}
          isEditingExisting={isEditingExisting}
          disabled={isGoogleSheetsConnector && loadingFields}
          pinnedVersion={pinnedVersion}
          onChangeVersion={isEditingExisting ? handleChangeVersion : undefined}
        />
      );
    }

    if (configurationOnly && currentStep === 2 && isGoogleSheetsConnector) {
      return selectedNode && connectorFields ? (
        <FieldsSelectionStep
          connector={selectedConnector}
          connectorFields={connectorFields}
          selectedField={selectedNode}
          selectedFields={selectedFields}
          onFieldToggle={handleFieldToggle}
          onSelectAllFields={handleSelectAllFields}
          itemLabel='columns'
          searchPlaceholder='Search column'
          autoSelectDefaultFields={autoSelectPreviewDefaults}
        />
      ) : (
        renderPendingOrError(loadingFields, 'Could not load the sheet columns.')
      );
    }

    if (mode === 'fields-only') {
      switch (currentStep) {
        case 1:
          return selectedConnector &&
            selectedNode &&
            connectorFields &&
            (!isGoogleSheetsConnector || previewConfigurationKey === currentConfigurationKey) ? (
            <FieldsSelectionStep
              connector={selectedConnector}
              connectorFields={connectorFields}
              selectedField={selectedNode}
              selectedFields={selectedFields}
              configuration={connectorConfiguration}
              onFieldToggle={handleFieldToggle}
              onSelectAllFields={handleSelectAllFields}
              itemLabel={
                selectedConnector.name === GOOGLE_SHEETS_CONNECTOR_NAME ? 'columns' : 'fields'
              }
              searchPlaceholder={
                selectedConnector.name === GOOGLE_SHEETS_CONNECTOR_NAME
                  ? 'Search column'
                  : 'Search field'
              }
              autoSelectDefaultFields={
                selectedConnector.name === GOOGLE_SHEETS_CONNECTOR_NAME
                  ? autoSelectPreviewDefaults
                  : undefined
              }
            />
          ) : isGoogleSheetsConnector && loadingFields ? (
            <AppWizardStepLoading variant='list' />
          ) : isGoogleSheetsConnector && fieldsOnlyPreviewError ? (
            <div
              role='alert'
              className='flex min-h-48 flex-col items-center justify-center gap-3 text-center'
            >
              <p className='text-destructive text-sm'>{fieldsOnlyPreviewError}</p>
              <Button
                type='button'
                size='sm'
                variant='outline'
                aria-label='Retry loading Google Sheets columns'
                onClick={() => {
                  fieldsOnlyPreviewStartedForOpenRef.current = true;
                  void loadGoogleSheetsPreviewFields({
                    connectorName: existingConnector?.source.name,
                    configuration: existingConnector?.source.configuration[0] ?? {},
                    selectedFields: existingConnector?.source.fields,
                  });
                }}
              >
                <RefreshCw className='h-4 w-4' />
                Retry
              </Button>
            </div>
          ) : isGoogleSheetsConnector ? (
            <AppWizardStepLoading variant='list' />
          ) : connectorNotFound ? (
            renderLoadError(error ?? customConnectorsError ?? 'Connector not found.')
          ) : (
            renderPendingOrError(
              loading ||
                loadingFields ||
                (selectedConnector ? !loadedFields.has(connectorKey(selectedConnector)) : !error),
              'Could not load the connector fields.'
            )
          );
        default:
          return null;
      }
    }

    switch (currentStep) {
      case 1:
        if (lockConnector) {
          const lockedError =
            error ?? (connectorNotFound ? (customConnectorsError ?? 'Connector not found.') : null);
          return lockedError ? (
            renderLoadError(lockedError, 'locked-connector-error')
          ) : (
            <AppWizardStepLoading variant='list' />
          );
        }
        return (
          <ConnectorSelectionStep
            connectors={connectors}
            selectedConnector={selectedConnector}
            loading={loading}
            error={error}
            onRetry={bundledListFailed ? retryConnectors : undefined}
            onConnectorSelect={handleConnectorSelect}
            onConnectorDoubleClick={() => {
              setCurrentStep(prev => (prev < totalSteps ? prev + 1 : prev));
            }}
            customConnectors={customAsListItems}
            // The builder opens only for admins and editors, so nobody else is sent to it.
            onCreateNew={
              canEdit
                ? () => {
                    navigate('/connectors/builder/new', { state: BUILDER_STATE });
                  }
                : undefined
            }
            onEditConnector={
              canEdit
                ? connector => {
                    if (connector.id) {
                      navigate(`/connectors/builder/${connector.id}`, { state: BUILDER_STATE });
                    }
                  }
                : undefined
            }
          />
        );
      case 2:
        if (isUnpublishedConnector) {
          return renderUnpublishedNotice();
        }
        if (!connectorSpecification) {
          if (loadingSpecification) return <AppWizardStepLoading />;
          // A later successful fetch clears the shared error; the step still must not go blank.
          return renderLoadError(error ?? 'Could not load the connector settings.');
        }
        return selectedConnector ? (
          <ConfigurationStep
            connector={selectedConnector}
            connectorSpecification={connectorSpecification}
            onConfigurationChange={handleConfigurationChange}
            onOptionLabelChange={handleOptionLabelChange}
            onListValueCounts={handleListValueCounts}
            onValidationChange={handleConfigurationValidationChange}
            initialConfiguration={connectorConfiguration}
            loading={loadingSpecification}
            isEditingExisting={false}
            disabled={isGoogleSheetsConnector && loadingFields}
            pinnedVersion={pinnedVersion}
            onChangeVersion={handleChangeVersion}
          />
        ) : null;
      case 3:
        if (isGoogleSheetsConnector) {
          return selectedNode && connectorFields ? (
            <FieldsSelectionStep
              connector={selectedConnector}
              connectorFields={connectorFields}
              selectedField={selectedNode}
              selectedFields={selectedFields}
              onFieldToggle={handleFieldToggle}
              onSelectAllFields={handleSelectAllFields}
              itemLabel='columns'
              searchPlaceholder='Search column'
              autoSelectDefaultFields={autoSelectPreviewDefaults}
            />
          ) : null;
        }

        return selectedConnector && connectorFields ? (
          <NodesSelectionStep
            connectorFields={connectorFields}
            connector={selectedConnector}
            selectedField={selectedNode}
            connectorName={selectedConnector.displayName}
            loading={loadingFields}
            onFieldSelect={handleFieldSelect}
          />
        ) : null;
      case 4:
        if (isGoogleSheetsConnector) {
          // Suggest the table from the selected sheet, not the connector's generic
          // `google_sheets`: two sheets of one document must not default to one table.
          return selectedNode && connectorFields ? (
            <TargetSetupStep
              dataStorageType={dataStorageType}
              fixedDatasetName={fixedDatasetName}
              destinationName={suggestGoogleSheetsTableName(
                connectorConfiguration.SheetName,
                spreadsheetName
              )}
              conflict={conflict}
              canSchedule={canScheduleAfterSave && schedulesLoaded}
              schedules={schedules}
              onSchedulesChange={setSchedules}
              schedulesWaitForPublish={isDraft}
              hideSchedule={hideRunAfterSave}
              connectorName={selectedConnector.displayName}
              target={target}
              onTargetChange={handleTargetChange}
              replacesTable
            />
          ) : null;
        }

        return selectedConnector && selectedNode && connectorFields ? (
          <FieldsSelectionStep
            connector={selectedConnector}
            connectorFields={connectorFields}
            selectedField={selectedNode}
            selectedFields={selectedFields}
            configuration={connectorConfiguration}
            onFieldToggle={handleFieldToggle}
            onSelectAllFields={handleSelectAllFields}
          />
        ) : null;
      case 5:
        return selectedNode && connectorFields ? (
          <TargetSetupStep
            dataStorageType={dataStorageType}
            fixedDatasetName={fixedDatasetName}
            destinationName={getDestinationName(connectorFields, selectedNode)}
            connectorName={selectedConnector?.displayName ?? ''}
            target={target}
            onTargetChange={handleTargetChange}
            conflict={conflict}
            canSchedule={canScheduleAfterSave && schedulesLoaded}
            schedules={schedules}
            onSchedulesChange={setSchedules}
            schedulesWaitForPublish={isDraft}
            hideSchedule={hideRunAfterSave}
          />
        ) : null;
      default:
        return null;
    }
  };

  return (
    <AppWizard>
      <AppWizardLayout>
        {customConnectorsError && (
          <div
            role='alert'
            data-testid='custom-connectors-error'
            className='mb-4 flex items-center justify-between gap-3 rounded-md border border-red-200 p-3 text-sm text-red-700 dark:border-red-900 dark:text-red-400'
          >
            <span>Custom connectors could not be loaded: {customConnectorsError}</span>
            <Button variant='outline' size='sm' onClick={loadCustomConnectors}>
              <RefreshCw className='h-4 w-4' />
              Try again
            </Button>
          </div>
        )}
        {renderCurrentStep()}
      </AppWizardLayout>

      <AppWizardActions variant='horizontal'>
        <StepNavigation
          currentStep={currentStep}
          totalSteps={totalSteps}
          canGoNext={canGoNext()}
          canGoBack={canGoBack()}
          isLoading={loadingSpecification || loadingFields}
          onNext={() => {
            void handleNext();
          }}
          onBack={handleBack}
          // Each run replaces a conflicting table, so Save & Run waits for a clear answer.
          canRunAfterSave={
            canRunAfterSave && !hideRunAfterSave && !isConflictPending && !conflict?.conflict
          }
          runIsMainAction={isDraft}
          onFinish={runAfterSave => {
            if (selectedConnector) {
              const opened = existingConnector?.source.configuration[0] ?? {};
              const fields = Object.keys(listValueCountsRef.current).map(name => ({
                name,
                multiple: Boolean(
                  connectorSpecification?.find(spec => spec.name === name && isMultipleField(spec))
                ),
              }));
              for (const field of changedListFields(fields, connectorConfiguration, opened)) {
                trackFieldOptionsSet(selectedConnector, field, listValueCountsRef.current[field]);
              }
            }
            const submit = (connector: ConnectorConfig) => {
              onSubmit(
                connector,
                runAfterSave,
                schedulesLoaded ? { initial: initialSchedules, items: schedules } : undefined
              );
            };
            const availableFields = availableSelectedNodeFields;
            // A saved field the connector no longer has gets no checkbox, so nothing could
            // unselect it. It is dropped once the node's fields have loaded; until then the
            // selection is kept as saved, so a failed fetch cannot empty it.
            const activeSelectedFields =
              selectedConnector?.name === GOOGLE_SHEETS_CONNECTOR_NAME || availableFields.length > 0
                ? getAvailableGoogleSheetsSelectedFields(selectedFields, availableFields)
                : selectedFields;

            if (configurationOnly && selectedConnector) {
              const configuration = isGoogleSheetsConnector
                ? withGoogleSheetsImportAllColumns(
                    connectorConfiguration,
                    selectedFields,
                    availableFields,
                    existingConnector?.source.fields
                  )
                : connectorConfiguration;
              submit({
                source: {
                  name: selectedConnector.name,
                  configuration: [configuration],
                  node: existingConnector?.source.node ?? selectedNode,
                  fields: isGoogleSheetsConnector ? activeSelectedFields : fieldsForSave,
                  ...(selectedConnector.isCustom && pinnedVersion !== undefined
                    ? { version: pinnedVersion }
                    : {}),
                },
                storage: existingConnector?.storage ?? {
                  fullyQualifiedName: existingConnector?.storage.fullyQualifiedName ?? '',
                },
              });
              trackEvent({
                event: 'connector_setup',
                category: selectedConnector.name,
                action: 'created',
                label: 'configuration-only',
                ...connectorSetupProperties(selectedConnector, pinnedVersion),
              });
            } else if (mode === 'fields-only' && existingConnector) {
              submit({
                source: {
                  ...existingConnector.source,
                  configuration:
                    existingConnector.source.name === GOOGLE_SHEETS_CONNECTOR_NAME
                      ? [
                          withGoogleSheetsImportAllColumns(
                            existingConnector.source.configuration[0] ?? {},
                            selectedFields,
                            availableFields,
                            existingConnector.source.fields
                          ),
                        ]
                      : existingConnector.source.configuration,
                  fields: activeSelectedFields,
                },
                storage: existingConnector.storage,
              });
              trackEvent({
                event: 'connector_setup',
                category: existingConnector.source.name,
                action: 'created',
                label: 'fields-only',
                ...connectorSetupProperties(selectedConnector, existingConnector.source.version),
              });
            } else if (selectedConnector && target) {
              submit({
                source: {
                  name: selectedConnector.name,
                  configuration: [
                    selectedConnector.name === GOOGLE_SHEETS_CONNECTOR_NAME
                      ? withGoogleSheetsImportAllColumns(
                          connectorConfiguration,
                          selectedFields,
                          availableFields,
                          existingConnector?.source.fields
                        )
                      : connectorConfiguration,
                  ],
                  node: selectedNode,
                  fields: activeSelectedFields,
                  ...(selectedConnector.isCustom && pinnedVersion !== undefined
                    ? { version: pinnedVersion }
                    : {}),
                },
                storage: {
                  fullyQualifiedName: target.fullyQualifiedName,
                },
              });
              trackEvent({
                event: 'connector_setup',
                category: selectedConnector.name,
                action: 'created',
                label: 'full',
                ...connectorSetupProperties(selectedConnector, pinnedVersion),
              });
            }
            setIsDirty(false);
          }}
        />
      </AppWizardActions>
    </AppWizard>
  );
}
