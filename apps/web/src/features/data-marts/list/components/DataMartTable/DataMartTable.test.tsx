// @vitest-environment happy-dom
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ColumnDef } from '@tanstack/react-table';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DataMartTable } from './DataMartTable';
import { DataMartColumnKey, getDataMartColumns } from './columns';
import type { DataMartListItem } from '../../model/types';
import { DataMartStatus } from '../../../shared';
import { dataMartService } from '../../../shared/services/data-mart.service';

const mocks = vi.hoisted(() => ({ navigate: vi.fn(), trackEvent: vi.fn() }));

vi.mock('../../../../../shared/hooks', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../../../shared/hooks')>();
  return {
    ...actual,
    useOnboardingVideo: vi.fn(),
    useProjectRoute: () => ({
      projectId: 'project-1',
      scope: (path: string) => `/ui/project-1${path}`,
      navigate: mocks.navigate,
    }),
  };
});

vi.mock('../../../../../utils/data-layer', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../../utils/data-layer')>()),
  trackEvent: mocks.trackEvent,
}));

vi.mock('../../model/hooks/useDataMartHealthStatusPrefetch', () => ({
  useDataMartHealthStatusPrefetch: vi.fn(),
}));

describe('DataMartTable', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    mocks.navigate.mockClear();
    mocks.trackEvent.mockClear();
    // The applied filters persist in localStorage.
    localStorage.clear();
  });

  it('reports only the Data Marts visible on the current page', async () => {
    const onVisibleDataMartIdsChange = vi.fn();
    const dataMarts = Array.from({ length: 20 }, (_, index) =>
      buildDataMart(`mart-${index + 1}`, `Data Mart ${String(index + 1).padStart(2, '0')}`)
    );

    renderTableData(dataMarts, { onVisibleDataMartIdsChange });

    await waitFor(() => {
      expect(onVisibleDataMartIdsChange).toHaveBeenLastCalledWith(
        expect.arrayContaining(dataMarts.slice(0, 15).map(item => item.id))
      );
    });
    const firstPageIds = onVisibleDataMartIdsChange.mock.lastCall?.[0] as string[];
    expect(firstPageIds).toHaveLength(15);

    fireEvent.click(screen.getByRole('button', { name: 'Go to next page' }));

    await waitFor(() => {
      const secondPageIds = onVisibleDataMartIdsChange.mock.lastCall?.[0] as string[];
      expect(secondPageIds).toHaveLength(5);
      expect(secondPageIds.some(id => firstPageIds.includes(id))).toBe(false);
    });
  });

  it('keeps selection attached to the same Data Mart when polling reorders rows', async () => {
    // The delete confirmation first checks which Data Marts reference the selection: none here.
    vi.spyOn(dataMartService, 'getInputSourceChangeImpact').mockResolvedValue({
      outboundRelationshipsCount: 0,
      inboundRelationshipsCount: 0,
      reportsCount: 0,
      referencingDataMartsCount: 0,
      referencingDataMarts: [],
    });
    const deleteDataMart = vi.fn().mockResolvedValue(undefined);
    const first = buildDataMart('mart-1', 'Orders');
    const second = buildDataMart('mart-2', 'Customers');
    const view = renderTableData([first, second], { deleteDataMart });

    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Select row' })[0]);

    view.rerender(
      renderTableElement([second, { ...first, title: 'Orders refreshed' }], {
        deleteDataMart,
      })
    );
    const trigger = screen.getByTestId('data-mart-bulk-actions-trigger');
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole('menuitem', { name: /^Delete/ }));
    const confirm = screen.getByRole('button', { name: 'Delete' });
    await waitFor(() => {
      expect(confirm).toBeEnabled();
    });
    fireEvent.click(confirm);

    await vi.waitFor(() => {
      expect(deleteDataMart).toHaveBeenCalledWith('mart-1');
    });
  });

  it('shows selected-item actions in the requested order and preserves availability', () => {
    renderTable(buildDataMart());
    const trigger = selectRowAndOpenActions();

    expect(trigger).toBeVisible();
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([
      'Publish 0 draft Data Marts',
      'Check Quality',
      'Delete 1 Data Mart',
    ]);
    expect(screen.getByRole('menuitem', { name: /^Delete/ })).not.toHaveAttribute('data-disabled');
    expect(screen.getByRole('menuitem', { name: /^Publish/ })).toHaveAttribute('data-disabled');
    expect(screen.getByRole('menuitem', { name: 'Check Quality' })).not.toHaveAttribute(
      'data-disabled'
    );
  });

  it('opens the Check Quality confirmation from the selected-items Actions menu', () => {
    renderTable(buildDataMart());
    selectRowAndOpenActions();

    fireEvent.click(screen.getByRole('menuitem', { name: 'Check Quality' }));

    expect(screen.getByRole('heading', { name: 'Check Data Quality' })).toBeVisible();
    expect(screen.getByText('Run Data Quality checks for 1 selected Data Mart?')).toBeVisible();
  });

  it('opens the Delete confirmation from the selected-items Actions menu', () => {
    renderTable(buildDataMart());
    selectRowAndOpenActions();

    fireEvent.click(screen.getByRole('menuitem', { name: /^Delete/ }));

    expect(screen.getByRole('heading', { name: 'Are you sure?' })).toBeVisible();
    expect(screen.getByText("You're about to delete 1 selected data mart.")).toBeVisible();
    expect(screen.queryByText(/cannot be undone/i)).not.toBeInTheDocument();
  });

  it('opens the Publish confirmation for a selected draft Data Mart', () => {
    renderTable({
      ...buildDataMart(),
      status: {
        code: DataMartStatus.DRAFT,
        displayName: 'Draft',
        description: 'Draft Data Mart',
      },
    });
    selectRowAndOpenActions();

    const publishAction = screen.getByRole('menuitem', { name: /^Publish/ });
    expect(publishAction).not.toHaveAttribute('data-disabled');
    fireEvent.click(publishAction);

    expect(screen.getByRole('heading', { name: 'Publish Draft Data Marts?' })).toBeVisible();
  });

  it('filters by a context clicked in a row, in place of the context filter, and stays on the list', () => {
    const finance = { id: 'ctx-finance', name: 'Finance' };
    const marketing = { id: 'ctx-marketing', name: 'Marketing' };
    const data: DataMartListItem[] = [
      { ...buildDataMart('mart-1', 'Orders'), contexts: [finance] },
      { ...buildDataMart('mart-2', 'Customers'), contexts: [marketing] },
      { ...buildDataMart('mart-3', 'Refunds'), contexts: [finance, marketing] },
      {
        ...buildDataMart('mart-4', 'Draft invoices'),
        status: { code: DataMartStatus.DRAFT, displayName: 'Draft', description: 'Draft' },
        contexts: [finance],
      },
    ];
    const filters = [
      { f: 'status', o: 'eq', v: ['PUBLISHED'] },
      { f: 'contexts', o: 'eq', v: [marketing.id] },
    ];
    const contextsColumn = getDataMartColumns().filter(
      column => column.id === DataMartColumnKey.CONTEXTS
    );
    renderTableData(data, {
      url: `/?filters=${encodeURIComponent(JSON.stringify(filters))}`,
      extraColumns: contextsColumn,
    });
    expect(screen.queryByText('Orders')).toBeNull();
    const financeOnRefunds = () =>
      within(screen.getByText('Refunds').closest('tr') as HTMLElement).getByRole('button', {
        name: 'Finance',
      });

    fireEvent.click(financeOnRefunds());

    expect(screen.getByText('Orders')).toBeInTheDocument();
    expect(screen.getByText('Refunds')).toBeInTheDocument();
    expect(screen.queryByText('Customers')).toBeNull();
    expect(screen.queryByText('Draft invoices')).toBeNull();
    expect(screen.getByRole('button', { name: 'Filters (2 applied)' })).toBeInTheDocument();
    const filtersApplied = () =>
      mocks.trackEvent.mock.calls.filter(
        ([event]) => (event as { event: string }).event === 'table_filters_applied'
      );
    expect(filtersApplied()).toHaveLength(1);
    expect(filtersApplied()[0][0]).toMatchObject({ details: 'status:eq,contexts:eq' });
    expect(mocks.navigate).not.toHaveBeenCalled();

    // The list is already filtered by this context alone: nothing to apply.
    fireEvent.click(financeOnRefunds());
    expect(filtersApplied()).toHaveLength(1);
  });
});

function renderTable(dataMart: DataMartListItem) {
  return renderTableData([dataMart]);
}

function renderTableData(
  data: DataMartListItem[],
  {
    deleteDataMart = vi.fn(),
    onVisibleDataMartIdsChange,
    url,
    extraColumns,
  }: {
    deleteDataMart?: (id: string) => Promise<void>;
    onVisibleDataMartIdsChange?: (ids: string[]) => void;
    url?: string;
    extraColumns?: ColumnDef<DataMartListItem>[];
  } = {}
) {
  return render(
    renderTableElement(data, { deleteDataMart, onVisibleDataMartIdsChange, url, extraColumns })
  );
}

function renderTableElement(
  data: DataMartListItem[],
  {
    deleteDataMart,
    onVisibleDataMartIdsChange,
    url = '/',
    extraColumns = [],
  }: {
    deleteDataMart: (id: string) => Promise<void>;
    onVisibleDataMartIdsChange?: (ids: string[]) => void;
    url?: string;
    extraColumns?: ColumnDef<DataMartListItem>[];
  }
) {
  const columns: ColumnDef<DataMartListItem>[] = [
    { accessorKey: 'title', header: 'Title', cell: ({ row }) => row.original.title },
    ...extraColumns,
  ];

  return (
    <MemoryRouter initialEntries={[url]}>
      <QueryClientProvider client={new QueryClient()}>
        <DataMartTable
          columns={columns}
          data={data}
          connectors={[]}
          deleteDataMart={deleteDataMart}
          publishDataMart={vi.fn()}
          refetchDataMarts={vi.fn().mockResolvedValue(undefined)}
          onVisibleDataMartIdsChange={onVisibleDataMartIdsChange}
        />
      </QueryClientProvider>
    </MemoryRouter>
  );
}

function selectRowAndOpenActions() {
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select row' }));
  const trigger = screen.getByTestId('data-mart-bulk-actions-trigger');
  fireEvent.pointerDown(trigger, {
    button: 0,
    ctrlKey: false,
  });
  return trigger;
}

function buildDataMart(id = 'mart-1', title = 'Orders'): DataMartListItem {
  return {
    id,
    title,
    status: {
      code: 'PUBLISHED',
      displayName: 'Published',
      description: 'Published Data Mart',
    },
    storageType: 'GOOGLE_BIGQUERY',
    triggersCount: 0,
    reportsCount: 0,
    relationshipsCount: 0,
    createdByUser: null,
    createdAt: new Date('2026-07-15T12:00:00.000Z'),
    modifiedAt: new Date('2026-07-15T12:00:00.000Z'),
    definitionType: 'SQL',
    connectorSourceName: null,
    businessOwnerUsers: [],
    technicalOwnerUsers: [],
    contexts: [],
    dataLastUpdated: null,
  } as DataMartListItem;
}
