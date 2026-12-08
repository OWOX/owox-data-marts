import { Button } from '@owox/ui/components/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@owox/ui/components/table';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@owox/ui/components/tooltip';
import { cn } from '@owox/ui/lib/utils';
import {
  type ColumnDef,
  type Row,
  getCoreRowModel,
  getFilteredRowModel,
  useReactTable,
} from '@tanstack/react-table';
import { CircleDashed, FunctionSquare, Plus } from 'lucide-react';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentType } from 'react';
import { useOutletContext } from 'react-router';
import type { BaseSchemaField } from '../../../../shared/types/data-mart-schema.types.ts';
import { DataMartSchemaFieldStatus } from '../../../../shared/types/data-mart-schema.types.ts';
import { TableToolbar } from '../components';
import { schemaFieldFilter, useColumnVisibility, useTableFilter } from '../hooks';
import type { DragContextProps, RowComponentProps } from './BaseSchemaTable';
import type { Props as SortableContextProps } from '@dnd-kit/sortable/dist/components/SortableContext';
import type { DataMartContextType } from '../../../model/context/types';
import type { SchemaToolbar } from '../types/schema-toolbar';
import { SchemaFieldReferenceContext } from '../schema-field-reference';
import { CollapsibleCardContext } from '../../../../../../shared/components/CollapsibleCard/CollapsibleCardContext';
import { getPendingConnectorFields } from '../utils/pending-connector-fields';

// Sticky columns configuration
interface StickyColumnConfig {
  left?: number;
  right?: number;
  zIndex: number;
}

const STICKY_COLUMNS_CONFIG: Partial<Record<string, StickyColumnConfig>> = {
  dragHandle: { left: 0, zIndex: 1 },
  status: { left: 20, zIndex: 1 },
  name: { left: 56, zIndex: 1 },
  actions: { right: 0, zIndex: 1 },
};

// Helper function to get sticky column styles
function getStickyColumnStyle(columnId: string, baseStyle: React.CSSProperties = {}) {
  const stickyConfig = STICKY_COLUMNS_CONFIG[columnId];

  if (!stickyConfig) {
    return baseStyle;
  }

  return {
    ...baseStyle,
    position: 'sticky' as const,
    zIndex: stickyConfig.zIndex,
    ...(stickyConfig.left !== undefined && { left: stickyConfig.left }),
    ...(stickyConfig.right !== undefined && { right: stickyConfig.right }),
  };
}

/**
 * Lets one cell take over the columns beside it on the rows it applies to — the calculated
 * field's formula, which needs more room than a single cell and sits where a warehouse column's
 * Mode, PK and available aggregations would be, none of which says anything about it.
 */
export interface RowCellSpan<T extends BaseSchemaField> {
  /**
   * The consecutive column ids this row's span may cover, or nothing at all for a row that has no
   * span. The first VISIBLE id hosts the cell and covers the rest; the covered cells are not
   * rendered. Every id must be able to host the cell, since hiding a column moves the host to the
   * next one rather than dropping the span.
   *
   * Row-derived rather than one band for the whole table, because the band ENDS at a different
   * column per row: a calculated field's formula runs through "Σ available", while a row-level
   * field's stops before it — that column carries a control the row-level field owns.
   */
  bandFor: (row: Row<T>) => readonly string[];
}

interface SchemaTableProps<T extends BaseSchemaField> {
  fields: T[];
  columns: ColumnDef<T>[];
  /** Optional cell span, applied per row. Omit for a table where every cell is its own column. */
  rowCellSpan?: RowCellSpan<T>;
  onFieldsChange?: (fields: T[]) => void;
  onAddRow?: () => void;
  /** Second add action, in the toolbar's add menu and under the table; omit to hide it. */
  onAddCalculatedField?: () => void;
  fieldsForStatusCount?: T[]; // Separate array of fields used for status counting
  onSearchChange?: (searchValue: string) => void; // Callback for search value changes
  dragContext: ComponentType<SortableContextProps>; // Drag-and-drop context component
  dragContextProps: DragContextProps; // Props for the drag-and-drop context
  rowComponent?: ComponentType<RowComponentProps<Row<T>>>; // Custom row component for drag-and-drop
  getRowId?: (row: Row<T>) => string | number; // Function to get the ID for a row
  schemaToolbar: SchemaToolbar; // Schema toolbar component
}

export function SchemaTable<T extends BaseSchemaField>({
  fields,
  columns: initialColumns,
  rowCellSpan,
  onAddRow,
  onAddCalculatedField,
  fieldsForStatusCount,
  onSearchChange,
  dragContext,
  dragContextProps,
  rowComponent = TableRow as ComponentType<RowComponentProps<Row<T>>>,
  getRowId,
  schemaToolbar,
}: SchemaTableProps<T>) {
  // Get schema actualization loading state and current data mart from context
  const { isSchemaActualizationLoading, dataMart } = useOutletContext<DataMartContextType>();

  // Use the columns provided by the parent component
  const columns = initialColumns;

  // Create capitalized component references for JSX usage
  const DragContext = dragContext;
  const RowComponent = rowComponent;

  // Column visibility state, persisted per data mart so it survives tab switches and reloads
  const columnVisibilityStorageKey = dataMart?.id
    ? `data-mart-schema-column-visibility-${dataMart.id}`
    : undefined;
  const { columnVisibility, setColumnVisibility } = useColumnVisibility(
    columns,
    columnVisibilityStorageKey
  );
  const reference = useContext(SchemaFieldReferenceContext);
  const [revealNameFor, setRevealNameFor] = useState<string | null>(null);
  const visibleColumns =
    revealNameFor === reference?.navigationKey
      ? { ...columnVisibility, name: true }
      : columnVisibility;

  // Create table instance
  const table = useReactTable<T>({
    data: fields,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    columnResizeMode: 'onChange',
    enableColumnResizing: true,
    state: {
      columnVisibility: visibleColumns,
    },
    onColumnVisibilityChange: updater => {
      setRevealNameFor(null);
      setColumnVisibility(updater);
    },
    enableGlobalFilter: true,
    globalFilterFn: schemaFieldFilter, // Use custom filter function that only searches in name, alias, and description
    defaultColumn: {
      enableResizing: true,
      size: 0,
      minSize: 0,
    },
  });

  // Table filter hook
  const { value: filterValue, onChange: handleFilterChange, searchValue } = useTableFilter(table);
  const { isCollapsed } = useContext(CollapsibleCardContext);
  const referencedCell = useRef<HTMLTableCellElement | null>(null);
  const preparedNavigation = useRef<string | null>(null);
  const scrolledNavigation = useRef<string | null>(null);
  const visibleRows = table.getRowModel().rows;
  // Read-only rows for the connector fields that the next run adds. They are not schema fields,
  // so they are not saved, counted, or edited.
  const pendingFields = useMemo(
    () =>
      getPendingConnectorFields(
        dataMart,
        (fieldsForStatusCount ?? fields).map(field => field.name)
      ).filter(name => name.toLowerCase().includes(searchValue)),
    [dataMart, fields, fieldsForStatusCount, searchValue]
  );
  const leafColumns = table.getVisibleLeafColumns();
  const pendingNameIndex = leafColumns.findIndex(column => column.id === 'name');

  useEffect(() => {
    if (!reference || preparedNavigation.current === reference.navigationKey) return;
    preparedNavigation.current = reference.navigationKey;
    handleFilterChange('');
    setRevealNameFor(reference.navigationKey);
  }, [reference, handleFilterChange]);

  // Wait for the card's expansion transition and any nested record rows to finish mounting.
  useEffect(() => {
    if (!reference || isCollapsed || scrolledNavigation.current === reference.navigationKey) return;
    const cell = referencedCell.current;
    if (!cell) return;
    const timeout = window.setTimeout(() => {
      cell.closest('tr')?.scrollIntoView({ block: 'center', inline: 'nearest' });
      scrolledNavigation.current = reference.navigationKey;
    }, 250);
    return () => {
      window.clearTimeout(timeout);
    };
  }, [reference, isCollapsed, visibleRows, columnVisibility]);

  // Use ref to track previous search value to prevent infinite loops
  const prevSearchValueRef = useRef<string>('');

  // Call onSearchChange callback when searchValue changes
  useEffect(() => {
    // Only call onSearchChange if the search value has actually changed
    if (onSearchChange && searchValue !== prevSearchValueRef.current) {
      prevSearchValueRef.current = searchValue;
      onSearchChange(searchValue);
    }
  }, [searchValue, onSearchChange]);

  // A new field is appended, so after an add the last row is the new one. Count the top-level
  // fields (BigQuery passes them for the status counts): a record that opens or closes changes
  // the number of rows, not this count.
  const lastNameCell = useRef<HTMLTableCellElement | null>(null);
  const topLevelCount = (fieldsForStatusCount ?? fields).length;
  const topLevelCountBeforeAdd = useRef<number | null>(null);
  const revealAdded = (add: () => void) => () => {
    topLevelCountBeforeAdd.current = topLevelCount;
    handleFilterChange('');
    // Tell the parent now, not in the effect above: records that the search opened then close in
    // the render of the add, so the new row does not move after it gets the focus.
    prevSearchValueRef.current = '';
    onSearchChange?.('');
    add();
  };
  const addField = onAddRow && revealAdded(onAddRow);
  const addCalculatedField = onAddCalculatedField && revealAdded(onAddCalculatedField);

  useEffect(() => {
    const countBefore = topLevelCountBeforeAdd.current;
    topLevelCountBeforeAdd.current = null;
    const cell = lastNameCell.current;
    const row = cell?.closest('tr');
    if (countBefore === null || topLevelCount <= countBefore || !cell || !row) return;
    const { top, bottom } = row.getBoundingClientRect();
    if (top < 0 || bottom > window.innerHeight) {
      row.scrollIntoView({ block: 'center', inline: 'nearest' });
    }
    cell.querySelector<HTMLElement>('[role="button"]')?.focus({ preventScroll: true });
  }, [fields, topLevelCount]);

  // Calculate status counts
  const statusCounts = useMemo(() => {
    const counts: Record<DataMartSchemaFieldStatus, number> = {
      [DataMartSchemaFieldStatus.CONNECTED]: 0,
      [DataMartSchemaFieldStatus.CONNECTED_WITH_DEFINITION_MISMATCH]: 0,
      [DataMartSchemaFieldStatus.DISCONNECTED]: 0,
    };

    // Use fieldsForStatusCount if provided, otherwise use all fields
    const fieldsToCount = fieldsForStatusCount ?? fields;

    fieldsToCount.forEach(field => {
      if (field.status in counts) {
        counts[field.status]++;
      }
    });

    return counts;
  }, [fields, fieldsForStatusCount]);

  // Generate unique IDs for accessibility
  const searchInputId = 'schema-fields-search-input';
  const tableId = 'schema-fields-table';

  return (
    <div className='space-y-4'>
      {addField && (
        <TableToolbar
          table={table}
          searchInputId={searchInputId}
          onAddField={addField}
          onAddCalculatedField={addCalculatedField}
          filterValue={filterValue}
          onFilterChange={handleFilterChange}
          statusCounts={statusCounts}
          disabled={isSchemaActualizationLoading}
          schemaToolbar={schemaToolbar}
        />
      )}
      <div className='mb-0 w-full'>
        <Table id={tableId} className='w-full table-auto' role='table'>
          <TableHeader className='bg-transparent'>
            {table.getHeaderGroups().map(headerGroup => (
              <TableRow key={headerGroup.id} className='hover:bg-transparent'>
                {headerGroup.headers.map(header => (
                  <TableHead
                    key={header.id}
                    className='bg-secondary dark:bg-background'
                    style={getStickyColumnStyle(header.column.id, {
                      width: header.getSize() !== 0 ? header.getSize() : undefined,
                      whiteSpace: 'nowrap',
                      cursor: 'default',
                    })}
                  >
                    {header.isPlaceholder
                      ? null
                      : typeof header.column.columnDef.header === 'function'
                        ? header.column.columnDef.header(header.getContext())
                        : header.column.columnDef.header}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody
            // The bottom edge closes the last row (`[&_tr:last-child]:border-0` takes that row's own
            // separator away), so it uses the same separator colour as the rows above it.
            className='border-border-on-muted border-b bg-white dark:bg-white/1'
          >
            {visibleRows.length ? (
              <DragContext {...dragContextProps}>
                {visibleRows.map(row => {
                  const isReferenced =
                    reference !== null &&
                    row.original.name === reference.leafName &&
                    ('path' in row.original
                      ? row.original.path === reference.path
                      : row.original.name === reference.name);
                  const nameCellRef = isReferenced
                    ? referencedCell
                    : row.index === fields.length - 1
                      ? lastNameCell
                      : undefined;
                  const cells = row.getVisibleCells();
                  const band = rowCellSpan?.bandFor(row);
                  const spannedIds = band?.length ? new Set(band) : undefined;
                  // Resolved against the VISIBLE cells, not the band: a hidden column anywhere in
                  // the band — its first, its last — shortens the span instead of running the row
                  // one cell long or losing the spanning cell altogether.
                  const spanStart = spannedIds
                    ? cells.findIndex(cell => spannedIds.has(cell.column.id))
                    : -1;
                  let spanEnd = spanStart;
                  while (
                    spanEnd !== -1 &&
                    spanEnd + 1 < cells.length &&
                    spannedIds?.has(cells[spanEnd + 1].column.id)
                  ) {
                    spanEnd++;
                  }

                  return (
                    <RowComponent
                      key={row.id}
                      id={getRowId ? getRowId(row) : row.index}
                      row={row}
                      className={cn(
                        // The cells below are painted `dark:bg-muted`, on which the ordinary
                        // `border` colour is invisible in the dark theme — see `--border-on-muted`.
                        'border-border-on-muted',
                        row.original.isHiddenForReporting && 'opacity-70',
                        isReferenced && 'scroll-mt-16'
                      )}
                    >
                      {cells.map((cell, index) => {
                        if (spanStart !== -1 && index > spanStart && index <= spanEnd) return null;
                        const colSpan =
                          index === spanStart && spanEnd > spanStart ? spanEnd - spanStart + 1 : 1;
                        const covered = cells.slice(index, index + colSpan);
                        const size = covered.reduce((total, c) => total + c.column.getSize(), 0);
                        return (
                          <TableCell
                            key={cell.id}
                            ref={cell.column.id === 'name' ? nameCellRef : undefined}
                            data-referenced-field={
                              isReferenced && cell.column.id === 'name' ? reference.name : undefined
                            }
                            colSpan={colSpan > 1 ? colSpan : undefined}
                            className={cn(
                              'bg-background dark:bg-muted',
                              // Keep sticky cells opaque, with the tint layered above the base.
                              isReferenced &&
                                'from-primary/10 to-primary/10 dark:from-primary/15 dark:to-primary/15 bg-linear-to-r'
                            )}
                            style={getStickyColumnStyle(cell.column.id, {
                              width: size !== 0 ? size : undefined,
                              // `pre` keeps a name or a formula on one line; a column that
                              // declares itself prose folds instead, line breaks kept.
                              whiteSpace: cell.column.columnDef.meta?.wrap ? 'pre-wrap' : 'pre',
                              paddingTop: 8,
                              paddingBottom: 8,
                            })}
                          >
                            {cell.column.columnDef.cell &&
                            typeof cell.column.columnDef.cell === 'function'
                              ? cell.column.columnDef.cell(cell.getContext())
                              : null}
                          </TableCell>
                        );
                      })}
                    </RowComponent>
                  );
                })}
              </DragContext>
            ) : pendingFields.length ? null : (
              <TableRow>
                <TableCell
                  colSpan={columns.length}
                  className='text-center text-gray-400'
                  style={{ whiteSpace: 'nowrap' }}
                >
                  Output schema has no configured fields
                </TableCell>
              </TableRow>
            )}
            {pendingFields.map(name => (
              <TableRow key={`pending-${name}`} className='border-border-on-muted'>
                {leafColumns.slice(0, pendingNameIndex + 1).map(column => (
                  <TableCell
                    key={column.id}
                    className='bg-background dark:bg-muted text-muted-foreground'
                    style={getStickyColumnStyle(column.id, {
                      whiteSpace: 'pre',
                      paddingTop: 8,
                      paddingBottom: 8,
                    })}
                  >
                    {column.id === 'status' && (
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <CircleDashed
                              className='h-5 w-5'
                              role='img'
                              aria-label='Waiting for a run'
                              tabIndex={0}
                            />
                          </TooltipTrigger>
                          <TooltipContent>
                            <div className='text-xs font-medium'>Waiting for a run</div>
                            <div className='mt-1 max-w-xs text-xs break-words whitespace-normal'>
                              This field is in the connector setup, but not in the storage table yet
                            </div>
                          </TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                    )}
                    {column.id === 'name' && name}
                  </TableCell>
                ))}
                {pendingNameIndex + 1 < leafColumns.length && (
                  <TableCell
                    colSpan={leafColumns.length - pendingNameIndex - 1}
                    className='bg-background dark:bg-muted text-muted-foreground'
                  >
                    Run the connector to add this field to the Output Schema
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {addField && (
        // `flex-1`, not `w-full`: Button's own base class sets `shrink-0`, so two 100%-wide
        // buttons overflowed this row by exactly its width and pushed the second one out of the
        // card. Growing from a zero basis splits the row between them, and leaves a lone
        // "Add Field" filling it exactly as it did before.
        <div className='flex'>
          <Button
            variant='outline'
            className={cn(
              'bg-background dark:bg-muted flex-1 rounded-t-none border-0',
              // The two halves are one footer, not two pills: the corner each keeps on the side
              // they meet notched their junction. Only the INNER corner goes, and only when there
              // is something to meet — a lone "Add Field" fills the row and keeps both.
              addCalculatedField && 'rounded-br-none'
            )}
            onClick={addField}
            disabled={isSchemaActualizationLoading}
            aria-label='Add new field'
          >
            <Plus className='h-4 w-4' aria-hidden='true' />
            Add Field
          </Button>
          {addCalculatedField && (
            <Button
              variant='outline'
              // `border-border-on-muted`, like the rows: the divider sits on a `dark:bg-muted` surface.
              className='bg-background dark:bg-muted border-border-on-muted flex-1 rounded-t-none rounded-bl-none border-0 border-l'
              onClick={addCalculatedField}
              disabled={isSchemaActualizationLoading}
              aria-label='Add calculated field'
            >
              <FunctionSquare className='h-4 w-4' aria-hidden='true' />
              Add Calculated Field
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
