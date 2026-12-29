import { act, renderHook } from '@testing-library/react';
import { AxiosError } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DataStorageType } from '../../data-storage/shared/model/types/data-storage-type.enum';
import type { QuickSetupApi } from './api';
import {
  applyGoalChange,
  ensureDraft,
  executeGoalChange,
  freeTarget,
  planGoalChange,
  saveSource,
} from './draft';
import { SourceInvalidError } from './start';
import { useQuickSetupState } from './state';
import type { QuickSetupGoal, QuickSetupState } from './types';

const KEY = 'owox.quick-setup.v1:p1:u1';
const stored = () => JSON.parse(localStorage.getItem(KEY) ?? '{}') as QuickSetupState;
const save = (state: Partial<QuickSetupState>) => {
  localStorage.setItem(KEY, JSON.stringify({ handoffs: {}, ...state }));
};
const http = (status: number) =>
  new AxiosError('x', 'E', undefined, undefined, { status } as never);

const fb: QuickSetupGoal = {
  sourceKind: 'connector',
  connectorName: 'FacebookMarketing',
  storageId: 's1',
  destinationKinds: ['email'],
};
const table: QuickSetupGoal = { sourceKind: 'table', storageId: 's1', destinationKinds: ['email'] };

function setup() {
  const api = {
    getDataMart: vi.fn(async (id: string) => ({ id, status: 'DRAFT' })),
    createDataMart: vi.fn(async () => ({ id: 'dm-new', title: 'New Data Mart' })),
    deleteDataMart: vi.fn(async () => undefined),
    getConnectorTargetConflict: vi.fn<
      (
        id: string,
        fqn: string
      ) => Promise<{ conflict: boolean; dataMart: null | { id: string; title: string } }>
    >(async () => ({
      conflict: false,
      dataMart: null,
    })),
    updateDataMartDefinition: vi.fn(async () => ({ title: 'New Data Mart' })),
    updateDataMartTitle: vi.fn(async () => ({})),
    validateDefinition: vi.fn(async () => ({ valid: true })),
  };
  const { result } = renderHook(() => useQuickSetupState('p1', 'u1'));
  return { api, store: () => result.current, typed: api as unknown as QuickSetupApi };
}

beforeEach(() => {
  localStorage.clear();
});

describe('applyGoalChange', () => {
  const ctx = { hasDraft: true, started: false, storageReady: true };
  it.each([
    ['no draft', fb, { ...fb, storageId: 's2' }, { hasDraft: false }, 'keep'],
    ['destination kinds only', fb, { ...fb, destinationKinds: [] }, {}, 'keep'],
    [
      'schedule only',
      fb,
      { ...fb, schedules: [{ cron: '0 9 * * *', timezone: 'UTC', enabled: true }] },
      {},
      'keep',
    ],
    [
      'destination kinds after publish',
      fb,
      { ...fb, destinationKinds: [] },
      { started: true },
      'keep',
    ],
    [
      'a connector after publish',
      fb,
      { ...fb, connectorName: 'TikTokAds' },
      { started: true },
      'blocked',
    ],
    ['a storage after publish', fb, { ...fb, storageId: 's2' }, { started: true }, 'blocked'],
    ['a storage', fb, { ...fb, storageId: 's2' }, {}, 'recreate'],
    ['connector to table', fb, table, {}, 'recreate'],
    ['table to connector', table, fb, {}, 'recreate'],
    [
      'connector to connector',
      fb,
      { ...fb, connectorName: 'TikTokAds' },
      {},
      'update-new-config-id',
    ],
    [
      'table to SQL on a storage not ready',
      table,
      { ...table, sourceKind: 'sql' },
      { storageReady: false },
      'blocked',
    ],
    ['table to SQL', table, { ...table, sourceKind: 'sql' }, {}, 'update'],
  ] as const)('%s → %s', (_, prev, next, over, expected) => {
    expect(applyGoalChange(prev, next as QuickSetupGoal, { ...ctx, ...over })).toBe(expected);
  });
});

describe('ensureDraft', () => {
  it('creates one draft when called twice', async () => {
    save({
      goal: fb,
      ids: { credentialIds: {}, destinationIds: {}, reportIds: {}, triggerIds: [] },
    });
    const { api, store, typed } = setup();

    const first = await act(() => ensureDraft(typed, store()));
    const second = await act(() => ensureDraft(typed, store()));

    expect(first).toBe('dm-new');
    expect(second).toBe('dm-new');
    expect(api.createDataMart).toHaveBeenCalledTimes(1);
    expect(api.createDataMart).toHaveBeenCalledWith({ title: 'New Data Mart', storageId: 's1' });
    expect(stored().ids.dataMartId).toBe('dm-new');
  });

  it('replaces a stored draft that is gone', async () => {
    save({
      goal: fb,
      ids: {
        dataMartId: 'dm-old',
        credentialIds: {},
        destinationIds: {},
        reportIds: {},
        triggerIds: [],
      },
      sourceCompletedAtMs: 1,
    });
    const { api, store, typed } = setup();
    api.getDataMart.mockRejectedValueOnce(http(404));

    expect(await act(() => ensureDraft(typed, store()))).toBe('dm-new');
    expect(stored().sourceCompletedAtMs).toBeUndefined();
  });
});

describe('goal change', () => {
  const ids = {
    dataMartId: 'dm1',
    credentialIds: {},
    destinationIds: {},
    reportIds: {},
    triggerIds: [],
  };

  it('recreate deletes the local draft and clears custom source settings', async () => {
    save({ goal: { ...fb, customSourceSettings: true }, ids, sourceCompletedAtMs: 1 });
    const { api, store, typed } = setup();
    const next = { ...fb, storageId: 's2' };

    const change = await act(() => planGoalChange(typed, store(), next, true));
    expect(change).toBe('recreate');
    await act(() => executeGoalChange(typed, store(), next, 'recreate'));

    expect(api.deleteDataMart).toHaveBeenCalledWith('dm1');
    expect(stored().ids.dataMartId).toBeUndefined();
    expect(stored().goal).toEqual(next);
    expect(stored().sourceCompletedAtMs).toBeUndefined();
  });

  it.each([
    ['another storage', 's2', 'recreate'],
    ['its storage', 's1', 'keep'],
  ])(
    'compares an adopted draft without a goal by its storage: %s → %s',
    async (_, storageId, change) => {
      save({ ids, adoptedDraft: true });
      const { api, store, typed } = setup();
      api.getDataMart.mockResolvedValue({
        id: 'dm1',
        status: 'DRAFT',
        storage: { id: 's1' },
      } as never);

      expect(await planGoalChange(typed, store(), { ...fb, storageId }, true)).toBe(change);
    }
  );

  it('blocks every draft change after publish', async () => {
    save({ goal: fb, ids });
    const { api, store, typed } = setup();
    api.getDataMart.mockResolvedValue({ id: 'dm1', status: 'PUBLISHED' });

    expect(await planGoalChange(typed, store(), table, true)).toBe('blocked');
  });

  it('connector to connector keeps the draft and drops custom settings', async () => {
    save({ goal: { ...fb, customSourceSettings: true }, ids, sourceCompletedAtMs: 1 });
    const { api, store, typed } = setup();
    const next = { ...fb, connectorName: 'TikTokAds' };

    await act(() => executeGoalChange(typed, store(), next, 'update-new-config-id'));

    expect(api.deleteDataMart).not.toHaveBeenCalled();
    expect(stored().ids.dataMartId).toBe('dm1');
    expect(stored().goal?.customSourceSettings).toBeUndefined();
    expect(stored().goal?.connectorName).toBe('TikTokAds');
    expect(stored().sourceCompletedAtMs).toBeUndefined();
  });

  it('an update asks for the source again', async () => {
    save({ goal: table, ids, sourceCompletedAtMs: 1 });
    const { store, typed } = setup();

    await act(() => executeGoalChange(typed, store(), { ...table, sourceKind: 'sql' }, 'update'));

    expect(stored().goal?.sourceKind).toBe('sql');
    expect(stored().sourceCompletedAtMs).toBeUndefined();
  });
});

describe('freeTarget', () => {
  it('suffixes the table name until no other Data Mart writes it', async () => {
    const { api, typed } = setup();
    api.getConnectorTargetConflict
      .mockResolvedValueOnce({ conflict: true, dataMart: null })
      .mockResolvedValueOnce({ conflict: true, dataMart: null });

    const target = await freeTarget(
      typed,
      'dm1',
      { datasetName: 'owox_data', tableName: 'facebook_ads' },
      DataStorageType.GOOGLE_BIGQUERY
    );

    expect(target).toEqual({
      datasetName: 'owox_data',
      tableName: 'facebook_ads_3',
      fullyQualifiedName: 'owox_data.facebook_ads_3',
    });
    expect(api.getConnectorTargetConflict.mock.calls.map(c => c[1])).toEqual([
      'owox_data.facebook_ads',
      'owox_data.facebook_ads_2',
      'owox_data.facebook_ads_3',
    ]);
  });
});

describe('saveSource', () => {
  const body = { definitionType: 'SQL', definition: { sqlQuery: 'SELECT 1' } } as never;

  it('saves, validates and marks the source done', async () => {
    save({ goal: table });
    const { api, store, typed } = setup();

    await act(() => saveSource(typed, store(), 'dm1', body, 'SQL query'));

    expect(api.updateDataMartDefinition).toHaveBeenCalledWith('dm1', body);
    expect(api.validateDefinition).toHaveBeenCalledWith('dm1');
    expect(stored().sourceCompletedAtMs).toEqual(expect.any(Number));
  });

  it('names a Data Mart that still has the default title after its source', async () => {
    save({ goal: table });
    const { api, store, typed } = setup();

    await act(() => saveSource(typed, store(), 'dm1', body, 'SQL query'));

    expect(api.updateDataMartTitle).toHaveBeenCalledWith('dm1', 'SQL query');
  });

  it('renames a Data Mart the wizard named when its source changes', async () => {
    save({ goal: table, dataMartTitle: 'Facebook Ads' });
    const { api, store, typed } = setup();
    api.updateDataMartDefinition.mockResolvedValue({ title: 'Facebook Ads' });

    await act(() => saveSource(typed, store(), 'dm1', body, 'TikTok Ads'));

    expect(api.updateDataMartTitle).toHaveBeenCalledWith('dm1', 'TikTok Ads');
    expect(stored().dataMartTitle).toBe('TikTok Ads');
  });

  it('keeps a title the user changed', async () => {
    save({ goal: table });
    const { api, store, typed } = setup();
    api.updateDataMartDefinition.mockResolvedValue({ title: 'My spend' });

    await act(() => saveSource(typed, store(), 'dm1', body, 'SQL query'));

    expect(api.updateDataMartTitle).not.toHaveBeenCalled();
  });

  it('leaves the source open when the definition does not validate', async () => {
    save({ goal: table });
    const { api, store, typed } = setup();
    api.validateDefinition.mockResolvedValue({
      valid: false,
      errorMessage: 'No such table',
    } as never);

    await expect(saveSource(typed, store(), 'dm1', body, 'SQL query')).rejects.toEqual(
      new SourceInvalidError('No such table')
    );
    expect(stored().sourceCompletedAtMs).toBeUndefined();
  });
});
