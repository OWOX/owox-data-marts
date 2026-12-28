import { Button } from '@owox/ui/components/button';
import { Input } from '@owox/ui/components/input';
import { ListTree, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { apiErrorMessage } from '../../../../app/api/extract-api-error.util';
import {
  CollapsibleCard,
  CollapsibleCardContent,
  CollapsibleCardHeader,
  CollapsibleCardHeaderTitle,
} from '../../../../shared/components/CollapsibleCard';
import { ConfigurationDynamicOptionsField } from '../../../connectors/edit/components/ConnectorEditForm/steps/ConfigurationStep/ConfigurationField';
import { ConnectorBuilderApiService } from '../../shared/api/connector-builder-api.service';
import type { ConnectorTestOptionsResultDto } from '../../shared/api/types';
import { firstNonEmpty } from '../../shared/model/asText';
import { testSelection } from '../../shared/model/credentialParameters';
import { useBuilder } from '../../shared/model/hooks/useBuilder';
import { useTestCredentials } from '../../shared/model/hooks/useTestCredentials';
import type { ManifestOptionsFrom, ManifestParameter } from '../../shared/model/manifest.types';
import { getAtPath } from '../../shared/model/manifestPath';
import { InfoLabel } from './fields';
import { PaginationEditor } from './node/PaginationEditor';
import { RecordFilterEditor } from './node/RecordFilterEditor';
import { RecordSelectorEditor } from './node/RecordSelectorEditor';
import { RequestEditor } from './node/RequestEditor';
import { TestCredentialField } from './TestSettingsPanel';

/** The `Options from API` section of one parameter: where its values come from. */
export function OptionsFromSection({ name, onRemove }: { name: string; onRemove: () => void }) {
  const { manifest, setPath } = useBuilder();
  const base = ['parameters', name, 'optionsFrom'];
  const optionsFrom = getAtPath(manifest, base) as ManifestOptionsFrom | undefined;
  const ref = useRef<HTMLDivElement>(null);
  // The card sits below the whole table, so opening it must bring it into view.
  useEffect(() => {
    // jsdom has no scrollIntoView.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    ref.current?.scrollIntoView?.({ block: 'nearest' });
    ref.current?.focus({ preventScroll: true });
  }, []);
  if (!optionsFrom) return null;

  return (
    <div
      ref={ref}
      tabIndex={-1}
      role='region'
      aria-label={`Options from API: ${name}`}
      className='outline-none'
    >
      <CollapsibleCard collapsible name='connector-options-from'>
        <CollapsibleCardHeader>
          <CollapsibleCardHeaderTitle
            icon={ListTree}
            tooltip='Fill the list of values for this parameter from an API request. Templates read the response as {{ record.* }}.'
          >
            Options from API: <span className='font-mono'>{name}</span>
          </CollapsibleCardHeaderTitle>
        </CollapsibleCardHeader>
        <CollapsibleCardContent>
          <div className='flex flex-col gap-4' data-testid='options-from-section'>
            <div className='flex items-center justify-between gap-2'>
              <span />
              <Button
                type='button'
                variant='outline'
                size='sm'
                onClick={onRemove}
                className='gap-1.5'
              >
                <Trash2 className='h-4 w-4' /> Remove options from API
              </Button>
            </div>
            <RequestEditor basePath={[...base, 'request']} />
            <PaginationEditor basePath={[...base, 'pagination']} />
            <RecordSelectorEditor basePath={[...base, 'recordSelector']} />
            <RecordFilterEditor basePath={[...base, 'recordFilter']} />
            <div className='grid grid-cols-2 gap-3.5'>
              <label className='flex flex-col'>
                <InfoLabel hint='Template for the value the connector stores, e.g. {{ record.id }}.'>
                  Value
                </InfoLabel>
                <Input
                  aria-label='Option value'
                  value={optionsFrom.value}
                  onChange={e => {
                    setPath([...base, 'value'], e.target.value);
                  }}
                  placeholder='{{ record.id }}'
                  className='h-[34px] font-mono'
                />
              </label>
              <label className='flex flex-col'>
                <InfoLabel hint='Template for the text shown in the list. The value shows when this is empty.'>
                  Label
                </InfoLabel>
                <Input
                  aria-label='Option label'
                  value={optionsFrom.label ?? ''}
                  onChange={e => {
                    setPath([...base, 'label'], e.target.value || undefined);
                  }}
                  placeholder='{{ record.name }}'
                  className='h-[34px] font-mono'
                />
              </label>
            </div>
            {/* Keyed by name, so a rename drops the list and the request of the old name. */}
            <LoadOptions key={name} name={name} parameter={manifest.parameters[name]} />
          </div>
        </CollapsibleCardContent>
      </CollapsibleCard>
    </div>
  );
}

// The same rule as the engine: the parameter that `accounts.from` names alone.
const ACCOUNTS_FROM = /^\{\{\s*parameters\.([A-Za-z][A-Za-z0-9_]*)\s*\}\}$/;

type Loaded =
  | { status: 'idle' | 'loading' }
  | ({ status: 'loaded' } & ConnectorTestOptionsResultDto)
  | { status: 'error'; message: string };

/** Loads the parameter's options from the draft with the Test's inputs, and shows them as the form does. */
function LoadOptions({ name, parameter }: { name: string; parameter: ManifestParameter }) {
  const { manifest, testInputs, setTestInputs, credentialsRevision, credentialCreated } =
    useBuilder();
  const { values, keysFrom } = testInputs;
  const usingCredential = keysFrom === 'credential';
  const selection = testSelection(manifest, values);
  // No node: the options request runs outside the nodes, so the whole draft is fitted.
  const { state: credentialState, retry } = useTestCredentials(
    usingCredential ? { manifest, ...(selection ? { selection } : {}) } : null,
    undefined,
    undefined,
    credentialsRevision
  );
  const credentialId =
    credentialState.status === 'ready' &&
    testInputs.credentialId &&
    credentialState.ids.includes(testInputs.credentialId)
      ? testInputs.credentialId
      : null;
  const [loaded, setLoaded] = useState<Loaded>({ status: 'idle' });
  const [picked, setPicked] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      request.current?.abort();
    },
    []
  );

  const load = async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoaded({ status: 'loading' });
    // A Credential supplies the key parameters; the route refuses a typed value for them.
    const keyNames =
      credentialId && credentialState.status === 'ready'
        ? new Set(credentialState.requirement.keyParameters)
        : null;
    const configuration = keyNames
      ? Object.fromEntries(Object.entries(values).filter(([key]) => !keyNames.has(key)))
      : values;
    try {
      const result = await new ConnectorBuilderApiService().testOptions(
        {
          manifest,
          field: name,
          configuration,
          ...(credentialId ? { credentialId } : {}),
          ...(selection ? { selection } : {}),
        },
        { signal: controller.signal }
      );
      if (!controller.signal.aborted) setLoaded({ status: 'loaded', ...result });
    } catch (error) {
      if (!controller.signal.aborted) {
        setLoaded({ status: 'error', message: apiErrorMessage(error, 'Load options failed') });
      }
    }
  };

  const title = firstNonEmpty(parameter.label, name);
  // The engine makes the `accounts.from` parameter MULTIPLE with the accounts strip rule.
  const { accounts } = manifest;
  const accountsFrom =
    typeof accounts?.from === 'string' && ACCOUNTS_FROM.exec(accounts.from.trim())?.[1] === name;
  const strip = accountsFrom ? accounts.parse?.strip : undefined;
  // The form uses the field name as the DOM id; a bare parameter name could clash on this page.
  const fieldId = `load-options-${name}`;
  return (
    <div className='flex flex-col gap-3'>
      {usingCredential && (
        <TestCredentialField
          id='loadOptionsCredential'
          credential={{
            state: credentialState,
            onRetry: retry,
            value: credentialId,
            onChange: id => {
              setTestInputs({ credentialId: id });
            },
            // Every fitting list asks again, so the Test's list does not drop the new Credential.
            onCreated: credentialCreated,
            consumerType: manifest.name || 'custom connector',
          }}
        />
      )}
      <div>
        <Button
          type='button'
          variant='outline'
          size='sm'
          disabled={(usingCredential && !credentialId) || loaded.status === 'loading'}
          aria-busy={loaded.status === 'loading'}
          onClick={() => void load()}
        >
          Load options
        </Button>
      </div>
      {loaded.status === 'error' && (
        <p role='alert' className='text-destructive text-sm'>
          {loaded.message}
        </p>
      )}
      {(loaded.status === 'loading' || loaded.status === 'loaded') && (
        <div className='flex flex-col'>
          <label htmlFor={fieldId}>
            <InfoLabel>{title}</InfoLabel>
          </label>
          <ConfigurationDynamicOptionsField
            specification={{
              name: fieldId,
              title,
              attributes: accountsFrom
                ? [...(parameter.attributes ?? []), 'MULTIPLE']
                : parameter.attributes,
              ...(strip ? { parse: { strip } } : {}),
            }}
            configuration={{ [fieldId]: picked }}
            onValueChange={(_, value) => {
              setPicked(typeof value === 'string' ? value : '');
            }}
            state={{
              status: loaded.status,
              options: loaded.status === 'loaded' ? loaded.options : [],
              truncated: loaded.status === 'loaded' && loaded.truncated,
              error: null,
              errorKind: null,
              loadedKey: null,
              reload: () => void load(),
            }}
            custom
          />
          {loaded.status === 'loaded' && loaded.dropped > 0 && (
            <p className='text-muted-foreground mt-2 text-sm'>
              {`${loaded.dropped.toLocaleString('en-US')} values were left out: they were empty, longer than 200 characters, or held a comma or a Credential value.`}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
