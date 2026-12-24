import { BadRequestException, ForbiddenException, Logger } from '@nestjs/common';
import { Core } from '@owox/connectors';
import { TestCustomConnectorOptionsCommand } from '../../dto/domain/test-custom-connector-options.command';
import { SourceCredentialBusyException } from '../../exceptions/source-credential-busy.exception';
import { SourceCredentialUnavailableException } from '../../exceptions/source-credential-unavailable.exception';
import { ROTATION_LEASE_BUSY } from '../../services/connector/source-credential-injector.service';
import { SourceCredentialRotationLeaseService } from '../../services/connector/source-credential-rotation-lease.service';
import { TestCustomConnectorOptionsService } from './test-custom-connector-options.service';

const { GENERATED_REFRESH_TOKEN_CREDENTIAL_FIELD } = Core;

const optionsFrom = {
  request: { method: 'GET', path: '/accounts' },
  recordSelector: { recordPath: ['data'] },
  value: '{{ record.id }}',
};

const manifest = {
  version: '1.0',
  name: 'BasicApi',
  baseUrl: 'https://api.example.com',
  authentication: {
    type: 'basic',
    username: '{{ parameters.User }}',
    password: '{{ parameters.Pass }}',
  },
  parameters: {
    User: { requiredType: 'string', isRequired: true, label: 'User' },
    Pass: { requiredType: 'string', isRequired: true, label: 'Pass' },
    Account: { requiredType: 'string', optionsFrom },
  },
  nodes: {
    items: {
      fields: { id: { type: 'string' } },
      uniqueKeys: ['id'],
      request: { method: 'GET', path: '/items' },
      recordSelector: { recordPath: [] },
    },
  },
};

const listed = { options: [{ value: 'a1', label: 'a1' }], truncated: false, dropped: 0 };

describe('TestCustomConnectorOptionsService', () => {
  const make = () => {
    const tests = { runFieldOptions: jest.fn().mockResolvedValue(listed) };
    const sourceCredentials = {
      checkConfigCredential: jest.fn().mockResolvedValue(undefined),
      resolveCredential: jest.fn().mockResolvedValue({ credentialId: 'cred-1' }),
    };
    const injector = {
      leaseRotation: jest.fn(
        async (credential: unknown): Promise<{ credential: unknown; leaseId?: string }> => ({
          credential,
        })
      ),
      testValues: jest.fn().mockReturnValue({
        parameters: { User: 'u', Pass: 'p' },
        keyParameters: ['User', 'Pass'],
        expected: { [GENERATED_REFRESH_TOKEN_CREDENTIAL_FIELD]: 'old' },
        values: ['u', 'p'],
      }),
    };
    const credentials = {
      updateSecretFields: jest.fn().mockResolvedValue({ updated: true }),
      releaseRotation: jest.fn().mockResolvedValue(undefined),
    };
    const service = new TestCustomConnectorOptionsService(
      tests as never,
      sourceCredentials as never,
      injector as never,
      new SourceCredentialRotationLeaseService(
        sourceCredentials as never,
        injector as never,
        credentials as never
      )
    );
    return { service, tests, sourceCredentials, injector, credentials };
  };

  const command = (
    configuration: Record<string, unknown> = {},
    options: { manifest?: Record<string, unknown>; selection?: string; credential?: boolean } = {}
  ) =>
    new TestCustomConnectorOptionsCommand(
      'proj-1',
      {
        manifest: options.manifest ?? manifest,
        field: 'Account',
        configuration,
        selection: options.selection,
      },
      options.credential === false
        ? undefined
        : { credentialId: 'cred-1', userId: 'user-1', roles: ['editor'] }
    );
  const typedOnly = (configuration: Record<string, unknown>) =>
    command(configuration, { credential: false });

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it('lists on typed values as they are when no Credential is chosen', async () => {
    const { service, tests, sourceCredentials, injector } = make();
    const signal = new AbortController().signal;

    const result = await service.run(typedOnly({ User: 'typed', Pass: 'typed' }), signal);

    expect(tests.runFieldOptions).toHaveBeenCalledWith({
      projectId: 'proj-1',
      manifest,
      field: 'Account',
      configuration: { User: 'typed', Pass: 'typed' },
      signal,
    });
    expect(result).toEqual(listed);
    expect(sourceCredentials.checkConfigCredential).not.toHaveBeenCalled();
    expect(injector.leaseRotation).not.toHaveBeenCalled();
  });

  it('refuses a manifest the parser refuses, before any list', async () => {
    const { service, tests } = make();
    const broken = {
      ...manifest,
      parameters: { Account: { requiredType: 'string', optionsFrom: [] } },
    };

    await expect(service.run(command({}, { manifest: broken, credential: false }))).rejects.toThrow(
      BadRequestException
    );
    expect(tests.runFieldOptions).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown field', { User: manifest.parameters.User, Pass: manifest.parameters.Pass }],
    [
      'a field without optionsFrom',
      { ...manifest.parameters, Account: { requiredType: 'string' } },
    ],
  ])('refuses %s with 400 before a lease or a list', async (_name, parameters) => {
    const { service, tests, sourceCredentials, injector } = make();

    const refusal = service.run(command({}, { manifest: { ...manifest, parameters } }));

    await expect(refusal).rejects.toBeInstanceOf(BadRequestException);
    await expect(refusal).rejects.toThrow(
      'Parameter "Account" does not list its values with optionsFrom'
    );
    expect(sourceCredentials.checkConfigCredential).not.toHaveBeenCalled();
    expect(injector.leaseRotation).not.toHaveBeenCalled();
    expect(tests.runFieldOptions).not.toHaveBeenCalled();
  });

  it('lists on the Credential values and returns what the child returned', async () => {
    const { service, tests, sourceCredentials, injector } = make();
    const signal = new AbortController().signal;
    tests.runFieldOptions.mockResolvedValue({ ...listed, truncated: true, dropped: 2 });

    const result = await service.run(command({ Region: 'eu' }), signal);

    expect(sourceCredentials.checkConfigCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'proj-1',
        userId: 'user-1',
        roles: ['editor'],
        credentialId: 'cred-1',
        connectorName: 'BasicApi',
        config: { Region: 'eu' },
      })
    );
    expect(injector.testValues).toHaveBeenCalledWith(
      'BasicApi',
      { Region: 'eu' },
      { ...manifest, nodes: {} },
      { credentialId: 'cred-1' }
    );
    expect(tests.runFieldOptions).toHaveBeenCalledWith({
      projectId: 'proj-1',
      manifest,
      field: 'Account',
      configuration: { Region: 'eu', User: 'u', Pass: 'p' },
      credential: {
        keyParameters: ['User', 'Pass'],
        values: ['u', 'p'],
        onRotated: expect.any(Function),
        leased: false,
      },
      signal,
    });
    expect(result).toEqual({ ...listed, truncated: true, dropped: 2 });
  });

  // Hosts and key parameters come from baseUrl, authentication and parameters, never from a node.
  it('fits the Credential on the hosts and keys of the draft, a half-written node aside', async () => {
    const { service, tests, sourceCredentials } = make();
    const halfWritten = {
      ...manifest,
      nodes: { items: { fields: { id: { type: 'string' } }, uniqueKeys: ['id'] } },
    };

    await expect(service.run(command({}, { manifest: halfWritten }))).resolves.toEqual(listed);

    expect(sourceCredentials.checkConfigCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        model: expect.objectContaining({
          allowedHosts: ['api.example.com'],
          keyParameters: ['User', 'Pass'],
        }),
      })
    );
    expect(tests.runFieldOptions).toHaveBeenCalledWith(
      expect.objectContaining({ manifest: halfWritten })
    );
  });

  it('refuses typed key parameters beside a Credential before any check or list', async () => {
    const { service, tests, sourceCredentials } = make();

    const refusal = service.run(command({ Pass: 'typed-pass' }));

    await expect(refusal).rejects.toBeInstanceOf(BadRequestException);
    await expect(refusal).rejects.toThrow('Remove Pass from the configuration.');
    expect(sourceCredentials.checkConfigCredential).not.toHaveBeenCalled();
    expect(tests.runFieldOptions).not.toHaveBeenCalled();
  });

  it('refuses a key parameter the option list misuses, before any check or list', async () => {
    const { service, tests, sourceCredentials } = make();
    const leaky = {
      ...manifest,
      parameters: {
        ...manifest.parameters,
        Account: {
          requiredType: 'string',
          optionsFrom: { ...optionsFrom, label: '{{ parameters.Pass }}' },
        },
      },
    };

    const refusal = service.run(command({}, { manifest: leaky }));

    await expect(refusal).rejects.toBeInstanceOf(BadRequestException);
    await expect(refusal).rejects.toThrow('Key parameter "Pass"');
    expect(sourceCredentials.checkConfigCredential).not.toHaveBeenCalled();
    expect(tests.runFieldOptions).not.toHaveBeenCalled();
  });

  it('lists although a node misuses a key parameter: the child reads no node', async () => {
    const { service, tests, sourceCredentials } = make();
    const leakyNode = {
      ...manifest,
      nodes: {
        items: {
          ...manifest.nodes.items,
          transformations: [{ type: 'add', field: 'label', value: '{{ parameters.Pass }}' }],
        },
      },
    };

    await expect(service.run(command({}, { manifest: leakyNode }))).resolves.toEqual(listed);

    const [{ model }] = sourceCredentials.checkConfigCredential.mock.calls[0] as [
      { model: { keyParameterMisuse: unknown[] } },
    ];
    expect(model.keyParameterMisuse).toEqual([]);
    expect(tests.runFieldOptions).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a refused USE', new ForbiddenException('You cannot use this Credential.')],
    [
      'a Credential that does not fit',
      new BadRequestException('This Credential cannot be used with this connector.'),
    ],
  ])('%s stops the list before any read, list or write', async (_name, refusal) => {
    const { service, tests, sourceCredentials, injector, credentials } = make();
    sourceCredentials.checkConfigCredential.mockRejectedValue(refusal);

    await expect(service.run(command())).rejects.toBe(refusal);

    expect(sourceCredentials.resolveCredential).not.toHaveBeenCalled();
    expect(injector.leaseRotation).not.toHaveBeenCalled();
    expect(tests.runFieldOptions).not.toHaveBeenCalled();
    expect(credentials.updateSecretFields).not.toHaveBeenCalled();
  });

  describe('a selective manifest', () => {
    const selective = {
      ...manifest,
      authentication: {
        type: 'selective',
        selectionParameter: 'AuthType',
        authenticators: {
          basic: {
            type: 'basic',
            username: '{{ parameters.User }}',
            password: '{{ parameters.Pass }}',
          },
          bearer: {
            type: 'bearer',
            inject: {
              into: 'header',
              name: 'Authorization',
              format: 'Bearer {{ parameters.Token }}',
            },
          },
        },
      },
      parameters: {
        ...manifest.parameters,
        AuthType: { requiredType: 'string', default: 'basic' },
        Token: { requiredType: 'string', attributes: ['SECRET'] },
      },
    };

    it('runs and fits the branch the builder sent when the configuration names none', async () => {
      const { service, tests, sourceCredentials } = make();

      await service.run(command({ Region: 'eu' }, { manifest: selective, selection: 'bearer' }));

      expect(sourceCredentials.checkConfigCredential).toHaveBeenCalledWith(
        expect.objectContaining({ config: { AuthType: 'bearer', Region: 'eu' } })
      );
      expect(tests.runFieldOptions).toHaveBeenCalledWith(
        expect.objectContaining({
          configuration: { AuthType: 'bearer', Region: 'eu', User: 'u', Pass: 'p' },
        })
      );
    });

    it('keeps the branch the configuration names', async () => {
      const { service, tests } = make();

      await service.run(
        command(
          { AuthType: 'basic' },
          { manifest: selective, selection: 'bearer', credential: false }
        )
      );

      expect(tests.runFieldOptions).toHaveBeenLastCalledWith(
        expect.objectContaining({ configuration: { AuthType: 'basic' } })
      );
    });
  });

  describe('the rotation lease', () => {
    const reread = { credentialId: 'cred-1', definitionId: 'custom-connector' };
    const oauth = {
      ...manifest,
      authentication: {
        type: 'oauth2',
        tokenUrl: 'https://oauth.example.com/token',
        clientId: '{{ parameters.User }}',
        clientSecret: '{{ parameters.Pass }}',
        refreshToken: '{{ parameters.Refresh }}',
        inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ auth.token }}' },
      },
      parameters: { ...manifest.parameters, Refresh: { requiredType: 'string' } },
    };
    const rotatesFor = async (made: ReturnType<typeof make>, m: Record<string, unknown>) => {
      await made.service.run(command({}, { manifest: m }));
      const [, , , rotates] = made.injector.leaseRotation.mock.calls[0] as unknown as [
        unknown,
        unknown,
        unknown,
        (credential: unknown) => boolean,
      ];
      return rotates(reread);
    };

    it('leases only a draft whose list can rotate the refresh token', async () => {
      await expect(rotatesFor(make(), manifest)).resolves.toBe(false);
      await expect(rotatesFor(make(), oauth)).resolves.toBe(true);
    });

    it('stores a rotated token on the event and releases the lease after the store', async () => {
      const made = make();
      made.injector.leaseRotation.mockResolvedValue({ credential: reread, leaseId: 'lease-1' });
      made.tests.runFieldOptions.mockImplementation(async args => {
        args.credential.onRotated({ [GENERATED_REFRESH_TOKEN_CREDENTIAL_FIELD]: 'new-token' });
        return listed;
      });

      await made.service.run(command({}, { manifest: oauth }));

      // The list holds the lease, so it runs to its end when the request closes.
      expect(made.tests.runFieldOptions).toHaveBeenCalledWith(
        expect.objectContaining({ credential: expect.objectContaining({ leased: true }) })
      );
      // At most 5 s, so the list still answers inside the web request's 30 s timeout.
      expect(made.injector.leaseRotation).toHaveBeenCalledWith(
        { credentialId: 'cred-1' },
        expect.any(Function),
        5_000,
        expect.any(Function)
      );
      expect(made.credentials.updateSecretFields).toHaveBeenCalledWith(
        'cred-1',
        'proj-1',
        { [GENERATED_REFRESH_TOKEN_CREDENTIAL_FIELD]: 'new-token' },
        { [GENERATED_REFRESH_TOKEN_CREDENTIAL_FIELD]: 'old' }
      );
      expect(made.credentials.releaseRotation).toHaveBeenCalledWith('cred-1', 'lease-1');
      expect(made.credentials.updateSecretFields.mock.invocationCallOrder[0]).toBeLessThan(
        made.credentials.releaseRotation.mock.invocationCallOrder[0]
      );
    });

    it('logs a rotated token it could not store, without the token', async () => {
      const made = make();
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      made.credentials.updateSecretFields.mockResolvedValue({ updated: false });
      made.tests.runFieldOptions.mockImplementation(async args => {
        args.credential.onRotated({ [GENERATED_REFRESH_TOKEN_CREDENTIAL_FIELD]: 'new-token' });
        return listed;
      });

      await expect(made.service.run(command({}, { manifest: oauth }))).resolves.toEqual(listed);

      expect(warn).toHaveBeenCalledWith(expect.stringContaining('cred-1'));
      expect(JSON.stringify(warn.mock.calls)).not.toContain('new-token');
    });

    it('a lease another request keeps past the wait answers with the lists busy code', async () => {
      const made = make();
      made.injector.leaseRotation.mockRejectedValue(
        new SourceCredentialUnavailableException(ROTATION_LEASE_BUSY)
      );

      const refusal = made.service.run(command());

      await expect(refusal).rejects.toBeInstanceOf(SourceCredentialBusyException);
      await expect(refusal).rejects.toMatchObject({ code: 'SOURCE_CREDENTIAL_BUSY' });
      expect(made.tests.runFieldOptions).not.toHaveBeenCalled();
    });

    it('releases the lease when the list fails', async () => {
      const made = make();
      made.injector.leaseRotation.mockResolvedValue({ credential: reread, leaseId: 'lease-1' });
      made.tests.runFieldOptions.mockRejectedValue(new Error('child crashed'));

      await expect(made.service.run(command())).rejects.toThrow('child crashed');

      expect(made.credentials.releaseRotation).toHaveBeenCalledWith('cred-1', 'lease-1');
    });
  });
});
