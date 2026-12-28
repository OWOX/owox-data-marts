import { useEffect, useId, useRef } from 'react';
import { toast } from 'react-hot-toast';
import { Button } from '@owox/ui/components/button';
import { Input } from '@owox/ui/components/input';
import { Textarea } from '@owox/ui/components/textarea';
import { GitCompare } from 'lucide-react';
import { RawBase64Icon } from '../../../../shared/icons';
import { CustomConnectorIcon } from '../../../connectors/shared/components/CustomConnectorIcon';
import { PlainHttpNotice } from '../../shared/components/PlainHttpNotice';
import { apiSchemeOf } from '../../shared/model/apiScheme';
import { LOGO_ACCEPT, readLogoFile } from '../../shared/model/logoFile';
import {
  CollapsibleCard,
  CollapsibleCardHeader,
  CollapsibleCardHeaderTitle,
  CollapsibleCardContent,
  CollapsibleCardFooter,
} from '../../../../shared/components/CollapsibleCard';
import { useBuilder } from '../../shared/model/hooks/useBuilder';
import { InfoLabel } from './fields';
import { AdvancedSettingsEditor } from './AdvancedSettingsEditor';

export function GeneralEditor() {
  const { manifest, setPath, setLogo, state } = useBuilder();
  const logoInput = useRef<HTMLInputElement>(null);
  const uploadButton = useRef<HTMLButtonElement>(null);
  // Counts icon picks: a slow read applies only while it is the latest pick and the editor is
  // still mounted (Discard remounts it).
  const logoPick = useRef(0);
  useEffect(() => {
    const pick = logoPick;
    return () => {
      pick.current += 1;
    };
  }, []);
  const uploadLogo = async (file: File) => {
    const current = ++logoPick.current;
    try {
      const logo = await readLogoFile(file);
      if (current === logoPick.current) setLogo(logo);
    } catch (e) {
      if (current === logoPick.current) {
        toast.error(e instanceof Error ? e.message : `Could not read ${file.name}.`);
      }
    }
  };
  // The name is written into the connector's definition row by create() and never again. It
  // is the key data marts resolve this connector by — `connector.source.name`, the same field
  // a bundled connector fills, which is why it is a name and not the row's id: bundled
  // connectors have no id. Renaming would strand every data mart pointing at the old name,
  // with no error at either end, so no endpoint offers it. Deleting the connector frees the
  // name, which is the supported way to change it.
  //
  // The fields beside it are display-only and DO save: saveDraft syncs them onto the row.
  const nameLocked = state.id !== null;
  const plainHttpId = useId();
  const plainHttp = apiSchemeOf(manifest.baseUrl) === 'http';
  return (
    <div className='flex flex-col gap-4 px-6 py-[18px]' data-testid='general-editor'>
      <CollapsibleCard collapsible name='connector-general'>
        <CollapsibleCardHeader>
          <CollapsibleCardHeaderTitle icon={GitCompare} tooltip='Connector identity & endpoint'>
            General
          </CollapsibleCardHeaderTitle>
        </CollapsibleCardHeader>
        <CollapsibleCardContent>
          <div className='grid grid-cols-1 gap-x-5 gap-y-3.5 sm:grid-cols-2'>
            <label className='flex flex-col'>
              <InfoLabel
                hint={
                  nameLocked
                    ? 'Internal identifier this connector is referenced by, in the manifest, in API calls and in every data mart using it. It cannot be changed — delete the connector and create it again to use a different name.'
                    : 'Internal identifier used in code, the manifest and API calls. Use letters and numbers without spaces, e.g. MyCustomApi. It cannot be changed once the connector is created.'
                }
              >
                Name
              </InfoLabel>
              <Input
                value={manifest.name}
                onChange={e => {
                  setPath(['name'], e.target.value);
                }}
                placeholder='MyCustomApi'
                readOnly={nameLocked}
                className={nameLocked ? 'text-muted-foreground' : undefined}
              />
            </label>
            <label className='flex flex-col'>
              <InfoLabel hint='Friendly display name shown across the product — in connector lists, pickers and data marts. Spaces and capitalization are fine, e.g. My Custom API.'>
                Title
              </InfoLabel>
              <Input
                value={manifest.title ?? ''}
                onChange={e => {
                  setPath(['title'], e.target.value);
                }}
                placeholder='My Custom API'
              />
            </label>
            {/* Inside the label the warning would become a part of the input's name. */}
            <div className='flex flex-col gap-2'>
              <label className='flex flex-col'>
                <InfoLabel hint='Root address every request starts from. Each node’s path is appended to it, so omit the trailing slash, e.g. https://api.example.com.'>
                  Base URL
                </InfoLabel>
                <Input
                  value={manifest.baseUrl}
                  onChange={e => {
                    setPath(['baseUrl'], e.target.value);
                  }}
                  placeholder='https://api.example.com'
                  className='font-mono'
                  aria-describedby={plainHttp ? plainHttpId : undefined}
                />
              </label>
              {plainHttp && (
                <PlainHttpNotice id={plainHttpId}>
                  Requests to this address are not encrypted: others on the network can read the
                  keys and the data. Use https:// if the API supports it.
                </PlainHttpNotice>
              )}
            </div>
            <label className='flex flex-col'>
              <InfoLabel hint='Link to the source API’s official documentation. Shown only as a reference while editing — it does not affect how data is fetched.'>
                Docs URL
              </InfoLabel>
              <Input
                value={manifest.docUrl ?? ''}
                onChange={e => {
                  setPath(['docUrl'], e.target.value);
                }}
                placeholder='https://example.com/docs'
                className='font-mono'
              />
            </label>
            <div className='flex flex-col sm:col-span-2'>
              <InfoLabel hint='Shown next to the title in connector lists, pickers and data marts. Use SVG, PNG, JPEG or WebP. Raster images are scaled down to 128 × 128 px. A saved icon shows at once, without a publish.'>
                Icon
              </InfoLabel>
              <div className='flex items-center gap-2'>
                <div className='flex size-9 shrink-0 items-center justify-center rounded-md border'>
                  {state.logo ? (
                    <RawBase64Icon key={state.logo} base64={state.logo} size={24} />
                  ) : (
                    <CustomConnectorIcon size={20} />
                  )}
                </div>
                <Button
                  ref={uploadButton}
                  type='button'
                  variant='outline'
                  size='sm'
                  aria-label={state.logo ? 'Replace icon' : 'Upload icon'}
                  onClick={() => {
                    logoInput.current?.click();
                  }}
                >
                  {state.logo ? 'Replace' : 'Upload'}
                </Button>
                {state.logo && (
                  <Button
                    type='button'
                    variant='ghost'
                    size='sm'
                    aria-label='Remove icon'
                    onClick={() => {
                      logoPick.current += 1;
                      setLogo(null);
                      uploadButton.current?.focus();
                    }}
                  >
                    Remove
                  </Button>
                )}
                <input
                  ref={logoInput}
                  type='file'
                  accept={LOGO_ACCEPT}
                  className='hidden'
                  aria-label='Icon file'
                  data-testid='connectorLogoInput'
                  onChange={e => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void uploadLogo(file);
                  }}
                />
              </div>
            </div>
            <label className='flex flex-col sm:col-span-2'>
              <InfoLabel hint='Optional summary of what this connector pulls and from which API. Shown to users when they pick the connector.'>
                Description
              </InfoLabel>
              <Textarea
                value={manifest.description ?? ''}
                onChange={e => {
                  setPath(['description'], e.target.value);
                }}
                rows={2}
              />
            </label>
          </div>
        </CollapsibleCardContent>
        <CollapsibleCardFooter />
      </CollapsibleCard>

      <AdvancedSettingsEditor />
    </div>
  );
}
