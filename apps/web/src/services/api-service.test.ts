import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import apiClient from '../app/api/apiClient.ts';
import { DataMartService } from '../features/data-marts/shared/services/data-mart.service.ts';
import { DataStorageApiService } from '../features/data-storage/shared/api/data-storage-api.service.ts';

vi.mock('../app/api/apiClient.ts', () => ({ default: { get: vi.fn() } }));

const get = vi.mocked(apiClient.get);
const dataMarts = new DataMartService();
const storages = new DataStorageApiService();

beforeEach(() => {
  vi.useFakeTimers();
  get.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

it.each([
  ['schema actualization', () => dataMarts.getSchemaActualizeTriggerResponse('dm', 't')],
  ['SQL dry run', () => dataMarts.getSqlDryRunTriggerResponse('dm', 't')],
  ['AI helper', () => dataMarts.getAiHelperTriggerResponse('dm', 't')],
  ['draft publication', () => storages.getPublishDraftsTriggerResponse('s', 't')],
])('repeats the %s result request once on a 503', async (_, request) => {
  get
    .mockRejectedValueOnce({ response: { status: 503 } })
    .mockResolvedValueOnce({ data: { success: true } });

  const result = request();
  await vi.runAllTimersAsync();

  await expect(result).resolves.toEqual({ success: true });
  expect(get).toHaveBeenCalledTimes(2);
});

it('gives up after the second 503', async () => {
  const error = { response: { status: 503 } };
  get.mockRejectedValue(error);

  const result = expect(dataMarts.getSchemaActualizeTriggerResponse('dm', 't')).rejects.toBe(error);
  await vi.runAllTimersAsync();

  await result;
  expect(get).toHaveBeenCalledTimes(2);
});

it('does not repeat a refused request', async () => {
  const error = { response: { status: 400 } };
  get.mockRejectedValue(error);

  await expect(dataMarts.getSchemaActualizeTriggerResponse('dm', 't')).rejects.toBe(error);
  expect(get).toHaveBeenCalledTimes(1);
});
