import type { ConnectorListItem } from '../../../../shared/model/types/connector';
import type { ConnectorSpecificationResponseApiDto } from '../../../../shared/api';
import { ConnectorVersionControl } from '../../ConnectorDefinitionField/ConnectorVersionControl';
import { StepperHeroBlock } from '../components';
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AppWizardStepSection,
  AppWizardStep,
  AppWizardStepHero,
  AppWizardStepLoading,
} from '@owox/ui/components/common/wizard';
import { OpenIssueLink } from '../components';
import { Unplug } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { SECRET_MASK } from '../../../../../../shared/constants/secrets';
import { ConfigurationListRender } from './ConfigurationStep/ConfigurationListRender';
import { ConnectorCredentialField } from './ConfigurationStep/ConnectorCredentialField';
import { CredentialsLoadError } from '../../../../../connector-builder/shared/components/CredentialsLoadError';
import { AUTH_TYPE, bundledKeyNames } from './ConfigurationStep/connector-credential-keys';
import { useAddSpreadsheetAction } from './ConfigurationStep/useAddSpreadsheetAction';
import { DataMartContext } from '../../../../../data-marts/edit/model/context/context';
import { CopyConfigurationButton } from '../../../../../data-marts/edit/components/DataMartDefinitionSettings/form/CopyConfigurationButton';
import type { DataMartResponseDto } from '../../../../../data-marts/shared/types/api';
import { credentialsService, sourceAuthVariant, type Credential } from '../../../../../credentials';
import { credentialsLoadReason } from '../../../../../connector-builder/shared/model/hooks/useTestCredentials';
import { ConnectorBuilderApiService } from '../../../../../connector-builder/shared/api/connector-builder-api.service';
import type {
  CredentialRequirementDto,
  FittingCredentialsQuery,
} from '../../../../../connector-builder/shared/api/types';
import {
  getDynamicOptionsDependencyKey,
  hasDynamicOptions,
  hasMeaningfulValue,
  isMultipleField,
  listNouns,
  listWaitsForCredential,
} from '../../../../shared/utils/dynamic-options.utils';
import {
  createRequestQueue,
  useConnectorFieldOptions,
  type ConnectorFieldOptionsState,
} from '../../../../shared/model/hooks/useConnectorFieldOptions';
import { trackEvent } from '../../../../../../utils';
import {
  connectorSetupProperties,
  countListValues,
  type ListValueCounts,
} from '../../../../shared/model/connector-setup-analytics';
import { ConnectorSpecificationAttribute } from '../../../../shared/enums/connector-specification-attribute.enum';
import {
  GOOGLE_SHEETS_CONNECTOR_NAME,
  hasValidGoogleSheetsServiceAccountConfiguration,
} from '../../../../shared/utils/google-sheets-fields.utils';
import {
  applyFillIns,
  fillInHints,
  forgetFillIn,
  mixedFills,
  type FillInList,
  type FillIns,
} from './connector-fill-ins';

/** What one value of a `fills` target is called in the mixed-values warning. */
const FILL_NOUNS: Readonly<Record<string, string>> = {
  CustomerID: 'customer',
  LoginCustomerId: 'manager',
};

interface ConfigurationStepProps {
  connector: ConnectorListItem;
  connectorSpecification: ConnectorSpecificationResponseApiDto[] | null;
  /** `automatic`: the form picked a Credential or filled in a value for the user.
   * That alone does not make the form dirty. */
  onConfigurationChange?: (configuration: Record<string, unknown>, automatic?: boolean) => void;
  onValidationChange?: (isValid: boolean) => void;
  initialConfiguration?: Record<string, unknown>;
  loading?: boolean;
  isEditingExisting?: boolean;
  disabled?: boolean;
  /** The pin submitted for this source's version (undefined = follow active).
   * Passed by the first-time "Set Up Connector" wizard and when editing a saved
   * configuration — omitted when adding another configuration to a source, where
   * the version is fixed at the source level and must not be re-picked. */
  pinnedVersion?: number;
  /** Present only when the version is user-choosable at this call site; its mere
   * presence is what gates rendering ConnectorVersionControl below. */
  onChangeVersion?: (version?: number) => void;
  /** The label of a dynamic options field's selected value, e.g. a spreadsheet's name. */
  onOptionLabelChange?: (field: string, label: string | undefined) => void;
  /** Leaves out the optional fields: the caller offers them elsewhere */
  requiredOnly?: boolean;
  /** The counts of each list field's current value, for the Save analytics. */
  onListValueCounts?: (counts: Record<string, ListValueCounts>) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTopLevelMigrationTarget(spec: ConnectorSpecificationResponseApiDto): boolean {
  const attributes = spec.attributes ?? [];

  return (
    !spec.oneOf &&
    spec.name !== 'Fields' &&
    !attributes.includes(ConnectorSpecificationAttribute.DEPRECATED) &&
    !attributes.includes(ConnectorSpecificationAttribute.HIDE_IN_CONFIG_FORM)
  );
}

function migrateNestedConfigValuesToTopLevel(
  config: Record<string, unknown>,
  specs: ConnectorSpecificationResponseApiDto[]
): Record<string, unknown> {
  const nextConfig = { ...config };
  const topLevelFields = specs.filter(isTopLevelMigrationTarget).map(spec => spec.name);

  for (const spec of specs) {
    if (!spec.oneOf) continue;

    const oneOfConfig = nextConfig[spec.name];
    if (!isRecord(oneOfConfig)) continue;

    for (const optionConfig of Object.values(oneOfConfig)) {
      if (!isRecord(optionConfig)) continue;

      for (const fieldName of topLevelFields) {
        if (nextConfig[fieldName] !== undefined) continue;
        if (Object.prototype.hasOwnProperty.call(optionConfig, fieldName)) {
          nextConfig[fieldName] = optionConfig[fieldName];
        }
      }
    }
  }

  return nextConfig;
}

/**
 * Builds the form state from a configuration handed in by the parent: nested
 * values are migrated to the top level, spec defaults and the first option of a
 * `oneOf` field fill what is unset, and secrets of a saved configuration are
 * masked. Every (re)seed goes through here, so a rule added to it applies both
 * to a fresh and to an existing configuration.
 */
const isSecretSpec = (spec: ConnectorSpecificationResponseApiDto) =>
  Array.isArray(spec.attributes) && spec.attributes.includes('SECRET');

/**
 * The secrets a saved configuration has a value for. A version picked while editing can add a
 * secret with nothing stored behind it; masking that one made it pass as set, and the mask was
 * dropped on save, so every run failed on the empty value.
 */
function savedSecretNames(
  initialConfiguration: Record<string, unknown> | undefined,
  specs: ConnectorSpecificationResponseApiDto[]
): Set<string> {
  const config = migrateNestedConfigValuesToTopLevel({ ...(initialConfiguration ?? {}) }, specs);
  return new Set(
    specs.filter(spec => isSecretSpec(spec) && config[spec.name] !== undefined).map(s => s.name)
  );
}

function seedConfiguration(
  initialConfiguration: Record<string, unknown> | undefined,
  specs: ConnectorSpecificationResponseApiDto[],
  isEditingExisting: boolean,
  keyNames: ReadonlySet<string>
): Record<string, unknown> {
  const config = migrateNestedConfigValuesToTopLevel({ ...(initialConfiguration ?? {}) }, specs);
  const saved = savedSecretNames(initialConfiguration, specs);

  specs.forEach(spec => {
    const isSecret = isSecretSpec(spec);

    // A key value comes from the Credential, never from a default; a hidden key keeps its default on the typed path.
    if (config[spec.name] === undefined && spec.default !== undefined && !keyNames.has(spec.name)) {
      config[spec.name] = spec.default;
    }

    // The oneOf renderer seeds its first option in a mount effect too, but that
    // write lands before the seeding below replaces the state and is lost,
    // leaving the field unset until the user touches it.
    const firstOption = spec.oneOf?.[0]?.value;
    if (config[spec.name] === undefined && firstOption) {
      config[spec.name] = { [firstOption]: {} };
    }

    if (isEditingExisting && isSecret && saved.has(spec.name)) {
      config[spec.name] = SECRET_MASK;
    }
  });

  return config;
}

type ReuseRefusal = 'none' | 'unavailable' | 'unfit' | 'failed';

/** Why a copy from another Data Mart did not take its Credential. */
const REUSE_REFUSAL_MESSAGE: Record<ReuseRefusal, string> = {
  none: 'It has no Credential yet: select a Credential.',
  unavailable: 'Its Credential is not available to you: select a Credential.',
  unfit: 'Its Credential does not fit this connector version: select a Credential.',
  failed: 'Your Credentials could not be loaded: select a Credential.',
};

const credentialIdOf = (config: Record<string, unknown> | undefined) =>
  typeof config?._credential_id === 'string' ? config._credential_id : null;

/** A saved configuration not yet moved to a Credential, still running on the key it holds. */
function holdsOldKey(config: Record<string, unknown>, keyNames: ReadonlySet<string>): boolean {
  if (credentialIdOf(config) || !config._id) return false;
  return '_secrets_id' in config || [...keyNames].some(name => hasMeaningfulValue(config[name]));
}

type ListStateChange = (field: string, state: ConnectorFieldOptionsState | undefined) => void;

/** Loads one list into the form's map, so a list in a closed section loads too. */
function ConnectorFieldOptionsLoader({
  onChange,
  ...params
}: Parameters<typeof useConnectorFieldOptions>[0] & { onChange: ListStateChange }) {
  const { status, options, truncated, error, errorKind, loadedKey, reload } =
    useConnectorFieldOptions(params);
  const { field } = params;
  // Before paint, so the field never shows a list that is not reported yet.
  useLayoutEffect(() => {
    onChange(field, { status, options, truncated, error, errorKind, loadedKey, reload });
  }, [field, onChange, status, options, truncated, error, errorKind, loadedKey, reload]);
  useLayoutEffect(
    () => () => {
      onChange(field, undefined);
    },
    [field, onChange]
  );
  return null;
}

export function ConfigurationStep({
  connector,
  connectorSpecification,
  onConfigurationChange,
  onValidationChange,
  initialConfiguration,
  loading = false,
  isEditingExisting = false,
  disabled = false,
  pinnedVersion,
  onChangeVersion,
  onOptionLabelChange,
  requiredOnly = false,
  onListValueCounts,
}: ConfigurationStepProps) {
  const [configuration, setConfiguration] = useState<Record<string, unknown>>({});
  const initializedRef = useRef(false);
  // The object a seed put in state: it is the parent's configuration, not an edit to report.
  const seededConfigRef = useRef<Record<string, unknown> | null>(null);
  // The Credential field mounts after the seed, so a Credential it picks is not overwritten by it.
  const [seeded, setSeeded] = useState(false);
  const autoSelectedRef = useRef(false);
  // The exact object a fill-in made: a member edit in the same render makes another object.
  const fillInConfigRef = useRef<Record<string, unknown> | null>(null);
  // The exact object last reported upwards. The wizard stores it as-is and hands it
  // straight back as `initialConfiguration`, so reference equality identifies our
  // own echo and distinguishes it from a genuine outside change.
  const lastEchoedConfigRef = useRef<Record<string, unknown> | null>(null);
  const [secretEditing, setSecretEditing] = useState<Record<string, boolean>>({});
  // Taken when a configuration is seeded, not from the echo of each edit: clicking Edit empties
  // a stored secret, which must not turn it into one with nothing stored.
  const [storedSecrets, setStoredSecrets] = useState<ReadonlySet<string>>(new Set());
  const [managedOAuthModes, setManagedOAuthModes] = useState<Partial<Record<string, boolean>>>({});
  // A restricted Credential is not in the list, so its own id must not be shown as a selection.
  const [seededCredentialId, setSeededCredentialId] = useState<string | null>(null);
  const dataMart = useContext(DataMartContext)?.dataMart;
  // Every list of the form, keyed by field: fill-ins and warnings read one source.
  const [lists, setLists] = useState<Readonly<Record<string, ConnectorFieldOptionsState>>>({});
  const handleListChange = useCallback<ListStateChange>((field, state) => {
    setLists(previous =>
      state
        ? { ...previous, [field]: state }
        : Object.fromEntries(Object.entries(previous).filter(([name]) => name !== field))
    );
  }, []);
  // A custom connector's list takes a test slot, so one form loads one list at a time.
  const [listQueue] = useState(() => createRequestQueue());
  // The version the form's specification was loaded for, so the list matches the fields shown.
  const listVersion = connector.isCustom ? (pinnedVersion ?? connector.version) : undefined;
  const [fillIns, setFillIns] = useState<FillIns>({});

  // A custom connector's key parameters, as the server parses the version the Data Mart runs.
  const requirementKey = connector.isCustom
    ? JSON.stringify({
        connectorName: connector.name,
        ...(pinnedVersion !== undefined ? { version: pinnedVersion } : {}),
      })
    : null;
  const [requirement, setRequirement] = useState<{
    key: string;
    value: CredentialRequirementDto | null;
    reason?: string;
  } | null>(null);
  const [requirementAttempt, setRequirementAttempt] = useState(0);
  useEffect(() => {
    if (!requirementKey) return;
    let cancelled = false;
    void new ConnectorBuilderApiService()
      .credentialRequirement(JSON.parse(requirementKey) as FittingCredentialsQuery)
      .then(
        value => {
          if (!cancelled) setRequirement({ key: requirementKey, value });
        },
        (error: unknown) => {
          if (!cancelled) {
            setRequirement({
              key: requirementKey,
              value: null,
              reason: credentialsLoadReason(error),
            });
          }
        }
      );
    return () => {
      cancelled = true;
    };
  }, [requirementKey, requirementAttempt]);
  const requirementLoading = requirementKey !== null && requirement?.key !== requirementKey;
  const customKeys = requirement?.key === requirementKey ? requirement.value : null;
  // A custom connector's keys come from the server's parse only: none are guessed while it is missing.
  const keysUnknown = requirementKey !== null && customKeys === null;
  // Every key parameter, hidden ones too: none is ever sent beside a Credential.
  const allKeyNames = useMemo(
    () =>
      new Set(
        requirementKey
          ? (customKeys?.keyParameters ?? [])
          : bundledKeyNames(connectorSpecification ?? [])
      ),
    [connectorSpecification, customKeys, requirementKey]
  );
  // Only the fields the form shows: a hidden key (a rotated token) is never typed.
  const keyNames = useMemo(() => {
    const shown = (connectorSpecification ?? []).filter(
      spec => !spec.attributes?.includes(ConnectorSpecificationAttribute.HIDE_IN_CONFIG_FORM)
    );
    return new Set([...allKeyNames].filter(name => shown.some(spec => spec.name === name)));
  }, [connectorSpecification, allKeyNames]);

  useEffect(() => {
    trackEvent({
      event: 'connector_setup',
      category: connector.name,
      action: 'connector_selected',
      label: connector.displayName,
      ...connectorSetupProperties(connector, pinnedVersion),
    });
    // Once per connector picked: a pin made afterwards is reported when the Data Mart is saved.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connector]);

  useEffect(() => {
    // `initialConfiguration` is a dependency so a genuinely new configuration seeds
    // the form, but our own echo must not: re-seeding from it discarded characters
    // as they were typed, which is why input appeared to lag a keystroke behind.
    if (connectorSpecification && initialConfiguration !== lastEchoedConfigRef.current) {
      seededConfigRef.current = seedConfiguration(
        initialConfiguration,
        connectorSpecification,
        isEditingExisting,
        credentialIdOf(initialConfiguration) !== null ? allKeyNames : keyNames
      );
      setConfiguration(seededConfigRef.current);
      setStoredSecrets(savedSecretNames(initialConfiguration, connectorSpecification));
      setSeededCredentialId(credentialIdOf(initialConfiguration));
      initializedRef.current = true;
      setSeeded(true);
    }
  }, [connectorSpecification, initialConfiguration, isEditingExisting, allKeyNames, keyNames]);

  useEffect(() => {
    if (
      initializedRef.current &&
      initialConfiguration &&
      Object.keys(initialConfiguration).length > 0 &&
      connectorSpecification &&
      // Ignore our own echo. It is always at least one keystroke behind local
      // state, so re-applying it here overwrote characters as they were typed.
      initialConfiguration !== lastEchoedConfigRef.current
    ) {
      // Same seeding as above: this effect runs after it in the same flush and
      // wins, so re-applying the raw configuration here would drop the defaults,
      // the oneOf seed and the secret mask again.
      seededConfigRef.current = seedConfiguration(
        initialConfiguration,
        connectorSpecification,
        isEditingExisting,
        credentialIdOf(initialConfiguration) !== null ? allKeyNames : keyNames
      );
      setConfiguration(seededConfigRef.current);
      setStoredSecrets(savedSecretNames(initialConfiguration, connectorSpecification));
      setSeededCredentialId(credentialIdOf(initialConfiguration));
    }
  }, [initialConfiguration, connectorSpecification, isEditingExisting, allKeyNames, keyNames]);

  useEffect(() => {
    if (
      initializedRef.current &&
      configuration !== seededConfigRef.current &&
      // A re-created callback gets nothing new: reporting again would drop an automatic pick's flag.
      configuration !== lastEchoedConfigRef.current &&
      Object.keys(configuration).length > 0
    ) {
      lastEchoedConfigRef.current = configuration;
      const automatic = autoSelectedRef.current || configuration === fillInConfigRef.current;
      autoSelectedRef.current = false;
      if (automatic) onConfigurationChange?.(configuration, true);
      else onConfigurationChange?.(configuration);
    }
  }, [configuration, onConfigurationChange]);

  const fillInLists = useCallback(
    (config: Record<string, unknown>): FillInList[] =>
      (connectorSpecification ?? []).filter(hasDynamicOptions).map(spec => ({
        name: spec.name,
        required: spec.required === true,
        multiple: isMultipleField(spec),
        noun: listNouns(spec, connector.isCustom === true).one,
        key: getDynamicOptionsDependencyKey(config, spec.optionsDependsOn, listVersion),
        state: lists[spec.name],
        parse: spec.parse,
      })),
    [connectorSpecification, connector.isCustom, listVersion, lists]
  );
  // A saved `fills` target matches the picks by its own parse rule, as a run reads it.
  const fieldParses = useMemo(
    () => Object.fromEntries((connectorSpecification ?? []).map(spec => [spec.name, spec.parse])),
    [connectorSpecification]
  );

  useEffect(() => {
    if (!onListValueCounts) return;
    onListValueCounts(
      Object.fromEntries(
        (connectorSpecification ?? [])
          .filter(hasDynamicOptions)
          .map(spec => [
            spec.name,
            countListValues(
              configuration[spec.name],
              (lists as Partial<typeof lists>)[spec.name]?.status === 'loaded'
                ? lists[spec.name].options
                : [],
              spec.parse,
              fillIns[spec.name]?.value,
              isMultipleField(spec)
            ),
          ])
      )
    );
  }, [onListValueCounts, connectorSpecification, configuration, lists, fillIns]);

  useEffect(() => {
    const result = applyFillIns(configuration, fillIns, fillInLists(configuration), fieldParses);
    // A member change queued first wins; the effect then runs again on it.
    if (result.fillIns !== fillIns) setFillIns(prev => (prev === fillIns ? result.fillIns : prev));
    if (result.configuration === configuration) return;
    const filledIn = result.configuration;
    fillInConfigRef.current = filledIn;
    // On top of a member edit queued first, a new object comes out, so that echo is not automatic.
    setConfiguration(prev =>
      prev === configuration
        ? filledIn
        : applyFillIns(prev, fillIns, fillInLists(prev), fieldParses).configuration
    );
  }, [configuration, fillIns, fillInLists, fieldParses]);

  // The name Picker gave the spreadsheet it added, kept until another value is chosen.
  const pickedSpreadsheetRef = useRef<{ url: string; name: string } | null>(null);
  const handleValueChange = (name: string, value: unknown) => {
    if (
      name === 'SpreadsheetId' &&
      pickedSpreadsheetRef.current &&
      value !== pickedSpreadsheetRef.current.url
    ) {
      pickedSpreadsheetRef.current = null;
      // The list reports a label only when it changes, so drop the picked name here.
      onOptionLabelChange?.('SpreadsheetId', undefined);
    }
    setFillIns(previous => forgetFillIn(previous, name));
    setConfiguration(prev => ({
      ...prev,
      [name]: value,
    }));
  };

  const handleManagedOAuthModeChange = useCallback(
    (specificationName: string, isManaged: boolean) => {
      setManagedOAuthModes(current => {
        if (current[specificationName] === isManaged) return current;
        return { ...current, [specificationName]: isManaged };
      });
    },
    []
  );

  const validateValue = useCallback(
    (value: unknown, spec?: ConnectorSpecificationResponseApiDto): boolean => {
      if (value === null || value === undefined) return false;
      if (typeof value === 'string' && value.trim() === '') return false;
      if (typeof value === 'number') {
        if (isNaN(value)) return false;
        if (spec?.minimum !== undefined && value < spec.minimum) return false;
      }
      if (Array.isArray(value) && value.length === 0) return false;

      return true;
    },
    []
  );

  const validateOneOfRecursive = useCallback(
    (value: unknown, spec: ConnectorSpecificationResponseApiDto): boolean => {
      if (typeof value !== 'object' || value === null) return validateValue(value, spec);

      if (spec.attributes?.includes('OAUTH_FLOW') && '_source_credential_id' in value) {
        return true;
      }

      const oneOfs = spec.oneOf?.filter(
        oneOf => oneOf.value === Object.keys(value as Record<string, unknown>)[0]
      );
      if (oneOfs) {
        return oneOfs.every(oneOf => {
          if (oneOf.attributes?.includes('OAUTH_FLOW')) {
            const oneOfValue = (value as Record<string, unknown>)[oneOf.value];
            if (typeof oneOfValue === 'object' && oneOfValue !== null) {
              if ('_source_credential_id' in oneOfValue) {
                return true;
              }
              const requiredItems = Object.entries(oneOf.items).filter(([, item]) => item.required);
              if (requiredItems.length > 0) {
                return requiredItems.every(([itemName]) => {
                  const itemValue = (oneOfValue as Record<string, unknown>)[itemName];
                  return validateValue(itemValue, oneOf.items[itemName]);
                });
              }
            }
            return false;
          }

          return Object.entries(oneOf.items).every(([, item]) => {
            if (oneOf.value in value) {
              return validateOneOfRecursive((value as Record<string, unknown>)[oneOf.value], item);
            }
            return false;
          });
        });
      }

      return validateValue((value as Record<string, unknown>)[spec.name], spec);
    },
    [validateValue]
  );

  const validateConfiguration = useCallback(
    (config: Record<string, unknown>, specs: ConnectorSpecificationResponseApiDto[]) => {
      // On its old key a configuration is checked as before; otherwise a Credential fills the keys.
      const onOldKey = holdsOldKey(config, keyNames);
      const checked = onOldKey ? specs : specs.filter(spec => !keyNames.has(spec.name));
      const hasKey = onOldKey || keyNames.size === 0 || credentialIdOf(config) !== null;
      const requiredOneOfSpecs = checked.filter(spec => spec.required && spec.oneOf);

      const isValidOneOf =
        requiredOneOfSpecs.length === 0
          ? true
          : requiredOneOfSpecs.some(spec => validateOneOfRecursive(config[spec.name], spec));

      const requiredSpecs = checked.filter(spec => spec.required && spec.name !== 'Fields');
      const isValidRequired = requiredSpecs.every(spec => validateValue(config[spec.name], spec));

      const hasValidServiceAccount =
        !onOldKey ||
        connector.name !== GOOGLE_SHEETS_CONNECTOR_NAME ||
        hasValidGoogleSheetsServiceAccountConfiguration(config);

      return hasKey && isValidOneOf && isValidRequired && hasValidServiceAccount;
    },
    [connector.name, keyNames, validateValue, validateOneOfRecursive]
  );

  const handleSecretEditToggle = (name: string, enable: boolean) => {
    setSecretEditing(prev => ({ ...prev, [name]: enable }));
    if (!enable) {
      setConfiguration(prev => ({ ...prev, [name]: SECRET_MASK }));
    } else {
      setConfiguration(prev => ({ ...prev, [name]: '' }));
    }
  };

  // A version that keys a stored plain parameter must not keep sending it beside the Credential.
  useEffect(() => {
    if (!requirementKey) return;
    setConfiguration(prev =>
      credentialIdOf(prev) !== null && [...allKeyNames].some(name => name in prev)
        ? Object.fromEntries(Object.entries(prev).filter(([name]) => !allKeyNames.has(name)))
        : prev
    );
  }, [allKeyNames, requirementKey]);

  // The Credential replaces the old key and every key value; it decides the auth variant.
  const handleCredentialChange = (
    credentialId: string,
    variant: string | undefined,
    source: 'existing' | 'created' | 'auto',
    spreadsheetId?: string
  ) => {
    autoSelectedRef.current = source === 'auto';
    // The spreadsheet picked while connecting the Credential is the member's value.
    if (spreadsheetId) setFillIns(previous => forgetFillIn(previous, 'SpreadsheetId'));
    // The lists key on the Credential, so their untouched fill-ins clear on their own.
    setConfiguration(prev => {
      const next: Record<string, unknown> = Object.fromEntries(
        Object.entries(prev).filter(([name]) => !allKeyNames.has(name) && name !== '_secrets_id')
      );
      if (variant && keyNames.has(AUTH_TYPE)) next[AUTH_TYPE] = { [variant]: {} };
      if (spreadsheetId) next.SpreadsheetId = spreadsheetId;
      next._credential_id = credentialId;
      return next;
    });
  };

  // Bumped by every copy and on unmount: only the latest copy of a mounted form applies.
  const copySeqRef = useRef(0);
  useEffect(
    () => () => {
      copySeqRef.current += 1;
    },
    []
  );

  /** Whether this form may take the source's Credential, read at the click: the field's list may be loading or stale. */
  const checkSourceCredential = async (
    credentialId: string,
    selection: unknown
  ): Promise<{ status: 'usable'; credential: Credential } | { status: ReuseRefusal }> => {
    try {
      const [{ credentials }, fitting] = await Promise.all([
        // The copy's own toast says the list failed; the generic one would repeat it.
        credentialsService.list({ skipErrorToast: true }),
        // A custom connector's Credential must fit the version and selection this form runs.
        connector.isCustom
          ? new ConnectorBuilderApiService().fittingCredentials({
              connectorName: connector.name,
              ...(pinnedVersion !== undefined ? { version: pinnedVersion } : {}),
              ...(typeof selection === 'string' ? { selection } : {}),
            })
          : null,
      ]);
      const credential = credentials.find(item => item.id === credentialId);
      if (!credential?.enabled || credential.canUse === false) return { status: 'unavailable' };
      if (fitting && !fitting.some(item => item.id === credentialId && !item.refusal)) {
        return { status: 'unfit' };
      }
      return { status: 'usable', credential };
    } catch {
      return { status: 'failed' };
    }
  };

  // A copied value is the member's, also when it equals an earlier fill-in; the rules read it afresh.
  const forgetCopiedFillIns = (copied: Record<string, unknown>) => {
    setFillIns(previous =>
      Object.fromEntries(Object.entries(previous).filter(([name]) => !(name in copied)))
    );
  };

  // The shown settings of another Data Mart, and its Credential when this form may take it; no key value is ever copied.
  const handleCopyConfiguration = async (
    copied: Record<string, unknown>,
    from: DataMartResponseDto
  ) => {
    const seq = ++copySeqRef.current;
    const specs = connectorSpecification ?? [];
    const source = migrateNestedConfigValuesToTopLevel(copied, specs);
    const shown = new Set(
      specs
        .filter(
          spec =>
            spec.name !== 'Fields' &&
            !allKeyNames.has(spec.name) &&
            !spec.attributes?.includes(ConnectorSpecificationAttribute.HIDE_IN_CONFIG_FORM) &&
            !spec.attributes?.includes(ConnectorSpecificationAttribute.DEPRECATED)
        )
        .map(spec => spec.name)
    );
    // A masked value is not the source's value: the server masks what it cannot show.
    const settings = Object.fromEntries(
      Object.entries(source).filter(
        ([name, value]) => shown.has(name) && !JSON.stringify(value ?? null).includes(SECRET_MASK)
      )
    );
    const sourceCredentialId = credentialIdOf(source);
    const selectionParameter = customKeys?.selectionParameter;
    const check = sourceCredentialId
      ? await checkSourceCredential(
          sourceCredentialId,
          selectionParameter ? settings[selectionParameter] : undefined
        )
      : ({ status: 'none' } as const);
    if (seq !== copySeqRef.current) return;

    if (check.status === 'usable') {
      // As a pick in the Credential field: the Credential's variant, never a key value.
      const storedVariant = isRecord(source[AUTH_TYPE])
        ? Object.keys(source[AUTH_TYPE])[0]
        : undefined;
      const variant = sourceAuthVariant(check.credential.definition.id)?.variant ?? storedVariant;
      forgetCopiedFillIns(settings);
      setConfiguration(prev => ({
        ...Object.fromEntries(
          Object.entries(prev).filter(([name]) => !allKeyNames.has(name) && name !== '_secrets_id')
        ),
        ...settings,
        ...(variant && keyNames.has(AUTH_TYPE) ? { [AUTH_TYPE]: { [variant]: {} } } : {}),
        _credential_id: sourceCredentialId,
      }));
    } else {
      // A spreadsheet belongs to the account that picked it, and this form keeps its own.
      const kept =
        connector.name === GOOGLE_SHEETS_CONNECTOR_NAME
          ? Object.fromEntries(
              Object.entries(settings).filter(
                ([name]) => name !== 'SpreadsheetId' && name !== 'SheetName'
              )
            )
          : settings;
      forgetCopiedFillIns(kept);
      setConfiguration(prev => ({ ...prev, ...kept }));
      toast(`Copied the settings of ${from.title}. ${REUSE_REFUSAL_MESSAGE[check.status]}`);
    }
    trackEvent({
      event: 'connector_setup',
      category: connector.name,
      action: 'configuration_reused',
      label: check.status === 'usable' ? 'with-credential' : 'without-credential',
      ...connectorSetupProperties(connector, pinnedVersion),
    });
  };

  const handleCredentialClear = () => {
    setConfiguration(prev =>
      Object.fromEntries(Object.entries(prev).filter(([name]) => name !== '_credential_id'))
    );
  };

  useEffect(() => {
    if (connectorSpecification && onValidationChange) {
      const isValid = !keysUnknown && validateConfiguration(configuration, connectorSpecification);
      onValidationChange(isValid);
    }
  }, [
    configuration,
    connectorSpecification,
    keysUnknown,
    onValidationChange,
    validateConfiguration,
  ]);

  const selectedAuthType = isRecord(configuration.AuthType)
    ? Object.keys(configuration.AuthType)[0]
    : undefined;
  const credentialId = credentialIdOf(configuration);
  // On a Source Credential the Data Mart form lists the spreadsheets the Credential can open.
  const sheetsCredentialId =
    connector.name === GOOGLE_SHEETS_CONNECTOR_NAME && selectedAuthType === 'oauth2'
      ? credentialId
      : null;
  const addSpreadsheet = useAddSpreadsheetAction(sheetsCredentialId, (url, name) => {
    pickedSpreadsheetRef.current = { url, name };
    handleValueChange('SpreadsheetId', url);
    onOptionLabelChange?.('SpreadsheetId', name);
  });

  // Without a list (a service account, no Credential) the field reports no name, so drop the last one.
  const listsSpreadsheets = sheetsCredentialId !== null;
  useEffect(() => {
    // Before the seed the configuration is empty, so a remount would drop a kept name.
    if (!seeded || listsSpreadsheets) return;
    pickedSpreadsheetRef.current = null;
    onOptionLabelChange?.('SpreadsheetId', undefined);
  }, [seeded, listsSpreadsheets, onOptionLabelChange]);

  if (loading || requirementLoading) {
    return <AppWizardStepLoading variant='list' />;
  }

  if (keysUnknown) {
    return (
      <AppWizardStep>
        <StepperHeroBlock connector={connector} />
        <AppWizardStepSection>
          <CredentialsLoadError
            reason={requirement?.reason}
            onRetry={() => {
              setRequirement(null);
              setRequirementAttempt(attempt => attempt + 1);
            }}
          />
        </AppWizardStepSection>
      </AppWizardStep>
    );
  }

  if (!connectorSpecification || connectorSpecification.length === 0) {
    return (
      <AppWizardStep>
        <StepperHeroBlock connector={connector} />
        <AppWizardStepHero
          icon={<Unplug size={56} strokeWidth={1} />}
          title='No configuration found'
          subtitle='This connector might not be fully implemented yet or there could be other issues.'
        />
        <OpenIssueLink label='Need configuration?' />
      </AppWizardStep>
    );
  }

  // Sort specifications by priority:
  // 1. Pinned fields and required fields without default value
  // 2. Required fields with default value
  // 3. Non-required fields without default value
  // 4. All others (non-required with default value)
  const sortedSpecifications = [...connectorSpecification]
    .filter(
      spec =>
        spec.name !== 'Fields' &&
        !spec.attributes?.includes(ConnectorSpecificationAttribute.HIDE_IN_CONFIG_FORM)
    )
    .sort((a, b) => {
      const getPriority = (spec: ConnectorSpecificationResponseApiDto) => {
        if (spec.attributes?.includes(ConnectorSpecificationAttribute.PINNED)) {
          return 1;
        }
        const hasDefault = spec.default != null && spec.default !== '';
        if (spec.required && !hasDefault) return 1;
        if (spec.required && hasDefault) return 2;
        if (!spec.required && !hasDefault) return 3;
        return 4;
      };

      return getPriority(a) - getPriority(b);
    });

  // Under an old-key OAuth the spreadsheet is chosen with Google Picker, so the manual
  // input stays hidden until the OAuth renderer explicitly reports manual mode
  // (settings still loading or not yet signed in must not flash the input).
  // The renderer only mounts on the OAuth tab, so an explicit "managed" report
  // is trusted even before the AuthType value itself is reflected in the state.
  const managedAuthTypeMode = managedOAuthModes.AuthType;
  const usesManagedGoogleSheetsOAuth =
    connector.name === GOOGLE_SHEETS_CONNECTOR_NAME &&
    (managedAuthTypeMode === true ||
      (selectedAuthType === 'oauth2' && managedAuthTypeMode !== false));
  const visibleSpecifications = sortedSpecifications
    .filter(
      spec =>
        !(usesManagedGoogleSheetsOAuth && !sheetsCredentialId && spec.name === 'SpreadsheetId')
    )
    // Service-account and old-key screens keep the plain input: no list exists for them.
    .map(spec =>
      connector.name === GOOGLE_SHEETS_CONNECTOR_NAME &&
      spec.name === 'SpreadsheetId' &&
      !sheetsCredentialId
        ? {
            ...spec,
            attributes: spec.attributes?.filter(
              attribute => attribute !== (ConnectorSpecificationAttribute.DYNAMIC_OPTIONS as string)
            ),
          }
        : spec
    );

  const requiredFields = visibleSpecifications.filter(
    spec => !spec.attributes?.includes('ADVANCED') && (!requiredOnly || spec.required)
  );
  const advancedFields = visibleSpecifications.filter(spec =>
    spec.attributes?.includes('ADVANCED')
  );
  const managedOAuthModeChangeHandler =
    connector.name === GOOGLE_SHEETS_CONNECTOR_NAME ? handleManagedOAuthModeChange : undefined;

  const onOldKey = holdsOldKey(configuration, keyNames);
  const summary =
    dataMart?.sourceCredentials?.find(item => item.configId === configuration._id)?.summary ?? null;
  // A restricted Credential is not in the list.
  const restricted = summary?.access === 'restricted' && credentialId === seededCredentialId;
  const selection = customKeys?.selectionParameter
    ? configuration[customKeys.selectionParameter]
    : undefined;
  const specOf = (name: string) => connectorSpecification.find(spec => spec.name === name);
  const fillWarnings = Object.fromEntries(
    Object.entries(mixedFills(configuration, fillInLists(configuration))).map(([name, target]) => {
      const title = specOf(target)?.title ?? target;
      const plural = listNouns(specOf(name) ?? { name }, connector.isCustom === true).many;
      const noun = FILL_NOUNS[target] ?? title.toLowerCase();
      return [name, `Pick ${plural} of one ${noun}. The connector reads one ${title}.`];
    })
  );
  const dynamicOptionsExtras = {
    actions: addSpreadsheet && { SpreadsheetId: addSpreadsheet },
    lists,
    hints: fillInHints(configuration, fillIns),
    warnings: fillWarnings,
    custom: connector.isCustom === true,
    onLabelChange: (field: string, label: string | undefined) => {
      const picked = pickedSpreadsheetRef.current;
      // A reload that fails or lacks the added file keeps the name Picker gave it.
      const keepPicked = field === 'SpreadsheetId' && picked?.url === configuration.SpreadsheetId;
      onOptionLabelChange?.(field, label ?? (keepPicked ? picked?.name : undefined));
    },
  };
  const keyFields = { names: keyNames, showOldKey: onOldKey };
  const showsCredential = visibleSpecifications.some(spec => keyNames.has(spec.name));
  const credentialField = seeded && showsCredential && (
    <ConnectorCredentialField
      connectorName={connector.name}
      connectorLogo={connector.logoBase64}
      variants={
        connectorSpecification.find(spec => spec.name === AUTH_TYPE)?.oneOf?.map(o => o.value) ?? []
      }
      fitting={
        connector.isCustom
          ? {
              connectorName: connector.name,
              ...(pinnedVersion !== undefined ? { version: pinnedVersion } : {}),
              ...(typeof selection === 'string' ? { selection } : {}),
            }
          : undefined
      }
      // Without a selection parameter the answer does not depend on the selection.
      requirement={customKeys && !customKeys.selectionParameter ? customKeys : undefined}
      isNew={!configuration._id}
      value={restricted ? null : credentialId}
      summary={summary}
      onOldKey={onOldKey}
      keptCredentialId={seededCredentialId}
      onClear={handleCredentialClear}
      onChange={handleCredentialChange}
    />
  );

  return (
    <>
      {visibleSpecifications.filter(hasDynamicOptions).map(spec => (
        <ConnectorFieldOptionsLoader
          key={spec.name}
          connectorName={connector.name}
          field={spec.name}
          configuration={configuration}
          dependsOn={spec.optionsDependsOn}
          waitFor={{
            required: spec.optionsDependsOn?.filter(
              name => connectorSpecification.find(item => item.name === name)?.required
            ),
            needsCredential: listWaitsForCredential({
              showsCredential,
              onOldKey,
              isCustom: connector.isCustom === true,
              multiple: isMultipleField(spec),
            }),
          }}
          version={listVersion}
          queue={connector.isCustom ? listQueue : undefined}
          onChange={handleListChange}
        />
      ))}
      <AppWizardStep>
        <StepperHeroBlock connector={connector} />
        <fieldset disabled={disabled} className='min-w-0'>
          <AppWizardStepSection>
            <div className='flex items-center justify-between'>
              <h3 className='text-muted-foreground/75 text-xs font-semibold tracking-wide uppercase'>
                Configure Settings
              </h3>
              <div className='flex items-center gap-2'>
                {onChangeVersion && (
                  <ConnectorVersionControl
                    info={connector}
                    version={pinnedVersion}
                    onChangeVersion={onChangeVersion}
                  />
                )}
                <CopyConfigurationButton
                  currentConnectorName={connector.name}
                  currentDataMartId={dataMart?.id}
                  onCopyConfiguration={(copied, from) => {
                    void handleCopyConfiguration(copied, from);
                  }}
                  connectorSpecification={connectorSpecification}
                />
              </div>
            </div>
            {credentialField}
            {requiredFields.length > 0 && (
              <ConfigurationListRender
                items={requiredFields}
                configuration={configuration}
                onValueChange={handleValueChange}
                onSecretEditToggle={handleSecretEditToggle}
                secretEditing={secretEditing}
                isEditingExisting={isEditingExisting}
                storedSecrets={storedSecrets}
                connectorName={connector.name}
                onManagedOAuthModeChange={managedOAuthModeChangeHandler}
                keyFields={keyFields}
                dynamicOptionsExtras={dynamicOptionsExtras}
              />
            )}
            {!requiredOnly && advancedFields.length > 0 && (
              <ConfigurationListRender
                collapsibleTitle='Advanced Settings'
                items={advancedFields}
                configuration={configuration}
                onValueChange={handleValueChange}
                onSecretEditToggle={handleSecretEditToggle}
                secretEditing={secretEditing}
                isEditingExisting={isEditingExisting}
                storedSecrets={storedSecrets}
                connectorName={connector.name}
                onManagedOAuthModeChange={managedOAuthModeChangeHandler}
                keyFields={keyFields}
                dynamicOptionsExtras={dynamicOptionsExtras}
              />
            )}
          </AppWizardStepSection>
        </fieldset>
      </AppWizardStep>
    </>
  );
}
