import { describe, expect, it, vi } from 'vitest';
import type { QuickSetupApi } from './api';
import { recheckIds } from './recheck';
import type { QuickSetupStore } from './state';

describe('recheckIds', () => {
  it('keeps only the latest connector run, past newer report runs', async () => {
    const api = {
      getDataMart: vi.fn(async () => ({ status: 'PUBLISHED', definition: {} })),
      getRuns: vi.fn(async () => ({
        runs: [
          { id: 'r2', type: 'LOOKER_STUDIO', status: 'SUCCESS' },
          { id: 'r1', type: 'CONNECTOR', status: 'RUNNING' },
        ],
      })),
      listReports: vi.fn(async () => []),
      listTriggers: vi.fn(async () => []),
    } as unknown as QuickSetupApi;
    const store = {
      current: () => ({
        ids: {
          dataMartId: 'dm1',
          credentialIds: {},
          destinationIds: {},
          reportIds: {},
          triggerIds: [],
        },
        handoffs: {},
      }),
    } as unknown as QuickSetupStore;

    const server = await recheckIds(store, api);

    expect(server.runs).toEqual([{ id: 'r1', type: 'CONNECTOR', status: 'RUNNING' }]);
  });
});
