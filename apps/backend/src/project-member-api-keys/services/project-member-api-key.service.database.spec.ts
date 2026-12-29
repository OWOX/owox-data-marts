import { DataSource, type Repository } from 'typeorm';
import { ProjectMemberApiKey } from '../entities/project-member-api-key.entity';
import { ProjectMemberApiKeyMapper } from '../mappers/project-member-api-key.mapper';
import { ProjectMemberApiKeyCryptoService } from './project-member-api-key-crypto.service';
import { ProjectMemberApiKeyService } from './project-member-api-key.service';

const API_KEY_ID = 'pmk_1234567890123456789012';
const REVOKED_AT = new Date('2026-01-02T03:04:05.000Z');

describe('ProjectMemberApiKeyService with a database', () => {
  let dataSource: DataSource;
  let repository: Repository<ProjectMemberApiKey>;
  let service: ProjectMemberApiKeyService;

  beforeEach(async () => {
    dataSource = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [ProjectMemberApiKey],
      synchronize: true,
    }).initialize();
    repository = dataSource.getRepository(ProjectMemberApiKey);
    service = new ProjectMemberApiKeyService(
      repository,
      new ProjectMemberApiKeyCryptoService(),
      new ProjectMemberApiKeyMapper()
    );
    await repository.insert({
      apiKeyId: API_KEY_ID,
      projectId: 'project-1',
      userId: 'user-1',
      name: 'CI import job',
      role: null,
      keyHash: 'stored-hash',
      keyHashSalt: 'stored-salt',
      keyHashParams: {},
    });
  });

  afterEach(async () => {
    await dataSource.destroy();
  });

  /** Runs `change` right after the service reads the key, or after `action` when it does not read it. */
  async function runWithChangeAfterRead(
    action: () => Promise<unknown>,
    change: () => Promise<unknown>
  ): Promise<void> {
    let changed = false;
    const findOne = repository.findOne.bind(repository);
    const spy = jest.spyOn(repository, 'findOne').mockImplementation(async options => {
      const row = await findOne(options);
      if (!changed) {
        changed = true;
        await change();
      }
      return row;
    });
    await action();
    spy.mockRestore();
    if (!changed) await change();
  }

  const storedKey = () => repository.findOneByOrFail({ apiKeyId: API_KEY_ID });

  /** Gives the stored key a secret and the hash of a key made before the fast hash. */
  async function storeOlderKeyHash() {
    const crypto = new ProjectMemberApiKeyCryptoService();
    const secret = crypto.generateApiKeySecret();
    const { keyHashParams, ...hash } = await crypto.hashSecret(API_KEY_ID, secret);
    const { secretSha256, ...olderParams } = keyHashParams;
    await repository.update(API_KEY_ID, { ...hash, keyHashParams: olderParams });
    return { secret, wrongSecret: crypto.generateApiKeySecret(), olderParams, secretSha256 };
  }

  it('keeps a key revoked when the revocation overlaps an exchange', async () => {
    const { secret, secretSha256 } = await storeOlderKeyHash();

    await runWithChangeAfterRead(
      () => service.verifyCredential(API_KEY_ID, secret),
      () => repository.update({ apiKeyId: API_KEY_ID }, { revokedAt: REVOKED_AT })
    );

    const key = await storedKey();
    expect(key.keyHashParams).toMatchObject({ secretSha256 });
    expect(key.revokedAt).toEqual(REVOKED_AT);
    await expect(service.markAuthenticated(API_KEY_ID, new Date())).resolves.toBe(false);
  });

  it('keeps a key revoked when the revocation overlaps a rename', async () => {
    await runWithChangeAfterRead(
      () => service.updateName('project-1', 'user-1', API_KEY_ID, 'new name'),
      () => repository.update({ apiKeyId: API_KEY_ID }, { revokedAt: REVOKED_AT })
    );

    const key = await storedKey();
    expect(key.revokedAt).toEqual(REVOKED_AT);
    expect(key.name).toBe('new name');
  });

  it('keeps a new name when the rename overlaps a revocation', async () => {
    await runWithChangeAfterRead(
      () => service.revoke('project-1', 'user-1', API_KEY_ID, REVOKED_AT),
      () => repository.update({ apiKeyId: API_KEY_ID }, { name: 'new name' })
    );

    const key = await storedKey();
    expect(key.revokedAt).toEqual(REVOKED_AT);
    expect(key.name).toBe('new name');
  });

  it('adds the fast hash to an older key at its first correct secret', async () => {
    const { secret, wrongSecret, olderParams, secretSha256 } = await storeOlderKeyHash();

    await expect(service.verifyCredential(API_KEY_ID, wrongSecret)).resolves.toBeNull();
    expect((await storedKey()).keyHashParams).toEqual(olderParams);

    await expect(service.verifyCredential(API_KEY_ID, secret)).resolves.not.toBeNull();
    expect((await storedKey()).keyHashParams).toEqual({ ...olderParams, secretSha256 });
    await expect(service.verifyCredential(API_KEY_ID, secret)).resolves.not.toBeNull();
  });

  it('accepts a correct secret when the fast hash cannot be saved', async () => {
    const { secret, olderParams } = await storeOlderKeyHash();
    const update = jest
      .spyOn(repository, 'update')
      .mockRejectedValueOnce(new Error('lock timeout'));

    await expect(service.verifyCredential(API_KEY_ID, secret)).resolves.not.toBeNull();

    expect(update).toHaveBeenCalledTimes(1);
    expect((await storedKey()).keyHashParams).toEqual(olderParams);
  });

  it('does not record an exchange on a revoked key', async () => {
    await repository.update({ apiKeyId: API_KEY_ID }, { revokedAt: REVOKED_AT });

    await expect(service.markAuthenticated(API_KEY_ID, new Date())).resolves.toBe(false);

    expect((await storedKey()).lastAuthenticatedAt).toBeNull();
  });
});
