import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { DatabaseStore } from '../store/DatabaseStore.js';
import type { MagicLinkService } from './magic-link-service.js';
import type { AdminUserView } from '../types/index.js';

const { UserManagementService } = await import('./user-management-service.js');

describe('UserManagementService — listUsers (direct DB read)', () => {
  let store: jest.Mocked<DatabaseStore>;
  let magicLinkService: jest.Mocked<MagicLinkService>;

  beforeEach(() => {
    store = {
      getUsersForAdmin: jest.fn<DatabaseStore['getUsersForAdmin']>(),
      getUsers: jest.fn<DatabaseStore['getUsers']>(),
    } as unknown as jest.Mocked<DatabaseStore>;
    magicLinkService = {} as unknown as jest.Mocked<MagicLinkService>;
  });

  function build(
    handlerResponse: globalThis.Response = new globalThis.Response('err', { status: 500 })
  ) {
    const auth = {
      options: { baseURL: 'http://localhost:3000' },
      handler: jest.fn<() => Promise<globalThis.Response>>().mockResolvedValue(handlerResponse),
    } as unknown as Parameters<typeof UserManagementService>[0];
    return new UserManagementService(auth, magicLinkService, store);
  }

  it('maps DB member role onto the Payload.roles array', async () => {
    store.getUsersForAdmin.mockResolvedValue([
      { id: 'u1', email: 'a@x.io', name: 'Admin', role: 'admin' } as AdminUserView,
      { id: 'u2', email: 'b@x.io', name: 'Editor', role: 'editor' } as AdminUserView,
      { id: 'u3', email: 'c@x.io', name: 'Viewer', role: 'viewer' } as AdminUserView,
    ]);

    const service = build();
    const result = await service.listUsers();

    expect(store.getUsersForAdmin).toHaveBeenCalled();
    expect(result.map(r => r.roles?.[0])).toEqual(['admin', 'editor', 'viewer']);
  });

  it('falls back to viewer when DB role is unknown (not in Role enum)', async () => {
    store.getUsersForAdmin.mockResolvedValue([
      { id: 'u1', email: 'a@x.io', name: 'X', role: 'owner' } as AdminUserView,
    ]);

    const service = build();
    const result = await service.listUsers();

    expect(result[0]?.roles).toEqual(['viewer']);
  });

  it('rejects when DB lookup fails (does not silently return empty list)', async () => {
    store.getUsersForAdmin.mockRejectedValue(new Error('db down'));

    const service = build();
    await expect(service.listUsers()).rejects.toThrow('Failed to list users');
  });
});

describe('UserManagementService — inviteAndCreateStub', () => {
  let store: jest.Mocked<DatabaseStore>;
  let magicLinkService: jest.Mocked<MagicLinkService>;

  beforeEach(() => {
    store = {
      createUserStub: jest.fn<DatabaseStore['createUserStub']>(),
      defaultOrganizationExists: jest.fn<DatabaseStore['defaultOrganizationExists']>(),
      createDefaultOrganizationForUser:
        jest.fn<DatabaseStore['createDefaultOrganizationForUser']>(),
      addUserToOrganization: jest.fn<DatabaseStore['addUserToOrganization']>(),
    } as unknown as jest.Mocked<DatabaseStore>;
    magicLinkService = {
      generateMagicLink: jest.fn<MagicLinkService['generateMagicLink']>(),
    } as unknown as jest.Mocked<MagicLinkService>;
  });

  function build() {
    const auth = {
      options: { baseURL: 'http://localhost:3000' },
      handler: jest.fn(),
    } as unknown as Parameters<typeof UserManagementService>[0];
    return new UserManagementService(auth, magicLinkService, store);
  }

  it('new user: stubs, ensures organization membership, and returns link + id', async () => {
    store.createUserStub.mockResolvedValue({ userId: 'new-id', created: true });
    store.defaultOrganizationExists.mockResolvedValue(true);
    store.addUserToOrganization.mockResolvedValue(undefined);
    magicLinkService.generateMagicLink.mockResolvedValue('https://app/magic/tok');

    const service = build();
    const result = await service.inviteAndCreateStub('New@x.io', 'editor');

    expect(store.createUserStub).toHaveBeenCalledWith('new@x.io');
    expect(store.addUserToOrganization).toHaveBeenCalledWith(
      expect.any(String),
      'new-id',
      'editor'
    );
    expect(magicLinkService.generateMagicLink).toHaveBeenCalledWith('new@x.io');
    expect(result).toEqual({ userId: 'new-id', magicLink: 'https://app/magic/tok' });
  });

  it('existing user: re-uses the same id and rotates the magic link', async () => {
    store.createUserStub.mockResolvedValue({ userId: 'existing-id', created: false });
    store.defaultOrganizationExists.mockResolvedValue(true);
    store.addUserToOrganization.mockResolvedValue(undefined);
    magicLinkService.generateMagicLink.mockResolvedValue('https://app/magic/tok-2');

    const service = build();
    const result = await service.inviteAndCreateStub('exists@x.io', 'viewer');

    expect(result.userId).toBe('existing-id');
    // Role is (re-)applied on re-invite — caller may be updating it.
    expect(store.addUserToOrganization).toHaveBeenCalledWith(
      expect.any(String),
      'existing-id',
      'viewer'
    );
  });

  it('creates no user when the magic link fails', async () => {
    magicLinkService.generateMagicLink.mockRejectedValue(new Error('invalid email'));

    const service = build();
    await expect(service.inviteAndCreateStub('bad', 'viewer')).rejects.toThrow(/invalid email/);

    expect(store.createUserStub).not.toHaveBeenCalled();
    expect(store.addUserToOrganization).not.toHaveBeenCalled();
  });

  it('wraps unexpected errors with a stable message', async () => {
    store.createUserStub.mockRejectedValue(new Error('unique constraint'));

    const service = build();
    await expect(service.inviteAndCreateStub('bad@x.io', 'admin')).rejects.toThrow(
      /Failed to prepare invitation/
    );
  });
});

describe('UserManagementService — resetUserPassword (session revocation)', () => {
  let store: jest.Mocked<DatabaseStore>;
  let magicLinkService: jest.Mocked<MagicLinkService>;

  const ADMIN_ID = 'admin-1';
  const TARGET_ID = 'target-1';
  const CURRENT_TOKEN = 'current-session-token';

  beforeEach(() => {
    store = {
      getUserRole: jest.fn<DatabaseStore['getUserRole']>(),
      getUserDetails: jest.fn<DatabaseStore['getUserDetails']>(),
      createUserStub: jest.fn<DatabaseStore['createUserStub']>(),
      defaultOrganizationExists: jest.fn<DatabaseStore['defaultOrganizationExists']>(),
      addUserToOrganization: jest.fn<DatabaseStore['addUserToOrganization']>(),
      revokeUserSessions: jest.fn<DatabaseStore['revokeUserSessions']>(),
      revokeOtherUserSessions: jest.fn<DatabaseStore['revokeOtherUserSessions']>(),
      revokeMagicLinks: jest.fn<DatabaseStore['revokeMagicLinks']>(),
      clearUserPassword: jest.fn<DatabaseStore['clearUserPassword']>(),
    } as unknown as jest.Mocked<DatabaseStore>;
    magicLinkService = {
      generateMagicLink: jest.fn<MagicLinkService['generateMagicLink']>(),
    } as unknown as jest.Mocked<MagicLinkService>;

    store.getUserRole.mockResolvedValue('admin');
    store.getUserDetails.mockResolvedValue({
      id: TARGET_ID,
      email: 'target@x.io',
      role: 'editor',
      organizationId: 'org-1',
    } as never);
    store.createUserStub.mockResolvedValue({ userId: TARGET_ID, created: false });
    store.defaultOrganizationExists.mockResolvedValue(true);
    magicLinkService.generateMagicLink.mockResolvedValue('https://app/magic/tok');
  });

  function build() {
    const auth = {
      options: { baseURL: 'http://localhost:3000' },
      handler: jest.fn(),
    } as unknown as Parameters<typeof UserManagementService>[0];
    return new UserManagementService(auth, magicLinkService, store);
  }

  it('admin resetting ANOTHER user revokes ALL of that user’s sessions', async () => {
    const service = build();
    await service.resetUserPassword(TARGET_ID, ADMIN_ID, CURRENT_TOKEN);

    expect(store.revokeUserSessions).toHaveBeenCalledWith(TARGET_ID);
    expect(store.revokeOtherUserSessions).not.toHaveBeenCalled();
    expect(store.clearUserPassword).toHaveBeenCalledWith(TARGET_ID);
  });

  it('cancels the earlier links before it makes the new one', async () => {
    await build().resetUserPassword(TARGET_ID, ADMIN_ID, CURRENT_TOKEN);

    expect(store.revokeMagicLinks).toHaveBeenCalledWith('target@x.io');
    expect(store.revokeMagicLinks.mock.invocationCallOrder[0]).toBeLessThan(
      magicLinkService.generateMagicLink.mock.invocationCallOrder[0]!
    );
  });

  it('makes no new link when the earlier links cannot be cancelled', async () => {
    store.revokeMagicLinks.mockRejectedValue(new Error('db down'));

    await expect(build().resetUserPassword(TARGET_ID, ADMIN_ID)).rejects.toThrow('db down');

    expect(magicLinkService.generateMagicLink).not.toHaveBeenCalled();
    expect(store.clearUserPassword).not.toHaveBeenCalled();
  });

  it('self-reset revokes OTHER sessions while preserving the current session', async () => {
    const service = build();
    await service.resetUserPassword(ADMIN_ID, ADMIN_ID, CURRENT_TOKEN);

    expect(store.revokeOtherUserSessions).toHaveBeenCalledWith(ADMIN_ID, CURRENT_TOKEN);
    expect(store.revokeUserSessions).not.toHaveBeenCalled();
  });

  it('self-reset without a known current session falls back to revoking all sessions', async () => {
    const service = build();
    await service.resetUserPassword(ADMIN_ID, ADMIN_ID);

    expect(store.revokeUserSessions).toHaveBeenCalledWith(ADMIN_ID);
    expect(store.revokeOtherUserSessions).not.toHaveBeenCalled();
  });

  it.each([
    ['is not a member', { role: 'viewer', organizationId: null }],
    ['has an unknown role', { role: 'owner', organizationId: 'org-1' }],
  ])('rejects when the target user %s', async (_case, saved) => {
    store.getUserDetails.mockResolvedValue({ id: TARGET_ID, email: 'a@x.io', ...saved } as never);

    const service = build();
    await expect(service.resetUserPassword(TARGET_ID, ADMIN_ID)).rejects.toThrow(
      /has invalid or missing role/
    );
    expect(store.revokeUserSessions).not.toHaveBeenCalled();
  });

  it('rejects when the acting user is not an admin', async () => {
    store.getUserRole.mockResolvedValue('editor');

    const service = build();
    await expect(service.resetUserPassword(TARGET_ID, ADMIN_ID, CURRENT_TOKEN)).rejects.toThrow(
      /administrators/
    );
    expect(store.revokeUserSessions).not.toHaveBeenCalled();
    expect(store.revokeOtherUserSessions).not.toHaveBeenCalled();
  });
});
