import { BadRequestException } from '@nestjs/common';
import type { DataStorage } from '../../../entities/data-storage.entity';
import { DatabricksAuthMethod } from '../enums/databricks-auth-method.enum';
import { DATABRICKS_WORKSPACE_HOST_MESSAGE } from '../schemas/databricks-config.schema';
import { DatabricksStorageResourceBrowser } from './databricks-storage-resource-browser.service';

const HOST = 'adb-1.2.azuredatabricks.net';
const credentials = { authMethod: DatabricksAuthMethod.PERSONAL_ACCESS_TOKEN, token: 'tok' };

function page(warehouses: unknown[], nextPageToken?: string) {
  return {
    ok: true,
    status: 200,
    json: () => Promise.resolve({ warehouses, next_page_token: nextPageToken }),
  };
}

function warehouse(id: string, name = id, state = 'RUNNING', path: string | null = null) {
  return {
    id,
    name,
    state,
    odbc_params: { path: path ?? `/sql/1.0/warehouses/${id}` },
  };
}

describe('DatabricksStorageResourceBrowser', () => {
  const resolve = jest.fn();
  const fetchMock = jest.fn();
  const originalFetch = global.fetch;
  const browser = new DatabricksStorageResourceBrowser({ resolve } as never);

  beforeEach(() => {
    jest.resetAllMocks();
    global.fetch = fetchMock as never;
  });
  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('lists the SQL warehouses of the given host with the given token', async () => {
    fetchMock.mockResolvedValue(page([warehouse('w1', 'Analytics')]));

    const result = await browser.listWarehouses({} as DataStorage, HOST, credentials);

    expect(result).toEqual([{ id: 'w1', name: 'Analytics', httpPath: '/sql/1.0/warehouses/w1' }]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://${HOST}/api/2.0/sql/warehouses`);
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(init.redirect).toBe('error');
    expect(resolve).not.toHaveBeenCalled();
  });

  it('follows next_page_token', async () => {
    fetchMock
      .mockResolvedValueOnce(page([warehouse('a')], 'p2'))
      .mockResolvedValueOnce(page([warehouse('b')]));

    const result = await browser.listWarehouses({} as DataStorage, HOST, credentials);

    expect(result.map(w => w.id)).toEqual(['a', 'b']);
    expect(fetchMock.mock.calls[1][0]).toContain('page_token=p2');
  });

  it('stops after 20 pages', async () => {
    fetchMock.mockResolvedValue(page([warehouse('a')], 'more'));

    await browser.listWarehouses({} as DataStorage, HOST, credentials);

    expect(fetchMock).toHaveBeenCalledTimes(20);
  });

  it('drops deleted warehouses and warehouses without a path', async () => {
    fetchMock.mockResolvedValue(
      page([
        warehouse('ok'),
        warehouse('d1', 'd1', 'DELETING'),
        warehouse('d2', 'd2', 'DELETED'),
        { id: 'nopath', name: 'nopath', state: 'RUNNING' },
      ])
    );

    const result = await browser.listWarehouses({} as DataStorage, HOST, credentials);

    expect(result.map(w => w.id)).toEqual(['ok']);
  });

  it('sorts the warehouses by name without case', async () => {
    fetchMock.mockResolvedValue(
      page([warehouse('1', 'b'), warehouse('2', 'A'), warehouse('3', 'c')])
    );

    const result = await browser.listWarehouses({} as DataStorage, HOST, credentials);

    expect(result.map(w => w.name)).toEqual(['A', 'b', 'c']);
  });

  it('uses the saved host and key without arguments', async () => {
    const storage = { config: { host: 'dbc-1.cloud.databricks.com' } } as DataStorage;
    resolve.mockResolvedValue(credentials);
    fetchMock.mockResolvedValue(page([]));

    await browser.listWarehouses(storage);

    expect(resolve).toHaveBeenCalledWith(storage);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://dbc-1.cloud.databricks.com/api/2.0/sql/warehouses'
    );
  });

  it('refuses a host outside the Databricks domains', async () => {
    const expected = new BadRequestException(DATABRICKS_WORKSPACE_HOST_MESSAGE);
    await expect(
      browser.listWarehouses({} as DataStorage, 'evil.example.com', credentials)
    ).rejects.toThrow(expected);
    await expect(
      browser.listWarehouses({ config: { host: 'evil.example.com' } } as DataStorage)
    ).rejects.toThrow(expected);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not pass on the text of a fetch error that quotes the token', async () => {
    fetchMock.mockRejectedValue(
      new TypeError('Headers.append: "Bearer tok\n" is an invalid header value.')
    );

    const error = await browser
      .listWarehouses({} as DataStorage, HOST, credentials)
      .catch((e: unknown) => e as Error);

    expect(error.message).not.toContain('tok');
    expect(error.message).toBe('Databricks did not answer.');
  });

  it('names the cause of a network error', async () => {
    fetchMock.mockRejectedValue(
      new TypeError('fetch failed', {
        cause: new Error('getaddrinfo ENOTFOUND adb-1.2.azuredatabricks.net'),
      })
    );

    await expect(browser.listWarehouses({} as DataStorage, HOST, credentials)).rejects.toThrow(
      new Error('Databricks did not answer: getaddrinfo ENOTFOUND adb-1.2.azuredatabricks.net')
    );
  });

  it('throws a plain error with the Databricks message', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 403,
      statusText: 'Forbidden',
      json: () =>
        Promise.resolve({ error_code: 'PERMISSION_DENIED', message: 'Invalid access token.' }),
    });

    const error = await browser
      .listWarehouses({} as DataStorage, HOST, credentials)
      .catch((e: unknown) => e as Record<string, unknown>);

    expect((error as Error).message).toBe('Databricks answered 403: Invalid access token.');
    expect(error).not.toHaveProperty('status');
    expect(error).not.toHaveProperty('code');
    expect(error).not.toHaveProperty('response');
  });

  describe('deadline', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    const untilAbort = (signal: AbortSignal) =>
      new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });

    it('aborts the fetch and rejects after 90 s', async () => {
      fetchMock.mockImplementation((_url: string, init: RequestInit) =>
        untilAbort(init.signal as AbortSignal)
      );

      const result = browser
        .listWarehouses({} as DataStorage, HOST, credentials)
        .catch((e: unknown) => e as Error);
      await jest.advanceTimersByTimeAsync(90_000);

      expect((await result).message).toMatch(/^Timed out after 90000ms/);
      expect((fetchMock.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(true);
    });

    it('gives the same signal to every page', async () => {
      fetchMock
        .mockResolvedValueOnce(page([warehouse('a')], 'p2'))
        .mockResolvedValueOnce(page([warehouse('b')]));

      await browser.listWarehouses({} as DataStorage, HOST, credentials);

      const [first, second] = fetchMock.mock.calls.map(c => (c[1] as RequestInit).signal);
      expect(first).toBeDefined();
      expect(second).toBe(first);
    });

    it('rejects when the body read hangs past the deadline', async () => {
      fetchMock.mockImplementation((_url: string, init: RequestInit) =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: () => untilAbort(init.signal as AbortSignal),
        })
      );

      const result = browser
        .listWarehouses({} as DataStorage, HOST, credentials)
        .catch((e: unknown) => e as Error);
      await jest.advanceTimersByTimeAsync(90_000);

      expect((await result).message).toMatch(/^Timed out after 90000ms/);
    });
  });

  it('refuses credentials that are not a Databricks token', async () => {
    await expect(
      browser.listWarehouses({} as DataStorage, HOST, { accessKeyId: 'x' } as never)
    ).rejects.toThrow(BadRequestException);
  });
});
