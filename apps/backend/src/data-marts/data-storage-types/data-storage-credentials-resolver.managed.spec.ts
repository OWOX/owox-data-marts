import type { Repository } from 'typeorm';
import { DataStorageCredentialsResolver } from './data-storage-credentials-resolver.service';
import type { DataStorage } from '../entities/data-storage.entity';
import type { ManagedStorage } from '../entities/managed-storage.entity';
import { OwoxStorageSettingUpException } from '../owox-storage/owox-storage.exceptions';

const record = (storageId: string, email: string) =>
  ({
    storageId,
    serviceAccountEmail: email,
    datasetId: `ds_${storageId}`,
    internalDatasetId: `ds_${storageId}_internal`,
    processProjectId: 'owox-process',
    modifiedAt: new Date(1700000000000),
  }) as ManagedStorage;

describe('DataStorageCredentialsResolver (managed storage)', () => {
  const records = new Map([
    ['a', record('a', 'a@x.iam')],
    ['b', record('b', 'b@x.iam')],
  ]);
  const managed = { findByStorageId: jest.fn(async (id: string) => records.get(id) ?? null) };
  const identity = {
    impersonate: jest.fn(async (email: string, _generation?: string) => ({ email })),
  };
  const binding = { resolveForStorage: jest.fn(), findBoundStorageIds: jest.fn() };
  const legacy = { resolve: jest.fn(), hasOldKey: jest.fn() };
  const readiness = { assertReady: jest.fn(async (_record: ManagedStorage) => undefined) };
  const resolver = new DataStorageCredentialsResolver(
    {} as Repository<DataStorage>,
    binding as never,
    legacy as never,
    {} as never,
    managed as never,
    identity as never,
    readiness as never
  );

  beforeEach(() => jest.clearAllMocks());

  it('resolves a managed storage to impersonated credentials without a Credential lookup', async () => {
    const result = await resolver.resolve({ id: 'a' } as DataStorage);
    expect(result).toMatchObject({
      type: 'bigquery_managed',
      serviceAccountEmail: 'a@x.iam',
      datasetId: 'ds_a',
      internalDatasetId: 'ds_a_internal',
      processProjectId: 'owox-process',
    });
    expect(result).toHaveProperty('authClient', await identity.impersonate.mock.results[0].value);
    expect(identity.impersonate).toHaveBeenCalledWith('a@x.iam', '1700000000000', 'a');
    expect(binding.resolveForStorage).not.toHaveBeenCalled();
    expect(legacy.resolve).not.toHaveBeenCalled();
  });

  it('resolves each managed storage to its own account', async () => {
    const result = await resolver.resolve({ id: 'b' } as DataStorage);
    expect(identity.impersonate).toHaveBeenCalledWith('b@x.iam', '1700000000000', 'b');
    expect(result).toMatchObject({ serviceAccountEmail: 'b@x.iam' });
  });

  it('checks that the access of an OWOX Storage is set up before it returns its credentials', async () => {
    await resolver.resolve({ id: 'a' } as DataStorage);

    expect(readiness.assertReady).toHaveBeenCalledWith(records.get('a'));
    expect(readiness.assertReady.mock.invocationCallOrder[0]).toBeLessThan(
      identity.impersonate.mock.invocationCallOrder[0]
    );
  });

  it('does not check the access when the caller needs only the storage record', async () => {
    const result = await resolver.resolve({ id: 'a' } as DataStorage, { skipReadiness: true });

    expect(readiness.assertReady).not.toHaveBeenCalled();
    expect(result).toMatchObject({ datasetId: 'ds_a' });
  });

  it('passes OwoxStorageSettingUpException to the caller', async () => {
    readiness.assertReady.mockRejectedValueOnce(new OwoxStorageSettingUpException());

    await expect(resolver.resolve({ id: 'a' } as DataStorage)).rejects.toBeInstanceOf(
      OwoxStorageSettingUpException
    );
  });

  it('hasCredentials is true for a managed storage', async () => {
    await expect(resolver.hasCredentials({ id: 'a' } as DataStorage)).resolves.toBe(true);
    expect(binding.findBoundStorageIds).not.toHaveBeenCalled();
  });
});
