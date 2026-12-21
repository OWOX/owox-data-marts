import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataDestinationResponseDto } from '../../data-destination/shared/services/types';
import type { QuickSetupApi } from '../model/api';
import { useQuickSetupState } from '../model/state';
import type { DestinationKind, QuickSetupGoal, QuickSetupState } from '../model/types';
import { useDestinationList } from '../model/destination-reuse';
import { DestinationsStep } from './DestinationsStep';

vi.mock('../../credentials', () => ({
  ConsumerCredentialField: ({
    value,
    onlyDefinitionIds,
    onChange,
  }: {
    value: string | null;
    onlyDefinitionIds?: string[];
    onChange: (id: string, source: string) => void;
  }) => (
    <button
      data-only={onlyDefinitionIds?.join(',') ?? 'all'}
      type='button'
      onClick={() => {
        onChange(onlyDefinitionIds ? 'google-cred' : 'sa-cred', 'created');
      }}
    >
      {value ? `Credential ${value}` : 'Choose a Credential'}
    </button>
  ),
  useCredentials: () => ({
    credentials: [{ id: 'sa-cred', definition: { id: 'google-service-account' } }],
  }),
}));

const KEY = 'owox.quick-setup.v1:p1:u1';
const stored = () => JSON.parse(localStorage.getItem(KEY) ?? '{}') as QuickSetupState;
const WEBHOOK = 'https://chat.googleapis.com/v1/spaces/AAA/messages?key=secret';

const dest = (id: string, extra: Partial<DataDestinationResponseDto>) =>
  ({ id, title: id, availableForUse: true, ...extra }) as DataDestinationResponseDto;
const ready = { access: 'visible', state: 'ready', definitionId: 'google-sheets-oauth' };
const sheets = (id: string, extra: Partial<DataDestinationResponseDto> = {}) =>
  dest(id, { type: 'GOOGLE_SHEETS' as never, reusableCredential: ready as never, ...extra });

function makeApi(destinations: DataDestinationResponseDto[] = []) {
  return {
    listDestinations: vi.fn(async () => destinations),
    createCredential: vi.fn(async () => ({ id: 'chat-cred' })),
    createDestination: vi.fn(async () => ({ id: 'sheets-dest' })),
    deleteReport: vi.fn<(id: string) => Promise<void>>(async () => undefined),
  };
}

let api: ReturnType<typeof makeApi>;
const onDone = vi.fn();

function save(kinds: DestinationKind[], more: Partial<QuickSetupState> = {}) {
  const goal: QuickSetupGoal = {
    sourceKind: 'connector',
    storageId: 's1',
    destinationKinds: kinds,
  };
  localStorage.setItem(
    KEY,
    JSON.stringify({
      goal,
      ids: {
        dataMartId: 'dm1',
        credentialIds: {},
        destinationIds: {},
        reportIds: {},
        triggerIds: [],
      },
      handoffs: {},
      ...more,
    })
  );
}

function Harness({ email = 'me@x.com' }: { email?: string }) {
  const store = useQuickSetupState('p1', 'u1', email);
  const destinations = useDestinationList(api as unknown as QuickSetupApi, true);
  return (
    <DestinationsStep
      api={api as unknown as QuickSetupApi}
      store={store}
      destinations={destinations}
      onDone={onDone}
    />
  );
}

const continueButton = () => screen.getByTestId('quickSetupDestinationsContinue');
const type = (label: string, value: string) => {
  fireEvent.change(screen.getByRole('textbox', { name: label }), { target: { value } });
};

beforeEach(() => {
  localStorage.clear();
  onDone.mockReset();
});

describe('DestinationsStep', () => {
  it('lists the destinations again from Retry and when the step opens again', async () => {
    api = makeApi();
    api.listDestinations
      .mockRejectedValueOnce(new Error('down'))
      .mockRejectedValueOnce(new Error('down'));
    save(['looker-studio']);
    function Reopen() {
      const store = useQuickSetupState('p1', 'u1', 'me@x.com');
      const destinations = useDestinationList(api as unknown as QuickSetupApi, true);
      const [open, setOpen] = useState(true);
      return (
        <>
          <button
            onClick={() => {
              setOpen(o => !o);
            }}
          >
            toggle
          </button>
          {open && (
            <DestinationsStep
              api={api as unknown as QuickSetupApi}
              store={store}
              destinations={destinations}
              onDone={onDone}
            />
          )}
        </>
      );
    }
    render(<Reopen />);

    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(api.listDestinations).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'toggle' }));
    fireEvent.click(screen.getByRole('button', { name: 'toggle' }));

    expect(await screen.findByTestId('quickSetupDestinationsContinue')).toBeEnabled();
    expect(api.listDestinations).toHaveBeenCalledTimes(3);
  });

  it('creates nothing for Email, Slack, Teams, Chat by email, Looker Studio and Excel', async () => {
    api = makeApi();
    save(['email', 'slack', 'ms-teams', 'google-chat', 'looker-studio', 'excel']);
    render(<Harness />);

    expect(
      await screen.findByRole<HTMLInputElement>('textbox', { name: 'Recipients' })
    ).toHaveValue('me@x.com');
    type('Slack channel email', 'reports@team.slack.com');
    type('Microsoft Teams channel email', 'a1.team@amer.teams.ms');
    type('Google Chat webhook URL or channel email', 'space@x.com');
    fireEvent.click(continueButton());

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(api.createCredential).not.toHaveBeenCalled();
    expect(api.createDestination).not.toHaveBeenCalled();
    const state = stored();
    expect(state.goal).toMatchObject({
      recipients: ['me@x.com'],
      channelAddresses: {
        slack: 'reports@team.slack.com',
        'ms-teams': 'a1.team@amer.teams.ms',
        'google-chat': 'space@x.com',
      },
      googleChatMode: 'email',
    });
    expect(state.ids.destinationIds).toEqual({});
    expect(state.destinationsCompletedAtMs).toBeTypeOf('number');
  });

  it('drops the stored Destination and Report of an address that changed, and keeps the others', async () => {
    api = makeApi();
    save(['email', 'slack', 'ms-teams'], {
      goal: {
        sourceKind: 'connector',
        storageId: 's1',
        destinationKinds: ['email', 'slack', 'ms-teams'],
        recipients: ['old@x.com'],
        channelAddresses: { slack: 'old@team.slack.com', 'ms-teams': 'a1.team@amer.teams.ms' },
      },
      ids: {
        dataMartId: 'dm1',
        credentialIds: {},
        destinationIds: { email: 'dE', slack: 'dS', 'ms-teams': 'dT' },
        reportIds: { email: 'rE', slack: 'rS', 'ms-teams': 'rT' },
        triggerIds: [],
      },
    });
    render(<Harness />);

    expect(
      await screen.findByRole<HTMLInputElement>('textbox', { name: 'Recipients' })
    ).toHaveValue('old@x.com');
    type('Recipients', 'new@x.com');
    type('Slack channel email', 'new@team.slack.com');
    fireEvent.click(continueButton());

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(stored().ids.destinationIds).toEqual({ 'ms-teams': 'dT' });
    expect(stored().ids.reportIds).toEqual({ 'ms-teams': 'rT' });
    expect(api.deleteReport.mock.calls.map(c => c[0])).toEqual(['rE', 'rS']);
  });

  it('asks for recipients when the user has no email and checks every address', async () => {
    api = makeApi();
    save(['email', 'slack']);
    render(<Harness email='' />);

    expect(
      await screen.findByRole<HTMLInputElement>('textbox', { name: 'Recipients' })
    ).toHaveValue('');
    expect(continueButton()).toBeDisabled();
    type('Recipients', 'a@x.com, b@x.com');
    type('Slack channel email', 'not an email');
    expect(continueButton()).toBeDisabled();
    type('Slack channel email', 'reports@team.slack.com');
    expect(continueButton()).toBeEnabled();
    fireEvent.click(continueButton());

    await waitFor(() => {
      expect(stored().goal?.recipients).toEqual(['a@x.com', 'b@x.com']);
    });
  });

  it('creates a Chat webhook Credential and stores only its id', async () => {
    api = makeApi();
    save(['google-chat']);
    render(<Harness />);

    await screen.findByLabelText('Google Chat webhook URL or channel email');
    type('Google Chat webhook URL or channel email', WEBHOOK);
    fireEvent.click(continueButton());

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(api.createCredential).toHaveBeenCalledWith({
      title: 'Google Chat',
      definitionId: 'google-chat-webhook',
      fields: { webhookUrl: WEBHOOK },
      availableForUse: false,
      availableForMaintenance: false,
    });
    expect(api.createDestination).not.toHaveBeenCalled();
    expect(stored().ids.credentialIds).toEqual({ 'google-chat': 'chat-cred' });
    expect(stored().goal?.googleChatMode).toBe('webhook');
    expect(localStorage.getItem(KEY)).not.toContain('chat.googleapis.com');
  });

  it('chooses an existing Chat webhook Destination by title and creates no Credential', async () => {
    api = makeApi([
      dest('w1', {
        title: 'Marketing space',
        type: 'GOOGLE_CHAT' as never,
        credentials: { type: 'google-chat-credentials', configured: true } as never,
      }),
    ]);
    save(['google-chat']);
    render(<Harness />);

    fireEvent.click(await screen.findByText('Marketing space'));
    fireEvent.click(continueButton());

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(api.createCredential).not.toHaveBeenCalled();
    expect(stored().ids.destinationIds).toEqual({ 'google-chat': 'w1' });
    expect(stored().goal?.googleChatMode).toBe('webhook');
  });

  it('hides a Chat webhook Destination the user neither owns nor got shared', async () => {
    api = makeApi([
      dest('w2', {
        title: 'Private space',
        type: 'GOOGLE_CHAT' as never,
        credentials: { type: 'google-chat-credentials', configured: true } as never,
        ownerUsers: [{ userId: 'u2' }] as never,
        availableForUse: false,
      }),
    ]);
    save(['google-chat']);
    render(<Harness />);

    await screen.findByLabelText('Google Chat webhook URL or channel email');
    expect(screen.queryByText('Private space')).not.toBeInTheDocument();
  });

  it('names the existing Chat Destination with the same channel email', async () => {
    api = makeApi([
      dest('c1', {
        title: 'Space by email',
        type: 'GOOGLE_CHAT' as never,
        credentials: { type: 'email-credentials', to: ['space@x.com'] } as never,
      }),
    ]);
    save(['google-chat']);
    render(<Harness />);

    await screen.findByLabelText('Google Chat webhook URL or channel email');
    type('Google Chat webhook URL or channel email', 'Space@x.com');
    expect(await screen.findByText('Uses Space by email')).toBeInTheDocument();
    fireEvent.click(continueButton());

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(api.createCredential).not.toHaveBeenCalled();
    expect(api.createDestination).not.toHaveBeenCalled();
    expect(stored().goal?.googleChatMode).toBe('email');
  });

  it.each([
    ['a usable one', sheets('g1', { title: 'Team sheets' })],
    [
      'a maintenance-only one of another member',
      sheets('g1', {
        title: 'Team sheets',
        ownerUsers: [{ userId: 'u2' }] as never,
        availableForUse: false,
        availableForMaintenance: true,
      }),
    ],
    [
      'an own one not available for use',
      sheets('g1', {
        title: 'Team sheets',
        ownerUsers: [{ userId: 'u1' }] as never,
        availableForUse: false,
        availableForMaintenance: false,
      }),
    ],
  ])('reuses %s Sheets Destination without a new sign-in', async (_, existing) => {
    api = makeApi([existing]);
    const open = vi.spyOn(window, 'open');
    save(['google-sheets']);
    render(<Harness />);

    expect(await screen.findByText('Uses Team sheets')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Choose a Credential' })).not.toBeInTheDocument();
    fireEvent.click(continueButton());

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(stored().ids.destinationIds).toEqual({ 'google-sheets': 'g1' });
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('does not reuse a service-account Sheets Destination without a folder', async () => {
    api = makeApi([
      sheets('g1', {
        title: 'No folder',
        reusableCredential: { ...ready, definitionId: 'google-service-account' } as never,
      }),
    ]);
    save(['google-sheets']);
    render(<Harness />);

    expect(await screen.findByRole('button', { name: 'Choose a Credential' })).toBeInTheDocument();
    expect(screen.queryByText('Uses No folder')).not.toBeInTheDocument();
    expect(continueButton()).toBeDisabled();
  });

  it('offers Google sign-in first and a service account behind a link', async () => {
    api = makeApi();
    save(['google-sheets']);
    render(<Harness />);

    const field = await screen.findByRole('button', { name: 'Choose a Credential' });
    expect(field).toHaveAttribute('data-only', 'google-sheets-oauth');
    fireEvent.click(screen.getByRole('button', { name: 'Use a service account instead' }));

    expect(screen.getByRole('button', { name: 'Choose a Credential' })).toHaveAttribute(
      'data-only',
      'all'
    );
    expect(
      screen.queryByRole('button', { name: 'Use a service account instead' })
    ).not.toBeInTheDocument();
  });

  it('asks a service account for a Shared Drive folder and creates the Destination in it', async () => {
    api = makeApi();
    save(['google-sheets']);
    render(<Harness />);

    await screen.findByRole('button', { name: 'Choose a Credential' });
    fireEvent.click(screen.getByRole('button', { name: 'Use a service account instead' }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose a Credential' }));
    expect(continueButton()).toBeDisabled();
    type('Shared Drive folder', 'https://drive.google.com/file/d/abc');
    expect(continueButton()).toBeDisabled();
    type('Shared Drive folder', 'https://drive.google.com/drive/folders/abc');
    fireEvent.click(continueButton());

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(api.createDestination).toHaveBeenCalledWith({
      title: 'Google Sheets',
      type: 'GOOGLE_SHEETS',
      reusableCredentialId: 'sa-cred',
      config: { folderUrl: 'https://drive.google.com/drive/folders/abc' },
    });
  });

  it('creates the Sheets Destination with the Credential chosen as in the Destination form', async () => {
    api = makeApi();
    save(['google-sheets']);
    render(<Harness />);

    fireEvent.click(await screen.findByRole('button', { name: 'Choose a Credential' }));
    expect(api.createDestination).not.toHaveBeenCalled();
    fireEvent.click(continueButton());

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(api.createDestination).toHaveBeenCalledWith({
      title: 'Google Sheets',
      type: 'GOOGLE_SHEETS',
      reusableCredentialId: 'google-cred',
    });
    expect(stored().ids.destinationIds).toEqual({ 'google-sheets': 'sheets-dest' });
  });

  it('makes the Chat webhook Credential once when Continue is pressed again after a failure', async () => {
    api = makeApi();
    api.createDestination.mockRejectedValueOnce(new Error('down'));
    save(['google-chat', 'google-sheets']);
    render(<Harness />);

    await screen.findByLabelText('Google Chat webhook URL or channel email');
    type('Google Chat webhook URL or channel email', WEBHOOK);
    fireEvent.click(await screen.findByRole('button', { name: 'Choose a Credential' }));
    fireEvent.click(continueButton());
    await waitFor(() => {
      expect(api.createDestination).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(continueButton());

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(api.createCredential).toHaveBeenCalledTimes(1);
    expect(stored().ids.credentialIds).toEqual({ 'google-chat': 'chat-cred' });
  });
});
