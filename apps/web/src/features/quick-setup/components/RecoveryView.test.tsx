import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QuickSetupApi } from '../model/api';
import { useQuickSetupState } from '../model/state';
import type { QuickSetupState } from '../model/types';
import { RecoveryView } from './RecoveryView';

vi.mock('../../../shared/hooks', () => ({
  useProjectRoute: () => ({ scope: (path: string) => `/ui/p1${path}`, navigate: vi.fn() }),
}));

const KEY = 'owox.quick-setup.v1:p1:u1';
const stored = () => JSON.parse(localStorage.getItem(KEY) ?? '{}') as QuickSetupState;
const api = {
  listDataMarts: vi.fn(),
  getDataMart: vi.fn(),
  listReports: vi.fn(),
  deleteDataMart: vi.fn(),
};
const onContinued = vi.fn();
const onStartNew = vi.fn();

const listed = (patch: Record<string, unknown>) => ({
  id: 'dm1',
  title: 'Facebook Ads',
  status: 'DRAFT',
  storage: { type: 'GOOGLE_BIGQUERY' },
  triggersCount: 0,
  reportsCount: 0,
  createdByUser: { userId: 'u1' },
  createdAt: new Date(Date.now() - 3_600_000).toISOString(),
  modifiedAt: new Date().toISOString(),
  ...patch,
});

function renderRecovery() {
  const store = renderHook(() => useQuickSetupState('p1', 'u1')).result.current;
  return render(
    <MemoryRouter>
      <RecoveryView
        api={api as unknown as QuickSetupApi}
        store={store}
        userId='u1'
        onContinued={onContinued}
        onStartNew={onStartNew}
      />
    </MemoryRouter>
  );
}

describe('RecoveryView', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    api.listReports.mockResolvedValue([]);
  });

  it('starts new by itself when there is nothing to continue', async () => {
    api.listDataMarts.mockResolvedValue([listed({ createdByUser: { userId: 'u2' } })]);
    renderRecovery();

    await waitFor(() => {
      expect(onStartNew).toHaveBeenCalled();
    });
  });

  it('continues a published Data Mart without starting anything', async () => {
    api.listDataMarts.mockResolvedValue([listed({ status: 'PUBLISHED' })]);
    api.getDataMart.mockResolvedValue({
      id: 'dm1',
      status: 'PUBLISHED',
      storage: { id: 'st1' },
      definitionType: 'SQL',
      definition: { sqlQuery: 'SELECT * FROM ads' },
    });
    renderRecovery();

    fireEvent.click(await screen.findByRole('button', { name: 'Continue this setup' }));

    await waitFor(() => {
      expect(onContinued).toHaveBeenCalled();
    });
    expect(stored().ids.dataMartId).toBe('dm1');
    expect(stored().startPressedAtMs).toBeUndefined();
    expect(onStartNew).not.toHaveBeenCalled();
  });

  it('starts new and deletes nothing', async () => {
    api.listDataMarts.mockResolvedValue([listed({})]);
    renderRecovery();

    fireEvent.click(await screen.findByRole('button', { name: 'Start new' }));

    expect(onStartNew).toHaveBeenCalled();
    expect(api.deleteDataMart).not.toHaveBeenCalled();
  });

  it('shows set-up Data Marts with Open Data Mart', async () => {
    api.listDataMarts.mockResolvedValue([
      listed({ id: 'dm9', title: 'Looker report', status: 'PUBLISHED', reportsCount: 1 }),
    ]);
    renderRecovery();

    expect(await screen.findByText('Already set up')).toBeInTheDocument();
    expect(screen.getByText('Looker report')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Data Mart' })).toHaveAttribute(
      'href',
      expect.stringContaining('/data-marts/dm9/data-setup')
    );
    expect(screen.queryByRole('button', { name: 'Continue this setup' })).not.toBeInTheDocument();
    expect(onStartNew).not.toHaveBeenCalled();
  });

  it('offers Start new when the list cannot be loaded', async () => {
    api.listDataMarts.mockRejectedValue(new Error('down'));
    renderRecovery();

    expect(await screen.findByText(/Could not load your recent Data Marts/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start new' }));
    expect(onStartNew).toHaveBeenCalled();
  });
});
