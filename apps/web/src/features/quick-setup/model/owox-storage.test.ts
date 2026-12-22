import { renderHook } from '@testing-library/react';
import { AxiosError } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QuickSetupApi } from './api';
import { createOwoxStorage, owoxLocationFor } from './owox-storage';
import { useQuickSetupState } from './state';
import type { QuickSetupState } from './types';

const KEY = 'owox.quick-setup.v1:p1:u1';
const stored = () => JSON.parse(localStorage.getItem(KEY) ?? '{}') as QuickSetupState;

function setup() {
  const api = {
    listStorages: vi.fn(async () => [] as unknown[]),
    createOwoxStorage: vi.fn(async () => ({ id: 'owox-new' })),
  };
  const { result } = renderHook(() => useQuickSetupState('p1', 'u1'));
  return { api, store: result.current };
}

describe('owoxLocationFor', () => {
  it.each([
    ['Europe/Kyiv', 'EU'],
    ['America/New_York', 'US'],
  ])('maps %s to %s', (timeZone, location) => {
    expect(owoxLocationFor(timeZone)).toBe(location);
  });
});

describe('createOwoxStorage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('creates OWOX Storage in the location and records it', async () => {
    const { api, store } = setup();
    await createOwoxStorage(api as unknown as QuickSetupApi, store, 'US');

    expect(api.createOwoxStorage).toHaveBeenCalledWith({ title: 'OWOX Storage', location: 'US' });
    expect(stored().ids.storageId).toBe('owox-new');
  });

  it('adopts a listed OWOX Storage in the same location when Create fails', async () => {
    const { api, store } = setup();
    api.createOwoxStorage.mockRejectedValue(new AxiosError('exists'));
    api.listStorages.mockResolvedValue([
      { id: 'owox-us', owoxStorage: { location: 'US' } },
      { id: 'owox-eu', owoxStorage: { location: 'EU' } },
    ]);
    await createOwoxStorage(api as unknown as QuickSetupApi, store, 'EU');

    expect(stored().ids.storageId).toBe('owox-eu');
  });
});
