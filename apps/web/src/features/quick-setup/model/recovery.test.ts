import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataMartListItem } from '../../data-marts/list/model/types';
import type { QuickSetupApi } from './api';
import { continueSetup, findAlreadySetUp, findRecoveryCandidates } from './recovery';
import { useQuickSetupState } from './state';
import type { QuickSetupState } from './types';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const HOUR = 3_600_000;

const item = (patch: Partial<Omit<DataMartListItem, 'status'>> & { status?: string } = {}) =>
  ({
    id: 'dm',
    title: 'Ads',
    createdByUser: { userId: 'u1' },
    createdAt: new Date(NOW - HOUR),
    triggersCount: 0,
    reportsCount: 0,
    ...patch,
    status: { code: patch.status ?? 'DRAFT' },
  }) as unknown as DataMartListItem;

describe('findRecoveryCandidates', () => {
  it.each([
    ['own draft', item(), true],
    ['own draft with a trigger', item({ triggersCount: 1 }), true],
    ['published with no triggers and no reports', item({ status: 'PUBLISHED' }), true],
    ['existing-data Excel-only setup (no report, no trigger)', item({ status: 'PUBLISHED' }), true],
    ['other user', item({ createdByUser: { userId: 'u2' } as never }), false],
    ['no creator', item({ createdByUser: null }), false],
    ['older than 24 h', item({ createdAt: new Date(NOW - 25 * HOUR) }), false],
    ['published with triggers', item({ status: 'PUBLISHED', triggersCount: 1 }), false],
    ['published with reports', item({ status: 'PUBLISHED', reportsCount: 1 }), false],
  ])('%s → %s', (_, dm, included) => {
    expect(findRecoveryCandidates([dm], 'u1', NOW)).toHaveLength(included ? 1 : 0);
  });

  it('lists the newest first', () => {
    const list = [
      item({ id: 'old', createdAt: new Date(NOW - 3 * HOUR) }),
      item({ id: 'new', createdAt: new Date(NOW - HOUR) }),
    ];
    expect(findRecoveryCandidates(list, 'u1', NOW).map(d => d.id)).toEqual(['new', 'old']);
  });
});

describe('findAlreadySetUp', () => {
  it.each([
    ['own published with triggers', item({ status: 'PUBLISHED', triggersCount: 1 }), true],
    ['reports only, such as Looker Studio', item({ status: 'PUBLISHED', reportsCount: 1 }), true],
    ['draft with triggers', item({ triggersCount: 1 }), false],
    ['published with nothing', item({ status: 'PUBLISHED' }), false],
    [
      'other user',
      item({ status: 'PUBLISHED', triggersCount: 1, createdByUser: { userId: 'u2' } as never }),
      false,
    ],
    [
      'older than 24 h',
      item({ status: 'PUBLISHED', triggersCount: 1, createdAt: new Date(NOW - 25 * HOUR) }),
      false,
    ],
  ])('%s → %s', (_, dm, included) => {
    expect(findAlreadySetUp([dm], 'u1', NOW)).toHaveLength(included ? 1 : 0);
  });
});

describe('continueSetup', () => {
  const KEY = 'owox.quick-setup.v1:p1:u1';
  const stored = () => JSON.parse(localStorage.getItem(KEY) ?? '{}') as QuickSetupState;
  const api = {
    getDataMart: vi.fn(),
    listReports: vi.fn(),
    deleteDataMart: vi.fn(),
  };
  const store = () => renderHook(() => useQuickSetupState('p1', 'u1')).result.current;

  beforeEach(() => {
    localStorage.clear();
    Object.values(api).forEach(m => m.mockReset());
    api.listReports.mockResolvedValue([]);
  });

  it('restores goal and source and preselects destinations by type', async () => {
    api.getDataMart.mockResolvedValue({
      id: 'dm1',
      status: 'DRAFT',
      storage: { id: 'st1' },
      definitionType: 'CONNECTOR',
      definition: { connector: { source: { name: 'FacebookMarketing' } } },
    });
    api.listReports.mockResolvedValue([
      { dataDestinationAccess: { type: 'GOOGLE_SHEETS' } },
      { dataDestinationAccess: { type: 'SLACK' } },
      { dataDestinationAccess: { type: 'SLACK' } },
    ]);

    await continueSetup(api as unknown as QuickSetupApi, store(), 'dm1');

    expect(stored()).toMatchObject({
      goal: {
        sourceKind: 'connector',
        connectorName: 'FacebookMarketing',
        storageId: 'st1',
        destinationKinds: ['google-sheets', 'slack'],
      },
      ids: { dataMartId: 'dm1' },
      adoptedDraft: true,
      sourceCompletedAtMs: expect.any(Number),
    });
    expect(stored().startPressedAtMs).toBeUndefined();
    expect(api.deleteDataMart).not.toHaveBeenCalled();
  });

  it.each([
    ['TABLE', 'table'],
    ['VIEW', 'view'],
    ['TABLE_PATTERN', 'pattern'],
    ['SQL', 'sql'],
  ])('maps a %s definition to %s', async (definitionType, sourceKind) => {
    api.getDataMart.mockResolvedValue({
      id: 'dm1',
      status: 'PUBLISHED',
      storage: { id: 'st1' },
      definitionType,
      definition: { sqlQuery: 'SELECT a FROM t', fullyQualifiedName: 'a.b' },
    });

    await continueSetup(api as unknown as QuickSetupApi, store(), 'dm1');

    expect(stored().goal?.sourceKind).toBe(sourceKind);
  });

  it.each([
    ['no definition', null, null],
    ['the legacy placeholder query', 'SQL', { sqlQuery: 'SELECT 1' }],
  ])('restores only the storage for a draft with %s', async (_, definitionType, definition) => {
    api.getDataMart.mockResolvedValue({
      id: 'dm1',
      status: 'DRAFT',
      storage: { id: 'st1' },
      definitionType,
      definition,
    });

    await continueSetup(api as unknown as QuickSetupApi, store(), 'dm1');

    expect(stored().goal).toBeUndefined();
    expect(stored().ids.dataMartId).toBe('dm1');
    expect(stored().adoptedDraft).toBe(true);
    expect(stored().sourceCompletedAtMs).toBeUndefined();
  });
});
