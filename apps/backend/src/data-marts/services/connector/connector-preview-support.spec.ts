import { Logger } from '@nestjs/common';
import { createConnectorPreviewSource } from './connector-preview-support';

interface PreviewParameter {
  value?: unknown;
  items?: Record<string, { value?: unknown }>;
}

interface PreviewContext {
  getParameter(name: string): PreviewParameter | null;
  validate(): void;
}

// Runs the real @owox/connectors: both preview services mock it, which is how a raw
// configuration reaching the source went unnoticed.
describe('createConnectorPreviewSource', () => {
  it('gives the source its configuration in the shape a run gives it', () => {
    const source = createConnectorPreviewSource(
      'GoogleSheets',
      {
        AuthType: { service_account: { ServiceAccountKey: '{"client_email":"sa@example.com"}' } },
        SpreadsheetId: 'spreadsheet-id',
        SheetName: 'Sheet1',
      },
      new Logger('ConnectorPreviewSupportSpec')
    ) as unknown as { context: PreviewContext };

    const authType = source.context.getParameter('AuthType');
    expect(authType?.value).toBe('service_account');
    expect(authType?.items?.ServiceAccountKey?.value).toBe('{"client_email":"sa@example.com"}');
    expect(() => source.context.validate()).not.toThrow();
  });
});

describe('the preview context', () => {
  interface EventContext {
    updateCredentials(credentials: Record<string, unknown>): void;
    log(level: string, message: string): void;
  }
  const make = (onRotated?: (credentials: Record<string, unknown>) => void) => {
    const logger = { debug: jest.fn() } as unknown as Logger & { debug: jest.Mock };
    const source = createConnectorPreviewSource(
      'GoogleSheets',
      { SpreadsheetId: 'spreadsheet-id' },
      logger,
      onRotated
    ) as unknown as { context: EventContext };
    return { context: source.context, logger };
  };

  it('never logs a credentials event and sends it to the store', () => {
    const onRotated = jest.fn();
    const { context, logger } = make(onRotated);

    context.updateCredentials({ generated_refresh_token: 'rotated-secret' });

    expect(onRotated).toHaveBeenCalledWith({ generated_refresh_token: 'rotated-secret' });
    expect(JSON.stringify(logger.debug.mock.calls)).not.toContain('rotated-secret');
  });

  it('never logs a credentials event when nothing stores it', () => {
    const { context, logger } = make();

    expect(() =>
      context.updateCredentials({ generated_refresh_token: 'rotated-secret' })
    ).not.toThrow();
    expect(logger.debug).not.toHaveBeenCalled();
  });

  it('logs other events at debug level', () => {
    const onRotated = jest.fn();
    const { context, logger } = make(onRotated);

    context.log('info', 'listed 2 options');

    expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining('listed 2 options'));
    expect(onRotated).not.toHaveBeenCalled();
  });
});
