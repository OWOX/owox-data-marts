const fetchFieldOptionsMock = jest.fn();
/** The retry budget switch of the source, as the list starts. */
let shortRetriesAtList: unknown;
/** The context of the last source built, to emit events from inside a list. */
let sourceContext: { emit(event: { toJSON(): unknown }): void };

jest.mock('@owox/connectors', () => {
  // A source reads its parameters through a context, not a config object. The stub carries
  // the same shape the real AbstractContext exposes to a preview: the source config, a
  // validate() that must never run here, and the emit() the support module replaces.
  class AbstractContext {
    sourceConfig: Record<string, unknown>;

    constructor(init: { source?: { config?: Record<string, unknown> } }) {
      this.sourceConfig = init?.source?.config ?? {};
    }

    validate() {
      throw new Error('validate must not be called for a field options preview');
    }

    emit() {}
  }

  class ConnectorConfigurationException extends Error {}

  // Passes the configuration through: the conversion it stands in for is covered against
  // the real package in connector-preview-support.spec.ts.
  class SourceConfigDto {
    readonly config: Record<string, unknown>;
    constructor({ config }: { config: Record<string, unknown> }) {
      this.config = config;
    }
  }

  class GoogleSheetsSource {
    constructor(public readonly context: AbstractContext) {
      sourceContext = context;
    }

    fetchFieldOptions(field: string, signal?: AbortSignal) {
      shortRetriesAtList = (this as { shortRetries?: unknown }).shortRetries;
      return fetchFieldOptionsMock(field, signal);
    }
  }

  class OpenHolidaysSource {
    constructor(public readonly context: AbstractContext) {}
  }

  return {
    Connectors: {
      GoogleSheets: { GoogleSheetsSource },
      OpenHolidays: { OpenHolidaysSource },
    },
    Core: { AbstractContext, ConnectorConfigurationException, SourceConfigDto },
  };
});

import {
  BadGatewayException,
  Logger,
  BadRequestException,
  ForbiddenException,
  GatewayTimeoutException,
  InternalServerErrorException,
} from '@nestjs/common';
import { ConcurrencyLimitExceededException } from '../../../common/exceptions/concurrency-limit-exceeded.exception';
import { SourceCredentialBusyException } from '../../exceptions/source-credential-busy.exception';
import { SourceCredentialUnavailableException } from '../../exceptions/source-credential-unavailable.exception';
import { AuthorizationContext } from '../../../idp';
import {
  ConnectorPreviewCredentialsService,
  type PreviewCredentialConfig,
  type PreviewCredentialRequest,
} from './connector-preview-credentials.service';
import { ConnectorService } from './connector.service';
import { ConnectorDefinitionService } from './connector-definition.service';
import { ConnectorTestService } from './connector-test.service';
import { DataMartService } from '../data-mart.service';
import { ConnectorFieldOptionsPreviewService } from './connector-field-options-preview.service';

describe(ConnectorFieldOptionsPreviewService.name, () => {
  const context: AuthorizationContext = {
    projectId: 'project-1',
    userId: 'user-1',
    roles: ['editor'],
  };

  const onRotated = jest.fn();
  const manifest = { name: 'AcmeApi', parameters: { AccountId: { optionsFrom: {} } } };
  const credential = { keyParameters: ['Token'], values: ['secret-token'], onRotated };
  const createService = (
    inject: jest.Mock = jest
      .fn()
      .mockImplementation(
        (
          request: PreviewCredentialRequest,
          call: (preview: PreviewCredentialConfig) => Promise<unknown>
        ) => call({ config: request.config, onRotated, credential })
      )
  ) => {
    const previewCredentials = { inject } as unknown as ConnectorPreviewCredentialsService;
    const connectorService = {
      getConnectorSpecification: jest.fn().mockResolvedValue([
        { name: 'SheetName', attributes: ['DYNAMIC_OPTIONS'] },
        { name: 'Range', attributes: ['ADVANCED'] },
      ]),
      getSpecificationFromManifest: jest.fn().mockReturnValue([
        { name: 'AccountId', attributes: ['DYNAMIC_OPTIONS', 'MULTIPLE'] },
        { name: 'Token', attributes: ['SECRET'] },
      ]),
    };
    const definitions = {
      tryResolveManifest: jest
        .fn()
        .mockImplementation((_projectId: string, name: string) =>
          Promise.resolve(name === 'AcmeApi' ? manifest : null)
        ),
    };
    const connectorTest = {
      runFieldOptions: jest.fn().mockResolvedValue({
        options: [{ value: 'a-1', label: 'Account 1' }],
        truncated: true,
        dropped: 2,
      }),
    };
    const dataMarts = {
      findByIdsAndProjectIdForSourceLookup: jest.fn().mockResolvedValue([]),
    };

    return {
      service: new ConnectorFieldOptionsPreviewService(
        previewCredentials,
        connectorService as unknown as ConnectorService,
        definitions as unknown as ConnectorDefinitionService,
        connectorTest as unknown as ConnectorTestService,
        dataMarts as unknown as DataMartService
      ),
      previewCredentials,
      connectorService,
      definitions,
      connectorTest,
      dataMarts,
    };
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns the options resolved by the connector without validating the whole configuration', async () => {
    const { service, previewCredentials } = createService();
    fetchFieldOptionsMock.mockResolvedValue([
      { value: 'Summary', label: 'Summary' },
      { value: 'Data', label: 'Data' },
    ]);

    const result = await service.run(
      context,
      'GoogleSheets',
      'SheetName',
      {
        SpreadsheetId: 'sheet-1',
      },
      'dm-1'
    );

    expect(previewCredentials.inject).toHaveBeenCalledWith(
      {
        connectorName: 'GoogleSheets',
        config: { SpreadsheetId: 'sheet-1' },
        context,
        dataMartId: 'dm-1',
      },
      expect.any(Function)
    );
    expect(fetchFieldOptionsMock).toHaveBeenCalledWith('SheetName', expect.any(AbortSignal));
    expect(result).toEqual({
      options: [
        { value: 'Summary', label: 'Summary' },
        { value: 'Data', label: 'Data' },
      ],
      truncated: false,
    });
  });

  it('lists a bundled source with the short retry budget of a test run', async () => {
    const { service } = createService();
    fetchFieldOptionsMock.mockResolvedValue([]);
    shortRetriesAtList = undefined;

    await service.run(context, 'GoogleSheets', 'SheetName', { SpreadsheetId: 'sheet-1' });

    expect(shortRetriesAtList).toBe(true);
    expect(process.env.OW_TEST).toBeUndefined();
  });

  it('lists inside the inject call, so a leased Credential stays leased until the list ends', async () => {
    const steps: string[] = [];
    const { service } = createService(
      jest.fn(
        async (
          request: PreviewCredentialRequest,
          call: (preview: PreviewCredentialConfig) => Promise<unknown>
        ) => {
          steps.push('leased');
          const result = await call({ config: { ...request.config, Token: 'cred' }, onRotated });
          steps.push('released');
          return result;
        }
      )
    );
    fetchFieldOptionsMock.mockImplementation(() => {
      steps.push('listed');
      return Promise.resolve([{ value: 'Data', label: 'Data' }]);
    });

    await service.run(context, 'GoogleSheets', 'SheetName', { SpreadsheetId: 'sheet-1' });

    expect(steps).toEqual(['leased', 'listed', 'released']);
    expect((sourceContext as unknown as { sourceConfig: unknown }).sourceConfig).toEqual({
      SpreadsheetId: 'sheet-1',
      Token: 'cred',
    });
  });

  it('sends a credentials event to the store of inject and never logs it', async () => {
    const { service } = createService();
    const debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    fetchFieldOptionsMock.mockImplementation(() => {
      sourceContext.emit({
        toJSON: () => ({
          type: 'CREDENTIALS',
          credentials: { generated_refresh_token: 'rotated-1' },
        }),
      });
      sourceContext.emit({ toJSON: () => ({ type: 'LOG', level: 'info', message: 'listed' }) });
      return Promise.resolve([{ value: 'Data', label: 'Data' }]);
    });

    await service.run(context, 'GoogleSheets', 'SheetName', {});

    expect(onRotated).toHaveBeenCalledWith({ generated_refresh_token: 'rotated-1' });
    expect(JSON.stringify(debug.mock.calls)).not.toContain('rotated-1');
    expect(debug).toHaveBeenCalledWith(expect.stringContaining('listed'));
    debug.mockRestore();
  });

  it('a disabled bound Credential gives the run error, not a 500', async () => {
    const inject = jest
      .fn()
      .mockRejectedValue(
        new SourceCredentialUnavailableException('Credential "Acme" is disabled.')
      );
    const { service } = createService(inject);

    await expect(service.run(context, 'GoogleSheets', 'SheetName', {})).rejects.toBeInstanceOf(
      SourceCredentialUnavailableException
    );
  });

  it('rejects connectors that do not support dynamic field options', async () => {
    const { service } = createService();

    await expect(service.run(context, 'OpenHolidays', 'Country', {})).rejects.toThrow(
      "Connector 'OpenHolidays' does not support dynamic field options"
    );
    await expect(service.run(context, 'MissingConnector', 'Country', {})).rejects.toThrow(
      BadRequestException
    );
  });

  it('rejects a field the specification does not declare with DYNAMIC_OPTIONS before touching the source', async () => {
    const { service, previewCredentials } = createService();

    const preview = service.run(context, 'GoogleSheets', 'Range', {});
    await expect(preview).rejects.toBeInstanceOf(BadRequestException);
    await expect(preview).rejects.toThrow("Field 'Range' does not provide dynamic options");
    await expect(service.run(context, 'GoogleSheets', 'Unknown', {})).rejects.toThrow(
      "Field 'Unknown' does not provide dynamic options"
    );
    expect(previewCredentials.inject).not.toHaveBeenCalled();
    expect(fetchFieldOptionsMock).not.toHaveBeenCalled();
  });

  it('maps connector configuration failures to Bad Request', async () => {
    const { service } = createService();
    const { Core } = jest.requireMock('@owox/connectors') as {
      Core: { ConnectorConfigurationException: new (message: string) => Error };
    };
    fetchFieldOptionsMock.mockRejectedValue(
      Object.assign(new Error('Google Sheets request failed'), {
        name: 'HttpRequestException',
        cause: new Core.ConnectorConfigurationException(
          "Parameter 'AuthType.ClientSecret' is required but was not provided"
        ),
      })
    );

    await expect(service.run(context, 'GoogleSheets', 'SheetName', {})).rejects.toBeInstanceOf(
      BadRequestException
    );
  });

  it('passes credential access failures through unchanged', async () => {
    const { service } = createService(
      jest.fn().mockRejectedValue(new ForbiddenException('The selected credentials cannot be used'))
    );

    await expect(service.run(context, 'GoogleSheets', 'SheetName', {})).rejects.toThrow(
      ForbiddenException
    );
    expect(fetchFieldOptionsMock).not.toHaveBeenCalled();
  });

  it('does not expose provider authentication failures as an application 401', async () => {
    const { service } = createService();
    fetchFieldOptionsMock.mockRejectedValue(
      Object.assign(new Error('invalid_grant'), { name: 'HttpRequestException', statusCode: 401 })
    );

    const preview = service.run(context, 'GoogleSheets', 'SheetName', {});
    await expect(preview).rejects.toBeInstanceOf(BadRequestException);
    await expect(preview).rejects.toThrow('Connector credentials are invalid or expired');
  });

  it('maps provider outages to Bad Gateway and unexpected failures to Internal Server Error', async () => {
    const { service } = createService();
    fetchFieldOptionsMock.mockRejectedValueOnce(
      Object.assign(new Error('upstream unavailable'), {
        name: 'HttpRequestException',
        statusCode: 503,
      })
    );
    await expect(service.run(context, 'GoogleSheets', 'SheetName', {})).rejects.toThrow(
      BadGatewayException
    );

    fetchFieldOptionsMock.mockRejectedValueOnce(new Error('unexpected mapper bug'));
    await expect(service.run(context, 'GoogleSheets', 'SheetName', {})).rejects.toThrow(
      InternalServerErrorException
    );
  });

  it('keeps an https link of an option and drops any other link without failing the list', async () => {
    const { service } = createService();
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    fetchFieldOptionsMock.mockResolvedValue([
      {
        value: 'Summary',
        label: 'Summary',
        url: 'https://docs.google.com/spreadsheets/d/a/edit#gid=0',
      },
      { value: 'Data', label: 'Data', url: 'javascript:alert(1)' },
      { value: 'Plan', label: 'Plan', url: 'http://example.com' },
      { value: 'Notes', label: 'Notes', url: 42 },
    ]);

    await expect(service.run(context, 'GoogleSheets', 'SheetName', {})).resolves.toEqual({
      options: [
        {
          value: 'Summary',
          label: 'Summary',
          url: 'https://docs.google.com/spreadsheets/d/a/edit#gid=0',
        },
        { value: 'Data', label: 'Data' },
        { value: 'Plan', label: 'Plan' },
        { value: 'Notes', label: 'Notes' },
      ],
      truncated: false,
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      "Connector 'GoogleSheets' returned 3 'SheetName' option link(s) that are not https URLs; they were dropped"
    );
    warn.mockRestore();
  });

  it('logs nothing when every option link is kept or absent', async () => {
    const { service } = createService();
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    fetchFieldOptionsMock.mockResolvedValue([
      {
        value: 'Summary',
        label: 'Summary',
        url: 'https://docs.google.com/spreadsheets/d/a/edit#gid=0',
      },
      { value: 'Data', label: 'Data' },
    ]);

    await service.run(context, 'GoogleSheets', 'SheetName', {});

    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('maps a malformed connector response to Bad Gateway without schema details', async () => {
    const { service } = createService();
    fetchFieldOptionsMock.mockResolvedValue([{ value: 1 }]);

    const preview = service.run(context, 'GoogleSheets', 'SheetName', {});
    await expect(preview).rejects.toBeInstanceOf(BadGatewayException);
    await expect(preview).rejects.toThrow(
      'The connector returned an option list that is not valid.'
    );
  });

  it('bounds the lookup with the backend preview timeout', async () => {
    jest.useFakeTimers();
    const { service } = createService();
    let previewSignal: AbortSignal | undefined;
    fetchFieldOptionsMock.mockImplementation((_field: string, signal: AbortSignal) => {
      previewSignal = signal;
      return new Promise(() => undefined);
    });

    const preview = service.run(context, 'GoogleSheets', 'SheetName', {});
    const rejection = expect(preview).rejects.toThrow(GatewayTimeoutException);
    await jest.advanceTimersByTimeAsync(15_000);

    await rejection;
    expect(previewSignal?.aborted).toBe(true);
  });

  it('keeps the truncated mark of a bundled result and reads its option links', async () => {
    const { service, connectorTest, definitions } = createService();
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    fetchFieldOptionsMock.mockResolvedValue({
      options: [
        { value: 'Summary', label: 'Summary' },
        { value: 'Data', label: 'Data', url: 'http://example.com' },
      ],
      truncated: true,
    });

    await expect(service.run(context, 'GoogleSheets', 'SheetName', {})).resolves.toEqual({
      options: [
        { value: 'Summary', label: 'Summary' },
        { value: 'Data', label: 'Data' },
      ],
      truncated: true,
    });
    expect(warn).toHaveBeenCalledWith(
      "Connector 'GoogleSheets' returned 1 'SheetName' option link(s) that are not https URLs; they were dropped"
    );
    expect(connectorTest.runFieldOptions).not.toHaveBeenCalled();
    expect(definitions.tryResolveManifest).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('refuses an empty field before a lease or a test slot', async () => {
    const { service, previewCredentials, connectorTest, definitions } = createService();

    const preview = service.run(context, 'AcmeApi', '', {});
    await expect(preview).rejects.toBeInstanceOf(BadRequestException);
    expect(definitions.tryResolveManifest).not.toHaveBeenCalled();
    expect(previewCredentials.inject).not.toHaveBeenCalled();
    expect(connectorTest.runFieldOptions).not.toHaveBeenCalled();
  });

  describe('a custom connector', () => {
    it('routes a custom connector to the child with the resolved manifest', async () => {
      const { service, previewCredentials, connectorTest, definitions } = createService();
      const signal = new AbortController().signal;

      const result = await service.run(
        context,
        'AcmeApi',
        'AccountId',
        { _credential_id: 'cred-1', Region: 'eu' },
        undefined,
        3,
        signal
      );

      expect(definitions.tryResolveManifest).toHaveBeenCalledWith('project-1', 'AcmeApi', 3);
      expect(previewCredentials.inject).toHaveBeenCalledWith(
        {
          connectorName: 'AcmeApi',
          config: { _credential_id: 'cred-1', Region: 'eu' },
          context,
          dataMartId: undefined,
          manifest,
        },
        expect.any(Function)
      );
      expect(connectorTest.runFieldOptions).toHaveBeenCalledWith({
        projectId: 'project-1',
        manifest,
        field: 'AccountId',
        configuration: { _credential_id: 'cred-1', Region: 'eu' },
        credential,
        signal,
      });
      expect(result).toEqual({ options: [{ value: 'a-1', label: 'Account 1' }], truncated: true });
      expect(fetchFieldOptionsMock).not.toHaveBeenCalled();
    });

    it('uses the given version and does not read the Data Mart', async () => {
      const { service, definitions, dataMarts } = createService();

      await service.run(context, 'AcmeApi', 'AccountId', {}, 'dm-1', 3);

      expect(definitions.tryResolveManifest).toHaveBeenCalledWith('project-1', 'AcmeApi', 3);
      expect(dataMarts.findByIdsAndProjectIdForSourceLookup).not.toHaveBeenCalled();
    });

    it("uses the version pinned in the bound Data Mart of the caller's project", async () => {
      const { service, definitions, dataMarts } = createService();
      dataMarts.findByIdsAndProjectIdForSourceLookup.mockResolvedValue([
        { id: 'dm-1', definition: { connector: { source: { name: 'AcmeApi', version: 2 } } } },
      ]);

      await service.run(context, 'AcmeApi', 'AccountId', {}, 'dm-1');

      expect(dataMarts.findByIdsAndProjectIdForSourceLookup).toHaveBeenCalledWith(
        ['dm-1'],
        'project-1'
      );
      expect(definitions.tryResolveManifest).toHaveBeenCalledWith('project-1', 'AcmeApi', 2);
    });

    it.each([
      { name: 'no Data Mart', dataMartId: undefined, found: [] },
      { name: 'a Data Mart of another project', dataMartId: 'dm-other', found: [] },
      {
        name: 'a Data Mart of another connector',
        dataMartId: 'dm-1',
        found: [{ id: 'dm-1', definition: { connector: { source: { name: 'X', version: 2 } } } }],
      },
      {
        name: 'an unpinned Data Mart',
        dataMartId: 'dm-1',
        found: [{ id: 'dm-1', definition: { connector: { source: { name: 'AcmeApi' } } } }],
      },
    ])('uses the active version with $name', async ({ dataMartId, found }) => {
      const { service, definitions, dataMarts } = createService();
      dataMarts.findByIdsAndProjectIdForSourceLookup.mockResolvedValue(found);

      await service.run(context, 'AcmeApi', 'AccountId', {}, dataMartId);

      if (dataMartId) {
        // The lookup is scoped to the caller's project.
        expect(dataMarts.findByIdsAndProjectIdForSourceLookup).toHaveBeenCalledWith(
          [dataMartId],
          'project-1'
        );
      }
      expect(definitions.tryResolveManifest).toHaveBeenCalledWith(
        'project-1',
        'AcmeApi',
        undefined
      );
    });

    it('checks DYNAMIC_OPTIONS in the specification of the resolved manifest', async () => {
      const { service, connectorService, previewCredentials, connectorTest } = createService();

      const preview = service.run(context, 'AcmeApi', 'Token', {});
      await expect(preview).rejects.toBeInstanceOf(BadRequestException);
      await expect(preview).rejects.toThrow("Field 'Token' does not provide dynamic options");
      expect(connectorService.getSpecificationFromManifest).toHaveBeenCalledWith(manifest);
      expect(connectorService.getConnectorSpecification).not.toHaveBeenCalled();
      expect(previewCredentials.inject).not.toHaveBeenCalled();
      expect(connectorTest.runFieldOptions).not.toHaveBeenCalled();
    });

    it.each([
      {
        name: 'the slot limit',
        error: new ConcurrencyLimitExceededException(
          'Too many tests',
          undefined,
          'CONNECTOR_TEST_CONCURRENCY_LIMIT'
        ),
        code: 'CONNECTOR_TEST_CONCURRENCY_LIMIT',
      },
      {
        name: 'a busy lease',
        error: new SourceCredentialBusyException(),
        code: 'SOURCE_CREDENTIAL_BUSY',
      },
    ])('passes $name in the run phase through with its code', async ({ error, code }) => {
      const { service, connectorTest } = createService();
      connectorTest.runFieldOptions.mockRejectedValue(error);

      const preview = service.run(context, 'AcmeApi', 'AccountId', {});
      await expect(preview).rejects.toBe(error);
      await expect(preview).rejects.toMatchObject({ code });
    });

    it('passes a child failure through as Bad Gateway with its masked reason', async () => {
      const { service, connectorTest } = createService();
      connectorTest.runFieldOptions.mockRejectedValue(
        new BadGatewayException('Request failed for token ***')
      );

      const preview = service.run(context, 'AcmeApi', 'AccountId', {});
      await expect(preview).rejects.toBeInstanceOf(BadGatewayException);
      await expect(preview).rejects.toThrow('Request failed for token ***');
    });

    it('refuses a name that is neither bundled nor custom', async () => {
      const { service, previewCredentials } = createService();

      await expect(service.run(context, 'Unknown', 'AccountId', {})).rejects.toThrow(
        "Connector 'Unknown' does not support dynamic field options"
      );
      expect(previewCredentials.inject).not.toHaveBeenCalled();
    });
  });

  it('passes a busy lease in the run phase of a bundled list through with its code', async () => {
    const { service } = createService();
    const error = new SourceCredentialBusyException();
    fetchFieldOptionsMock.mockRejectedValue(error);

    await expect(service.run(context, 'GoogleSheets', 'SheetName', {})).rejects.toBe(error);
  });
});
