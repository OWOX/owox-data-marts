import { Logger } from '@nestjs/common';
import { Core } from '@owox/connectors';
import { BusinessViolationException } from '../../../common/exceptions/business-violation.exception';
import { customConnectorKeyModel } from '../../connector-types/custom-connector-key-model';
import type {
  ResolvedSourceCredential,
  SourceCredentialBindingService,
} from '../../connector-types/source-credential-binding.service';
import type { CredentialService } from '../../credentials/services/credential.service';
import { SourceCredentialBusyException } from '../../exceptions/source-credential-busy.exception';
import type { ConnectorSourceCredentialsService } from './connector-source-credentials.service';
import type { ConnectorService } from './connector.service';
import { SourceCredentialInjectorService } from './source-credential-injector.service';
import {
  bundledRotatesRefreshToken,
  customRotatesRefreshToken,
  type RotationLeaseOptions,
  SourceCredentialRotationLeaseService,
} from './source-credential-rotation-lease.service';

const { GENERATED_REFRESH_TOKEN_CREDENTIAL_FIELD: TOKEN } = Core;

const custom = (fields: Record<string, string>): ResolvedSourceCredential => ({
  credentialId: 'cred-1',
  definitionId: 'custom-connector',
  secret: { fields },
  publicMetadata: null,
});
/** Holds a token an earlier run rotated, so every call on it takes the lease. */
const rotated = (token: string) => custom({ RefreshToken: 'r-0', [TOKEN]: token });

const manifest = (authentication: Record<string, unknown>) => ({
  version: '1.0',
  name: 'Acme',
  baseUrl: 'https://api.acme.example',
  authentication,
  parameters: {
    ClientId: { requiredType: 'string', isRequired: true },
    ClientSecret: { requiredType: 'string', isRequired: true },
    RefreshToken: { requiredType: 'string', isRequired: true },
  },
  nodes: {
    items: {
      fields: { id: { type: 'string' } },
      uniqueKeys: ['id'],
      request: { method: 'GET', path: '/items' },
      recordSelector: { recordPath: [] },
    },
  },
});
const oauth2 = manifest({
  type: 'oauth2',
  tokenUrl: 'https://api.acme.example/token',
  clientId: '{{ parameters.ClientId }}',
  clientSecret: '{{ parameters.ClientSecret }}',
  refreshToken: '{{ parameters.RefreshToken }}',
  inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ auth.token }}' },
});
const basic = manifest({
  type: 'basic',
  username: '{{ parameters.ClientId }}',
  password: '{{ parameters.ClientSecret }}',
});

/** The predicates the callers pass: a custom connector by its manifest, a bundled one by its Credential. */
const customRotates = (m: Record<string, unknown>) => () =>
  customRotatesRefreshToken(customConnectorKeyModel(m));
const bundledRotates = (connectorName: string) => (credential: ResolvedSourceCredential) =>
  bundledRotatesRefreshToken(connectorName, credential);

describe('SourceCredentialRotationLeaseService', () => {
  const make = (rows: ResolvedSourceCredential[] = [rotated('r-0'), rotated('r-1')]) => {
    const sourceCredentials = {
      resolveCredential: jest.fn(),
      markConfigUsed: jest.fn(),
    };
    for (const row of rows) sourceCredentials.resolveCredential.mockResolvedValueOnce(row);
    const credentials = {
      claimRotation: jest.fn().mockResolvedValue('lease-1'),
      releaseRotation: jest.fn().mockResolvedValue(undefined),
      updateSecretFields: jest.fn().mockResolvedValue({ updated: true }),
      markRefreshTokenStatic: jest.fn(),
    };
    const injector = new SourceCredentialInjectorService(
      {} as ConnectorSourceCredentialsService,
      {} as ConnectorService,
      sourceCredentials as unknown as SourceCredentialBindingService,
      credentials as unknown as CredentialService
    );
    const lease = new SourceCredentialRotationLeaseService(
      sourceCredentials as unknown as SourceCredentialBindingService,
      injector,
      credentials as unknown as CredentialService
    );
    const notStored = jest.fn();
    const options = (
      overrides: Partial<RotationLeaseOptions<{ expected: Record<string, string> }>> = {}
    ): RotationLeaseOptions<{ expected: Record<string, string> }> => ({
      projectId: 'proj-1',
      credentialId: 'cred-1',
      rotates: () => true,
      values: credential => ({
        expected: { [TOKEN]: 'fields' in credential.secret ? credential.secret.fields[TOKEN] : '' },
      }),
      busy: () => new SourceCredentialBusyException(),
      notStored,
      ...overrides,
    });
    return { lease, sourceCredentials, credentials, notStored, options };
  };

  const flush = () => new Promise(resolve => setImmediate(resolve));

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('takes the lease', () => {
    it.each([
      [
        'a custom manifest with GeneratedRefreshToken',
        custom({ RefreshToken: 'r' }),
        customRotates(oauth2),
        true,
      ],
      ['a custom manifest without it', custom({ ClientSecret: 's' }), customRotates(basic), false],
      [
        'a bundled target with rotatesRefreshToken',
        { ...custom({ RefreshToken: 'r' }), definitionId: 'source:MicrosoftAds:oauth2' },
        bundledRotates('MicrosoftAds'),
        true,
      ],
      [
        'a bundled target without it',
        { ...custom({ AccessToken: 't' }), definitionId: 'source:FacebookMarketing:oauth2' },
        bundledRotates('FacebookMarketing'),
        false,
      ],
    ])('for %s', async (_name, row, rotates, leased) => {
      const { lease, credentials, options } = make([row, row]);
      const call = jest.fn(async () => 'ok');

      await lease.run(options({ rotates, values: () => ({ expected: {} }) }), call);

      expect(credentials.claimRotation).toHaveBeenCalledTimes(leased ? 1 : 0);
      expect(credentials.releaseRotation.mock.calls).toEqual(leased ? [['cred-1', 'lease-1']] : []);
      // A call that holds the lease is told so: it must run to its end.
      expect(call).toHaveBeenCalledWith({ expected: {} }, expect.any(Function), leased);
    });
  });

  it('takes the lease before it reads the Credential again, and builds the values from that read', async () => {
    const { lease, sourceCredentials, credentials, options } = make();
    const values = jest.fn(() => ({ expected: { [TOKEN]: 'r-1' } }));
    const call = jest.fn(async () => 'listed');

    await expect(lease.run(options({ values }), call)).resolves.toBe('listed');

    expect(sourceCredentials.resolveCredential.mock.calls).toEqual([
      ['proj-1', 'cred-1'],
      ['proj-1', 'cred-1'],
    ]);
    expect(credentials.claimRotation.mock.invocationCallOrder[0]).toBeLessThan(
      sourceCredentials.resolveCredential.mock.invocationCallOrder[1]
    );
    expect(values).toHaveBeenCalledWith(rotated('r-1'));
    expect(call).toHaveBeenCalledWith({ expected: { [TOKEN]: 'r-1' } }, expect.any(Function), true);
  });

  it('stores the rotated token on the event', async () => {
    const { lease, credentials, options } = make();
    let storedDuringCall = 0;

    await lease.run(options(), async (_values, onRotated) => {
      onRotated({ [TOKEN]: 'new-1', Other: 'dropped' });
      await flush();
      storedDuringCall = credentials.updateSecretFields.mock.calls.length;
    });

    expect(storedDuringCall).toBe(1);
    expect(credentials.updateSecretFields).toHaveBeenCalledWith(
      'cred-1',
      'proj-1',
      { [TOKEN]: 'new-1' },
      { [TOKEN]: 'r-1' }
    );
  });

  it('stores twice for two events, the second against the token the first stored', async () => {
    const { lease, credentials, notStored, options } = make();

    await lease.run(options(), async (_values, onRotated) => {
      onRotated({ [TOKEN]: 'new-1' });
      onRotated({ [TOKEN]: 'new-2' });
    });

    expect(credentials.updateSecretFields.mock.calls).toEqual([
      ['cred-1', 'proj-1', { [TOKEN]: 'new-1' }, { [TOKEN]: 'r-1' }],
      ['cred-1', 'proj-1', { [TOKEN]: 'new-2' }, { [TOKEN]: 'new-1' }],
    ]);
    expect(notStored).not.toHaveBeenCalled();
  });

  it('stores nothing for an event without a storable token', async () => {
    const { lease, credentials, notStored, options } = make();

    await lease.run(options(), async (_values, onRotated) => onRotated({ Other: 'x' }));

    expect(credentials.updateSecretFields).not.toHaveBeenCalled();
    expect(notStored).not.toHaveBeenCalled();
  });

  it('releases the lease only after the pending stores finish', async () => {
    const { lease, credentials, options } = make();
    let finishStore: (result: { updated: boolean }) => void = () => undefined;
    credentials.updateSecretFields.mockReturnValue(
      new Promise(resolve => {
        finishStore = resolve;
      })
    );

    const done = lease.run(options(), async (_values, onRotated) => {
      onRotated({ [TOKEN]: 'new-1' });
    });
    await flush();
    expect(credentials.updateSecretFields).toHaveBeenCalledTimes(1);
    expect(credentials.releaseRotation).not.toHaveBeenCalled();

    finishStore({ updated: true });
    await done;
    expect(credentials.releaseRotation).toHaveBeenCalledWith('cred-1', 'lease-1');
  });

  it.each([
    ['the Credential changed meanwhile', () => Promise.resolve({ updated: false })],
    ['the write throws', () => Promise.reject(new Error('db down'))],
  ])(
    'a store that fails because %s does not fail the call or show the token',
    async (_name, write) => {
      const { lease, credentials, notStored, options } = make();
      credentials.updateSecretFields.mockImplementationOnce(write);
      const logged = [
        jest.spyOn(Logger.prototype, 'error').mockImplementation(),
        jest.spyOn(Logger.prototype, 'warn').mockImplementation(),
      ];

      await expect(
        lease.run(options(), async (_values, onRotated) => {
          onRotated({ [TOKEN]: 'new-1' });
          onRotated({ [TOKEN]: 'new-2' });
          return 'listed';
        })
      ).resolves.toBe('listed');

      expect(notStored).toHaveBeenCalledTimes(1);
      expect(notStored).toHaveBeenCalledWith();
      // The failed store keeps the expected token, so the next one compares with the stored row.
      expect(credentials.updateSecretFields.mock.calls[1][3]).toEqual({ [TOKEN]: 'r-1' });
      expect(credentials.releaseRotation).toHaveBeenCalledWith('cred-1', 'lease-1');
      expect(JSON.stringify(logged.map(spy => spy.mock.calls))).not.toMatch(/new-1|new-2|r-1/);
    }
  );

  describe('releases the lease and marks nothing', () => {
    it('after the call', async () => {
      const { lease, sourceCredentials, credentials, options } = make();

      await lease.run(options(), async (_values, onRotated) => onRotated({ [TOKEN]: 'new-1' }));

      expect(credentials.releaseRotation).toHaveBeenCalledWith('cred-1', 'lease-1');
      expect(sourceCredentials.markConfigUsed).not.toHaveBeenCalled();
      expect(credentials.markRefreshTokenStatic).not.toHaveBeenCalled();
    });

    it('when the call fails, after the token it reported is stored', async () => {
      const { lease, credentials, options } = make();
      let finishStore: (result: { updated: boolean }) => void = () => undefined;
      credentials.updateSecretFields.mockReturnValue(
        new Promise(resolve => {
          finishStore = resolve;
        })
      );

      const done = expect(
        lease.run(options(), async (_values, onRotated) => {
          onRotated({ [TOKEN]: 'new-1' });
          throw new Error('runner crashed');
        })
      ).rejects.toThrow('runner crashed');
      await flush();
      expect(credentials.updateSecretFields).toHaveBeenCalledTimes(1);
      expect(credentials.releaseRotation).not.toHaveBeenCalled();

      finishStore({ updated: true });
      await done;
      expect(credentials.releaseRotation).toHaveBeenCalledWith('cred-1', 'lease-1');
    });

    it('when the not-stored report throws, and stores the later tokens', async () => {
      const { lease, credentials, options } = make();
      credentials.updateSecretFields.mockResolvedValueOnce({ updated: false });
      const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation();
      const notStored = () => {
        throw new Error('report failed');
      };

      await expect(
        lease.run(options({ notStored }), async (_values, onRotated) => {
          onRotated({ [TOKEN]: 'new-1' });
          onRotated({ [TOKEN]: 'new-2' });
          return 'listed';
        })
      ).resolves.toBe('listed');

      expect(credentials.updateSecretFields).toHaveBeenCalledTimes(2);
      expect(credentials.releaseRotation).toHaveBeenCalledWith('cred-1', 'lease-1');
      expect(logged).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(logged.mock.calls)).not.toMatch(/new-1|new-2|r-1/);
    });

    it('when the values cannot be built from the read under the lease', async () => {
      const { lease, credentials, options } = make();
      const call = jest.fn();
      const values = () => {
        throw new Error('no longer fits');
      };

      await expect(lease.run(options({ values }), call)).rejects.toThrow('no longer fits');

      expect(call).not.toHaveBeenCalled();
      expect(credentials.releaseRotation).toHaveBeenCalledWith('cred-1', 'lease-1');
    });
  });

  it("a lease another request keeps past 5 s throws the caller's busy error and runs nothing", async () => {
    jest.useFakeTimers();
    const { lease, credentials, options } = make();
    credentials.claimRotation.mockResolvedValue(null);
    const call = jest.fn();
    let refusal: unknown;

    void lease.run(options(), call).catch((error: unknown) => {
      refusal = error;
    });
    await jest.advanceTimersByTimeAsync(4_999);
    expect(refusal).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);

    expect(refusal).toBeInstanceOf(SourceCredentialBusyException);
    expect(refusal).toBeInstanceOf(BusinessViolationException);
    expect(refusal).toMatchObject({
      code: 'SOURCE_CREDENTIAL_BUSY',
      message: 'Another request is using this Credential. Try again in a moment.',
    });
    expect(call).not.toHaveBeenCalled();
    expect(credentials.releaseRotation).not.toHaveBeenCalled();
  });

  it('waits while another request keeps the lease, then runs once it is free', async () => {
    jest.useFakeTimers();
    const { lease, credentials, options } = make();
    credentials.claimRotation.mockResolvedValueOnce(null).mockResolvedValueOnce('lease-1');
    const call = jest.fn(async () => 'listed');

    const run = lease.run(options(), call);
    await jest.advanceTimersByTimeAsync(500);

    await expect(run).resolves.toBe('listed');
    expect(credentials.claimRotation).toHaveBeenCalledTimes(2);
    expect(call).toHaveBeenCalledTimes(1);
    expect(credentials.releaseRotation.mock.calls).toEqual([['cred-1', 'lease-1']]);
  });

  it('passes any other error from the Credential read through unchanged', async () => {
    const { lease, sourceCredentials, options } = make([]);
    const gone = new Error('Credential gone');
    sourceCredentials.resolveCredential.mockRejectedValue(gone);
    const busy = jest.fn(() => new SourceCredentialBusyException());

    await expect(lease.run(options({ busy }), jest.fn())).rejects.toBe(gone);
    expect(busy).not.toHaveBeenCalled();
  });
});
