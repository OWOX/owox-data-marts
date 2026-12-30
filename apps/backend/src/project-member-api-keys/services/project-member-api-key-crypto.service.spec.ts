import * as crypto from 'node:crypto';
import { ProjectMemberApiKeyCryptoService } from './project-member-api-key-crypto.service';

jest.mock('node:crypto', () => {
  const actual = jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return { ...actual, scrypt: jest.fn(actual.scrypt) };
});

describe('ProjectMemberApiKeyCryptoService', () => {
  const service = new ProjectMemberApiKeyCryptoService();

  it('generates API key ids in the public pmk format', () => {
    const apiKeyId = service.generateApiKeyId();

    expect(apiKeyId).toMatch(/^pmk_[A-Za-z0-9_-]{22}$/);
  });

  it('generates API key secrets in the secret credential format', () => {
    const apiKeySecret = service.generateApiKeySecret();

    expect(apiKeySecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('stores a hash, salt, and KDF params for a generated secret', async () => {
    const apiKeyId = service.generateApiKeyId();
    const apiKeySecret = service.generateApiKeySecret();

    const stored = await service.hashSecret(apiKeyId, apiKeySecret);

    expect(stored.keyHash).toEqual(expect.any(String));
    expect(stored.keyHash).not.toBe(apiKeySecret);
    expect(stored.keyHashSalt).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(stored.keyHashParams).toEqual({
      algorithm: 'scrypt',
      version: 1,
      keyLength: 64,
      cost: 16384,
      blockSize: 8,
      parallelization: 1,
      secretSha256: expect.any(String),
    });
  });

  it('verifies the correct secret against the stored hash material', async () => {
    const apiKeyId = service.generateApiKeyId();
    const apiKeySecret = service.generateApiKeySecret();
    const stored = await service.hashSecret(apiKeyId, apiKeySecret);

    await expect(service.verifySecret(apiKeyId, apiKeySecret, stored)).resolves.toBe(true);
  });

  it('rejects the wrong secret', async () => {
    const apiKeyId = service.generateApiKeyId();
    const stored = await service.hashSecret(apiKeyId, service.generateApiKeySecret());

    await expect(
      service.verifySecret(apiKeyId, service.generateApiKeySecret(), stored)
    ).resolves.toBe(false);
  });

  it('rejects malformed ids and secrets before verification', async () => {
    const apiKeyId = service.generateApiKeyId();
    const apiKeySecret = service.generateApiKeySecret();
    const stored = await service.hashSecret(apiKeyId, apiKeySecret);

    expect(service.isValidApiKeyId('bad-key')).toBe(false);
    expect(service.isValidApiKeySecret('bad-secret')).toBe(false);
    await expect(service.verifySecret('bad-key', apiKeySecret, stored)).resolves.toBe(false);
    await expect(service.verifySecret(apiKeyId, 'bad-secret', stored)).resolves.toBe(false);
  });

  it('checks a new key without the slow hash', async () => {
    const apiKeyId = service.generateApiKeyId();
    const apiKeySecret = service.generateApiKeySecret();
    const stored = await service.hashSecret(apiKeyId, apiKeySecret);
    jest.mocked(crypto.scrypt).mockClear();

    await expect(service.verifySecret(apiKeyId, apiKeySecret, stored)).resolves.toBe(true);
    await expect(
      service.verifySecret(apiKeyId, service.generateApiKeySecret(), stored)
    ).resolves.toBe(false);
    await expect(
      service.verifySecret(service.generateApiKeyId(), apiKeySecret, stored)
    ).resolves.toBe(false);

    expect(crypto.scrypt).not.toHaveBeenCalled();
  });

  it('hashes at most two secrets of older keys at a time and answers every request', async () => {
    const { scrypt } = jest.requireActual<typeof import('node:crypto')>('node:crypto');
    const apiKeyId = service.generateApiKeyId();
    const apiKeySecret = service.generateApiKeySecret();
    const { keyHashParams, ...hash } = await service.hashSecret(apiKeyId, apiKeySecret);
    const { secretSha256: _, ...olderParams } = keyHashParams;
    const stored = { ...hash, keyHashParams: olderParams };
    let active = 0;
    let maxActive = 0;
    jest.mocked(crypto.scrypt).mockImplementation(((
      password,
      salt,
      keyLength,
      options,
      callback
    ) => {
      maxActive = Math.max(maxActive, ++active);
      scrypt(password, salt, keyLength, options, (error, key) => {
        active--;
        callback(error, key);
      });
    }) as typeof crypto.scrypt);

    const results = await Promise.all([
      ...Array.from({ length: 9 }, () =>
        service.verifySecret(apiKeyId, service.generateApiKeySecret(), stored)
      ),
      service.verifySecret(apiKeyId, apiKeySecret, stored),
    ]);

    expect(maxActive).toBe(2);
    expect(results).toEqual([...Array(9).fill(false), true]);
  });

  it('refuses more than ten pending checks of one older key and still checks other keys', async () => {
    const createOlderKey = async () => {
      const apiKeyId = service.generateApiKeyId();
      const apiKeySecret = service.generateApiKeySecret();
      const { keyHashParams, ...hash } = await service.hashSecret(apiKeyId, apiKeySecret);
      const { secretSha256: _, ...olderParams } = keyHashParams;
      return () =>
        service.verifySecret(apiKeyId, apiKeySecret, { ...hash, keyHashParams: olderParams });
    };
    const checkBusyKey = await createOlderKey();
    const checkOtherKey = await createOlderKey();

    const results = await Promise.allSettled([
      ...Array.from({ length: 11 }, checkBusyKey),
      checkOtherKey(),
    ]);

    expect(results.map(r => (r.status === 'fulfilled' ? r.value : r.reason.getStatus()))).toEqual([
      ...Array(10).fill(true),
      429,
      true,
    ]);
    await expect(checkBusyKey()).resolves.toBe(true);
  });
});
