import { collectReportScope } from './report-scope.util';

describe('collectReportScope', () => {
  it('takes each referenced name and path once', () => {
    const scope = collectReportScope({
      columnConfig: ['f0', 'orders__amount'],
      filterConfig: [
        { column: 'orders__status', operator: 'eq', value: 'paid', placement: 'post-join' },
        { column: 'orders_items__sku', operator: 'is_not_null', placement: 'pre-join' },
      ],
      sortConfig: [
        { column: 'orders__amount', direction: 'desc' },
        { column: 'users__unique_count', direction: 'asc' },
      ],
      aggregationConfig: [{ column: 'orders__total', function: 'SUM' }],
      dateTruncConfig: [{ column: 'orders__created_at', unit: 'MONTH' }],
      uniqueCountConfig: ['', 'users', 'users'],
      groupRestriction: {
        dimensions: ['orders__channel'],
        having: [
          {
            column: 'orders__revenue',
            operator: 'gt',
            value: 1,
            function: 'SUM',
            clause: 'having',
          },
        ],
      },
      havingGroupBy: { column: ['orders__region'] },
    });

    expect(scope).toEqual({
      columnNames: [
        'f0',
        'orders__amount',
        'orders__status',
        'orders_items__sku',
        'users__unique_count',
        'orders__total',
        'orders__created_at',
        'orders__channel',
        'orders__revenue',
        'orders__region',
      ],
      aliasPaths: ['users'],
    });
  });

  it('is empty for a report that references nothing', () => {
    expect(collectReportScope({ columnConfig: null })).toEqual({ columnNames: [], aliasPaths: [] });
  });
});
