import type { AxiosAdapter } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import apiClient from './apiClient';
import { extractApiError } from './extract-api-error.util';

const toast = vi.hoisted(() => vi.fn());
vi.mock('../../shared/utils', () => ({ showApiErrorToast: toast }));

const adapter = vi.fn<AxiosAdapter>(config =>
  Promise.resolve({ data: {}, status: 200, statusText: 'OK', headers: {}, config })
);
const remove = (url: string) => apiClient.delete(url, { adapter });
const pathOf = (url: string) => new URL(`/api${url}`, 'https://app.example').pathname;

describe('apiClient request path', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    '../../2',
    '..',
    '..\\..\\2',
    '%2e%2E/2',
    '.%2e/2',
    '.\t./2',
    '.. ',
    '..\u0000',
    '%2E%2E\u001f',
    '..?a=b',
    '..#a',
  ])('answers 404 for the ID %j and sends no request', async id => {
    const url = `/data-marts/1/insights/${id}`;
    expect(pathOf(url)).not.toContain('/data-marts/1/insights/');

    const error: unknown = await remove(url).catch((e: unknown) => e);

    expect(extractApiError(error).statusCode).toBe(404);
    expect(toast).toHaveBeenCalledOnce();
    expect(adapter).not.toHaveBeenCalled();
  });

  it.each([
    '/data-marts/1/insights/2',
    '/data-marts/1/fields/orders..amount/.hidden',
    '/data-marts/1/fields/a b',
    '/data-marts/1?path=../other',
  ])('sends the request to %j', async url => {
    await remove(url);

    expect(adapter.mock.calls[0][0].url).toBe(url);
  });
});
