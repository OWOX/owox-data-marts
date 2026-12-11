import { StorageCredentialUnavailableException } from '../exceptions/storage-credential-unavailable.exception';
import { OwoxStorageSettingUpException } from '../owox-storage/owox-storage.exceptions';
import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  HttpException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { DataStorageType } from '../data-storage-types/enums/data-storage-type.enum';
import { StorageResourceBrowserFacade } from '../data-storage-types/facades/storage-resource-browser.facade';
import {
  ListStorageResourcesCommand,
  StorageResourceLevel,
} from '../dto/domain/list-storage-resources.command';
import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';
import { DATABRICKS_WORKSPACE_HOST_MESSAGE } from '../data-storage-types/databricks/schemas/databricks-config.schema';
import { Action, EntityType } from '../services/access-decision';
import { ListStorageResourcesService } from './list-storage-resources.service';

describe('ListStorageResourcesService', () => {
  const storage = {
    id: 'storage',
    type: DataStorageType.GOOGLE_BIGQUERY,
    config: { projectId: 'test-project', location: 'US' },
  };
  const command = new ListStorageResourcesCommand(
    'storage',
    'project',
    'user',
    ['editor'],
    StorageResourceLevel.NAMESPACES
  );

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  function create() {
    const storages = { getByProjectIdAndId: jest.fn().mockResolvedValue(storage) };
    const access = { canAccess: jest.fn().mockResolvedValue(true) };
    const browser = {
      listNamespaces: jest.fn().mockResolvedValue([{ id: 'gcp-project', label: 'Project' }]),
      listLocations: jest.fn().mockResolvedValue({
        locations: [{ location: 'EU', datasetCount: 3 }],
        suggestedLocation: 'EU',
      }),
      listWarehouses: jest
        .fn()
        .mockResolvedValue([{ id: 'w1', name: 'Main', httpPath: '/sql/1.0/warehouses/w1' }]),
      listLeafResources: jest.fn().mockResolvedValue([
        {
          id: 'orders',
          groupId: 'analytics',
          type: 'TABLE',
          fullyQualifiedName: 'gcp-project.analytics.orders',
          location: 'EU',
          locationMismatch: true,
        },
      ]),
    };
    const resolved = { token: 'resolved' };
    const bindings = { checkStorageBinding: jest.fn().mockResolvedValue({ id: 'candidate' }) };
    const resolver = { resolveCredential: jest.fn().mockResolvedValue(resolved) };
    const managed = { findByStorageId: jest.fn().mockResolvedValue(null) };
    return {
      service: new ListStorageResourcesService(
        storages as never,
        access as never,
        browser as never,
        bindings as never,
        resolver as never,
        managed as never
      ),
      storages,
      access,
      browser,
      bindings,
      resolver,
      resolved,
      managed,
    };
  }

  it('returns namespaces after checking project-scoped USE access', async () => {
    const { service, storages, access } = create();

    await expect(service.run(command)).resolves.toEqual({
      namespaces: [{ id: 'gcp-project', label: 'Project' }],
    });
    expect(storages.getByProjectIdAndId).toHaveBeenCalledWith('project', 'storage');
    expect(access.canAccess).toHaveBeenCalledWith(
      'user',
      ['editor'],
      EntityType.STORAGE,
      'storage',
      Action.USE,
      'project'
    );
  });

  it('returns resource metadata and passes the namespace and resource filter', async () => {
    const { service, browser } = create();

    await expect(
      service.run({
        ...command,
        level: StorageResourceLevel.RESOURCES,
        namespaceId: 'gcp-project',
        resourceType: 'TABLE_PATTERN',
      })
    ).resolves.toEqual({
      resources: [
        {
          id: 'orders',
          groupId: 'analytics',
          type: 'TABLE',
          fullyQualifiedName: 'gcp-project.analytics.orders',
          location: 'EU',
          locationMismatch: true,
        },
      ],
    });
    expect(browser.listLeafResources).toHaveBeenCalledWith(storage, 'gcp-project', 'TABLE_PATTERN');
  });

  it('requires USE before inspecting configuration or calling the provider', async () => {
    const { service, storages, access, browser } = create();
    storages.getByProjectIdAndId.mockResolvedValue({ ...storage, config: null });
    access.canAccess.mockResolvedValue(false);

    await expect(service.run(command)).rejects.toBeInstanceOf(ForbiddenException);
    expect(browser.listNamespaces).not.toHaveBeenCalled();
    expect(browser.listLeafResources).not.toHaveBeenCalled();
  });

  it('does not browse a Storage from another project', async () => {
    const { service, storages, browser } = create();
    storages.getByProjectIdAndId.mockRejectedValue(new NotFoundException());

    await expect(service.run(command)).rejects.toBeInstanceOf(NotFoundException);
    expect(browser.listNamespaces).not.toHaveBeenCalled();
  });

  it('requires saved configuration before calling the provider', async () => {
    const { service, storages, browser } = create();
    storages.getByProjectIdAndId.mockResolvedValue({ ...storage, config: null });

    await expect(service.run(command)).rejects.toThrow(
      new BadRequestException('Configure this Storage before listing resources.')
    );
    expect(browser.listNamespaces).not.toHaveBeenCalled();
  });

  it('requires a namespace before listing resources', async () => {
    const { service, browser } = create();

    await expect(
      service.run({ ...command, level: StorageResourceLevel.RESOURCES })
    ).rejects.toThrow(new BadRequestException('namespaceId is required for level=resources'));
    expect(browser.listLeafResources).not.toHaveBeenCalled();
  });

  it('rejects unsupported Storage types through the shared provider facade', async () => {
    const { storages, access } = create();
    storages.getByProjectIdAndId.mockResolvedValue({ ...storage, type: DataStorageType.SNOWFLAKE });
    const browser = new StorageResourceBrowserFacade({
      tryResolve: jest.fn().mockResolvedValue(undefined),
    } as never);
    const service = new ListStorageResourcesService(
      storages as never,
      access as never,
      browser,
      {} as never,
      {} as never
    );

    await expect(service.run(command)).rejects.toThrow(
      new BadRequestException('Resource browsing is not supported for storage type: SNOWFLAKE')
    );
  });

  it.each([
    new BadRequestException('Provider does not support the request'),
    new ForbiddenException('Provider denied access'),
    new UnauthorizedException('Provider authorization expired'),
    new OwoxStorageSettingUpException(),
  ])('preserves HTTP errors from the provider: %s', async error => {
    const { service, browser } = create();
    browser.listNamespaces.mockRejectedValue(error);

    await expect(service.run(command)).rejects.toBe(error);
  });

  it.each([
    [{ status: '403' }, ForbiddenException],
    [new Error('Timed out after 15000ms'), ServiceUnavailableException],
    [new Error('Provider is unavailable'), BadGatewayException],
  ])('maps provider errors to HTTP status: %j', async (error, expected) => {
    const { service, browser } = create();
    browser.listNamespaces.mockRejectedValue(error);

    await expect(service.run(command)).rejects.toBeInstanceOf(expected);
  });

  describe('with a selected Credential', () => {
    const withCredential = new ListStorageResourcesCommand(
      'storage',
      'project',
      'user',
      ['editor'],
      StorageResourceLevel.NAMESPACES,
      undefined,
      undefined,
      'cred-1'
    );

    it('checks EDIT, binds and resolves the Credential, and lists without a saved config', async () => {
      const { service, storages, access, browser, bindings, resolver, resolved } = create();
      storages.getByProjectIdAndId.mockResolvedValue({ ...storage, config: null });

      await service.run(withCredential);

      expect(access.canAccess).toHaveBeenCalledWith(
        'user',
        ['editor'],
        EntityType.STORAGE,
        'storage',
        Action.EDIT,
        'project'
      );
      expect(bindings.checkStorageBinding).toHaveBeenCalledWith({
        projectId: 'project',
        userId: 'user',
        roles: ['editor'],
        credentialId: 'cred-1',
        type: DataStorageType.GOOGLE_BIGQUERY,
      });
      expect(resolver.resolveCredential).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'storage' }),
        { id: 'candidate' }
      );
      expect(browser.listNamespaces).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'storage' }),
        resolved
      );
    });

    it('refuses a plugin that lists with a Credential before any lookup', async () => {
      const { service, storages, access, bindings, browser } = create();
      const fromPlugin = new ListStorageResourcesCommand(
        'storage',
        'project',
        'user',
        ['editor'],
        StorageResourceLevel.NAMESPACES,
        undefined,
        undefined,
        'cred-1',
        true
      );

      await expect(service.run(fromPlugin)).rejects.toThrow(
        new ForbiddenException('Plugins cannot use a Credential to list Storage resources.')
      );
      expect(storages.getByProjectIdAndId).not.toHaveBeenCalled();
      expect(access.canAccess).not.toHaveBeenCalled();
      expect(bindings.checkStorageBinding).not.toHaveBeenCalled();
      expect(browser.listNamespaces).not.toHaveBeenCalled();
    });

    it('refuses the Credential path without EDIT', async () => {
      const { service, access, browser } = create();
      access.canAccess.mockResolvedValue(false);

      await expect(service.run(withCredential)).rejects.toThrow(
        new ForbiddenException('You do not have permission to edit this Storage.')
      );
      expect(browser.listNamespaces).not.toHaveBeenCalled();
    });

    it('checks EDIT before the Storage type', async () => {
      const { service, storages, access } = create();
      storages.getByProjectIdAndId.mockResolvedValue({
        ...storage,
        type: DataStorageType.SNOWFLAKE,
      });
      access.canAccess.mockResolvedValue(false);

      await expect(service.run(withCredential)).rejects.toThrow(
        new ForbiddenException('You do not have permission to edit this Storage.')
      );
    });

    it('refuses a Credential for an OWOX Storage', async () => {
      const { service, managed, browser, bindings } = create();
      managed.findByStorageId.mockResolvedValue({ id: 'managed' });

      await expect(service.run(withCredential)).rejects.toThrow(
        new BusinessViolationException(
          "An OWOX Storage's connection and Credential are managed by OWOX and cannot be changed."
        )
      );
      expect(managed.findByStorageId).toHaveBeenCalledWith('storage');
      expect(bindings.checkStorageBinding).not.toHaveBeenCalled();
      expect(browser.listNamespaces).not.toHaveBeenCalled();
    });

    it('refuses a Credential with level=resources', async () => {
      const { service, browser } = create();

      await expect(
        service.run({
          ...withCredential,
          level: StorageResourceLevel.RESOURCES,
          namespaceId: 'gcp-project',
        })
      ).rejects.toThrow(
        new BadRequestException(
          'credentialId works only with level=namespaces, level=locations or level=warehouses.'
        )
      );
      expect(browser.listLeafResources).not.toHaveBeenCalled();
    });

    it('refuses a Credential for a type other than BigQuery', async () => {
      const { service, storages, browser } = create();
      storages.getByProjectIdAndId.mockResolvedValue({
        ...storage,
        type: DataStorageType.SNOWFLAKE,
      });

      await expect(service.run(withCredential)).rejects.toThrow(
        new BadRequestException(
          'Only a Google BigQuery, AWS Athena or Databricks Storage can list resources with credentialId.'
        )
      );
      expect(browser.listNamespaces).not.toHaveBeenCalled();
    });

    describe('level=warehouses', () => {
      const HOST = 'adb-1.2.azuredatabricks.net';
      const forWarehouses = (credentialId?: string, host?: string) =>
        new ListStorageResourcesCommand(
          'storage',
          'project',
          'user',
          ['editor'],
          StorageResourceLevel.WAREHOUSES,
          undefined,
          undefined,
          credentialId,
          false,
          host
        );
      const databricks = { ...storage, type: DataStorageType.DATABRICKS };

      it('lists warehouses with a Credential and a host', async () => {
        const { service, storages, browser, resolved } = create();
        storages.getByProjectIdAndId.mockResolvedValue(databricks);

        await expect(service.run(forWarehouses('cred-1', HOST))).resolves.toEqual({
          warehouses: [{ id: 'w1', name: 'Main', httpPath: '/sql/1.0/warehouses/w1' }],
        });
        expect(browser.listWarehouses).toHaveBeenCalledWith(databricks, HOST, resolved);
      });

      it('lets a Databricks Storage use credentialId', async () => {
        const { service, storages, bindings } = create();
        storages.getByProjectIdAndId.mockResolvedValue(databricks);

        await service.run(forWarehouses('cred-1', HOST));

        expect(bindings.checkStorageBinding).toHaveBeenCalledWith(
          expect.objectContaining({ type: DataStorageType.DATABRICKS })
        );
      });

      it.each([
        [
          'refuses host without credentialId',
          forWarehouses(undefined, HOST),
          'host works only with credentialId.',
        ],
        [
          'requires host with credentialId',
          forWarehouses('cred-1'),
          'host is required for level=warehouses with credentialId.',
        ],
        [
          'refuses a host outside the Databricks domains',
          forWarehouses('cred-1', 'evil.example.com'),
          DATABRICKS_WORKSPACE_HOST_MESSAGE,
        ],
      ])('%s', async (_name, cmd, message) => {
        const { service, storages, bindings, resolver, browser } = create();

        await expect(service.run(cmd)).rejects.toThrow(new BadRequestException(message));
        expect(storages.getByProjectIdAndId).not.toHaveBeenCalled();
        expect(bindings.checkStorageBinding).not.toHaveBeenCalled();
        expect(resolver.resolveCredential).not.toHaveBeenCalled();
        expect(browser.listWarehouses).not.toHaveBeenCalled();
      });

      it('lists warehouses with the saved key and USE on the Storage', async () => {
        const { service, storages, access, browser } = create();
        storages.getByProjectIdAndId.mockResolvedValue(databricks);

        await service.run(forWarehouses());

        expect(access.canAccess).toHaveBeenCalledWith(
          'user',
          ['editor'],
          EntityType.STORAGE,
          'storage',
          Action.USE,
          'project'
        );
        expect(browser.listWarehouses).toHaveBeenCalledWith(databricks);
      });

      it('answers 502 with the Databricks text for a Databricks error', async () => {
        const { service, storages, browser } = create();
        storages.getByProjectIdAndId.mockResolvedValue(databricks);
        browser.listWarehouses.mockRejectedValue(
          new Error('Databricks answered 401: Invalid access token.')
        );

        const error = await service.run(forWarehouses('cred-1', HOST)).catch(e => e);

        expect(error).toBeInstanceOf(BadGatewayException);
        expect(error.message).toContain('Databricks answered 401');
        expect(JSON.stringify(error.getResponse())).not.toContain('STORAGE_CREDENTIAL_REJECTED');
      });
    });

    it('lists locations of an Athena Storage with a selected Credential', async () => {
      const { service, storages, access, browser, bindings, resolved } = create();
      storages.getByProjectIdAndId.mockResolvedValue({
        ...storage,
        type: DataStorageType.AWS_ATHENA,
      });
      browser.listLocations.mockResolvedValue({ locations: [], suggestedLocation: 'eu-west-1' });

      await expect(
        service.run({
          ...withCredential,
          level: StorageResourceLevel.LOCATIONS,
          namespaceId: 'results',
        })
      ).resolves.toEqual({ locations: [], suggestedLocation: 'eu-west-1' });

      expect(access.canAccess).toHaveBeenCalledWith(
        'user',
        ['editor'],
        EntityType.STORAGE,
        'storage',
        Action.EDIT,
        'project'
      );
      expect(bindings.checkStorageBinding).toHaveBeenCalledWith(
        expect.objectContaining({ type: DataStorageType.AWS_ATHENA })
      );
      expect(browser.listLocations).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'storage' }),
        'results',
        resolved
      );
    });

    it('maps an AWS NoSuchBucket error on level=locations to 502 without Google wording', async () => {
      const { service, storages, browser } = create();
      storages.getByProjectIdAndId.mockResolvedValue({
        ...storage,
        type: DataStorageType.AWS_ATHENA,
      });
      browser.listLocations.mockRejectedValue(
        Object.assign(new Error('The specified bucket does not exist'), {
          name: 'NoSuchBucket',
          $metadata: { httpStatusCode: 404 },
        })
      );

      const error = await service
        .run({ ...withCredential, level: StorageResourceLevel.LOCATIONS, namespaceId: 'typo' })
        .catch(e => e);
      expect(error).toBeInstanceOf(BadGatewayException);
      expect(error.message).not.toContain('Google');
      expect(error.message).toContain('The specified bucket does not exist');
    });

    it('passes a Credential state error through as it is', async () => {
      const { service, resolver } = create();
      const error = new StorageCredentialUnavailableException(
        'Reconnect the Google account.',
        true
      );
      resolver.resolveCredential.mockRejectedValue(error);

      await expect(service.run(withCredential)).rejects.toBe(error);
    });
  });

  it('returns location counts and the suggestion for level=locations', async () => {
    const { service, browser } = create();

    await expect(
      service.run({ ...command, level: StorageResourceLevel.LOCATIONS, namespaceId: 'gcp-project' })
    ).resolves.toEqual({
      locations: [{ location: 'EU', datasetCount: 3 }],
      suggestedLocation: 'EU',
    });
    expect(browser.listLocations).toHaveBeenCalledWith(storage, 'gcp-project');
  });

  it('requires a namespace for level=locations', async () => {
    const { service, browser } = create();

    await expect(
      service.run({ ...command, level: StorageResourceLevel.LOCATIONS })
    ).rejects.toThrow(new BadRequestException('namespaceId is required for level=locations'));
    expect(browser.listLocations).not.toHaveBeenCalled();
  });

  it('passes a Credential state error through on the saved path', async () => {
    const { service, browser } = create();
    const error = new StorageCredentialUnavailableException('Reconnect the Google account.', true);
    browser.listNamespaces.mockRejectedValue(error);

    await expect(service.run(command)).rejects.toBe(error);
  });

  it('maps a Google 404 for a typed project on level=locations to 400', async () => {
    const { service, browser } = create();
    browser.listLocations.mockRejectedValue({ code: 404 });

    await expect(
      service.run({ ...command, level: StorageResourceLevel.LOCATIONS, namespaceId: 'typo' })
    ).rejects.toThrow(new BadRequestException('Google did not find this project.'));
  });

  it('maps a Google 401 to 424', async () => {
    const { service, browser } = create();
    browser.listNamespaces.mockRejectedValue({ code: 401 });

    const error = await service.run(command).catch(e => e);
    expect(error).toBeInstanceOf(HttpException);
    expect(error.getStatus()).toBe(424);
    expect(error.getResponse()).toMatchObject({ code: 'STORAGE_CREDENTIAL_REJECTED' });
  });

  it('maps a Google invalid_grant to 424', async () => {
    const { service, browser } = create();
    browser.listNamespaces.mockRejectedValue({
      response: { status: 400, data: { error: 'invalid_grant' } },
    });

    const error = await service.run(command).catch(e => e);
    expect(error.getStatus()).toBe(424);
    expect(error.getResponse()).toMatchObject({ code: 'STORAGE_CREDENTIAL_REJECTED' });
  });
});
