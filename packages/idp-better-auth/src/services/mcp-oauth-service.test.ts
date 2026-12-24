import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createHash } from 'crypto';
import {
  AuthenticationError,
  AuthorizationError,
  type OAuthAuthorizationRequest,
} from '@owox/idp-protocol';
import type { DatabaseStore } from '../store/DatabaseStore.js';
import type { UserManagementService } from './user-management-service.js';

const { CryptoService } = await import('./crypto-service.js');
const { McpOAuthService } = await import('./mcp-oauth-service.js');

const RESOURCE = 'https://data-marts.example.com/mcp';
const REDIRECT_URI = 'https://claude.ai/api/mcp/auth_callback';
const VERIFIER = 'verifier-0123456789-0123456789-0123456789';

const authorizationRequest: OAuthAuthorizationRequest = {
  clientId: 'client-1',
  redirectUri: REDIRECT_URI,
  resource: RESOURCE,
  scopes: ['mcp:read', 'mcp:write'],
  state: 'state-1',
  codeChallenge: createHash('sha256').update(VERIFIER).digest('base64url'),
  codeChallengeMethod: 'S256',
};

type Where = { field: string; value: string };

function createVerificationTable() {
  const rows = new Map<string, { value: string; expiresAt: Date }>();
  const table = {
    rows,
    /** Awaited by `updateMany` before it writes, to let another request run in between. */
    beforeUpdate: async () => {},
    updateMany: async ({
      where,
      update,
    }: {
      where: Where[];
      update: { value: string; expiresAt: Date };
    }) => {
      const [identifier, value] = ['identifier', 'value'].map(
        f => where.find(w => w.field === f)?.value
      );
      await table.beforeUpdate();
      if (!identifier || rows.get(identifier)?.value !== value) {
        return 0;
      }
      rows.set(identifier, update);
      return 1;
    },
    createVerificationValue: async (data: { identifier: string; value: string; expiresAt: Date }) =>
      rows.set(data.identifier, { value: data.value, expiresAt: data.expiresAt }),
    findVerificationValue: async (identifier: string) => rows.get(identifier) ?? null,
    deleteVerificationByIdentifier: async (identifier: string) => rows.delete(identifier),
    consumeVerificationValue: async (identifier: string) => {
      const row = rows.get(identifier);
      rows.delete(identifier);
      return row && row.expiresAt > new Date() ? row : null;
    },
  };
  return table;
}

describe('McpOAuthService', () => {
  let table: ReturnType<typeof createVerificationTable>;
  let role: string | null;
  let credentialVersion: string | undefined;
  let users: {
    getUserRole: jest.Mock<() => Promise<string | null>>;
    getCredentialVersion: jest.Mock<() => Promise<string | undefined>>;
  };
  let cryptoService: InstanceType<typeof CryptoService>;
  let service: InstanceType<typeof McpOAuthService>;

  beforeEach(() => {
    table = createVerificationTable();
    role = 'editor';
    credentialVersion = 'password-1';
    const auth = {
      options: { secret: 'test-secret-with-at-least-32-characters' },
      $context: Promise.resolve({ internalAdapter: table, adapter: table }),
    };
    const store = {
      getUserById: jest.fn(async (id: string) => ({ id, email: 'ann@example.com', name: 'Ann' })),
    } as unknown as DatabaseStore;
    users = {
      getUserRole: jest.fn(async () => role),
      getCredentialVersion: jest.fn(async () => credentialVersion),
    };
    cryptoService = new CryptoService(auth as never);
    service = new McpOAuthService(
      auth as never,
      cryptoService,
      store,
      users as unknown as UserManagementService
    );
  });

  /** The app token of a sign-in with the current password. */
  function signIn(): Promise<string> {
    return cryptoService.encrypt(JSON.stringify({ userId: 'user-1', credentialVersion }));
  }

  async function issueCode(accessToken?: string, scopes = authorizationRequest.scopes) {
    const { code } = await service.createAuthorizationCode(
      { ...authorizationRequest, scopes },
      { userId: 'user-1', projectId: '0', roles: ['editor'] },
      accessToken ?? (await signIn())
    );
    return code;
  }

  function exchangeCode(code: string, overrides: Record<string, string> = {}) {
    return service.exchangeToken({
      grantType: 'authorization_code',
      code,
      clientId: 'client-1',
      redirectUri: REDIRECT_URI,
      resource: RESOURCE,
      codeVerifier: VERIFIER,
      ...overrides,
    });
  }

  it('exchanges a code for tokens that authorize MCP requests of the current member', async () => {
    const tokens = await exchangeCode(await issueCode());

    expect(tokens).toMatchObject({
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'mcp:read mcp:write',
    });
    await expect(
      service.verifyAccessToken(tokens.access_token, RESOURCE, ['mcp:read'])
    ).resolves.toEqual({
      userId: 'user-1',
      projectId: '0',
      email: 'ann@example.com',
      fullName: 'Ann',
      avatar: undefined,
      roles: ['editor'],
      clientId: 'client-1',
      resource: RESOURCE,
      scopes: ['mcp:read', 'mcp:write'],
      authFlow: 'mcp',
    });
  });

  it('stores codes and refresh tokens only as hashes', async () => {
    const code = await issueCode();
    const { refresh_token } = await exchangeCode(code);

    const stored = JSON.stringify([...table.rows]);
    for (const secret of [code, ...(refresh_token ?? '').split('.')]) {
      expect(stored).not.toContain(secret);
    }
  });

  it('accepts a code once', async () => {
    const code = await issueCode();
    await exchangeCode(code);

    await expect(exchangeCode(code)).rejects.toBeInstanceOf(AuthenticationError);
  });

  it.each([
    ['a wrong PKCE verifier', { codeVerifier: 'another-verifier' }],
    ['another redirect URI', { redirectUri: 'https://chatgpt.com/callback' }],
    ['another client', { clientId: 'client-2' }],
    ['another resource', { resource: 'https://other.example.com/mcp' }],
  ])('rejects a code with %s', async (_case, overrides) => {
    await expect(exchangeCode(await issueCode(), overrides)).rejects.toBeInstanceOf(
      AuthenticationError
    );
  });

  function refresh(refreshToken: string | undefined) {
    return service.exchangeToken({
      grantType: 'refresh_token',
      refreshToken,
      clientId: 'client-1',
      resource: RESOURCE,
    });
  }

  it('rotates the refresh token', async () => {
    const first = await exchangeCode(await issueCode());

    const second = await refresh(first.refresh_token);
    const third = await refresh(second.refresh_token);

    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect(third).toMatchObject({ token_type: 'Bearer' });
  });

  it('revokes the grant when a replaced refresh token is presented again', async () => {
    const first = await exchangeCode(await issueCode());
    const second = await refresh(first.refresh_token);

    await expect(refresh(first.refresh_token)).rejects.toBeInstanceOf(AuthenticationError);
    await expect(refresh(second.refresh_token)).rejects.toBeInstanceOf(AuthenticationError);
  });

  it('keeps the refresh token valid when the refresh fails before it is spent', async () => {
    const { refresh_token } = await exchangeCode(await issueCode());
    users.getUserRole.mockRejectedValueOnce(new Error('database unavailable'));

    await expect(refresh(refresh_token)).rejects.toThrow('database unavailable');
    await expect(refresh(refresh_token)).resolves.toMatchObject({ token_type: 'Bearer' });
  });

  it('keeps the refresh token valid when saving its replacement fails', async () => {
    const { refresh_token } = await exchangeCode(await issueCode());
    table.beforeUpdate = jest
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('write failed'));

    await expect(refresh(refresh_token)).rejects.toThrow('write failed');
    await expect(refresh(refresh_token)).resolves.toMatchObject({ token_type: 'Bearer' });
  });

  /** Holds the next rotation just before its write, so another request can run in between. */
  function pauseNextUpdate() {
    let reach!: () => void;
    let resume!: () => void;
    const reached = new Promise<void>(resolve => (reach = resolve));
    table.beforeUpdate = () => {
      table.beforeUpdate = async () => {};
      reach();
      return new Promise<void>(resolve => (resume = resolve));
    };
    return { reached, release: () => resume() };
  }

  it('revokes the grant when a replaced refresh token arrives during a refresh', async () => {
    const first = await exchangeCode(await issueCode());
    const second = await refresh(first.refresh_token);
    const paused = pauseNextUpdate();

    const pending = refresh(second.refresh_token);
    await paused.reached;
    await expect(refresh(first.refresh_token)).rejects.toBeInstanceOf(AuthenticationError);
    paused.release();

    await expect(pending).rejects.toBeInstanceOf(AuthenticationError);
    await expect(refresh(second.refresh_token)).rejects.toBeInstanceOf(AuthenticationError);
  });

  it('revokes the grant when the current refresh token is spent twice at once', async () => {
    const { refresh_token } = await exchangeCode(await issueCode());
    const paused = pauseNextUpdate();

    const loser = refresh(refresh_token);
    await paused.reached;
    const winner = await refresh(refresh_token);
    paused.release();

    await expect(loser).rejects.toBeInstanceOf(AuthenticationError);
    await expect(refresh(winner.refresh_token)).rejects.toBeInstanceOf(AuthenticationError);
  });

  it('stops authorizing a user who is no longer a project member', async () => {
    const tokens = await exchangeCode(await issueCode());
    role = null;

    await expect(
      service.verifyAccessToken(tokens.access_token, RESOURCE, ['mcp:read'])
    ).resolves.toBeNull();
    await expect(refresh(tokens.refresh_token)).rejects.toBeInstanceOf(AuthenticationError);
  });

  it.each([
    ['changed', 'password-2'],
    ['reset', undefined],
  ])(
    'ends codes, refresh tokens and access tokens when the password is %s',
    async (_case, next) => {
      const code = await issueCode();
      const tokens = await exchangeCode(await issueCode());
      credentialVersion = next;

      await expect(exchangeCode(code)).rejects.toBeInstanceOf(AuthenticationError);
      await expect(refresh(tokens.refresh_token)).rejects.toBeInstanceOf(AuthenticationError);
      await expect(
        service.verifyAccessToken(tokens.access_token, RESOURCE, ['mcp:read'])
      ).resolves.toBeNull();
    }
  );

  it('refuses a code to an app token from before the password change', async () => {
    const stolen = await signIn();
    credentialVersion = 'password-2';

    await expect(issueCode(stolen)).rejects.toBeInstanceOf(AuthorizationError);
  });

  it('refuses a code to a user without a password', async () => {
    credentialVersion = undefined;

    await expect(issueCode()).rejects.toBeInstanceOf(AuthorizationError);
  });

  it('ends a grant whose code exchange was in flight during the password change', async () => {
    const code = await issueCode();
    users.getUserRole.mockImplementationOnce(async () => {
      credentialVersion = 'password-2';
      return role;
    });

    const tokens = await exchangeCode(code);

    await expect(refresh(tokens.refresh_token)).rejects.toBeInstanceOf(AuthenticationError);
    await expect(
      service.verifyAccessToken(tokens.access_token, RESOURCE, ['mcp:read'])
    ).resolves.toBeNull();
  });

  it('rejects a token for another resource, a missing scope, or a token it did not issue', async () => {
    const { access_token } = await exchangeCode(await issueCode(undefined, ['mcp:read']));

    await expect(
      service.verifyAccessToken(access_token, 'https://other.example.com/mcp', ['mcp:read'])
    ).resolves.toBeNull();
    await expect(
      service.verifyAccessToken(access_token, RESOURCE, ['mcp:read', 'mcp:write'])
    ).resolves.toBeNull();
    await expect(
      service.verifyAccessToken('not-a-token', RESOURCE, ['mcp:read'])
    ).resolves.toBeNull();
  });
});
