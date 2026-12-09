import { useEffect, useRef, useState, type ReactNode } from 'react';
import { RotateCw } from 'lucide-react';
import { Button } from '@owox/ui/components/button';
import { useRefreshOnReturn } from '../../../shared/hooks';
import { Combobox, type ComboboxOption } from '../../../shared/components/Combobox/combobox';
import type { CredentialCreateSurface } from '../track-credential-created';
import type {
  Credential,
  CredentialCategory,
  CredentialDefinition,
  CredentialIcon,
  CredentialSummary,
  CustomConnectorFieldSpec,
} from '../types';
import { useCredentialDefinitions, useCredentials } from '../useCredentials';
import { CredentialConfigSheet } from './CredentialConfigSheet';
import { CredentialInlineCreate } from './CredentialInlineCreate';
import { CredentialOpenLink } from './CredentialOpenLink';
import { ProviderIcon } from './ProviderCombobox';
import { servedConnector } from '../served-connector';
import { readLastPicked, rememberPicked } from '../last-picked-credential';

const CREATE_VALUE = '__create_credential__';

interface CredentialItem {
  id: string;
  title: string;
  identity: string | null;
  providerName: string;
  icon?: CredentialIcon | null;
  connector?: string;
  category?: CredentialCategory;
}

export interface CredentialSelectFieldProps {
  /** Definitions the field offers and the create form allows. */
  allowedDefinitionIds: readonly string[];
  /** Narrows the offered Credentials to these, as the custom connector fit rule decides. */
  allowedCredentialIds?: readonly string[];
  /** Hosts and field list a new custom connector Credential takes from the manifest. */
  customConnectorPrefill?: { hosts: string[]; fieldList: CustomConnectorFieldSpec[] };
  /** Logo of the custom connector; its Credentials show it in place of the Plug icon. */
  connectorLogo?: string | null;
  /** Where this user's last pick is remembered; without it nothing is remembered or preselected. */
  lastPickedKey?: string | null;
  isNew: boolean;
  value: string | null;
  summary: CredentialSummary | null | undefined;
  onChange: (id: string, source: 'existing' | 'created' | 'auto') => void;
  /** Says why the kept Credential is unusable; rendered under the field while the binding is kept. */
  renderStateMark?: (summary: CredentialSummary) => ReactNode;
  /** Called for every Credential created from the field's inline block or sheet. */
  onCreated?: (credential: Credential, surface: CredentialCreateSurface) => void;
  // Given by the form's FormControl.
  id?: string;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
}

const definitionFields = (definition: CredentialDefinition) => ({
  icon: definition.icon,
  connector: servedConnector(definition),
  category: definition.category,
});

const toItem = (credential: Credential): CredentialItem => ({
  id: credential.id,
  title: credential.title,
  identity: credential.identity ?? null,
  providerName: credential.definition.displayName,
  ...definitionFields(credential.definition),
});

export function CredentialSelectField({
  allowedDefinitionIds: allowedIds,
  allowedCredentialIds,
  customConnectorPrefill,
  connectorLogo,
  lastPickedKey,
  isNew,
  value,
  summary: summaryProp,
  onChange,
  onCreated,
  renderStateMark,
  id,
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedBy,
}: CredentialSelectFieldProps) {
  const summary = summaryProp ?? null;
  const credentialsQuery = useCredentials();
  const definitionsQuery = useCredentialDefinitions();
  const { credentials } = credentialsQuery;
  const { definitions } = definitionsQuery;
  // Fitting Credentials and the create form both need the definitions, so wait for both lists.
  const isLoading = credentialsQuery.isLoading || definitionsQuery.isLoading;
  // A failed refetch keeps its data, so only a failed first load counts as an error.
  const isError = credentialsQuery.isLoadingError || definitionsQuery.isError;
  const refetch = () =>
    Promise.all([
      credentialsQuery.isLoadingError ? credentialsQuery.refetch() : null,
      definitionsQuery.isError ? definitionsQuery.refetch() : null,
    ]);
  // Token of the open create Sheet; a call from an earlier or closed Sheet is ignored.
  const [creating, setCreating] = useState<number | null>(null);
  const openSeq = useRef(0);
  const focusField = () => {
    if (id) requestAnimationFrame(() => document.getElementById(id)?.focus());
  };
  const focusAfterInlineCreate = useRef(false);
  // Shown until the refetched list offers it, so a later delete in another tab removes the row.
  const [created, setCreated] = useState<Credential | null>(null);
  // The fitting providers can change while a create is pending, so a late create checks the latest fit.
  const allowedIdsRef = useRef(allowedIds);
  useEffect(() => {
    allowedIdsRef.current = allowedIds;
  }, [allowedIds]);
  // A Destination type change unmounts the field; a create that ends after that must not bind.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // Only a choice for a new consumer is a preference for the next new one.
  const rememberKey = isNew ? lastPickedKey : null;
  // `current` is false for a create from a Sheet that is closed or no longer the open one.
  const handleCreated = (
    credential: Credential,
    surface: CredentialCreateSurface,
    current = true
  ) => {
    onCreated?.(credential, surface);
    if (
      !current ||
      !mountedRef.current ||
      !allowedIdsRef.current.includes(credential.definition.id)
    )
      return;
    setCreated(credential);
    if (rememberKey) rememberPicked(rememberKey, credential.id);
    onChange(credential.id, 'created');
    if (surface === 'inline') focusAfterInlineCreate.current = true;
    else focusField();
  };

  const fitting = credentials.filter(
    credential =>
      allowedIds.includes(credential.definition.id) &&
      (allowedCredentialIds?.includes(credential.id) ?? true) &&
      credential.enabled &&
      credential.canUse !== false
  );
  const createdOffered = created !== null && fitting.some(({ id }) => id === created.id);
  useEffect(() => {
    if (createdOffered) setCreated(null);
  }, [createdOffered]);
  const items = fitting.map(toItem);
  if (created && !items.some(item => item.id === created.id)) items.push(toItem(created));
  // The bound Credential stays shown even when it is no longer offered (e.g. disabled).
  if (summary?.access === 'visible' && !items.some(item => item.id === summary.id)) {
    const definition = definitions.find(({ id }) => id === summary.definitionId);
    items.unshift({ ...summary, ...(definition && definitionFields(definition)) });
  }
  const itemsById = new Map(items.map(item => [item.id, item]));
  const credentialsById = new Map(credentials.map(credential => [credential.id, credential]));
  if (created && !credentialsById.has(created.id)) credentialsById.set(created.id, created);
  const refreshOnReturn = useRefreshOnReturn(() => void credentialsQuery.refetch());

  const onlyFittingId = fitting.length === 1 ? fitting[0].id : null;
  // Decided once, on the first loaded list: a Credential that appears later is not picked for the user.
  const autoSelectDecidedRef = useRef(false);
  useEffect(() => {
    if (isLoading || isError || autoSelectDecidedRef.current) return;
    autoSelectDecidedRef.current = true;
    if (!isNew || value) return;
    // The user's last pick wins while it still fits; otherwise the only fitting Credential.
    const remembered = lastPickedKey ? readLastPicked(lastPickedKey) : null;
    const pick = fitting.find(({ id }) => id === remembered)?.id ?? onlyFittingId;
    if (pick) onChange(pick, 'auto');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fitting and the key are read once, on the first loaded list
  }, [isLoading, isError, isNew, value, onlyFittingId, onChange]);

  // Only with nothing bound: a bound Credential, even a restricted or unlisted one, keeps the combobox.
  const showInlineCreate =
    !isLoading &&
    !isError &&
    allowedIds.length > 0 &&
    items.length === 0 &&
    !value &&
    summary?.access !== 'restricted';

  // The block and the combobox share the id; focus only after the combobox is committed.
  useEffect(() => {
    if (!focusAfterInlineCreate.current || showInlineCreate || !id) return;
    focusAfterInlineCreate.current = false;
    document.getElementById(id)?.focus();
  }, [showInlineCreate, id]);

  const keepsBinding =
    summary !== null && (summary.access === 'visible' ? value === summary.id : !value);

  let placeholder = 'Select a Credential';
  if (isLoading) placeholder = 'Loading...';
  else if (summary?.access === 'restricted' && !value) placeholder = 'Restricted Credential';
  else if (items.length === 0 && !isError) placeholder = 'No Credentials yet';

  const options: ComboboxOption[] = [
    ...items.map(item => ({
      value: item.id,
      label: item.title,
      keywords: [item.title, item.identity ?? '', item.providerName],
    })),
    {
      value: CREATE_VALUE,
      label: '+ Create new Credential',
      separator: items.length > 0,
      forceMount: true,
    },
  ];

  return (
    <>
      {showInlineCreate ? (
        // Focusable and marked invalid, so the host form's Save can move focus to it.
        <div
          role='group'
          aria-label='Credential'
          id={id}
          tabIndex={-1}
          aria-invalid={ariaInvalid}
          aria-describedby={ariaDescribedBy}
        >
          <CredentialInlineCreate
            // The form reads the providers once, so other fitting providers start a new form.
            key={allowedIds.join(',')}
            definitions={definitions}
            allowedDefinitionIds={allowedIds}
            customConnectorPrefill={customConnectorPrefill}
            providerLogo={connectorLogo}
            onCreated={credential => {
              handleCreated(credential, 'inline');
            }}
          />
        </div>
      ) : (
        <Combobox
          id={id}
          ariaInvalid={ariaInvalid}
          ariaDescribedBy={ariaDescribedBy}
          options={options}
          value={value ?? ''}
          onValueChange={next => {
            if (next === CREATE_VALUE) {
              openSeq.current += 1;
              setCreating(openSeq.current);
              return;
            }
            if (rememberKey) rememberPicked(rememberKey, next);
            onChange(next, 'existing');
          }}
          ariaLabel='Credential'
          placeholder={placeholder}
          emptyMessage='No Credentials found'
          disabled={isLoading || isError}
          className='w-full'
          renderLabel={(option, context, active) => {
            const item = itemsById.get(option.value);
            const full = credentialsById.get(option.value);
            if (!item) return <span className='min-w-0 flex-1 truncate'>{option.label}</span>;
            const details = [item.identity, item.providerName].filter(Boolean).join(' · ');
            const icon = (
              <ProviderIcon
                icon={item.icon}
                connector={item.connector}
                category={item.category}
                logo={connectorLogo}
              />
            );
            return context === 'trigger' ? (
              <span className='flex min-w-0 items-center gap-2'>
                {icon}
                <span className='truncate'>
                  {item.title} <span className='text-muted-foreground'>· {details}</span>
                </span>
              </span>
            ) : (
              <>
                <span className='flex min-w-0 flex-1 items-center gap-2'>
                  {icon}
                  <span className='flex min-w-0 flex-col'>
                    <span className='truncate'>{item.title}</span>
                    <span className='text-muted-foreground truncate text-xs'>{details}</span>
                  </span>
                </span>
                {full && (
                  <CredentialOpenLink credential={full} active={active} onOpen={refreshOnReturn} />
                )}
              </>
            );
          }}
        />
      )}
      {keepsBinding && renderStateMark?.(summary)}
      {isError && (
        <div role='alert' className='flex items-center gap-1 text-sm'>
          <span className='text-muted-foreground'>Could not load Credentials.</span>
          <Button
            type='button'
            variant='ghost'
            size='icon-sm'
            aria-label='Try again'
            title='Try again'
            onClick={() => void refetch()}
          >
            <RotateCw aria-hidden='true' />
          </Button>
        </div>
      )}
      {creating !== null && (
        // The Sheet portals out of the host form, but React still bubbles its submit up to it.
        <div
          onSubmit={event => {
            event.stopPropagation();
          }}
        >
          <CredentialConfigSheet
            isOpen
            onClose={() => {
              if (openSeq.current !== creating) return;
              openSeq.current += 1;
              setCreating(null);
              focusField();
            }}
            credential={null}
            definitions={definitions}
            allowedDefinitionIds={[...allowedIds]}
            initialDefinitionId={allowedIds.length === 1 ? allowedIds[0] : undefined}
            defaultSharing='not-shared'
            customConnectorPrefill={customConnectorPrefill}
            onCreated={credential => {
              handleCreated(credential, 'sheet', openSeq.current === creating);
            }}
          />
        </div>
      )}
    </>
  );
}
