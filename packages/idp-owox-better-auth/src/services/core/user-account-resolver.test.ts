import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { DatabaseStore } from '../../store/database-store.js';
import type { DatabaseAccount, DatabaseUser } from '../../types/database-models.js';
import { MicrosoftSignInRequired, UserAccountResolver } from './user-account-resolver.js';

describe('UserAccountResolver', () => {
  let store: jest.Mocked<DatabaseStore>;
  let resolver: UserAccountResolver;

  const mockUser: DatabaseUser = {
    id: 'user-1',
    email: 'test@example.com',
    emailVerified: true,
    name: 'Test User',
    image: null,
    lastLoginMethod: 'google',
    firstLoginMethod: 'email',
  };

  const googleAccount: DatabaseAccount = {
    id: 'acc-1',
    userId: 'user-1',
    providerId: 'google',
    accountId: 'google-123',
  };

  const microsoftPair = '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222';

  beforeEach(() => {
    store = {
      getUserById: jest.fn(),
      getUserByEmail: jest.fn(),
      getAccountByUserId: jest.fn(),
      getAccountByUserIdAndProvider: jest.fn(),
      getAccountsByUserId: jest.fn().mockResolvedValue([]),
      getMicrosoftBindingsByOid: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<DatabaseStore>;

    resolver = new UserAccountResolver(store);
  });

  describe('resolveByUserId', () => {
    it('returns null when user not found', async () => {
      store.getUserById.mockResolvedValue(null);

      const result = await resolver.resolveByUserId('non-existent');

      expect(result).toBeNull();
      expect(store.getUserById).toHaveBeenCalledWith('non-existent');
    });

    it('returns null when user found but no account exists', async () => {
      store.getUserById.mockResolvedValue(mockUser);
      store.getAccountByUserIdAndProvider.mockResolvedValue(null);
      store.getAccountByUserId.mockResolvedValue(null);

      const result = await resolver.resolveByUserId('user-1');

      expect(result).toBeNull();
    });

    it('resolves by preferredLoginMethod (priority 1)', async () => {
      store.getUserById.mockResolvedValue(mockUser);
      store.getAccountByUserIdAndProvider.mockImplementation(async (userId, providerId) => {
        if (providerId === 'github') {
          return { id: 'acc-3', userId, providerId: 'github', accountId: 'github-123' };
        }
        return null;
      });

      const result = await resolver.resolveByUserId('user-1', 'github');

      expect(result).not.toBeNull();
      expect(result?.account.providerId).toBe('github');
      expect(result?.user).toEqual(mockUser);
      expect(store.getAccountByUserIdAndProvider).toHaveBeenCalledWith('user-1', 'github');
    });

    it('resolves by lastLoginMethod when preferredLoginMethod not found (priority 2)', async () => {
      store.getUserById.mockResolvedValue(mockUser);
      store.getAccountByUserIdAndProvider.mockImplementation(async (userId, providerId) => {
        if (providerId === 'google') {
          return googleAccount;
        }
        return null;
      });

      const result = await resolver.resolveByUserId('user-1', 'nonexistent-provider');

      expect(result).not.toBeNull();
      expect(result?.account.providerId).toBe('google');
      expect(result?.account).toEqual(googleAccount);
    });

    it('resolves by firstLoginMethod when preferred and last not found (priority 3)', async () => {
      const githubAccount: DatabaseAccount = {
        id: 'acc-3',
        userId: 'user-1',
        providerId: 'github',
        accountId: 'github-123',
      };
      const userWithNoLastLogin = {
        ...mockUser,
        lastLoginMethod: undefined,
        firstLoginMethod: 'github',
      };
      store.getUserById.mockResolvedValue(userWithNoLastLogin);
      store.getAccountByUserIdAndProvider.mockImplementation(async (userId, providerId) => {
        if (providerId === 'github') {
          return githubAccount;
        }
        return null;
      });

      const result = await resolver.resolveByUserId('user-1', 'nonexistent-provider');

      expect(result).not.toBeNull();
      expect(result?.account.providerId).toBe('github');
      expect(result?.account).toEqual(githubAccount);
    });

    it('falls back to getAccountByUserId when no login methods match (priority 4)', async () => {
      const userWithNoMethods = {
        ...mockUser,
        lastLoginMethod: undefined,
        firstLoginMethod: undefined,
      };
      store.getUserById.mockResolvedValue(userWithNoMethods);
      store.getAccountByUserIdAndProvider.mockResolvedValue(null);
      store.getAccountByUserId.mockResolvedValue(googleAccount);

      const result = await resolver.resolveByUserId('user-1', 'nonexistent-provider');

      expect(result).not.toBeNull();
      expect(result?.account).toEqual(googleAccount);
      expect(store.getAccountByUserId).toHaveBeenCalledWith('user-1');
    });
  });

  describe('resolveByEmail', () => {
    it('returns null when user not found by email', async () => {
      store.getUserByEmail.mockResolvedValue(null);

      const result = await resolver.resolveByEmail('notfound@example.com');

      expect(result).toBeNull();
      expect(store.getUserByEmail).toHaveBeenCalledWith('notfound@example.com');
    });

    it('resolves user and account by email with preferredLoginMethod', async () => {
      store.getUserByEmail.mockResolvedValue(mockUser);
      store.getAccountByUserIdAndProvider.mockImplementation(async (userId, providerId) => {
        if (providerId === 'google') {
          return googleAccount;
        }
        return null;
      });

      const result = await resolver.resolveByEmail('test@example.com', 'google');

      expect(result).not.toBeNull();
      expect(result?.user).toEqual(mockUser);
      expect(result?.account).toEqual(googleAccount);
    });

    it('follows priority chain when resolving by email', async () => {
      store.getUserByEmail.mockResolvedValue(mockUser);
      store.getAccountByUserIdAndProvider.mockImplementation(async (userId, providerId) => {
        // Preferred not found, lastLoginMethod (google) found
        if (providerId === 'google') {
          return googleAccount;
        }
        return null;
      });

      const result = await resolver.resolveByEmail('test@example.com', 'facebook');

      expect(result).not.toBeNull();
      expect(result?.account.providerId).toBe('google');
    });

    it('falls through a stale Microsoft preference to an existing account', async () => {
      store.getUserByEmail.mockResolvedValue(mockUser);
      store.getAccountByUserIdAndProvider.mockImplementation(async (_userId, providerId) =>
        providerId === 'google' ? googleAccount : null
      );

      const result = await resolver.resolveByEmail('test@example.com', 'microsoft');

      expect(result?.account).toEqual(googleAccount);
      expect(store.getAccountsByUserId).toHaveBeenCalledWith('user-1');
    });

    it('falls through a stale stored Microsoft method to the next valid stored method', async () => {
      store.getUserByEmail.mockResolvedValue({
        ...mockUser,
        lastLoginMethod: 'microsoft',
        firstLoginMethod: 'google',
      });
      store.getAccountByUserIdAndProvider.mockImplementation(async (_userId, providerId) =>
        providerId === 'google' ? googleAccount : null
      );

      const result = await resolver.resolveByEmail('test@example.com');

      expect(result?.account).toEqual(googleAccount);
    });

    it('requires interactive sign-in for distinct Microsoft identities', async () => {
      const otherPair = '33333333-3333-4333-8333-333333333333:44444444-4444-4444-8444-444444444444';
      store.getUserByEmail.mockResolvedValue({ ...mockUser, lastLoginMethod: 'microsoft' });
      store.getAccountsByUserId.mockResolvedValue([
        {
          id: 'microsoft-1',
          userId: 'user-1',
          providerId: 'microsoft',
          accountId: microsoftPair,
        },
        {
          id: 'microsoft-2',
          userId: 'user-1',
          providerId: 'microsoft',
          accountId: otherPair,
        },
      ]);

      await expect(resolver.resolveByEmail('test@example.com')).rejects.toBeInstanceOf(
        MicrosoftSignInRequired
      );
      expect(store.getAccountByUserIdAndProvider).not.toHaveBeenCalled();
      expect(store.getAccountByUserId).not.toHaveBeenCalled();
    });

    it('does not fall through an existing Microsoft binding for an unverified user', async () => {
      store.getUserByEmail.mockResolvedValue({ ...mockUser, emailVerified: false });
      store.getAccountsByUserId.mockResolvedValue([
        {
          id: 'microsoft-1',
          userId: 'user-1',
          providerId: 'microsoft',
          accountId: microsoftPair,
        },
      ]);
      store.getAccountByUserIdAndProvider.mockResolvedValue(googleAccount);

      await expect(resolver.resolveByEmail('test@example.com', 'microsoft')).rejects.toBeInstanceOf(
        MicrosoftSignInRequired
      );
      expect(store.getAccountByUserIdAndProvider).not.toHaveBeenCalled();
    });
  });

  describe('edge cases', () => {
    it('handles empty preferredLoginMethod', async () => {
      store.getUserById.mockResolvedValue(mockUser);
      store.getAccountByUserIdAndProvider.mockImplementation(async (userId, providerId) => {
        if (providerId === 'google') {
          return googleAccount;
        }
        return null;
      });

      const result = await resolver.resolveByUserId('user-1', '');

      expect(result).not.toBeNull();
      expect(result?.account.providerId).toBe('google'); // Falls back to lastLoginMethod
    });

    it('handles null preferredLoginMethod', async () => {
      store.getUserById.mockResolvedValue(mockUser);
      store.getAccountByUserIdAndProvider.mockImplementation(async (userId, providerId) => {
        if (providerId === 'google') {
          return googleAccount;
        }
        return null;
      });

      const result = await resolver.resolveByUserId('user-1', null as unknown as string);

      expect(result).not.toBeNull();
      expect(result?.account.providerId).toBe('google'); // Falls back to lastLoginMethod
    });

    it('handles whitespace-only preferredLoginMethod', async () => {
      store.getUserById.mockResolvedValue(mockUser);
      store.getAccountByUserIdAndProvider.mockImplementation(async (userId, providerId) => {
        if (providerId === 'google') {
          return googleAccount;
        }
        return null;
      });

      const result = await resolver.resolveByUserId('user-1', '   ');

      expect(result).not.toBeNull();
      expect(result?.account.providerId).toBe('google'); // Falls back to lastLoginMethod
    });

    it('handles case-insensitive login method normalization', async () => {
      const userWithUpperCase = { ...mockUser, lastLoginMethod: 'GOOGLE' };
      store.getUserById.mockResolvedValue(userWithUpperCase);
      store.getAccountByUserIdAndProvider.mockImplementation(async (userId, providerId) => {
        if (providerId === 'google') {
          return googleAccount;
        }
        return null;
      });

      const result = await resolver.resolveByUserId('user-1');

      expect(result).not.toBeNull();
      expect(result?.account.providerId).toBe('google');
    });

    it('attempts all priorities before giving up', async () => {
      const userWithAllMethods = {
        ...mockUser,
        lastLoginMethod: 'facebook',
        firstLoginMethod: 'twitter',
      };
      store.getUserById.mockResolvedValue(userWithAllMethods);
      store.getAccountByUserIdAndProvider.mockImplementation(async (userId, providerId) => {
        // Only google account exists, none of the methods match
        if (providerId === 'google') {
          return googleAccount;
        }
        return null;
      });
      store.getAccountByUserId.mockResolvedValue(googleAccount);

      const result = await resolver.resolveByUserId('user-1', 'github');

      expect(result).not.toBeNull();
      expect(result?.account).toEqual(googleAccount);
      // Should have tried: github (preferred), facebook (last), twitter (first), then fallback
      expect(store.getAccountByUserIdAndProvider).toHaveBeenCalledWith('user-1', 'github');
      expect(store.getAccountByUserIdAndProvider).toHaveBeenCalledWith('user-1', 'facebook');
      expect(store.getAccountByUserIdAndProvider).toHaveBeenCalledWith('user-1', 'twitter');
      expect(store.getAccountByUserId).toHaveBeenCalledWith('user-1');
    });
  });
});
