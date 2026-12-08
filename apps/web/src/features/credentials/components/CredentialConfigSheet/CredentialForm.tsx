import { zodResolver } from '@hookform/resolvers/zod';
import { Button } from '@owox/ui/components/button';
import { ExternalAnchor } from '@owox/ui/components/common/external-anchor';
import { FieldWithActions } from '@owox/ui/components/common/field-with-actions';
import {
  AppForm,
  Form,
  FormActions,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormLayout,
  FormMessage,
  FormSection,
} from '@owox/ui/components/form';
import { FileDropTextarea } from '@owox/ui/components/file-drop-textarea';
import { Input } from '@owox/ui/components/input';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@owox/ui/components/input-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@owox/ui/components/select';
import { Switch } from '@owox/ui/components/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@owox/ui/components/tabs';
import { Loader2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import toast from 'react-hot-toast';
import { z } from 'zod';
import { ContextPicker } from '../../../contexts/components/ContextPicker/ContextPicker';
import { OwnersSection } from '../../../../shared/components/OwnersSection/OwnersSection';
import type { UserProjectionDto } from '../../../../shared/types/api';
import { focusFirstInvalidField } from '../../../../utils/form-utils';
import { extractApiError } from '../../../../app/api/extract-api-error.util';
import {
  isCustomConnectorMetadata,
  isFieldsMetadata,
  isServiceAccountMetadata,
  sourceAuthVariant,
  type CreateCredentialRequest,
  type Credential,
  type CredentialDefinition,
  type CredentialDefinitionField,
  type CustomConnectorFieldSpec,
  type UpdateCredentialRequest,
} from '../../types';
import { safeCredentialDocumentationUrl } from '../../credential-documentation-url';
import {
  buildFieldsCreatePayload,
  buildFieldsUpdatePayload,
  missingRequiredFields,
  type CredentialFieldValues,
} from '../../credential-fields';
import { CredentialFieldsInputs } from '../CredentialFieldsInputs';
import { credentialFieldHelp, providerChoiceHelp } from '../CredentialHelp';
import { CredentialUsedByList } from '../CredentialUsedByList';
import { CustomConnectorCredentialFields } from '../CustomConnectorCredentialFields';
import { GoogleOAuthCredentialConnect } from '../GoogleOAuthCredentialConnect';
import { useGoogleOAuthAvailable } from '../../useCredentials';
import { ProviderCombobox, ProviderIcon } from '../ProviderCombobox';
import { servedConnector } from '../../served-connector';
import { SecretReplacementWarning } from '../SecretReplacementWarning';
import { SourceOAuthCredentialConnect } from '../SourceOAuthCredentialConnect';

const GITHUB_DEFINITION_VALUE = '__github-credential-definition__';
const GITHUB_REPOSITORY_PATTERN = /^@[^/]+\/[^/]+$/;
const aiMappingModeSchema = z.enum(['recommended', 'override', 'off']);

const credentialFormSchema = z.object({
  title: z.string().trim().max(255, 'Name must be 255 characters or less'),
  definitionId: z.string().min(1, 'Provider is required'),
  githubRepository: z.string().max(512, 'Repository is too long'),
  secret: z.string().max(32_768, 'Secret is too long'),
  fields: z.record(z.string(), z.string()),
  clearedFields: z.array(z.string()),
  // A custom connector Credential's hosts, one per line, and the fields its values fill.
  customHosts: z.string(),
  customFieldList: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      secret: z.boolean(),
      required: z.boolean().optional(),
    })
  ),
  enabled: z.boolean(),
  availableForUse: z.boolean(),
  availableForMaintenance: z.boolean(),
  ownerIds: z.array(z.string()),
  contextIds: z.array(z.string()),
  aiModelMappings: z.object({
    fast: z.string(),
    reasoning: z.string(),
    embedding: z.string(),
    decision: z.string(),
  }),
  aiModelMappingModes: z.object({
    fast: aiMappingModeSchema.optional(),
    reasoning: aiMappingModeSchema.optional(),
    embedding: aiMappingModeSchema.optional(),
    decision: aiMappingModeSchema.optional(),
  }),
});

type CredentialFormValues = z.infer<typeof credentialFormSchema>;
type AiMappingKey = keyof CredentialFormValues['aiModelMappings'];
type AiMappingMode = Exclude<CredentialFormValues['aiModelMappingModes'][AiMappingKey], undefined>;

export interface CredentialFormProps {
  credential: Credential | null;
  definitions: CredentialDefinition[];
  initialDefinitionId?: string;
  initialTitle?: string;
  allowedDefinitionIds?: readonly string[];
  isSaving: boolean;
  onSubmit: (input: CreateCredentialRequest | UpdateCredentialRequest) => Promise<void>;
  onCancel?: () => void;
  onDirtyChange?: (isDirty: boolean) => void;
  onRequestReplaceSecret?: (credential: Credential) => void;
  onRequestAddGithubDefinition?: (repository: string) => Promise<CredentialDefinition>;
  /** Called after a Google account is connected; the Credential is already saved. */
  onOAuthConnected?: (credential: Credential) => void;
  canManageAccess?: boolean;
  /** Starts both sharing switches off for a new Credential. */
  defaultSharing?: 'not-shared';
  /** Hosts and field list a new custom connector Credential takes from the manifest. */
  customConnectorPrefill?: { hosts: string[]; fieldList: CustomConnectorFieldSpec[] };
  providerLogo?: string | null;
  promo?: ReactNode;
  /** Shown in the Authentication section, below the secret field. Sheet layout only; the inline layout ignores it. */
  authenticationNote?: ReactNode;
  /** 'inline' is the create block inside a host form: provider tabs, Authentication, Add Credential. */
  layout?: 'sheet' | 'inline';
}

export function CredentialForm(props: CredentialFormProps) {
  const storageOAuth = useGoogleOAuthAvailable('storage');
  const destinationOAuth = useGoogleOAuthAvailable('destination');
  const oauthAvailable =
    storageOAuth === undefined || destinationOAuth === undefined
      ? undefined
      : { storage: storageOAuth, destination: destinationOAuth };
  // A new Credential picks its provider once, so wait until OAuth availability is known.
  if (props.credential === null && oauthAvailable === undefined) {
    return (
      <div className='text-muted-foreground flex justify-center p-6'>
        <Loader2 className='size-5 animate-spin' aria-label='Loading' />
      </div>
    );
  }
  return (
    <CredentialFormBody
      {...props}
      oauthAvailable={oauthAvailable ?? { storage: false, destination: false }}
    />
  );
}

function CredentialFormBody({
  credential,
  definitions,
  initialDefinitionId,
  initialTitle,
  allowedDefinitionIds,
  isSaving,
  onSubmit,
  onCancel,
  onDirtyChange,
  onRequestReplaceSecret,
  onRequestAddGithubDefinition,
  onOAuthConnected,
  canManageAccess = false,
  defaultSharing,
  customConnectorPrefill,
  providerLogo,
  oauthAvailable,
  promo,
  authenticationNote,
  layout = 'sheet',
}: CredentialFormProps & { oauthAvailable: { storage: boolean; destination: boolean } }) {
  const isEditMode = credential !== null;
  const titleEdited = useRef(Boolean(initialTitle));
  const inlineRef = useRef<HTMLDivElement>(null);
  // A saved custom connector Credential keeps its hosts and field list; a prefill fixes them too.
  const fixedCustom = isCustomConnectorMetadata(credential?.publicMetadata)
    ? credential.publicMetadata
    : (customConnectorPrefill ?? null);
  const [sourceConnectShown, setSourceConnectShown] = useState(false);
  const [addedDefinition, setAddedDefinition] = useState<CredentialDefinition | null>(null);
  const [githubInstallationUrl, setGithubInstallationUrl] = useState<string | null>(null);
  const definitionOptions = useMemo(() => {
    const options = definitions.filter(
      definition =>
        definition.auth?.type !== 'oauth' || oauthAvailable[definition.auth.client ?? 'storage']
    );
    // A sign-in (Google OAuth or a connector's OAuth2) comes first and opens; the stable sort keeps list order.
    const signIn = (definition: CredentialDefinition) =>
      Number(
        definition.auth?.type === 'oauth' || sourceAuthVariant(definition.id)?.variant === 'oauth2'
      );
    options.sort((a, b) => signIn(b) - signIn(a));
    if (addedDefinition && !options.some(definition => definition.id === addedDefinition.id)) {
      options.push(addedDefinition);
    }
    if (isEditMode || !allowedDefinitionIds) return options;
    const allowed = new Set(allowedDefinitionIds);
    return options.filter(definition => allowed.has(definition.id));
  }, [addedDefinition, allowedDefinitionIds, definitions, isEditMode, oauthAvailable]);
  const defaultDefinitionId = credential
    ? credential.definition.id
    : initialDefinitionId && definitionOptions.some(({ id }) => id === initialDefinitionId)
      ? initialDefinitionId
      : (definitionOptions[0]?.id ?? '');
  const defaultDefinition =
    definitionOptions.find(({ id }) => id === defaultDefinitionId) ?? credential?.definition;

  const form = useForm<CredentialFormValues>({
    resolver: zodResolver(
      credentialFormSchema.refine(
        values =>
          values.title.length > 0 ||
          (!isEditMode &&
            (sourceConnectShown ||
              definitionOptions.find(definition => definition.id === values.definitionId)?.auth
                ?.type === 'oauth')),
        { path: ['title'], message: 'Name is required' }
      )
    ),
    defaultValues: {
      title: credential?.title ?? initialTitle ?? '',
      definitionId: defaultDefinitionId,
      githubRepository: '',
      secret: '',
      fields: initialFieldValues(
        credential,
        definitionFieldsOf(defaultDefinition, fixedCustom?.fieldList ?? [])
      ),
      clearedFields: [],
      customHosts: fixedCustom?.hosts.join('\n') ?? '',
      customFieldList: fixedCustom ? [...fixedCustom.fieldList] : [EMPTY_CUSTOM_FIELD],
      enabled: credential?.enabled ?? true,
      availableForUse: credential?.availableForUse ?? defaultSharing !== 'not-shared',
      availableForMaintenance: credential?.availableForMaintenance ?? false,
      ownerIds: credential?.ownerUsers.map(owner => owner.userId) ?? [],
      contextIds: credential?.contexts.map(context => context.id) ?? [],
      aiModelMappings: initialAiMappings(credential, defaultDefinition),
      aiModelMappingModes: initialAiMappingModes(credential, defaultDefinition),
    },
    mode: 'onTouched',
  });

  const [ownerUsers, setOwnerUsers] = useState<UserProjectionDto[]>(credential?.ownerUsers ?? []);
  const definitionId = form.watch('definitionId');
  const isGithubDefinition = definitionId === GITHUB_DEFINITION_VALUE;
  const selectedDefinition =
    definitionOptions.find(definition => definition.id === definitionId) ?? credential?.definition;
  const documentationUrl = safeCredentialDocumentationUrl(selectedDefinition?.documentationUrl);
  const secretHelp = credentialFieldHelp(selectedDefinition?.id, 'secret');
  // Explained only for a Storage or Destination provider, when the form offers another of its group.
  const isSourceDefinition = (id = '') => id.startsWith('source:');
  const offeredInGroup = definitionOptions
    .filter(
      ({ id, category }) => category === selectedDefinition?.category && !isSourceDefinition(id)
    )
    .map(({ id }) => id);
  const ProviderChoice =
    !credential && offeredInGroup.length > 1 && !isSourceDefinition(selectedDefinition?.id)
      ? providerChoiceHelp(selectedDefinition?.category)
      : undefined;
  const aiMappingModes = form.watch('aiModelMappingModes');
  const fieldValues = form.watch('fields');
  const clearedFields = form.watch('clearedFields');
  const customFieldList = form.watch('customFieldList');
  const fieldErrors = Object.fromEntries(
    Object.entries(form.formState.errors.fields ?? {}).map(([key, error]) => [
      key,
      error?.message ?? '',
    ])
  );
  const auth = selectedDefinition?.auth;
  const isCustomConnector = auth?.type === 'custom-connector';
  const usesFields = auth?.type === 'fields' || isCustomConnector;
  const definitionFields = useMemo(
    () => definitionFieldsOf(selectedDefinition, customFieldList),
    [selectedDefinition, customFieldList]
  );
  const initialFields = useMemo(
    () => initialFieldValues(credential, definitionFields),
    [credential, definitionFields]
  );
  const isOAuth = auth?.type === 'oauth';
  const sourceVariant =
    auth?.type === 'fields' && selectedDefinition ? sourceAuthVariant(selectedDefinition.id) : null;
  const usesAccountName = isOAuth || (sourceVariant !== null && sourceConnectShown);

  useEffect(() => {
    if (isEditMode) return;
    if (!titleEdited.current) {
      form.setValue(
        'title',
        usesAccountName ? '' : (selectedDefinition?.displayName ?? '').slice(0, 255)
      );
    }
    if (usesAccountName && !form.getValues('title')) form.clearErrors('title');
  }, [form, isEditMode, selectedDefinition, usesAccountName]);
  // Fields definitions have an empty label.
  const secretLabel = selectedDefinition?.secretLabel.trim()
    ? selectedDefinition.secretLabel
    : 'Secret';
  const secretFieldChanged = definitionFields.some(
    ({ key, secret, identity }) =>
      (secret && ((fieldValues[key] ?? '') !== '' || clearedFields.includes(key))) ||
      (identity && (fieldValues[key] ?? '') !== (initialFields[key] ?? ''))
  );

  useEffect(() => {
    onDirtyChange?.(form.formState.isDirty);
  }, [form.formState.isDirty, onDirtyChange]);

  const selectDefinition = (definition: CredentialDefinition) => {
    setGithubInstallationUrl(null);
    form.clearErrors('fields');
    form.setValue(
      'fields',
      initialFieldValues(null, definitionFieldsOf(definition, form.getValues('customFieldList'))),
      { shouldDirty: true }
    );
    form.setValue('definitionId', definition.id, {
      shouldDirty: true,
      shouldTouch: true,
      shouldValidate: true,
    });
    form.setValue('aiModelMappings', recommendedMappings(definition), { shouldDirty: true });
    form.setValue('aiModelMappingModes', recommendedModes(definition.ai?.recommended), {
      shouldDirty: true,
    });
  };

  const handleDefinitionChange = (value: string) => {
    setGithubInstallationUrl(null);
    if (value === GITHUB_DEFINITION_VALUE) {
      form.setValue('definitionId', value, {
        shouldDirty: true,
        shouldTouch: true,
        shouldValidate: true,
      });
      form.setValue('aiModelMappings', emptyAiMappings(), { shouldDirty: true });
      form.setValue('aiModelMappingModes', {}, { shouldDirty: true });
      form.setValue('fields', {}, { shouldDirty: true });
      return;
    }
    const definition = definitionOptions.find(candidate => candidate.id === value);
    if (definition) selectDefinition(definition);
  };

  const loadGithubDefinition = async () => {
    const repository = form.getValues('githubRepository').trim();
    if (!GITHUB_REPOSITORY_PATTERN.test(repository)) {
      form.setError('githubRepository', {
        type: 'validate',
        message: 'Enter a repository as @owner/repository',
      });
      return;
    }

    setGithubInstallationUrl(null);
    form.clearErrors('githubRepository');
    try {
      const definition = await onRequestAddGithubDefinition?.(repository);
      if (!definition) return;
      setAddedDefinition(definition);
      selectDefinition(definition);
    } catch (caught) {
      const apiError = extractApiError(caught);
      const errorDetails = apiError.errorDetails as { installationUrl?: string } | undefined;
      setGithubInstallationUrl(
        apiError.code === 'GITHUB_REPO_NOT_ACCESSIBLE'
          ? safeCredentialDocumentationUrl(errorDetails?.installationUrl)
          : null
      );
      form.setError('githubRepository', {
        type: 'server',
        message: apiError.message ?? 'Could not load the GitHub definition',
      });
    }
  };

  const handleSubmit = async (values: CredentialFormValues, event?: { target?: unknown }) => {
    if (!isEditMode && values.definitionId === GITHUB_DEFINITION_VALUE) {
      form.setError(
        'githubRepository',
        { type: 'required', message: 'Load the GitHub definition before saving' },
        { shouldFocus: true }
      );
      return;
    }

    if (usesFields) {
      // Saved secrets start empty, so an edit checks only the saved values the user cleared.
      const checked = isEditMode
        ? definitionFields.filter(({ key, secret }) => !secret && (initialFields[key] ?? '') !== '')
        : definitionFields;
      const missing = missingRequiredFields(checked, values.fields);
      for (const key of missing) {
        form.setError(`fields.${key}`, {
          type: 'required',
          message: `${fieldLabel(definitionFields, key)} is required`,
        });
      }
      if (missing.length > 0) {
        focusFirstInvalidField(undefined, event);
        return;
      }
    } else if (!isEditMode && !isOAuth && values.secret.length === 0) {
      form.setError('secret', { type: 'required', message: 'Secret is required' });
      return;
    }

    const { mappings, modes, removed } = serializeAiMappings(values, credential);
    if (credential) {
      const dirty = form.formState.dirtyFields;
      const input: UpdateCredentialRequest = {};
      if (dirty.title) input.title = values.title;
      if (dirty.enabled) input.enabled = values.enabled;
      if (dirty.availableForUse) input.availableForUse = values.availableForUse;
      if (dirty.availableForMaintenance) {
        input.availableForMaintenance = values.availableForMaintenance;
      }
      if ((dirty.fields || dirty.clearedFields) && usesFields) {
        const fieldsPayload = buildFieldsUpdatePayload(
          definitionFields,
          initialFields,
          values.fields,
          values.clearedFields
        );
        if (fieldsPayload) input.fields = fieldsPayload;
      }
      if (dirty.ownerIds) input.ownerIds = values.ownerIds;
      if (dirty.contextIds) input.contextIds = values.contextIds;
      if (dirty.aiModelMappings || dirty.aiModelMappingModes) {
        input.aiModelMappings = Object.keys(mappings).length > 0 ? mappings : null;
        const nextModes: Record<string, 'recommended' | 'override' | null> = { ...modes };
        // The backend merges sent modes over stored ones, so a removed key needs an explicit null.
        for (const key of removed) nextModes[key] = null;
        input.aiModelMappingModes = Object.keys(nextModes).length > 0 ? nextModes : null;
      }
      await onSubmit(input);
      return;
    }

    const fields = buildFieldsCreatePayload(definitionFields, values.fields);
    await onSubmit({
      title: values.title,
      definitionId: values.definitionId,
      ...(isCustomConnector
        ? {
            customConnector: {
              hosts: values.customHosts
                .split('\n')
                .map(host => host.trim())
                .filter(Boolean),
              // Every listed field needs a value on the server, so an empty optional one is left out.
              fieldList: values.customFieldList
                .filter(({ key, required }) => key !== '' && (required !== false || key in fields))
                .map(({ key, label, secret }) => ({ key, label: label.trim(), secret })),
              fields,
            },
          }
        : usesFields
          ? { fields }
          : { secret: { value: values.secret } }),
      availableForUse: values.availableForUse,
      availableForMaintenance: values.availableForMaintenance,
      aiModelMappings: Object.keys(mappings).length > 0 ? mappings : undefined,
      aiModelMappingModes: Object.keys(modes).length > 0 ? modes : undefined,
    });
  };

  // Inside a host form field the field is the card, so the block's items drop theirs.
  const itemVariant = layout === 'inline' ? 'light' : 'default';
  const fieldsInputs = (
    <CredentialFieldsInputs
      itemVariant={itemVariant}
      definitionId={selectedDefinition?.id}
      fields={definitionFields}
      values={fieldValues}
      errors={fieldErrors}
      isEditing={isEditMode}
      clearedKeys={clearedFields}
      setSecretKeys={credential?.setSecretFieldKeys}
      onToggleRemove={key => {
        const cleared = form.getValues('clearedFields');
        form.setValue(
          'clearedFields',
          cleared.includes(key) ? cleared.filter(item => item !== key) : [...cleared, key],
          { shouldDirty: true }
        );
        form.setValue(`fields.${key}`, '', { shouldDirty: true });
      }}
      onChange={(key, value) => {
        const cleared = form.getValues('clearedFields');
        if (cleared.includes(key)) {
          form.setValue(
            'clearedFields',
            cleared.filter(item => item !== key),
            { shouldDirty: true }
          );
        }
        form.clearErrors(`fields.${key}`);
        form.setValue(`fields.${key}`, value, { shouldDirty: true });
      }}
    />
  );

  const authentication = isOAuth ? (
    <GoogleOAuthCredentialConnect
      itemVariant={itemVariant}
      credential={credential}
      definitionId={selectedDefinition?.id ?? ''}
      client={auth.client}
      disabled={isEditMode && form.formState.isDirty}
      draft={{
        title: form.watch('title'),
        availableForUse: form.watch('availableForUse'),
        availableForMaintenance: form.watch('availableForMaintenance'),
      }}
      onConnected={connected => {
        onOAuthConnected?.(connected);
      }}
    />
  ) : usesFields ? (
    <>
      {isCustomConnector && (
        <CustomConnectorCredentialFields
          itemVariant={itemVariant}
          hosts={form.watch('customHosts')}
          fieldList={customFieldList}
          editable={!fixedCustom && !isEditMode}
          onHostsChange={hosts => {
            form.setValue('customHosts', hosts, { shouldDirty: true });
          }}
          onFieldListChange={fieldList => {
            form.setValue('customFieldList', fieldList, { shouldDirty: true });
          }}
        />
      )}
      {sourceVariant ? (
        <SourceOAuthCredentialConnect
          key={selectedDefinition?.id}
          itemVariant={itemVariant}
          connectorName={sourceVariant.connectorName}
          providerName={(selectedDefinition ?? credential?.definition)?.displayName ?? ''}
          variant={sourceVariant.variant}
          credential={credential}
          disabled={isEditMode && form.formState.isDirty}
          draft={{
            title: form.watch('title'),
            availableForUse: form.watch('availableForUse'),
            availableForMaintenance: form.watch('availableForMaintenance'),
          }}
          onConnected={connected => {
            onOAuthConnected?.(connected);
          }}
          onConnectShownChange={setSourceConnectShown}
        >
          {fieldsInputs}
        </SourceOAuthCredentialConnect>
      ) : (
        fieldsInputs
      )}
      {documentationUrl && (
        <ExternalAnchor href={documentationUrl} className='w-fit text-sm'>
          How to get this key
        </ExternalAnchor>
      )}
      {credential && secretFieldChanged && <SecretReplacementWarning credential={credential} />}
    </>
  ) : credential ? (
    <>
      <FormItem>
        <div className='flex items-center justify-between gap-4'>
          <div className='flex flex-col gap-1'>
            <FormLabel>Secret</FormLabel>
            <span className='text-muted-foreground text-sm'>Configured</span>
            {documentationUrl && (
              <ExternalAnchor href={documentationUrl} className='w-fit text-sm'>
                How to get this key
              </ExternalAnchor>
            )}
          </div>
          {onRequestReplaceSecret && (
            <Button
              type='button'
              variant='outline'
              onClick={() => {
                onRequestReplaceSecret(credential);
              }}
            >
              Replace secret
            </Button>
          )}
        </div>
      </FormItem>
      {isServiceAccountMetadata(credential.publicMetadata) && (
        <FormItem>
          <FormLabel>Service account</FormLabel>
          <FieldWithActions
            value={credential.publicMetadata.clientEmail}
            actions={[{ type: 'copy', tooltip: 'Copy service account email' }]}
          />
          <FormDescription>Share documents with this address as Editor</FormDescription>
        </FormItem>
      )}
    </>
  ) : (
    <FormField
      control={form.control}
      name='secret'
      render={({ field }) => (
        <FormItem variant={itemVariant}>
          <FormLabel tooltip={secretHelp?.tooltip}>{secretLabel}</FormLabel>
          <FormControl>
            {selectedDefinition?.auth?.type === 'google-service-account' ? (
              <FileDropTextarea
                {...field}
                className='field-sizing-fixed max-h-64 min-h-[150px] resize-y overflow-y-auto font-mono'
                rows={8}
                spellCheck={false}
                autoComplete='off'
                maxLength={32_768}
                placeholder='Paste the service account JSON key or drop the file'
                onFileRead={content => {
                  form.setValue('secret', content, {
                    shouldDirty: true,
                    shouldValidate: true,
                  });
                }}
                onFileReject={message => {
                  toast.error(message);
                }}
              />
            ) : (
              <Input {...field} type='password' autoComplete='new-password' maxLength={32_768} />
            )}
          </FormControl>
          {secretHelp?.Description || documentationUrl ? (
            <FormDescription>
              {secretHelp?.Description && <secretHelp.Description />}
              {documentationUrl && (
                <ExternalAnchor href={documentationUrl}>How to get this key</ExternalAnchor>
              )}
            </FormDescription>
          ) : null}
          <FormMessage />
        </FormItem>
      )}
    />
  );

  const showSave = isEditMode || !(isOAuth || sourceConnectShown);
  const saveBusy = isSaving || form.formState.isSubmitting;
  const saveDisabled = saveBusy || (isEditMode && !form.formState.isDirty);

  if (layout === 'inline') {
    const createInline = () => {
      // With no <form>, the block is the scope in which focus looks for an invalid field.
      const scope = { target: inlineRef.current };
      void form.handleSubmit(
        values => handleSubmit(values, scope),
        errors => {
          focusFirstInvalidField(errors, scope);
        }
      )();
    };
    const inlineBody = (
      <>
        {ProviderChoice && (
          <div className='text-muted-foreground text-sm'>
            <ProviderChoice definitionIds={offeredInGroup} />
          </div>
        )}
        {selectedDefinition && (
          <>
            {authentication}
            {showSave && (
              <Button
                type='button'
                className='w-full'
                disabled={saveDisabled}
                onClick={createInline}
              >
                {saveBusy && <Loader2 className='mr-2 size-4 animate-spin' />}
                Add Credential
              </Button>
            )}
          </>
        )}
      </>
    );
    return (
      <Form {...form}>
        <div
          ref={inlineRef}
          data-testid='credentialInlineForm'
          className='flex flex-col gap-4'
          onKeyDown={event => {
            if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
            // The block sits inside the host form, so Enter must not submit that form.
            event.preventDefault();
            if (selectedDefinition && showSave && !saveDisabled) createInline();
          }}
        >
          {definitionOptions.length > 1 ? (
            <Tabs value={definitionId} onValueChange={handleDefinitionChange}>
              <TabsList aria-label='Provider'>
                {definitionOptions.map(({ id, displayName }) => (
                  <TabsTrigger key={id} value={id}>
                    {displayName}
                  </TabsTrigger>
                ))}
              </TabsList>
              <TabsContent value={definitionId} className='flex flex-col gap-4'>
                {inlineBody}
              </TabsContent>
            </Tabs>
          ) : (
            inlineBody
          )}
        </div>
      </Form>
    );
  }

  return (
    <Form {...form}>
      <AppForm
        className='min-h-0'
        data-testid='credentialConfigForm'
        noValidate
        onSubmit={event => {
          void form.handleSubmit(handleSubmit, focusFirstInvalidField)(event);
        }}
      >
        <FormLayout>
          <FormSection title='General' name='credential-general'>
            <FormField
              control={form.control}
              name='title'
              render={({ field }) => (
                <FormItem>
                  <FormLabel tooltip='Name this Credential so project members can identify it.'>
                    Name
                  </FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      maxLength={255}
                      placeholder='Enter Credential name'
                      onChange={event => {
                        titleEdited.current = true;
                        field.onChange(event);
                      }}
                    />
                  </FormControl>
                  {!isEditMode && usesAccountName && (
                    <FormDescription>
                      If you leave the name blank, OWOX uses the account name, email, or provider
                      name.
                    </FormDescription>
                  )}
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name='definitionId'
              render={() => (
                <FormItem>
                  <FormLabel tooltip='The definition controls how this Credential authorizes provider requests.'>
                    Provider
                  </FormLabel>
                  {credential ? (
                    <InputGroup data-disabled='true'>
                      <InputGroupAddon align='inline-start'>
                        <ProviderIcon
                          icon={credential.definition.icon}
                          connector={servedConnector(credential.definition)}
                          category={credential.definition.category}
                          logo={providerLogo}
                        />
                      </InputGroupAddon>
                      <InputGroupInput
                        aria-label='Provider'
                        value={credential.definition.displayName}
                        disabled
                      />
                    </InputGroup>
                  ) : (
                    <FormControl>
                      <ProviderCombobox
                        definitions={
                          onRequestAddGithubDefinition
                            ? [
                                ...definitionOptions,
                                { id: GITHUB_DEFINITION_VALUE, displayName: 'GitHub definition' },
                              ]
                            : definitionOptions
                        }
                        value={definitionId}
                        onChange={handleDefinitionChange}
                      />
                    </FormControl>
                  )}
                  {ProviderChoice && (
                    <FormDescription>
                      <ProviderChoice definitionIds={offeredInGroup} />
                    </FormDescription>
                  )}
                  <FormMessage />
                </FormItem>
              )}
            />

            {isGithubDefinition && (
              <FormField
                control={form.control}
                name='githubRepository'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>GitHub repository</FormLabel>
                    <div className='flex items-start gap-2'>
                      <FormControl>
                        <Input
                          {...field}
                          placeholder='@owner/repository'
                          maxLength={512}
                          onChange={event => {
                            field.onChange(event);
                            setGithubInstallationUrl(null);
                          }}
                          onKeyDown={event => {
                            if (event.key !== 'Enter') return;
                            event.preventDefault();
                            void loadGithubDefinition();
                          }}
                        />
                      </FormControl>
                      <Button
                        type='button'
                        variant='outline'
                        disabled={isSaving}
                        onClick={() => void loadGithubDefinition()}
                      >
                        {isSaving ? 'Checking…' : 'Load definition'}
                      </Button>
                    </div>
                    <FormDescription>
                      OWOX loads the latest eligible GitHub Release. Private repositories require
                      configured GitHub access.
                    </FormDescription>
                    <FormMessage />
                    {githubInstallationUrl && (
                      <FormDescription>
                        <ExternalAnchor href={githubInstallationUrl}>
                          Give OWOX Data Marts access to this repository
                        </ExternalAnchor>
                        , then load the definition again.
                      </FormDescription>
                    )}
                  </FormItem>
                )}
              />
            )}

            {credential && (
              <FormField
                control={form.control}
                name='enabled'
                render={({ field }) => (
                  <FormItem>
                    <div className='flex items-center justify-between gap-4'>
                      <FormLabel tooltip='Disabled Credentials cannot be used by consumers.'>
                        Enabled
                      </FormLabel>
                      <FormControl>
                        <Switch checked={field.value} onCheckedChange={field.onChange} />
                      </FormControl>
                    </div>
                  </FormItem>
                )}
              />
            )}
          </FormSection>

          {(credential ?? selectedDefinition) && (
            <FormSection
              title='Authentication'
              name='credential-authentication'
              fields={['fields']}
            >
              {authentication}
              {authenticationNote}
            </FormSection>
          )}

          {selectedDefinition?.supportsAi && (
            <FormSection
              title='AI models'
              name='credential-ai-models'
              tooltip='Logical plugin handles resolve to provider model IDs. Recommended values are applied automatically; choose Override model ID to enter a custom value.'
            >
              <div className='flex flex-col gap-3' data-testid='credentialAiMappings'>
                {aiMappingKeys(selectedDefinition).map(key => (
                  <AiMappingField
                    key={key}
                    mappingKey={key}
                    definition={selectedDefinition}
                    mode={aiMappingModes[key]}
                    form={form}
                  />
                ))}
              </div>
            </FormSection>
          )}

          {credential && canManageAccess && (
            <FormSection title='Ownership' defaultOpen={false} name='credential-ownership'>
              <FormItem>
                <FormLabel tooltip='Project members responsible for this Credential.'>
                  Owners
                </FormLabel>
                <OwnersSection
                  ownerUsers={ownerUsers}
                  onSave={users => {
                    setOwnerUsers(users);
                    form.setValue(
                      'ownerIds',
                      users.map(user => user.userId),
                      { shouldDirty: true }
                    );
                  }}
                />
              </FormItem>
            </FormSection>
          )}

          {credential && canManageAccess && (
            <FormSection title='Contexts' defaultOpen={false} name='credential-contexts'>
              <FormItem>
                <FormLabel tooltip='Business domain contexts assigned to this Credential.'>
                  Assigned
                </FormLabel>
                <ContextPicker
                  selectedContextIds={form.watch('contextIds')}
                  onChange={ids => {
                    form.setValue('contextIds', ids, { shouldDirty: true });
                  }}
                  idPrefix={`credential-${credential.id}-context`}
                />
              </FormItem>
            </FormSection>
          )}

          {(!credential || canManageAccess) && (
            <FormSection title='Sharing' defaultOpen={false} name='credential-sharing'>
              <FormField
                control={form.control}
                name='availableForUse'
                render={({ field }) => (
                  <FormItem>
                    <div className='flex items-center justify-between gap-4'>
                      <FormLabel tooltip='Project members with access can bind this Credential to consumers.'>
                        Shared for use
                      </FormLabel>
                      <FormControl>
                        <Switch checked={field.value} onCheckedChange={field.onChange} />
                      </FormControl>
                    </div>
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name='availableForMaintenance'
                render={({ field }) => (
                  <FormItem>
                    <div className='flex items-center justify-between gap-4'>
                      <FormLabel tooltip='Project members with maintenance access can edit this Credential.'>
                        Shared for maintenance
                      </FormLabel>
                      <FormControl>
                        <Switch checked={field.value} onCheckedChange={field.onChange} />
                      </FormControl>
                    </div>
                  </FormItem>
                )}
              />
            </FormSection>
          )}

          {credential && credential.usedBy.length > 0 && (
            <FormSection title='Used by' defaultOpen={false} name='credential-used-by'>
              <CredentialUsedByList credential={credential} inSection />
            </FormSection>
          )}

          {credential && (
            <FormSection title='Details' defaultOpen={false} name='credential-details'>
              <FormItem>
                <FormLabel>Created at</FormLabel>
                <span className='text-muted-foreground text-sm'>
                  {formatDate(credential.createdAt)}
                </span>
              </FormItem>
              <FormItem>
                <FormLabel>Updated at</FormLabel>
                <span className='text-muted-foreground text-sm'>
                  {formatDate(credential.modifiedAt)}
                </span>
              </FormItem>
            </FormSection>
          )}
        </FormLayout>

        <FormActions className='shrink-0'>
          {showSave && (
            <Button type='submit' className='w-full' disabled={saveDisabled}>
              {saveBusy && <Loader2 className='mr-2 size-4 animate-spin' />}
              Save
            </Button>
          )}
          <Button type='button' variant='outline' className='w-full' onClick={onCancel}>
            Cancel
          </Button>
        </FormActions>
        {promo}
      </AppForm>
    </Form>
  );
}

function AiMappingField({
  mappingKey,
  definition,
  mode,
  form,
}: {
  mappingKey: AiMappingKey;
  definition: CredentialDefinition;
  mode: AiMappingMode | undefined;
  form: ReturnType<typeof useForm<CredentialFormValues>>;
}) {
  return (
    <div className='flex flex-col gap-2 rounded-md border bg-white px-4 py-3 dark:border-transparent dark:bg-white/4'>
      <FormField
        control={form.control}
        name={`aiModelMappingModes.${mappingKey}`}
        render={({ field }) => (
          <FormItem variant='light'>
            <FormLabel>{aiMappingLabel(mappingKey)}</FormLabel>
            <Select
              value={field.value ?? 'off'}
              onValueChange={value => {
                const nextMode = value as AiMappingMode;
                field.onChange(nextMode);
                if (nextMode === 'off') {
                  form.setValue(`aiModelMappings.${mappingKey}`, '', { shouldDirty: true });
                } else if (nextMode === 'recommended') {
                  form.setValue(
                    `aiModelMappings.${mappingKey}`,
                    definition.ai?.recommended?.[mappingKey] ?? '',
                    { shouldDirty: true }
                  );
                }
              }}
            >
              <FormControl>
                <SelectTrigger data-testid={`credentialAiMode-${mappingKey}`} className='w-full'>
                  <SelectValue />
                </SelectTrigger>
              </FormControl>
              <SelectContent>
                {definition.ai?.recommended?.[mappingKey] && (
                  <SelectItem value='recommended'>Use recommended model</SelectItem>
                )}
                <SelectItem value='override'>Override model ID</SelectItem>
                {(mappingKey === 'embedding' || mappingKey === 'decision') && (
                  <SelectItem value='off'>Not configured</SelectItem>
                )}
              </SelectContent>
            </Select>
          </FormItem>
        )}
      />

      {mode === 'override' && (
        <FormField
          control={form.control}
          name={`aiModelMappings.${mappingKey}`}
          render={({ field }) => (
            <FormItem variant='light'>
              <FormLabel>Model ID</FormLabel>
              <FormControl>
                <Input
                  {...field}
                  list={`credential-ai-${mappingKey}-models`}
                  placeholder={definition.ai?.recommended?.[mappingKey] ?? 'Provider model ID'}
                />
              </FormControl>
              <datalist id={`credential-ai-${mappingKey}-models`}>
                {aiModelsForKey(definition, mappingKey).map(model => (
                  <option key={model.id} value={model.id}>
                    {model.name}
                  </option>
                ))}
              </datalist>
              <FormMessage />
            </FormItem>
          )}
        />
      )}
    </div>
  );
}

function fieldLabel(fields: readonly CredentialDefinitionField[], key: string): string {
  return fields.find(field => field.key === key)?.label ?? key;
}

const EMPTY_CUSTOM_FIELD: CustomConnectorFieldSpec = { key: '', label: '', secret: true };

/** The fields whose values the form asks for; a custom connector's come from its field list. */
function definitionFieldsOf(
  definition: CredentialDefinition | undefined,
  customFieldList: readonly CustomConnectorFieldSpec[]
): readonly CredentialDefinitionField[] {
  if (definition?.auth?.type === 'fields') return definition.auth.fields;
  if (definition?.auth?.type !== 'custom-connector') return [];
  // Each named key once, so a row still being typed asks for no value.
  return customFieldList
    .filter(
      ({ key }, index) => key !== '' && customFieldList.findIndex(f => f.key === key) === index
    )
    .map(({ key, label, secret, required = true }) => ({
      key,
      label: label.trim() || key,
      input: secret ? 'password' : 'text',
      secret,
      required,
      identity: false,
    }));
}

/** Saved secrets are never returned, so they start empty; other fields start from their saved value. */
function initialFieldValues(
  credential: Credential | null,
  fields: readonly CredentialDefinitionField[]
): CredentialFieldValues {
  const saved = isFieldsMetadata(credential?.publicMetadata)
    ? credential.publicMetadata.fields
    : {};
  return Object.fromEntries(
    fields.map(({ key, secret }) => [key, secret ? '' : (saved[key] ?? '')])
  );
}

function serializeAiMappings(
  values: CredentialFormValues,
  credential: Credential | null
): {
  mappings: Record<string, string>;
  modes: Record<string, 'recommended' | 'override'>;
  removed: AiMappingKey[];
} {
  const mappings: Record<string, string> = {};
  const modes: Record<string, 'recommended' | 'override'> = {};
  const removed: AiMappingKey[] = [];
  for (const key of Object.keys(values.aiModelMappings) as AiMappingKey[]) {
    const value = values.aiModelMappings[key].trim();
    const mode = values.aiModelMappingModes[key];
    if (value && mode && mode !== 'off') {
      mappings[key] = value;
      modes[key] = mode;
    } else if (
      credential &&
      (mode ?? 'off') === 'off' &&
      (credential.aiModelMappingModes?.[key] || credential.aiModelMappings?.[key])
    ) {
      removed.push(key);
    }
  }
  return { mappings, modes, removed };
}

function emptyAiMappings(): CredentialFormValues['aiModelMappings'] {
  return { fast: '', reasoning: '', embedding: '', decision: '' };
}

function initialAiMappings(
  credential: Credential | null,
  definition: CredentialDefinition | undefined
): CredentialFormValues['aiModelMappings'] {
  const mappings = credential?.aiModelMappings ?? definition?.ai?.recommended ?? {};
  return {
    fast: mappings.fast ?? '',
    reasoning: mappings.reasoning ?? '',
    embedding: mappings.embedding ?? '',
    decision: mappings.decision ?? '',
  };
}

function initialAiMappingModes(
  credential: Credential | null,
  definition: CredentialDefinition | undefined
): CredentialFormValues['aiModelMappingModes'] {
  return credential?.aiModelMappingModes ?? recommendedModes(definition?.ai?.recommended);
}

function recommendedMappings(
  definition: CredentialDefinition
): CredentialFormValues['aiModelMappings'] {
  return {
    fast: definition.ai?.recommended?.fast ?? '',
    reasoning: definition.ai?.recommended?.reasoning ?? '',
    embedding: definition.ai?.recommended?.embedding ?? '',
    decision: definition.ai?.recommended?.decision ?? '',
  };
}

function recommendedModes(
  recommended: Partial<Record<AiMappingKey, string>> | undefined
): CredentialFormValues['aiModelMappingModes'] {
  return Object.fromEntries(
    Object.keys(recommended ?? {}).map(key => [key, 'recommended'] as const)
  );
}

function aiMappingKeys(definition: CredentialDefinition): AiMappingKey[] {
  if (!definition.ai) return [];
  const keys: AiMappingKey[] = ['fast', 'reasoning'];
  if (definition.ai.recommended?.embedding || (definition.ai.models?.embedding.length ?? 0) > 0) {
    keys.push('embedding');
  }
  if (definition.ai.recommended?.decision || (definition.ai.models?.decision?.length ?? 0) > 0) {
    keys.push('decision');
  }
  return keys;
}

function aiModelsForKey(
  definition: CredentialDefinition,
  key: AiMappingKey
): { id: string; name: string }[] {
  if (!definition.ai?.models) return [];
  if (key === 'embedding') return definition.ai.models.embedding;
  if (key === 'decision') return definition.ai.models.decision ?? [];
  return definition.ai.models.language;
}

function aiMappingLabel(key: AiMappingKey): string {
  if (key === 'fast') return 'Fast model';
  if (key === 'reasoning') return 'Reasoning model';
  if (key === 'decision') return 'Decision model';
  return 'Embedding model';
}

function formatDate(value: string | null): string {
  if (!value) return 'Never';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(value)
  );
}
