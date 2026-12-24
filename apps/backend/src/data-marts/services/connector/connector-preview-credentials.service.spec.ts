import { BadRequestException, ForbiddenException, Logger } from '@nestjs/common';
import { Core } from '@owox/connectors';
import { BusinessViolationException } from '../../../common/exceptions/business-violation.exception';
import { AuthorizationContext } from '../../../idp';
import { AccessDecisionService } from '../access-decision';
import { ConnectorCredentialInjectorService } from './connector-credential-injector.service';
import { SourceCredentialInjectorService } from './source-credential-injector.service';
import { ConnectorSourceCredentialsService } from './connector-source-credentials.service';
import { ConnectorCredentialBoundaryError } from '../../errors/connector-credential-boundary.error';
import {
  type ResolvedSourceCredential,
  SourceCredentialBindingService,
} from '../../connector-types/source-credential-binding.service';
import type { CredentialService } from '../../credentials/services/credential.service';
import { SourceCredentialBusyException } from '../../exceptions/source-credential-busy.exception';
import type { ConnectorService } from './connector.service';
import { SourceCredentialRotationLeaseService } from './source-credential-rotation-lease.service';
import {
  ConnectorPreviewCredentialsService,
  type PreviewCredentialConfig,
} from './connector-preview-credentials.service';

const { GENERATED_REFRESH_TOKEN_CREDENTIAL_FIELD: TOKEN } = Core;

const facebook: ResolvedSourceCredential = {
  credentialId: 'cred-1',
  definitionId: 'source:FacebookMarketing:oauth2',
  secret: { fields: { AccessToken: 'access-token' } },
  publicMetadata: null,
};

/** Microsoft Ads declares that it rotates its refresh token. */
const microsoft = (refreshToken: string): ResolvedSourceCredential => ({
  credentialId: 'cred-1',
  definitionId: 'source:MicrosoftAds:oauth2',
  secret: { fields: { RefreshToken: refreshToken, ClientSecret: 's', DeveloperToken: 'd' } },
  publicMetadata: { fields: { ClientId: 'client-id' } },
});

const acme = (refreshToken = 'refresh-token'): ResolvedSourceCredential => ({
  credentialId: 'cred-1',
  definitionId: 'custom-connector',
  secret: { fields: { ClientSecret: 'client-secret', RefreshToken: refreshToken } },
  publicMetadata: {
    hosts: ['api.acme.example', 'oauth.acme.example'],
    fieldList: [
      { key: 'ClientId', label: 'ClientId', secret: false },
      { key: 'ClientSecret', label: 'ClientSecret', secret: true },
      { key: 'RefreshToken', label: 'RefreshToken', secret: true },
    ],
    fields: { ClientId: 'client-id' },
  },
});

const node = {
  items: {
    destinationName: 'items',
    isTimeSeries: false,
    uniqueKeys: ['id'],
    fields: { id: { type: 'string' } },
    request: { method: 'GET', path: '/items' },
    recordSelector: { recordPath: [] },
  },
};

/** An oauth2 manifest: the parser declares GeneratedRefreshToken, so a call may rotate it. */
const oauthManifest = {
  version: '1.0',
  name: 'AcmeApi',
  baseUrl: 'https://api.acme.example',
  authentication: {
    type: 'oauth2',
    tokenUrl: 'https://oauth.acme.example/token',
    clientId: '{{ parameters.ClientId }}',
    clientSecret: '{{ parameters.ClientSecret }}',
    refreshToken: '{{ parameters.RefreshToken }}',
    inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ auth.token }}' },
  },
  parameters: {
    ClientId: { requiredType: 'string', isRequired: true },
    ClientSecret: { requiredType: 'string', isRequired: true },
    RefreshToken: { requiredType: 'string', isRequired: true },
    AccountId: { requiredType: 'string' },
  },
  nodes: node,
};

const keylessManifest = {
  version: '1.0',
  name: 'OpenApi',
  baseUrl: 'https://api.open.example',
  parameters: { AccountId: { requiredType: 'string' } },
  nodes: node,
};

describe('ConnectorPreviewCredentialsService', () => {
  const context: AuthorizationContext = {
    projectId: 'proj-1',
    userId: 'user-1',
    roles: ['editor'],
  };

  /** Each read of the Credential returns the next row, then the last one again. */
  const createService = (rows: ResolvedSourceCredential[] = [facebook]) => {
    const credentialInjector = {
      injectSecrets: jest.fn().mockImplementation(config => Promise.resolve(config)),
      injectOAuthCredentials: jest.fn().mockImplementation(config => Promise.resolve(config)),
    } as unknown as ConnectorCredentialInjectorService;
    const credentials = {
      getCredentialsById: jest.fn(),
    } as unknown as ConnectorSourceCredentialsService;
    const access = {
      canAccess: jest.fn().mockResolvedValue(true),
    } as unknown as AccessDecisionService;

    const sourceCredentials = {
      boundCredentialIds: jest.fn().mockResolvedValue(new Map()),
      assertCanUseCredential: jest.fn().mockResolvedValue(undefined),
      hasCredential: jest.fn().mockResolvedValue(true),
      resolveCredential: jest.fn().mockResolvedValue(rows[rows.length - 1]),
      boundCredentialGone: jest
        .fn()
        .mockReturnValue(new Error("This Data Mart's Credential was deleted.")),
    } as unknown as jest.Mocked<SourceCredentialBindingService>;
    for (const row of rows) sourceCredentials.resolveCredential.mockResolvedValueOnce(row);

    const credentialStore = {
      claimRotation: jest.fn().mockResolvedValue('lease-1'),
      releaseRotation: jest.fn().mockResolvedValue(undefined),
      updateSecretFields: jest.fn().mockResolvedValue({ updated: true }),
    };
    const injector = new SourceCredentialInjectorService(
      credentials,
      {} as ConnectorService,
      sourceCredentials,
      credentialStore as unknown as CredentialService
    );
    const sourceCredentialInjector = {
      previewBoundConfig: jest.fn().mockReturnValue({ injected: true }),
      testValues: jest.fn((...args: Parameters<SourceCredentialInjectorService['testValues']>) =>
        injector.testValues(...args)
      ),
    };
    const lease = new SourceCredentialRotationLeaseService(
      sourceCredentials,
      injector,
      credentialStore as unknown as CredentialService
    );
    const service = new ConnectorPreviewCredentialsService(
      credentialInjector,
      credentials,
      access,
      sourceCredentials,
      sourceCredentialInjector as unknown as SourceCredentialInjectorService,
      lease
    );

    return {
      service,
      /** What the preview call gets. */
      preview: (
        connectorName: string,
        config: Record<string, unknown>,
        dataMartId?: string,
        manifest?: Record<string, unknown>
      ) =>
        service.inject(
          { connectorName, config, context, dataMartId, manifest },
          async (preview: PreviewCredentialConfig) => preview
        ),
      sourceCredentials,
      credentialInjector,
      sourceCredentialInjector,
      injector,
      credentialStore,
      credentials,
      access,
    };
  };

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('allows project-level Google Sheets OAuth credentials', async () => {
    const { preview, credentials, credentialInjector } = createService();
    const config = { AuthType: { oauth2: { _source_credential_id: 'oauth-1' } } };
    (credentials.getCredentialsById as jest.Mock).mockResolvedValue({
      id: 'oauth-1',
      projectId: 'proj-1',
      connectorName: 'GoogleSheets',
    });

    await preview('GoogleSheets', config);

    expect(credentialInjector.injectOAuthCredentials).toHaveBeenCalledWith(
      config,
      'GoogleSheets',
      'proj-1'
    );
  });

  it('rejects Data-Mart-scoped records used as OAuth credentials', async () => {
    const { preview, credentials } = createService();
    const config = { AuthType: { oauth2: { _source_credential_id: 'oauth-1' } } };
    (credentials.getCredentialsById as jest.Mock).mockResolvedValue({
      id: 'oauth-1',
      projectId: 'proj-1',
      connectorName: 'GoogleSheets',
      dataMartId: 'dm-1',
      configId: 'config-1',
    });

    await expect(preview('GoogleSheets', config)).rejects.toThrow(
      'The selected credentials cannot be used for this preview'
    );
  });

  it('refuses a foreign _secrets_id and ignores _copiedFrom even when the source Data Mart is editable', async () => {
    const { preview, credentials, access } = createService();
    const config = {
      _id: 'config-1',
      _secrets_id: 'secret-1',
      _copiedFrom: { dataMartId: 'dm-1', configId: 'config-2' },
    };
    (credentials.getCredentialsById as jest.Mock).mockResolvedValue({
      id: 'secret-1',
      projectId: 'proj-1',
      connectorName: 'GoogleSheets',
      dataMartId: 'dm-1',
      configId: 'config-2',
    });

    await expect(preview('GoogleSheets', config)).rejects.toThrow(
      'The selected credentials cannot be used for this preview'
    );
    expect(access.canAccess).not.toHaveBeenCalled();
  });

  describe("a Data Mart's own service-account secrets", () => {
    const secretsRow = {
      id: 'secret-1',
      projectId: 'proj-1',
      connectorName: 'GoogleSheets',
      dataMartId: 'dm-1',
      configId: 'config-1',
    };
    const config = { _id: 'config-1', _secrets_id: 'secret-1' };
    const expectEditCheck = (access: AccessDecisionService) =>
      expect(access.canAccess).toHaveBeenCalledWith(
        'user-1',
        ['editor'],
        'DATA_MART',
        'dm-1',
        'EDIT',
        'proj-1'
      );

    it('are refused when the caller cannot edit the Data Mart', async () => {
      const { preview, credentials, access, credentialInjector } = createService();
      (credentials.getCredentialsById as jest.Mock).mockResolvedValue(secretsRow);
      (access.canAccess as jest.Mock).mockResolvedValue(false);

      await expect(preview('GoogleSheets', config)).rejects.toThrow(
        'The selected credentials cannot be used for this preview'
      );
      expectEditCheck(access);
      expect(credentialInjector.injectSecrets).not.toHaveBeenCalled();
    });

    it('are injected when the caller can edit the Data Mart', async () => {
      const { preview, credentials, access, credentialInjector } = createService();
      (credentials.getCredentialsById as jest.Mock).mockResolvedValue(secretsRow);

      await preview('GoogleSheets', config);

      expectEditCheck(access);
      expect(credentialInjector.injectSecrets).toHaveBeenCalled();
    });
  });

  it('rejects credentials from another connector', async () => {
    const { preview, credentials } = createService();
    (credentials.getCredentialsById as jest.Mock).mockResolvedValue({
      id: 'oauth-1',
      projectId: 'proj-1',
      connectorName: 'GoogleAds',
    });

    await expect(
      preview('GoogleSheets', { AuthType: { oauth2: { _source_credential_id: 'oauth-1' } } })
    ).rejects.toThrow('The selected credentials cannot be used for this preview');
  });

  it('previews a replacement inline key instead of the stored key', async () => {
    const { preview, credentialInjector, credentials, access } = createService();
    const config = {
      _id: 'config-1',
      _secrets_id: 'secret-1',
      AuthType: { service_account: { ServiceAccountKey: '{"client_email":"new@test"}' } },
    };
    await preview('GoogleSheets', config);
    expect(credentialInjector.injectSecrets).toHaveBeenCalledWith(
      expect.not.objectContaining({ _secrets_id: expect.anything() }),
      'proj-1',
      'GoogleSheets'
    );
    expect(credentials.getCredentialsById).not.toHaveBeenCalled();
    expect(access.canAccess).not.toHaveBeenCalled();
  });

  describe('_credential_id', () => {
    const config = { _id: 'cfg-1', _credential_id: 'cred-1', AuthType: { oauth2: {} } };
    const stored = { _id: 'cfg-1', AuthType: { oauth2: {} } };

    it('injects a _credential_id the caller can USE', async () => {
      const { preview, sourceCredentials, sourceCredentialInjector, credentials } = createService();

      await expect(preview('FacebookMarketing', config)).resolves.toMatchObject({
        config: { injected: true },
      });

      expect(sourceCredentials.assertCanUseCredential).toHaveBeenCalledWith({
        projectId: 'proj-1',
        userId: 'user-1',
        roles: ['editor'],
        credentialId: 'cred-1',
      });
      expect(sourceCredentialInjector.previewBoundConfig).toHaveBeenCalledWith(
        stored,
        'FacebookMarketing',
        facebook
      );
      expect(credentials.getCredentialsById).not.toHaveBeenCalled();
    });

    it('injects a _credential_id bound to that configuration of a Data Mart the caller can EDIT', async () => {
      const { preview, sourceCredentials, access, sourceCredentialInjector } = createService();
      sourceCredentials.assertCanUseCredential.mockRejectedValue(new Error('no USE'));
      sourceCredentials.boundCredentialIds.mockResolvedValue(new Map([['cfg-1', 'cred-1']]));

      await preview('FacebookMarketing', config, 'dm-1');

      expect(sourceCredentials.boundCredentialIds).toHaveBeenCalledWith('proj-1', 'dm-1');
      expect(access.canAccess).toHaveBeenCalledWith(
        'user-1',
        ['editor'],
        'DATA_MART',
        'dm-1',
        'EDIT',
        'proj-1'
      );
      expect(sourceCredentialInjector.previewBoundConfig).toHaveBeenCalled();
    });

    it('refuses a _credential_id bound elsewhere when the caller cannot USE it', async () => {
      const { preview, sourceCredentials, sourceCredentialInjector } = createService();
      sourceCredentials.assertCanUseCredential.mockRejectedValue(new ForbiddenException());
      sourceCredentials.boundCredentialIds.mockResolvedValue(new Map([['cfg-2', 'cred-1']]));

      await expect(preview('FacebookMarketing', config, 'dm-1')).rejects.toThrow(
        ForbiddenException
      );
      expect(sourceCredentialInjector.previewBoundConfig).not.toHaveBeenCalled();
    });

    it('refuses the bound Credential when the caller can neither USE it nor EDIT the Data Mart', async () => {
      const { preview, sourceCredentials, access } = createService();
      sourceCredentials.assertCanUseCredential.mockRejectedValue(new ForbiddenException());
      sourceCredentials.boundCredentialIds.mockResolvedValue(new Map([['cfg-1', 'cred-1']]));
      (access.canAccess as jest.Mock).mockResolvedValue(false);

      await expect(preview('FacebookMarketing', config, 'dm-1')).rejects.toThrow(
        ForbiddenException
      );
    });

    it("a deleted bound Credential gives the run's deleted error to a member with EDIT", async () => {
      const { preview, sourceCredentials } = createService();
      sourceCredentials.assertCanUseCredential.mockRejectedValue(new ForbiddenException());
      sourceCredentials.boundCredentialIds.mockResolvedValue(new Map([['cfg-1', null]]));

      await expect(preview('FacebookMarketing', config, 'dm-1')).rejects.toThrow(
        "This Data Mart's Credential was deleted."
      );
    });

    it('a member without EDIT gets the plain USE error for a configuration bound to a deleted Credential', async () => {
      const { preview, sourceCredentials, access } = createService();
      const useError = new ForbiddenException('You cannot use this Credential.');
      sourceCredentials.assertCanUseCredential.mockRejectedValue(useError);
      sourceCredentials.boundCredentialIds.mockResolvedValue(new Map([['cfg-1', null]]));
      (access.canAccess as jest.Mock).mockResolvedValue(false);

      await expect(preview('FacebookMarketing', config, 'dm-1')).rejects.toBe(useError);
    });

    it('refuses an id that is no Credential of the project, though the caller may USE every Credential', async () => {
      const { preview, sourceCredentials, sourceCredentialInjector } = createService();
      sourceCredentials.hasCredential.mockResolvedValue(false);

      await expect(preview('FacebookMarketing', config)).rejects.toThrow(
        'The selected credentials cannot be used for this preview'
      );
      expect(sourceCredentials.hasCredential).toHaveBeenCalledWith('proj-1', 'cred-1');
      expect(sourceCredentialInjector.previewBoundConfig).not.toHaveBeenCalled();
    });

    it("refuses a Credential of another connector's definition", async () => {
      const { preview, sourceCredentialInjector, credentialStore } = createService();
      (sourceCredentialInjector.previewBoundConfig as jest.Mock).mockImplementation(() => {
        throw new ConnectorCredentialBoundaryError('Credential cred-1 does not belong');
      });

      await expect(preview('TikTokAds', config)).rejects.toThrow(
        'The selected credentials cannot be used for this preview'
      );
      expect(credentialStore.claimRotation).not.toHaveBeenCalled();
    });
  });

  describe('a bundled connector that rotates its refresh token', () => {
    const config = {
      _id: 'cfg-1',
      _credential_id: 'cred-1',
      AuthType: { oauth2: {} },
      AccountIDs: '1',
    };
    const request = { connectorName: 'MicrosoftAds', config, context };

    it('takes the lease first, then builds the configuration from the row read under it', async () => {
      const { service, injector, sourceCredentials, sourceCredentialInjector, credentialStore } =
        createService([microsoft('r-0'), microsoft('r-1')]);
      sourceCredentialInjector.previewBoundConfig.mockImplementation(
        (...args: Parameters<SourceCredentialInjectorService['previewBoundConfig']>) =>
          injector.previewBoundConfig(...args)
      );
      const call = jest.fn(async (preview: PreviewCredentialConfig) => preview.config);

      const injected = await service.inject(request, call);

      const claimed = credentialStore.claimRotation.mock.invocationCallOrder[0];
      expect(claimed).toBeLessThan(sourceCredentials.resolveCredential.mock.invocationCallOrder[1]);
      expect(claimed).toBeLessThan(
        sourceCredentialInjector.previewBoundConfig.mock.invocationCallOrder[0]
      );
      expect(sourceCredentialInjector.previewBoundConfig).toHaveBeenCalledWith(
        { _id: 'cfg-1', AuthType: { oauth2: {} }, AccountIDs: '1' },
        'MicrosoftAds',
        microsoft('r-1')
      );
      expect(JSON.stringify(injected)).toContain('r-1');
      expect(JSON.stringify(injected)).not.toContain('r-0');
      // The lease is held while the call lists the values.
      expect(credentialStore.releaseRotation).toHaveBeenCalledWith('cred-1', 'lease-1');
      expect(credentialStore.releaseRotation.mock.invocationCallOrder[0]).toBeGreaterThan(
        call.mock.invocationCallOrder[0]
      );
    });

    it('stores the rotated token on the event, compared with the grant it redeemed', async () => {
      const { service, credentialStore } = createService([microsoft('r-0'), microsoft('r-1')]);

      await service.inject(request, async ({ onRotated }) => {
        onRotated({ [TOKEN]: 'new-1' });
      });

      expect(credentialStore.updateSecretFields).toHaveBeenCalledWith(
        'cred-1',
        'proj-1',
        { [TOKEN]: 'new-1' },
        { RefreshToken: 'r-1' }
      );
    });

    it('writes one short warning without values for a token it could not store', async () => {
      const { service, credentialStore } = createService([microsoft('r-0'), microsoft('r-1')]);
      credentialStore.updateSecretFields.mockResolvedValue({ updated: false });
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();

      await expect(
        service.inject(request, async ({ onRotated }) => {
          onRotated({ [TOKEN]: 'new-1' });
          return 'listed';
        })
      ).resolves.toBe('listed');

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain('cred-1');
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/new-1|r-0|r-1/);
    });

    it('refuses with SOURCE_CREDENTIAL_BUSY when another request keeps the lease past 5 s', async () => {
      jest.useFakeTimers();
      const { service, credentialStore } = createService([microsoft('r-0')]);
      credentialStore.claimRotation.mockResolvedValue(null);
      const call = jest.fn();
      let refusal: unknown;

      void service.inject(request, call).catch((error: unknown) => {
        refusal = error;
      });
      await jest.advanceTimersByTimeAsync(5_000);

      expect(refusal).toBeInstanceOf(SourceCredentialBusyException);
      expect(refusal).toMatchObject({ code: 'SOURCE_CREDENTIAL_BUSY' });
      expect(call).not.toHaveBeenCalled();
    });

    it.each([
      ['an old inline key', { AuthType: { oauth2: { _source_credential_id: 'old-1' } } }],
      ['no key', { AccountIDs: '1' }],
    ])('without a Credential, refuses %s and takes no lease', async (_name, oldConfig) => {
      const { service, sourceCredentials, credentialStore, credentials, credentialInjector } =
        createService();
      const call = jest.fn();

      const refusal = service.inject(
        { connectorName: 'MicrosoftAds', config: oldConfig, context },
        call
      );

      await expect(refusal).rejects.toBeInstanceOf(BusinessViolationException);
      await expect(refusal).rejects.toThrow('Select a Credential to load this list.');
      expect(call).not.toHaveBeenCalled();
      expect(sourceCredentials.resolveCredential).not.toHaveBeenCalled();
      expect(credentialStore.claimRotation).not.toHaveBeenCalled();
      expect(credentials.getCredentialsById).not.toHaveBeenCalled();
      expect(credentialInjector.injectOAuthCredentials).not.toHaveBeenCalled();
    });
  });

  it('an old key of a connector that does not rotate has no row to store a rotated token', async () => {
    const { service, credentialStore } = createService();

    await service.inject(
      { connectorName: 'GoogleSheets', config: { SpreadsheetId: 's-1' }, context },
      async ({ onRotated, credential }) => {
        expect(credential).toBeUndefined();
        onRotated({ [TOKEN]: 'new-1' });
      }
    );

    expect(credentialStore.claimRotation).not.toHaveBeenCalled();
    expect(credentialStore.updateSecretFields).not.toHaveBeenCalled();
  });

  describe('a custom connector', () => {
    const config = {
      _id: 'cfg-1',
      _credential_id: 'cred-1',
      _secrets_id: 'old-1',
      _source_credential_id: 'old-2',
      AccountId: 'a-1',
    };
    const request = { connectorName: 'AcmeApi', config, context, manifest: oauthManifest };

    it("merges the Credential's values and removes the old key references", async () => {
      const { preview, sourceCredentials, sourceCredentialInjector } = createService([acme()]);

      const injected = await preview('AcmeApi', config, undefined, oauthManifest);

      expect(injected.config).toEqual({
        _id: 'cfg-1',
        AccountId: 'a-1',
        ClientId: 'client-id',
        ClientSecret: 'client-secret',
        RefreshToken: 'refresh-token',
      });
      expect(injected.credential).toEqual({
        keyParameters: ['ClientId', 'ClientSecret', 'RefreshToken', 'GeneratedRefreshToken'],
        values: ['client-id', 'client-secret', 'refresh-token'],
        onRotated: injected.onRotated,
        // The list holds the rotation lease, so it runs to its end when the request closes.
        leased: true,
      });
      expect(sourceCredentialInjector.testValues).toHaveBeenCalledWith(
        'AcmeApi',
        { _id: 'cfg-1', AccountId: 'a-1' },
        oauthManifest,
        acme()
      );
      expect(sourceCredentials.assertCanUseCredential).toHaveBeenCalledWith({
        projectId: 'proj-1',
        userId: 'user-1',
        roles: ['editor'],
        credentialId: 'cred-1',
      });
    });

    it('takes the lease for an oauth2 manifest and stores a rotated token on its event', async () => {
      const { service, sourceCredentials, sourceCredentialInjector, credentialStore } =
        createService([acme('r-0'), acme('r-1')]);

      await service.inject(request, async ({ config: injected, onRotated }) => {
        expect(injected.RefreshToken).toBe('r-1');
        onRotated({ [TOKEN]: 'new-1' });
      });

      const claimed = credentialStore.claimRotation.mock.invocationCallOrder[0];
      expect(claimed).toBeLessThan(sourceCredentials.resolveCredential.mock.invocationCallOrder[1]);
      expect(claimed).toBeLessThan(sourceCredentialInjector.testValues.mock.invocationCallOrder[0]);
      expect(credentialStore.updateSecretFields).toHaveBeenCalledWith(
        'cred-1',
        'proj-1',
        { [TOKEN]: 'new-1' },
        { ClientSecret: 'client-secret', RefreshToken: 'r-1' }
      );
      expect(credentialStore.releaseRotation).toHaveBeenCalledWith('cred-1', 'lease-1');
    });

    it('refuses a key parameter typed in the configuration', async () => {
      const { service, sourceCredentialInjector, credentialStore } = createService([acme()]);
      const call = jest.fn();

      const refusal = service.inject(
        { ...request, config: { ...config, ClientSecret: 'typed-secret' } },
        call
      );

      await expect(refusal).rejects.toBeInstanceOf(BadRequestException);
      await expect(refusal).rejects.toThrow(
        'Remove ClientSecret from the configuration. The selected Credential supplies these keys.'
      );
      expect(sourceCredentialInjector.testValues).not.toHaveBeenCalled();
      expect(credentialStore.claimRotation).not.toHaveBeenCalled();
      expect(call).not.toHaveBeenCalled();
    });

    it('refuses a key parameter the list misuses, before the lease', async () => {
      const { service, credentialStore } = createService([acme()]);
      const call = jest.fn();
      const leaky = {
        ...oauthManifest,
        parameters: {
          ...oauthManifest.parameters,
          AccountId: {
            requiredType: 'string',
            optionsFrom: {
              request: { method: 'GET', path: '/accounts' },
              value: '{{ record.id }}',
              label: '{{ parameters.ClientSecret }}',
            },
          },
        },
      };

      const refusal = service.inject({ ...request, manifest: leaky }, call);

      await expect(refusal).rejects.toBeInstanceOf(BadRequestException);
      await expect(refusal).rejects.toThrow('Key parameter "ClientSecret"');
      expect(credentialStore.claimRotation).not.toHaveBeenCalled();
      expect(call).not.toHaveBeenCalled();
    });

    it("refuses another connector's Credential and releases the lease", async () => {
      const { service, credentialStore } = createService([facebook]);
      const call = jest.fn();

      await expect(service.inject(request, call)).rejects.toThrow(
        'The selected credentials cannot be used for this preview'
      );
      expect(call).not.toHaveBeenCalled();
      expect(credentialStore.claimRotation).toHaveBeenCalledTimes(1);
      expect(credentialStore.releaseRotation).toHaveBeenCalledWith('cred-1', 'lease-1');
      expect(credentialStore.releaseRotation.mock.invocationCallOrder[0]).toBeGreaterThan(
        credentialStore.claimRotation.mock.invocationCallOrder[0]
      );
    });

    it('lets a member who cannot USE the Credential preview on the one bound to a Data Mart they can EDIT', async () => {
      const { service, sourceCredentials, access } = createService([acme()]);
      sourceCredentials.assertCanUseCredential.mockRejectedValue(new ForbiddenException());
      sourceCredentials.boundCredentialIds.mockResolvedValue(new Map([['cfg-1', 'cred-1']]));

      await expect(
        service.inject({ ...request, dataMartId: 'dm-1' }, async ({ config: c }) => c.ClientId)
      ).resolves.toBe('client-id');
      expect(access.canAccess).toHaveBeenCalledWith(
        'user-1',
        ['editor'],
        'DATA_MART',
        'dm-1',
        'EDIT',
        'proj-1'
      );
    });

    it('refuses a member who can neither USE the Credential nor EDIT the Data Mart', async () => {
      const { service, sourceCredentials, sourceCredentialInjector, access, credentialStore } =
        createService([acme()]);
      sourceCredentials.assertCanUseCredential.mockRejectedValue(new ForbiddenException());
      sourceCredentials.boundCredentialIds.mockResolvedValue(new Map([['cfg-1', 'cred-1']]));
      (access.canAccess as jest.Mock).mockResolvedValue(false);

      await expect(service.inject({ ...request, dataMartId: 'dm-1' }, jest.fn())).rejects.toThrow(
        ForbiddenException
      );
      expect(sourceCredentialInjector.testValues).not.toHaveBeenCalled();
      expect(credentialStore.claimRotation).not.toHaveBeenCalled();
    });

    it('refuses a manifest with key parameters, such as a rotating token, without a Credential before the call', async () => {
      const { service, credentialInjector, credentialStore } = createService();
      const call = jest.fn();
      const { _credential_id: _omitted, ...withoutCredential } = config;

      const refusal = service.inject({ ...request, config: withoutCredential }, call);

      await expect(refusal).rejects.toBeInstanceOf(BusinessViolationException);
      await expect(refusal).rejects.toThrow('Select a Credential to load this list.');
      expect(credentialInjector.injectSecrets).not.toHaveBeenCalled();
      expect(credentialStore.claimRotation).not.toHaveBeenCalled();
      expect(call).not.toHaveBeenCalled();
    });

    it('without key parameters, previews without a Credential', async () => {
      const { service, sourceCredentials, credentialInjector, credentialStore } = createService();

      const injected = await service.inject(
        {
          connectorName: 'OpenApi',
          config: { _id: 'cfg-1', _secrets_id: 'old-1', AccountId: 'a-1' },
          context,
          manifest: keylessManifest,
        },
        async preview => preview
      );

      expect(injected.config).toEqual({ _id: 'cfg-1', AccountId: 'a-1' });
      expect(injected.credential).toBeUndefined();
      injected.onRotated({ [TOKEN]: 'new-1' });
      expect(sourceCredentials.resolveCredential).not.toHaveBeenCalled();
      expect(credentialInjector.injectSecrets).not.toHaveBeenCalled();
      expect(credentialStore.updateSecretFields).not.toHaveBeenCalled();
    });
  });
});
