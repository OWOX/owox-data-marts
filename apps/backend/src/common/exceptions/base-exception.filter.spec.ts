import { ArgumentsHost } from '@nestjs/common';
import { SourceCredentialBusyException } from '../../data-marts/exceptions/source-credential-busy.exception';
import { BaseExceptionFilter } from './base-exception.filter';
import { BusinessViolationException } from './business-violation.exception';
import { ConcurrencyLimitExceededException } from './concurrency-limit-exceeded.exception';

describe('BaseExceptionFilter', () => {
  const createHost = () => {
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const host = {
      switchToHttp: () => ({
        getResponse: () => response,
        getRequest: () => ({ url: '/api/plugins/gallery' }),
      }),
    } as unknown as ArgumentsHost;

    return { host, response };
  };

  it('serializes the error code when the exception carries one', () => {
    const { host, response } = createHost();

    new BaseExceptionFilter().catch(
      new BusinessViolationException(
        'Plugin is temporarily unavailable',
        { pluginId: 'p1' },
        'PLUGIN_SUSPENDED'
      ),
      host
    );

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 400,
        path: '/api/plugins/gallery',
        message: 'Plugin is temporarily unavailable',
        code: 'PLUGIN_SUSPENDED',
        errorDetails: { pluginId: 'p1' },
      })
    );
  });

  // The web retries a value list once on these codes, so they must reach it as a 400 body code.
  it.each([
    [new SourceCredentialBusyException(), 'SOURCE_CREDENTIAL_BUSY'],
    [
      new ConcurrencyLimitExceededException(
        'This project already has 3 connector tests running.',
        { scope: 'project', limit: 3, retryAfterSeconds: 60 },
        'CONNECTOR_TEST_CONCURRENCY_LIMIT'
      ),
      'CONNECTOR_TEST_CONCURRENCY_LIMIT',
    ],
  ])('answers a list refusal with 400 and the code %#', (exception, code) => {
    const { host, response } = createHost();

    new BaseExceptionFilter().catch(exception, host);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 400, code, message: exception.message })
    );
  });

  it('omits the code key entirely for exceptions that do not set one', () => {
    const { host, response } = createHost();

    new BaseExceptionFilter().catch(new BusinessViolationException('Something went wrong'), host);

    const [body] = response.json.mock.calls[0] as [Record<string, unknown>];
    expect(body).not.toHaveProperty('code');
    expect(body.message).toBe('Something went wrong');
  });
});
