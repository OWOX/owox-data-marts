import { Fragment, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { Alert, AlertDescription } from '@owox/ui/components/alert';
import { Button } from '@owox/ui/components/button';
import { Input } from '@owox/ui/components/input';
import {
  AppWizardGrid,
  AppWizardGridItem,
  AppWizardStepItem,
  AppWizardStepLabel,
  AppWizardStepLoading,
} from '@owox/ui/components/common/wizard';
import { apiErrorMessage } from '../../../app/api/extract-api-error.util';
import { GoogleChatIcon } from '../../../shared/icons';
import {
  DataDestinationCredentialsType,
  DataDestinationType,
} from '../../data-destination/shared/enums';
import type { DataDestinationResponseDto } from '../../data-destination/shared/services/types';
import { ConsumerCredentialField, useCredentials, type Credential } from '../../credentials';
import { isValidGoogleDriveFolderUrl } from '../../data-destination/shared/utils/drive-folder-url.utils';
import type { QuickSetupApi } from '../model/api';
import { DestinationIcon } from './pipeline';
import {
  isEmail,
  type DestinationList,
  addressesOf,
  findReusableDestination,
  sheetsDestinationId,
  usableBy,
  withDefaultRecipients,
} from '../model/destination-reuse';
import { TITLE } from '../model/start';
import type { QuickSetupStore } from '../model/state';
import { isDeliveryKind, type DeliveryKind, type QuickSetupGoal } from '../model/types';
import { BlockTitle } from './GuideStep';

type Channel = 'slack' | 'ms-teams' | 'google-chat';

const ADDRESS_KINDS: DeliveryKind[] = ['email', 'slack', 'ms-teams'];
const WEBHOOK = /^https:\/\/chat\.googleapis\.com\/\S+$/;

const ABOUT: Record<DeliveryKind, string> = {
  'google-sheets': 'OWOX creates a new spreadsheet in your Google Drive and keeps it up to date.',
  'looker-studio':
    'OWOX adds your Data Mart as a Looker Studio data source. Build charts on it there.',
  excel: 'Open the data in Excel with the OWOX add-in. It refreshes when you open the workbook.',
  email: 'OWOX emails the data to these addresses. Separate several with commas.',
  slack:
    'OWOX posts the data to a Slack channel. In Slack, open the channel details, then Integrations, then Send emails to this channel, and paste the address here.',
  'ms-teams':
    'OWOX posts the data to a Teams channel. In Teams, choose Get email address in the channel menu and paste it here.',
  'google-chat':
    'OWOX posts the data to a Google Chat space. Paste a webhook URL from the space (Apps & integrations, then Webhooks) or the email address of the space.',
};

const PLACEHOLDER: Record<Channel, string> = {
  slack: 'reports-a1b2c3@yourteam.slack.com',
  'ms-teams': 'a1b2c3d4.yourteam.onmicrosoft.com@amer.teams.ms',
  'google-chat': 'https://chat.googleapis.com/v1/spaces/… or space@yourcompany.com',
};

const isChatWebhook = (d: DataDestinationResponseDto) =>
  d.type === DataDestinationType.GOOGLE_CHAT &&
  d.credentials?.type !== DataDestinationCredentialsType.EMAIL_CREDENTIALS;

/** The visible name of a delivery's field, and its tooltip */
const LABEL: Partial<Record<DeliveryKind, readonly [string, string]>> = {
  email: ['Recipients', 'Who gets the report by email. Separate addresses with commas'],
  slack: ['Channel email', 'The email address of the Slack channel that gets the report'],
  'ms-teams': [
    'Channel email',
    'The email address of the Microsoft Teams channel that gets the report',
  ],
  'google-chat': [
    'Webhook URL or channel email',
    'A Google Chat incoming webhook, or the email address of the space',
  ],
};

export function DestinationsStep({
  api,
  store,
  destinations: { listed, error: listError, retry },
  onDone,
}: {
  api: QuickSetupApi;
  store: QuickSetupStore;
  destinations: DestinationList;
  onDone: () => void;
}) {
  const { goal, ids } = store.state;
  const kinds = goal?.destinationKinds.filter(isDeliveryKind) ?? [];
  const [typed, setRecipients] = useState<string>();
  const [addresses, setAddresses] = useState<Partial<Record<Channel, string>>>(
    goal?.channelAddresses ?? {}
  );
  const [chatDestinationId, setChatDestinationId] = useState(
    goal?.googleChatMode === 'webhook' ? ids.destinationIds['google-chat'] : undefined
  );
  const [busy, setBusy] = useState<'saving'>();
  // The Google account of a new spreadsheet, picked or created as in the Destination form
  const [sheetsCredential, setSheetsCredential] = useState<string | null>(null);
  // Google sign-in leads; a service account stays one click away
  const [serviceAccount, setServiceAccount] = useState(false);
  const { credentials } = useCredentials();
  const [createdCredential, setCreatedCredential] = useState<Credential>();
  const [folderUrl, setFolderUrl] = useState('');
  const [error, setError] = useState<string>();
  const chatCredential = useRef<{ webhook: string; id: string }>(undefined);
  // A list that failed is listed again for the next time the step opens
  useEffect(() => retry, [retry]);

  if (!goal) return null;
  if (!listed) {
    if (!listError) return <AppWizardStepLoading />;
    return (
      <>
        <ErrorAlert error={listError} />
        <div className='flex justify-end'>
          <Button variant='outline' onClick={retry}>
            Retry
          </Button>
        </div>
      </>
    );
  }

  const recipients =
    typed ??
    (withDefaultRecipients(goal, store.email, listed, store.userId).recipients ?? []).join(', ');
  const recipientList = recipients
    .split(',')
    .map(r => r.trim())
    .filter(Boolean);
  const addressOf = (channel: Channel) => (addresses[channel] ?? '').trim();
  const chatInput = addressOf('google-chat');
  const chatCredentialId = ids.credentialIds['google-chat'];
  const chatWebhook =
    !!chatDestinationId || WEBHOOK.test(chatInput) || (!chatInput && !!chatCredentialId);
  const draft: QuickSetupGoal = {
    ...goal,
    recipients: recipientList,
    channelAddresses: {
      slack: addressOf('slack'),
      'ms-teams': addressOf('ms-teams'),
      ...(chatWebhook ? {} : { 'google-chat': chatInput }),
    },
    googleChatMode: chatWebhook ? 'webhook' : 'email',
  };
  const sheetsId = sheetsDestinationId(draft, ids, listed, store.userId);
  const reusedTitle = (kind: DeliveryKind) =>
    kind === 'google-sheets'
      ? sheetsId && (listed.find(d => d.id === sheetsId)?.title ?? 'Google Sheets')
      : findReusableDestination(kind, draft, listed, store.userId)?.title;
  const chatWebhooks = listed.filter(d => isChatWebhook(d) && usableBy(d, store.userId));
  // A service account writes to a Shared Drive folder, as in the Destination form
  const sheetsDefinition = (
    credentials.find(c => c.id === sheetsCredential) ??
    (createdCredential?.id === sheetsCredential ? createdCredential : undefined)
  )?.definition.id;
  const needsFolder = sheetsDefinition === 'google-service-account';
  const folder = folderUrl.trim();

  const ready: Record<DeliveryKind, boolean> = {
    'google-sheets':
      !!sheetsId || (!!sheetsCredential && (!needsFolder || isValidGoogleDriveFolderUrl(folder))),
    'looker-studio': true,
    excel: true,
    email: recipientList.length > 0 && recipientList.every(isEmail),
    slack: isEmail(addressOf('slack')),
    'ms-teams': isEmail(addressOf('ms-teams')),
    'google-chat': chatWebhook || isEmail(chatInput),
  };
  const complete = kinds.every(kind => ready[kind]);

  const save = async () => {
    setBusy('saving');
    setError(undefined);
    const chosen = { ...store.current().ids.destinationIds };
    try {
      if (kinds.includes('google-chat')) {
        if (chatDestinationId) {
          store.recordId('destinationIds.google-chat', chatDestinationId);
        } else {
          store.dropId('destinationIds.google-chat');
          if (WEBHOOK.test(chatInput)) {
            // A retry after a later failure keeps the credential already made for this webhook
            if (chatCredential.current?.webhook !== chatInput) {
              const credential = await api.createCredential({
                title: 'Google Chat',
                definitionId: 'google-chat-webhook',
                fields: { webhookUrl: chatInput },
                availableForUse: false,
                availableForMaintenance: false,
              });
              chatCredential.current = { webhook: chatInput, id: credential.id };
            }
            store.recordId('credentialIds.google-chat', chatCredential.current.id);
          }
        }
      }
      if (kinds.includes('google-sheets') && sheetsId) {
        store.recordId('destinationIds.google-sheets', sheetsId);
      } else if (kinds.includes('google-sheets') && sheetsCredential) {
        const destination = await api.createDestination({
          title: 'Google Sheets',
          type: DataDestinationType.GOOGLE_SHEETS,
          reusableCredentialId: sheetsCredential,
          ...(needsFolder && { config: { folderUrl: folder } }),
        });
        store.recordId('destinationIds.google-sheets', destination.id);
      }
      const before = store.current().goal;
      ADDRESS_KINDS.filter(
        k => before && String(addressesOf(k, before)) !== String(addressesOf(k, draft))
      ).forEach(k => {
        store.dropId(`destinationIds.${k}`);
      });
      // A report made after a failed Start follows its destination, so a new recipient gets a new
      // report and the old one stops sending; a draft the user brought may hold their own reports
      for (const k of (Object.keys(chosen) as DeliveryKind[]).filter(
        k => store.current().ids.destinationIds[k] !== chosen[k]
      )) {
        const reportId = store.current().ids.reportIds[k];
        if (reportId && !store.current().adoptedDraft) {
          await api.deleteReport(reportId).catch(() => undefined);
        }
        store.dropId(`reportIds.${k}`);
      }
      store.setGoal({
        recipients: draft.recipients,
        channelAddresses: draft.channelAddresses,
        googleChatMode: kinds.includes('google-chat') ? draft.googleChatMode : undefined,
      });
      store.setTimes({ destinationsCompletedAtMs: Date.now() });
      onDone();
    } catch (e) {
      setError(apiErrorMessage(e, 'Could not save the destinations'));
    } finally {
      setBusy(undefined);
    }
  };

  const channelInput = (channel: Channel, title: string) => (
    <Input
      id={`quickSetup-${channel}`}
      aria-label={
        channel === 'google-chat'
          ? `${title} webhook URL or channel email`
          : `${title} channel email`
      }
      placeholder={PLACEHOLDER[channel]}
      value={addresses[channel] ?? ''}
      onChange={e => {
        setAddresses(a => ({ ...a, [channel]: e.target.value }));
        if (channel === 'google-chat') setChatDestinationId(undefined);
      }}
    />
  );

  return (
    <>
      {kinds.map(kind => {
        const title = TITLE[kind];
        const reused = reusedTitle(kind);
        return (
          <Fragment key={kind}>
            <AppWizardStepItem>
              <div className='flex items-center gap-2'>
                <DestinationIcon kind={kind} />
                <BlockTitle>{title}</BlockTitle>
              </div>
              <p className='text-muted-foreground text-sm'>{ABOUT[kind]}</p>
              {reused && <p className='text-sm'>Uses {reused}</p>}
            </AppWizardStepItem>
            {/* What to fill in sits in a block of its own, under what the destination does */}
            {(kind === 'email' ||
              kind === 'slack' ||
              kind === 'ms-teams' ||
              kind === 'google-chat' ||
              (kind === 'google-sheets' && !sheetsId)) && (
              <AppWizardStepItem>
                {LABEL[kind] && (
                  <AppWizardStepLabel htmlFor={`quickSetup-${kind}`} tooltip={LABEL[kind][1]}>
                    {LABEL[kind][0]}
                  </AppWizardStepLabel>
                )}
                {kind === 'email' && (
                  <Input
                    id='quickSetup-email'
                    aria-label='Recipients'
                    placeholder='you@yourcompany.com'
                    value={recipients}
                    onChange={e => {
                      setRecipients(e.target.value);
                    }}
                  />
                )}
                {(kind === 'slack' || kind === 'ms-teams') && channelInput(kind, title)}
                {kind === 'google-chat' && (
                  <>
                    {chatWebhooks.length > 0 && (
                      <AppWizardGrid>
                        {chatWebhooks.map(d => (
                          <AppWizardGridItem
                            key={d.id}
                            icon={<GoogleChatIcon size={20} />}
                            title={d.title}
                            selected={chatDestinationId === d.id}
                            onClick={() => {
                              setChatDestinationId(id => (id === d.id ? undefined : d.id));
                              setAddresses(a => ({ ...a, 'google-chat': '' }));
                            }}
                          />
                        ))}
                      </AppWizardGrid>
                    )}
                    {channelInput(kind, title)}
                    {!chatInput && !chatDestinationId && chatCredentialId && (
                      <p className='text-muted-foreground text-sm'>Your webhook is saved.</p>
                    )}
                  </>
                )}
                {kind === 'google-sheets' && !sheetsId && (
                  <div className='flex flex-col gap-2'>
                    {/* The Google sign-in block names itself; a picked Credential needs a title */}
                    {sheetsCredential && (
                      <AppWizardStepLabel tooltip='The Google account OWOX writes the spreadsheet with'>
                        Credential
                      </AppWizardStepLabel>
                    )}
                    <ConsumerCredentialField
                      // A new field, so the Credential list and the create block follow the choice
                      key={String(serviceAccount)}
                      consumer='destination'
                      consumerType={DataDestinationType.GOOGLE_SHEETS}
                      onlyDefinitionIds={serviceAccount ? undefined : ['google-sheets-oauth']}
                      isNew
                      value={sheetsCredential}
                      summary={null}
                      onChange={id => {
                        setSheetsCredential(id);
                      }}
                      onCreated={setCreatedCredential}
                    />
                    {needsFolder && (
                      <>
                        <AppWizardStepLabel
                          htmlFor='quickSetup-sheets-folder'
                          tooltip='New spreadsheets are placed in this Shared Drive folder'
                        >
                          Shared Drive folder
                        </AppWizardStepLabel>
                        <Input
                          id='quickSetup-sheets-folder'
                          placeholder='https://drive.google.com/drive/folders/…'
                          value={folderUrl}
                          onChange={e => {
                            setFolderUrl(e.target.value);
                          }}
                        />
                        <p className='text-muted-foreground text-sm'>
                          Add the service account email of the Credential to the Shared Drive as a
                          member with the Content Manager role.
                        </p>
                      </>
                    )}
                    {!serviceAccount && (
                      <button
                        type='button'
                        className='text-muted-foreground hover:text-foreground w-fit text-sm underline-offset-4 hover:underline'
                        onClick={() => {
                          setServiceAccount(true);
                        }}
                      >
                        Use a service account instead
                      </button>
                    )}
                  </div>
                )}
              </AppWizardStepItem>
            )}
          </Fragment>
        );
      })}

      <ErrorAlert error={error} />

      <div className='flex justify-end'>
        <Button
          disabled={!complete || busy !== undefined}
          onClick={() => {
            void save();
          }}
          data-testid='quickSetupDestinationsContinue'
        >
          {busy === 'saving' && <Loader2 className='h-4 w-4 animate-spin' />}
          Continue
        </Button>
      </div>
    </>
  );
}

function ErrorAlert({ error }: { error?: string }) {
  if (!error) return null;
  return (
    <Alert variant='destructive'>
      <AlertTriangle className='h-4 w-4' />
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  );
}
