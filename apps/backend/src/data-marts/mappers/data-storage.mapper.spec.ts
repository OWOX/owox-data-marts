import { DataStorageMapper } from './data-storage.mapper';
import { DataStorageType } from '../data-storage-types/enums/data-storage-type.enum';
import type { DataStorage } from '../entities/data-storage.entity';
import type { StorageCredentialSummary } from '../data-storage-types/storage-credential-state';
import type { AuthorizationContext } from '../../idp';
import type { UpdateDataStorageApiDto } from '../dto/presentation/update-data-storage-api.dto';
import { AUTH_CONTEXT } from '../../idp/guards/idp.guard';

const storage = {
  id: 'storage-1',
  title: 'Warehouse',
  type: DataStorageType.GOOGLE_BIGQUERY,
  projectId: 'proj-1',
  config: { projectId: 'gcp-1', location: 'US' },
  createdAt: new Date('2026-01-01T00:00:00Z'),
  modifiedAt: new Date('2026-01-02T00:00:00Z'),
  credentialId: 'old-row-1',
  availableForUse: true,
  availableForMaintenance: true,
  contexts: [],
} as unknown as DataStorage;

const visible: StorageCredentialSummary = {
  access: 'visible',
  id: 'cred-1',
  title: 'Analytics SA',
  definitionId: 'google-service-account',
  providerName: 'Google service account',
  identity: 'sa@gcp-1.iam.gserviceaccount.com',
  state: 'ready',
};

/** The request's authorization context as the IdP guard leaves it in CLS. */
function clsWith(authFlow?: string) {
  return {
    isActive: () => authFlow !== undefined,
    get: (key: string) => (key === AUTH_CONTEXT ? { authFlow } : undefined),
  } as never;
}

/** DUCKDB_DATA_DIR as the deployment sets it. */
function configWith(dataDir = '/data/owox-duckdb') {
  return {
    get: (key: string) => (key === 'DUCKDB_DATA_DIR' ? dataDir : undefined),
  } as never;
}

const noManaged = {
  findByStorageId: jest.fn().mockResolvedValue(null),
  findByStorageIds: jest.fn().mockResolvedValue(new Map()),
} as never;

describe('DataStorageMapper', () => {
  const mapper = new DataStorageMapper(clsWith(), configWith(), noManaged);

  describe('toApiResponse', () => {
    it('carries the Credential summary and no key data', async () => {
      const response = await mapper.toApiResponse(
        mapper.toDomainDto(storage, 0, 0, null, [], undefined, visible)
      );

      expect(response.reusableCredential).toEqual(visible);
      expect(response).not.toHaveProperty('credentials');
      expect(response).not.toHaveProperty('credentialId');
    });

    it('gives a restricted Credential no title or identity', async () => {
      const leaky = {
        access: 'restricted',
        state: 'disabled',
        title: 'Hidden',
        identity: 'hidden@example.com',
      } as unknown as StorageCredentialSummary;

      const response = await mapper.toApiResponse(
        mapper.toDomainDto(storage, 0, 0, null, [], undefined, leaky)
      );

      expect(response.reusableCredential).toEqual({ access: 'restricted', state: 'disabled' });
    });

    it('answers null for an unbound Storage', async () => {
      const response = await mapper.toApiResponse(
        mapper.toDomainDto(storage, 0, 0, null, [], undefined, null)
      );

      expect(response.reusableCredential).toBeNull();
    });

    it('leaves the summary out where the Storage is embedded without one', async () => {
      const response = await mapper.toApiResponse(mapper.toDomainDto(storage));

      expect(response).not.toHaveProperty('reusableCredential');
      expect(response).not.toHaveProperty('credentials');
      expect(response).not.toHaveProperty('credentialId');
    });
  });

  it('lists Storages with their Credential summaries', async () => {
    const [item] = await mapper.toResponseList([
      mapper.toDomainDto(storage, 0, 0, null, [], undefined, visible),
    ]);

    expect(item.reusableCredential).toEqual(visible);
  });

  it('hides which Credential a Storage uses from a plugin request', async () => {
    const pluginMapper = new DataStorageMapper(clsWith('plugin'), configWith(), noManaged);
    const dto = pluginMapper.toDomainDto(storage, 0, 0, null, [], undefined, visible);

    expect((await pluginMapper.toApiResponse(dto)).reusableCredential).toEqual({
      access: 'restricted',
      state: 'ready',
    });
    expect((await pluginMapper.toResponseList([dto]))[0].reusableCredential).toEqual({
      access: 'restricted',
      state: 'ready',
    });
  });

  it('says a Storage still runs on its own key, to members and plugins alike', async () => {
    const pending: StorageCredentialSummary = { access: 'pending', state: 'ready' };
    for (const authFlow of [undefined, 'plugin']) {
      const flowMapper = new DataStorageMapper(clsWith(authFlow), configWith(), noManaged);
      const dto = flowMapper.toDomainDto(storage, 0, 0, null, [], undefined, pending);

      expect((await flowMapper.toApiResponse(dto)).reusableCredential).toEqual(pending);
      expect((await flowMapper.toResponseList([dto]))[0].reusableCredential).toEqual(pending);
    }
  });

  it('shows the Credential to a member request, whatever its auth flow', async () => {
    const apiKeyMapper = new DataStorageMapper(clsWith('api_key'), configWith(), noManaged);
    const dto = apiKeyMapper.toDomainDto(storage, 0, 0, null, [], undefined, visible);

    expect((await apiKeyMapper.toApiResponse(dto)).reusableCredential).toEqual(visible);
    expect((await apiKeyMapper.toResponseList([dto]))[0].reusableCredential).toEqual(visible);
  });

  describe('OWOX Storage marker', () => {
    const managed = { location: 'EU', datasetId: 'owox_0123456789ab', storageId: 'storage-1' };

    it('adds owoxStorage for a managed storage', async () => {
      const m = new DataStorageMapper(clsWith(), configWith(), {
        findByStorageId: jest.fn().mockResolvedValue(managed),
      } as never);

      const response = await m.toApiResponse(m.toDomainDto(storage));

      expect(response.owoxStorage).toEqual({ location: 'EU', datasetId: 'owox_0123456789ab' });
    });

    it('looks the record up unless the caller passes it, and null means none', async () => {
      const findByStorageId = jest.fn().mockResolvedValue(managed);
      const m = new DataStorageMapper(clsWith(), configWith(), { findByStorageId } as never);

      expect(await m.toApiResponse(m.toDomainDto(storage), null)).not.toHaveProperty('owoxStorage');
      expect(findByStorageId).not.toHaveBeenCalled();
      expect((await m.toApiResponse(m.toDomainDto(storage), managed as never)).owoxStorage).toEqual(
        {
          location: 'EU',
          datasetId: 'owox_0123456789ab',
        }
      );
      expect(findByStorageId).not.toHaveBeenCalled();
      await m.toApiResponse(m.toDomainDto(storage));
      expect(findByStorageId).toHaveBeenCalledTimes(1);
    });

    it('omits it otherwise', async () => {
      const response = await mapper.toApiResponse(mapper.toDomainDto(storage));
      const [item] = await mapper.toResponseList([mapper.toDomainDto(storage)]);

      expect(response).not.toHaveProperty('owoxStorage');
      expect(item).not.toHaveProperty('owoxStorage');
    });

    it('toResponseList looks managed storages up in one call', async () => {
      const findByStorageIds = jest.fn().mockResolvedValue(new Map([['storage-1', managed]]));
      const m = new DataStorageMapper(clsWith(), configWith(), { findByStorageIds } as never);
      const other = { ...storage, id: 'storage-2' } as unknown as DataStorage;

      const [first, second] = await m.toResponseList([
        m.toDomainDto(storage),
        m.toDomainDto(other),
      ]);

      expect(findByStorageIds).toHaveBeenCalledTimes(1);
      expect(findByStorageIds).toHaveBeenCalledWith(['storage-1', 'storage-2']);
      expect(first.owoxStorage).toEqual({ location: 'EU', datasetId: 'owox_0123456789ab' });
      expect(second).not.toHaveProperty('owoxStorage');
    });
  });

  describe('toUpdateCommand', () => {
    const context = { projectId: 'proj-1', userId: 'user-1', roles: ['editor'] };
    const body = { title: ' Warehouse ', config: {} } as UpdateDataStorageApiDto;

    it.each([
      ['credentials', { credentials: { type: 'service_account' } }],
      ['credentialId', { credentialId: null }],
      ['sourceStorageId', { sourceStorageId: 'storage-2' }],
    ])('marks a request that sends %s', (_field, extra) => {
      const command = mapper.toUpdateCommand(
        'storage-1',
        context as AuthorizationContext,
        {
          ...body,
          ...extra,
        } as UpdateDataStorageApiDto
      );

      expect(command.sentOldCredentialFields).toBe(true);
    });

    it('passes reusableCredentialId, null included, and marks plugin authentication', () => {
      const command = mapper.toUpdateCommand(
        'storage-1',
        { ...context, authFlow: 'plugin' } as AuthorizationContext,
        { ...body, reusableCredentialId: null } as unknown as UpdateDataStorageApiDto
      );

      expect(command.reusableCredentialId).toBeNull();
      expect(command.sentOldCredentialFields).toBe(false);
      expect(command.isPluginAuth).toBe(true);
    });
  });

  describe('toDeleteCommand', () => {
    const context = { projectId: 'proj-1', userId: 'user-1', roles: ['editor'] };

    it.each([
      ['a member', undefined, false],
      ['a plugin', 'plugin', true],
    ])('marks whether %s calls', (_who, authFlow, fromPlugin) => {
      const command = new DataStorageMapper(clsWith(), configWith(), noManaged).toDeleteCommand(
        'storage-1',
        {
          ...context,
          authFlow,
        } as AuthorizationContext
      );

      expect(command.fromPlugin).toBe(fromPlugin);
    });
  });

  describe('toCreateOwoxStorageCommand', () => {
    const context = { projectId: 'proj-1', userId: 'user-1', roles: ['editor'] };

    it.each([
      ['a member', undefined, false],
      ['a plugin', 'plugin', true],
    ])('marks whether %s calls', (_who, authFlow, fromPlugin) => {
      const mapper = new DataStorageMapper(clsWith(), configWith(), noManaged);
      const command = mapper.toCreateOwoxStorageCommand(
        { ...context, authFlow } as AuthorizationContext,
        { title: 'OWOX Storage', location: 'EU' }
      );

      expect(command.fromPlugin).toBe(fromPlugin);
    });
  });

  describe('toListStorageResourcesCommand', () => {
    it('passes credentialId into the list resources command', () => {
      const mapper = new DataStorageMapper(clsWith(), configWith(), noManaged);
      const command = mapper.toListStorageResourcesCommand(
        'storage-1',
        { projectId: 'proj-1', userId: 'user-1', roles: ['editor'] } as AuthorizationContext,
        { level: 'namespaces', credentialId: 'cred-1' } as never
      );

      expect(command.credentialId).toBe('cred-1');
      expect(command.isPluginAuth).toBe(false);
    });

    it('marks a plugin call', () => {
      const command = new DataStorageMapper(
        clsWith(),
        configWith(),
        noManaged
      ).toListStorageResourcesCommand(
        'storage-1',
        {
          projectId: 'proj-1',
          userId: 'user-1',
          roles: [],
          authFlow: 'plugin',
        } as AuthorizationContext,
        { level: 'namespaces', credentialId: 'cred-1' } as never
      );

      expect(command.isPluginAuth).toBe(true);
    });
  });

  describe('toDeleteOwoxStorageTableCommand', () => {
    const context = { projectId: 'proj-1', userId: 'user-1', roles: ['editor'] };

    it.each([
      ['a member', undefined, false],
      ['a plugin', 'plugin', true],
    ])('marks whether %s calls', (_who, authFlow, fromPlugin) => {
      const command = new DataStorageMapper(
        clsWith(),
        configWith(),
        noManaged
      ).toDeleteOwoxStorageTableCommand('storage-1', 'events', {
        ...context,
        authFlow,
      } as AuthorizationContext);

      expect(command.fromPlugin).toBe(fromPlugin);
    });
  });

  describe('toRestoreOwoxStorageCommand', () => {
    const context = { projectId: 'proj-1', userId: 'user-1', roles: ['editor'] };

    it.each([
      ['a member', undefined, false],
      ['a plugin', 'plugin', true],
    ])('marks whether %s calls', (_who, authFlow, fromPlugin) => {
      const command = new DataStorageMapper(
        clsWith(),
        configWith(),
        noManaged
      ).toRestoreOwoxStorageCommand('storage-1', { ...context, authFlow } as AuthorizationContext);

      expect(command).toEqual({
        storageId: 'storage-1',
        projectId: 'proj-1',
        userId: 'user-1',
        roles: ['editor'],
        fromPlugin,
      });
    });
  });

  describe('toByTypeCommand', () => {
    const context = { projectId: 'proj-1', userId: 'user-1', roles: ['editor'] };

    it.each([
      ['a member', undefined, false],
      ['a plugin', 'plugin', true],
    ])('carries the member and whether %s calls', (_who, authFlow, isPluginCall) => {
      const command = new DataStorageMapper(
        clsWith(authFlow),
        configWith(),
        noManaged
      ).toByTypeCommand(context as AuthorizationContext, DataStorageType.SNOWFLAKE);

      expect(command).toEqual({
        projectId: 'proj-1',
        type: DataStorageType.SNOWFLAKE,
        userId: 'user-1',
        roles: ['editor'],
        isPluginCall,
      });
    });
  });

  describe('toApiResponse databasePath', () => {
    it('computes <DUCKDB_DATA_DIR>/<id>.duckdb for a DuckDB storage', async () => {
      const duckDb = { ...storage, id: 'abc-123', type: DataStorageType.DUCKDB } as DataStorage;

      const response = await mapper.toApiResponse(mapper.toDomainDto(duckDb));

      expect(response.databasePath).toBe('/data/owox-duckdb/abc-123.duckdb');
    });

    it('omits databasePath for a non-DuckDB storage', async () => {
      const response = await mapper.toApiResponse(mapper.toDomainDto(storage));

      expect(response.databasePath).toBeUndefined();
    });
  });

  describe('toGetOwoxStorageUsageCommand', () => {
    const context = { projectId: 'proj-1', userId: 'user-1', roles: ['viewer'] };

    it('reads the cached usage by default and a fresh one on request', () => {
      expect(
        mapper.toGetOwoxStorageUsageCommand('storage-1', context as AuthorizationContext).fresh
      ).toBe(false);
      expect(
        mapper.toGetOwoxStorageUsageCommand('storage-1', context as AuthorizationContext, true)
          .fresh
      ).toBe(true);
    });
  });
});
