import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthStatus } from '../../idp/types';
import type { Credential } from '../types';
import type { CredentialConfigSheetProps } from './CredentialConfigSheet';
import { CredentialSelectField } from './CredentialSelectField';

const credentialsState = vi.hoisted(() => ({
  credentials: [] as unknown[],
  isLoading: false,
  isError: false,
  isLoadingError: false,
  refetch: vi.fn(),
}));
const definitionsState = vi.hoisted(() => ({
  definitions: [] as unknown[],
  isLoading: false,
  isError: false,
  refetch: vi.fn(),
}));
const sheet = vi.hoisted(() => ({ props: null as null | CredentialConfigSheetProps }));

const auth = vi.hoisted(() => ({ roles: [] as string[] }));

vi.mock('../../idp', async importOriginal => ({
  ...(await importOriginal<typeof import('../../idp')>()),
  useAuth: () => ({
    user: { id: 'u1', projectId: 'p1', roles: auth.roles },
    status: AuthStatus.AUTHENTICATED,
  }),
}));

vi.mock('../useCredentials', () => ({
  useCredentials: () => credentialsState,
  useCredentialDefinitions: () => definitionsState,
}));

vi.mock('./CredentialConfigSheet', () => ({
  CredentialConfigSheet: (props: CredentialConfigSheetProps) => {
    sheet.props = props;
    return null;
  },
}));

vi.mock('./CredentialInlineCreate', async () => {
  const { useState } = await import('react');
  return {
    // Like the real form, it reads the offered providers once, when it mounts.
    CredentialInlineCreate: ({ allowedDefinitionIds }: { allowedDefinitionIds: string[] }) => {
      const [offered] = useState(allowedDefinitionIds.join(','));
      return <div data-testid='inlineOffered'>{offered}</div>;
    },
  };
});

const FIBERY_LOGO = 'data:image/png;base64,AAAA';

function credential(
  id: string,
  title: string,
  definitionId: string,
  definition: Record<string, unknown> = {}
): Credential {
  return {
    id,
    title,
    definition: { id: definitionId, displayName: 'Provider', ...definition },
    enabled: true,
    canUse: true,
    identity: null,
    ownerUsers: [],
    availableForMaintenance: false,
  } as unknown as Credential;
}

const owned = (c: Credential): Credential =>
  ({ ...c, ownerUsers: [{ userId: 'u1' }] }) as Credential;

// Two, so the field shows the combobox and picks nothing for the user.
const twoChatRooms = () => [
  credential('room-1', 'Team room', 'google-chat-webhook'),
  credential('room-2', 'Ops room', 'google-chat-webhook'),
];

function renderField(props: Partial<Parameters<typeof CredentialSelectField>[0]> = {}) {
  const onChange = vi.fn();
  const onCreated = vi.fn();
  render(
    <CredentialSelectField
      allowedDefinitionIds={['google-sheets-oauth', 'google-service-account']}
      isNew
      value={null}
      summary={null}
      onChange={onChange}
      onCreated={onCreated}
      {...props}
    />
  );
  return { onChange, onCreated };
}

describe('CredentialSelectField', () => {
  beforeEach(() => {
    credentialsState.credentials = [];
    credentialsState.isLoading = false;
    credentialsState.isError = false;
    credentialsState.isLoadingError = false;
    definitionsState.definitions = [
      { id: 'google-sheets-oauth' },
      { id: 'google-service-account' },
      { id: 'google-chat-webhook' },
    ];
    definitionsState.isLoading = false;
    definitionsState.isError = false;
    sheet.props = null;
    auth.roles = [];
    credentialsState.refetch.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('offers only Credentials of the allowed definitions', () => {
    credentialsState.credentials = [
      credential('a', 'Sheets account', 'google-sheets-oauth'),
      credential('b', 'Chat room', 'google-chat-webhook'),
      credential('c', 'Sheets key', 'google-service-account'),
    ];
    renderField();

    fireEvent.click(screen.getByRole('combobox', { name: 'Credential' }));
    const names = within(document.body)
      .getAllByRole('option')
      .map(option => option.textContent);
    expect(names).toEqual([
      expect.stringContaining('Sheets account'),
      expect.stringContaining('Sheets key'),
      '+ Create new Credential',
    ]);
  });

  it('selects the only fitting Credential once for a new entity, as an auto choice', () => {
    credentialsState.credentials = [
      credential('a', 'Chat room', 'google-chat-webhook'),
      credential('b', 'Sheets account', 'google-sheets-oauth'),
    ];
    const { onChange } = renderField();

    expect(onChange).toHaveBeenCalledExactlyOnceWith('b', 'auto');
  });

  it('does not select anything for an entity that already has a binding', () => {
    credentialsState.credentials = [credential('b', 'Sheets account', 'google-sheets-oauth')];
    const { onChange } = renderField({ isNew: false });

    expect(onChange).not.toHaveBeenCalled();
  });

  it('opens the create sheet with the allowed definitions, not shared', () => {
    credentialsState.credentials = twoChatRooms();
    renderField({ allowedDefinitionIds: ['google-chat-webhook'] });

    fireEvent.click(screen.getByRole('combobox', { name: 'Credential' }));
    fireEvent.click(screen.getByRole('option', { name: '+ Create new Credential' }));

    expect(sheet.props).toMatchObject({
      credential: null,
      allowedDefinitionIds: ['google-chat-webhook'],
      initialDefinitionId: 'google-chat-webhook',
      defaultSharing: 'not-shared',
    });
  });

  it('selects the created Credential and reports it', () => {
    credentialsState.credentials = twoChatRooms();
    const { onChange, onCreated } = renderField({ allowedDefinitionIds: ['google-chat-webhook'] });
    fireEvent.click(screen.getByRole('combobox', { name: 'Credential' }));
    fireEvent.click(screen.getByRole('option', { name: '+ Create new Credential' }));

    const created = credential('new', 'Chat room', 'google-chat-webhook');
    sheet.props?.onCreated?.(created);

    expect(onCreated).toHaveBeenCalledWith(created, 'sheet');
    expect(onChange).toHaveBeenCalledWith('new', 'created');
  });

  it('starts the inline block again with the new providers when the fitting providers change', () => {
    const props = {
      isNew: true,
      value: null,
      summary: null,
      onChange: vi.fn(),
    };
    const { rerender } = render(
      <CredentialSelectField allowedDefinitionIds={['google-sheets-oauth']} {...props} />
    );
    expect(screen.getByTestId('inlineOffered')).toHaveTextContent('google-sheets-oauth');

    rerender(<CredentialSelectField allowedDefinitionIds={['google-chat-webhook']} {...props} />);

    expect(screen.getByTestId('inlineOffered')).toHaveTextContent('google-chat-webhook');
  });

  describe('custom connector Credentials', () => {
    const custom = () =>
      credential('cc', 'Fibery key', 'custom-connector', {
        auth: { type: 'custom-connector' },
        category: 'custom-connectors',
      });

    it('shows the connector logo on Custom connector Credentials', () => {
      credentialsState.credentials = [custom()];
      renderField({
        allowedDefinitionIds: ['custom-connector'],
        value: 'cc',
        connectorLogo: FIBERY_LOGO,
      });

      const trigger = screen.getByRole('combobox', { name: 'Credential' });
      expect(trigger.querySelector(`img[src="${FIBERY_LOGO}"]`)).not.toBeNull();
      fireEvent.click(trigger);
      const option = within(document.body).getByRole('option', { name: /Fibery key/ });
      expect(option.querySelector(`img[src="${FIBERY_LOGO}"]`)).not.toBeNull();
    });

    it('does not show the connector logo on a built-in Credential in the same list', () => {
      credentialsState.credentials = [
        custom(),
        credential('b', 'GitHub key', 'github', { icon: 'github', category: 'other' }),
      ];
      renderField({
        allowedDefinitionIds: ['custom-connector', 'github'],
        connectorLogo: FIBERY_LOGO,
      });

      fireEvent.click(screen.getByRole('combobox', { name: 'Credential' }));
      const builtIn = within(document.body).getByRole('option', { name: /GitHub key/ });
      expect(builtIn.querySelector(`img[src="${FIBERY_LOGO}"]`)).toBeNull();
      const option = within(document.body).getByRole('option', { name: /Fibery key/ });
      expect(option.querySelector(`img[src="${FIBERY_LOGO}"]`)).not.toBeNull();
    });

    it('shows the Plug icon on Custom connector Credentials without a connector logo', () => {
      credentialsState.credentials = [custom()];
      renderField({ allowedDefinitionIds: ['custom-connector'], value: 'cc' });

      const trigger = screen.getByRole('combobox', { name: 'Credential' });
      expect(trigger.querySelector('.lucide-plug')).not.toBeNull();
      fireEvent.click(trigger);
      const option = within(document.body).getByRole('option', { name: /Fibery key/ });
      expect(option.querySelector('.lucide-plug')).not.toBeNull();
    });
  });

  describe('open link', () => {
    const roomsOwned = () => twoChatRooms().map(owned);
    const openList = () => {
      fireEvent.click(screen.getByRole('combobox', { name: 'Credential' }));
      return within(document.body);
    };
    const comeBack = () => {
      vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      act(() => {
        window.dispatchEvent(new Event('blur'));
        window.dispatchEvent(new Event('focus'));
      });
    };
    const teamLink = () =>
      within(document.body).getByRole('link', { name: 'Open Team room in a new tab' });

    it('links a Credential the member can maintain to its sheet in a new tab', () => {
      credentialsState.credentials = roomsOwned();
      renderField({ allowedDefinitionIds: ['google-chat-webhook'] });
      openList();

      const link = teamLink();
      expect(link).toHaveAttribute('href', '/ui/p1/credentials?credential=room-1');
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    });

    it('links only the Credential the member can maintain, not one they can only use', () => {
      credentialsState.credentials = [
        owned(credential('room-1', 'Team room', 'google-chat-webhook')),
        credential('room-2', 'Ops room', 'google-chat-webhook'),
      ];
      renderField({ allowedDefinitionIds: ['google-chat-webhook'] });
      const list = openList();

      expect(list.getAllByRole('link')).toHaveLength(1);
      expect(teamLink()).toBeInTheDocument();
    });

    it('shows no link on the closed combobox with a Credential selected', () => {
      credentialsState.credentials = roomsOwned();
      renderField({ allowedDefinitionIds: ['google-chat-webhook'], isNew: false, value: 'room-1' });

      expect(within(document.body).queryByRole('link')).toBeNull();
    });

    it('links a Credential shared for maintenance', () => {
      credentialsState.credentials = twoChatRooms().map(c => ({
        ...c,
        availableForMaintenance: true,
      }));
      renderField({ allowedDefinitionIds: ['google-chat-webhook'] });
      openList();

      expect(teamLink()).toBeInTheDocument();
    });

    it('links every Credential for a Project Admin', () => {
      auth.roles = ['admin'];
      credentialsState.credentials = twoChatRooms();
      renderField({ allowedDefinitionIds: ['google-chat-webhook'] });
      openList();

      expect(teamLink()).toBeInTheDocument();
    });

    it('hides the link until its row is active', () => {
      credentialsState.credentials = roomsOwned();
      renderField({ allowedDefinitionIds: ['google-chat-webhook'] });
      openList();

      expect(teamLink()).toHaveClass(
        'opacity-0',
        'pointer-events-none',
        'in-data-[selected=true]:opacity-100',
        'focus-visible:opacity-100'
      );
    });

    const nextFrame = () => act(() => new Promise(requestAnimationFrame));

    it('opens the link without selecting the row or closing the list', async () => {
      credentialsState.credentials = roomsOwned();
      const { onChange } = renderField({ allowedDefinitionIds: ['google-chat-webhook'] });
      openList();
      const link = teamLink();

      expect(fireEvent.mouseDown(link)).toBe(false);
      fireEvent.click(link);
      await nextFrame();

      expect(onChange).not.toHaveBeenCalled();
      expect(screen.getByRole('listbox')).toBeInTheDocument();
    });

    it('selects the row and closes the list on a click on the row itself', async () => {
      credentialsState.credentials = roomsOwned();
      const { onChange } = renderField({ allowedDefinitionIds: ['google-chat-webhook'] });
      openList();

      fireEvent.click(screen.getByRole('option', { name: /Team room/ }));
      await nextFrame();

      expect(onChange).toHaveBeenCalledWith('room-1', 'existing');
      expect(screen.queryByRole('listbox')).toBeNull();
    });

    it('keeps the row unselected on Enter on the focused link', () => {
      credentialsState.credentials = roomsOwned();
      const { onChange } = renderField({ allowedDefinitionIds: ['google-chat-webhook'] });
      openList();

      expect(fireEvent.keyDown(teamLink(), { key: 'Enter' })).toBe(true);

      expect(onChange).not.toHaveBeenCalledWith('room-1', 'existing');
    });

    const opsLink = () =>
      within(document.body).getByRole('link', { name: 'Open Ops room in a new tab' });
    const searchInput = () => document.body.querySelector<HTMLElement>('[cmdk-input]')!;

    it('makes only the link of the active row a tab stop', () => {
      credentialsState.credentials = roomsOwned();
      renderField({ allowedDefinitionIds: ['google-chat-webhook'] });
      openList();

      expect(teamLink()).not.toHaveAttribute('tabindex');
      expect(opsLink()).toHaveAttribute('tabindex', '-1');

      fireEvent.keyDown(searchInput(), { key: 'ArrowDown' });

      expect(teamLink()).toHaveAttribute('tabindex', '-1');
      expect(opsLink()).not.toHaveAttribute('tabindex');
    });

    it('moves focus from the link back to the search input on an arrow key', () => {
      credentialsState.credentials = roomsOwned();
      renderField({ allowedDefinitionIds: ['google-chat-webhook'] });
      openList();
      teamLink().focus();

      fireEvent.keyDown(teamLink(), { key: 'ArrowDown' });

      expect(searchInput()).toHaveFocus();
      expect(opsLink()).not.toHaveAttribute('tabindex');
    });

    it('moves focus from the link back to the search input on Ctrl+N', () => {
      credentialsState.credentials = roomsOwned();
      renderField({ allowedDefinitionIds: ['google-chat-webhook'] });
      openList();
      teamLink().focus();

      fireEvent.keyDown(teamLink(), { key: 'n', ctrlKey: true });

      expect(searchInput()).toHaveFocus();
      expect(opsLink()).not.toHaveAttribute('tabindex');
    });

    it('reads the Credentials again when the tab comes back after the link was used', () => {
      credentialsState.credentials = roomsOwned();
      renderField({ allowedDefinitionIds: ['google-chat-webhook'] });
      openList();

      fireEvent.click(teamLink());
      comeBack();

      expect(credentialsState.refetch).toHaveBeenCalledTimes(1);
    });

    it('counts a middle click on the link as a use', () => {
      credentialsState.credentials = roomsOwned();
      renderField({ allowedDefinitionIds: ['google-chat-webhook'] });
      openList();

      fireEvent(teamLink(), new MouseEvent('auxclick', { bubbles: true, button: 1 }));
      comeBack();

      expect(credentialsState.refetch).toHaveBeenCalledTimes(1);
    });

    it('counts the context menu on the link as a use', () => {
      credentialsState.credentials = roomsOwned();
      renderField({ allowedDefinitionIds: ['google-chat-webhook'] });
      openList();

      fireEvent.contextMenu(teamLink());
      comeBack();

      expect(credentialsState.refetch).toHaveBeenCalledTimes(1);
    });

    it('links the bound Credential that is no longer offered', () => {
      const disabled = {
        ...owned(credential('room-1', 'Team room', 'google-chat-webhook')),
        enabled: false,
      };
      credentialsState.credentials = [
        disabled,
        owned(credential('room-2', 'Ops room', 'google-chat-webhook')),
      ];
      renderField({
        allowedDefinitionIds: ['google-chat-webhook'],
        isNew: false,
        value: 'room-1',
        summary: {
          access: 'visible',
          id: 'room-1',
          title: 'Team room',
          identity: null,
          providerName: 'Provider',
          definitionId: 'google-chat-webhook',
        } as never,
      });
      openList();

      expect(teamLink()).toBeInTheDocument();
    });

    it('links a Credential created in the sheet before the list has it', async () => {
      credentialsState.credentials = roomsOwned();
      renderField({ allowedDefinitionIds: ['google-chat-webhook'] });
      openList();
      fireEvent.click(screen.getByRole('option', { name: '+ Create new Credential' }));

      act(() => {
        sheet.props?.onCreated?.(owned(credential('new-1', 'New room', 'google-chat-webhook')));
      });
      await nextFrame();
      openList();

      expect(
        within(document.body).getByRole('link', { name: 'Open New room in a new tab' })
      ).toBeInTheDocument();
    });

    it('names the link after the refetched Credential, not the one from create time', async () => {
      credentialsState.credentials = roomsOwned();
      renderField({ allowedDefinitionIds: ['google-chat-webhook'] });
      openList();
      fireEvent.click(screen.getByRole('option', { name: '+ Create new Credential' }));

      credentialsState.credentials = [
        ...roomsOwned(),
        owned(credential('new-1', 'Fresh title', 'google-chat-webhook')),
      ];
      act(() => {
        sheet.props?.onCreated?.(owned(credential('new-1', 'Old title', 'google-chat-webhook')));
      });
      await nextFrame();
      openList();

      expect(
        within(document.body).getByRole('link', { name: 'Open Fresh title in a new tab' })
      ).toBeInTheDocument();
    });
    it('drops a created Credential that the list offered and then lost', async () => {
      credentialsState.credentials = roomsOwned();
      const props = {
        allowedDefinitionIds: ['google-chat-webhook'],
        isNew: true,
        value: null,
        summary: null,
        onChange: vi.fn(),
      };
      const { rerender } = render(<CredentialSelectField {...props} />);
      openList();
      fireEvent.click(screen.getByRole('option', { name: '+ Create new Credential' }));
      const created = owned(credential('new-1', 'New room', 'google-chat-webhook'));
      act(() => {
        sheet.props?.onCreated?.(created);
      });
      await nextFrame();

      credentialsState.credentials = [...roomsOwned(), created];
      rerender(<CredentialSelectField {...props} />);
      // Deleted in the other tab.
      credentialsState.credentials = roomsOwned();
      rerender(<CredentialSelectField {...props} />);
      openList();

      expect(within(document.body).queryByRole('option', { name: /New room/ })).toBeNull();
    });
  });

  describe('failed list reads', () => {
    it('keeps the field usable when a refetch fails after the list loaded', () => {
      credentialsState.credentials = twoChatRooms();
      credentialsState.isError = true;
      renderField({ allowedDefinitionIds: ['google-chat-webhook'] });

      expect(screen.getByRole('combobox', { name: 'Credential' })).toBeEnabled();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('disables the field and offers a retry when the first load fails', () => {
      credentialsState.isError = true;
      credentialsState.isLoadingError = true;
      renderField({ allowedDefinitionIds: ['google-chat-webhook'] });

      expect(screen.getByRole('combobox', { name: 'Credential' })).toBeDisabled();
      expect(screen.getByRole('alert')).toHaveTextContent('Could not load Credentials.');
    });
  });
});
