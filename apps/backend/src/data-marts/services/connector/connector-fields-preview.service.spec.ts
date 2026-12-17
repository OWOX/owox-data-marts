const validateMock = jest.fn();
const fetchFieldsSchemaMock = jest.fn();
let sourceContext: unknown;

jest.mock('@owox/connectors', () => {
  // Sources take a context, not a config: parameters are registered on it by the source
  // constructor and validated there.
  class AbstractContext {
    constructor(
      public readonly data: {
        source: { name: string; config: Record<string, unknown> };
      }
    ) {}

    validate() {
      return validateMock();
    }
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

    fetchFieldsSchema(signal?: AbortSignal) {
      return fetchFieldsSchemaMock(signal);
    }
  }

  return {
    Connectors: {
      GoogleSheets: { GoogleSheetsSource },
    },
    Core: { AbstractContext, ConnectorConfigurationException, SourceConfigDto },
  };
});

import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  GatewayTimeoutException,
  InternalServerErrorException,
} from '@nestjs/common';
import { SourceCredentialUnavailableException } from '../../exceptions/source-credential-unavailable.exception';
import { AuthorizationContext } from '../../../idp';
import {
  ConnectorPreviewCredentialsService,
  type PreviewCredentialConfig,
  type PreviewCredentialRequest,
} from './connector-preview-credentials.service';
import { ConnectorFieldsPreviewService } from './connector-fields-preview.service';

describe(ConnectorFieldsPreviewService.name, () => {
  const context: AuthorizationContext = {
    projectId: 'project-1',
    userId: 'user-1',
    roles: ['editor'],
  };

  const createService = () => {
    const previewCredentials = {
      inject: jest
        .fn()
        .mockImplementation(
          (
            request: PreviewCredentialRequest,
            call: (preview: PreviewCredentialConfig) => Promise<unknown>
          ) => call({ config: { ...request.config, Token: 'cred' }, onRotated: jest.fn() })
        ),
    } as unknown as ConnectorPreviewCredentialsService;

    return {
      service: new ConnectorFieldsPreviewService(previewCredentials),
      previewCredentials,
    };
  };

  beforeEach(() => {
    jest.clearAllMocks();
    validateMock.mockReturnValue(undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns a successful mocked dynamic fields preview', async () => {
    const { service, previewCredentials } = createService();
    fetchFieldsSchemaMock.mockResolvedValue({
      sheet: {
        overview: 'Sheet columns',
        uniqueKeys: ['_owox_row_number'],
        uniqueKeysByDataLevel: { sheet: ['_owox_row_number'] },
        defaultFields: ['product', 'amount'],
        fields: {
          product: { type: 'STRING' },
          amount: { type: 'NUMBER' },
        },
      },
    });

    const result = await service.run(
      context,
      'GoogleSheets',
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
    // The source runs on the configuration inject passes to its call.
    expect(sourceContext).toMatchObject({
      data: { source: { config: { SpreadsheetId: 'sheet-1', Token: 'cred' } } },
    });
    expect(result).toEqual([
      expect.objectContaining({
        name: 'sheet',
        defaultFields: ['product', 'amount'],
        uniqueKeysByDataLevel: { sheet: ['_owox_row_number'] },
        fields: [
          expect.objectContaining({ name: 'product', type: 'STRING' }),
          expect.objectContaining({ name: 'amount', type: 'NUMBER' }),
        ],
      }),
    ]);
  });

  it('rejects connectors that do not support dynamic field preview', async () => {
    const { service } = createService();

    await expect(service.run(context, 'MissingConnector', {})).rejects.toThrow(
      "Connector 'MissingConnector' does not support dynamic field preview"
    );
  });

  it('maps provider failures to Bad Gateway', async () => {
    const { service } = createService();
    const providerError = Object.assign(new Error('upstream unavailable'), {
      name: 'HttpRequestException',
      statusCode: 503,
    });
    fetchFieldsSchemaMock.mockRejectedValue(providerError);

    await expect(service.run(context, 'GoogleSheets', {})).rejects.toThrow(BadGatewayException);
  });

  it('maps structured connector configuration failures to Bad Request', async () => {
    const { service } = createService();
    const { Core } = jest.requireMock('@owox/connectors') as {
      Core: { ConnectorConfigurationException: new (message: string) => Error };
    };
    const configurationError = new Core.ConnectorConfigurationException(
      "Range must use the selected sheet 'Data'"
    );
    const wrappedError = Object.assign(
      new Error(`Google Sheets request failed: ${configurationError.message}`),
      {
        name: 'HttpRequestException',
        cause: configurationError,
      }
    );
    fetchFieldsSchemaMock.mockRejectedValue(wrappedError);

    const preview = service.run(context, 'GoogleSheets', {});
    await expect(preview).rejects.toBeInstanceOf(BadRequestException);
    await expect(preview).rejects.toThrow(configurationError.message);
  });

  it('does not expose provider authentication failures as an application 401', async () => {
    const { service } = createService();
    const providerError = Object.assign(new Error('invalid_grant'), {
      name: 'HttpRequestException',
      statusCode: 401,
    });
    fetchFieldsSchemaMock.mockRejectedValue(providerError);

    const preview = service.run(context, 'GoogleSheets', {});
    await expect(preview).rejects.toBeInstanceOf(BadRequestException);
    await expect(preview).rejects.toThrow('Connector credentials are invalid or expired');
  });

  it('preserves the actionable provider message for access-denied failures', async () => {
    const { service } = createService();
    const providerError = Object.assign(
      new Error(
        'Google Sheets access denied: Share the spreadsheet with service-account@example.com.'
      ),
      { name: 'HttpRequestException', statusCode: 403 }
    );
    fetchFieldsSchemaMock.mockRejectedValue(providerError);

    const preview = service.run(context, 'GoogleSheets', {});
    await expect(preview).rejects.toBeInstanceOf(ForbiddenException);
    await expect(preview).rejects.toThrow(providerError.message);
  });

  it('maps unexpected backend failures to Internal Server Error', async () => {
    const { service } = createService();
    fetchFieldsSchemaMock.mockRejectedValue(new Error('unexpected mapper bug'));

    await expect(service.run(context, 'GoogleSheets', {})).rejects.toThrow(
      InternalServerErrorException
    );
  });

  it('a disabled bound Credential gives the run error, not a 500', async () => {
    const { service, previewCredentials } = createService();
    (previewCredentials.inject as jest.Mock).mockRejectedValue(
      new SourceCredentialUnavailableException('Credential "Acme" is disabled.')
    );

    await expect(service.run(context, 'GoogleSheets', {})).rejects.toBeInstanceOf(
      SourceCredentialUnavailableException
    );
  });

  it('bounds preview work with a backend timeout', async () => {
    jest.useFakeTimers();
    const { service } = createService();
    let previewSignal: AbortSignal | undefined;
    fetchFieldsSchemaMock.mockImplementation((signal: AbortSignal) => {
      previewSignal = signal;
      return new Promise(() => undefined);
    });

    const preview = service.run(context, 'GoogleSheets', {});
    const rejection = expect(preview).rejects.toThrow(GatewayTimeoutException);
    await jest.advanceTimersByTimeAsync(15_000);

    await rejection;
    expect(previewSignal?.aborted).toBe(true);
  });
});
