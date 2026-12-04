import { Tooltip, TooltipContent, TooltipTrigger } from '@owox/ui/components/tooltip';
import { FunctionSquare, Loader2, RefreshCw, Sparkles } from 'lucide-react';
import { Button } from '@owox/ui/components/button';
import { SearchInput } from '@owox/ui/components/common/search-input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@owox/ui/components/dropdown-menu';
import type { Table } from '@tanstack/react-table';
import { Plus } from 'lucide-react';
import { useRef } from 'react';
import type { BaseSchemaField } from '../../../../../shared/types/data-mart-schema.types';
import { DataMartSchemaFieldStatus } from '../../../../../shared/types/data-mart-schema.types';
import { SchemaFieldStatusIcon } from '../fields';
import type { SchemaToolbar } from '../../types/schema-toolbar';

/**
 * Props for the TableToolbar component
 */
interface TableToolbarProps<TData extends BaseSchemaField> {
  /** The table instance */
  table: Table<TData>;
  /** Unique identifier for the search input */
  searchInputId: string;
  /** Adds a field. The add button calls it, or its menu item "Field". */
  onAddField: () => void;
  /** Second add action. When given, the add button opens a menu with both. */
  onAddCalculatedField?: () => void;
  /** Current filter value */
  filterValue: string;
  /** Callback function to call when the filter value changes */
  onFilterChange: (value: string) => void;
  /** Optional counts of fields by status */
  statusCounts?: Record<DataMartSchemaFieldStatus, number>;
  /** Whether the add field button should be disabled */
  disabled?: boolean;
  /** Additional schema toolbar actions. */
  schemaToolbar: SchemaToolbar;
}

/**
 * Table toolbar component containing search, status counts, and add button
 * Provides controls for filtering and adding new fields to the table
 */
export function TableToolbar<TData extends BaseSchemaField>({
  searchInputId,
  onAddField,
  onAddCalculatedField,
  filterValue,
  onFilterChange,
  statusCounts,
  disabled = false,
  schemaToolbar,
}: TableToolbarProps<TData>) {
  // A menu choice runs after the menu closes: the menu would otherwise keep the focus, or
  // return it to its button, instead of letting it go to the new row.
  const chosenAdd = useRef<(() => void) | null>(null);

  const addButton = (
    <Button
      type='button'
      variant='outline'
      onClick={onAddCalculatedField ? undefined : onAddField}
      disabled={disabled}
      aria-label='Add field'
    >
      <Plus className='h-4 w-4' aria-hidden='true' />
      <span className='hidden 2xl:inline'>Add Field</span>
    </Button>
  );

  return (
    // Wraps when the search would get less than its 160 px basis: the buttons then take a second
    // line, at the right edge.
    <div className='mb-4 flex flex-wrap items-center justify-between gap-2 last:mb-0'>
      <div className='flex min-w-0 grow basis-40 items-center gap-2'>
        <SearchInput
          id={searchInputId}
          placeholder='Search fields'
          value={filterValue}
          onChange={onFilterChange}
          className='border-muted dark:border-muted/50 w-full min-w-0 rounded-md border bg-white pl-8 text-sm dark:bg-white/4 dark:hover:bg-white/8'
          wrapperClassName='w-full min-w-40 max-w-128'
          aria-label='Search fields'
        />
      </div>
      <div className='ml-auto flex flex-shrink-0 items-center gap-2'>
        {(statusCounts ?? schemaToolbar.qualityStatus) && (
          <div className='mr-3 flex items-center gap-4 border-r pr-4'>
            {statusCounts &&
              Object.entries(statusCounts).map(([status, count]) => {
                if (count === 0) return null;
                return (
                  <div key={status} className='flex items-center gap-1'>
                    <SchemaFieldStatusIcon status={status as DataMartSchemaFieldStatus} />
                    <span className='text-sm font-medium text-gray-500'>{count}</span>
                  </div>
                );
              })}
            {schemaToolbar.qualityStatus}
          </div>
        )}
        {schemaToolbar.showAiHelper && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type='button'
                variant='outline'
                disabled={schemaToolbar.ai.disabled}
                onClick={schemaToolbar.ai.onGenerateMetadata}
                aria-label='Generate field aliases &amp; descriptions'
              >
                {schemaToolbar.ai.loading.metadata ? (
                  <Loader2 className='h-4 w-4 animate-spin' aria-hidden='true' />
                ) : (
                  <Sparkles className='h-4 w-4' aria-hidden='true' />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent>Generate aliases &amp; descriptions for all fields</TooltipContent>
          </Tooltip>
        )}

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type='button'
              variant='outline'
              onClick={schemaToolbar.refresh.onClick}
              disabled={schemaToolbar.refresh.disabled}
            >
              <RefreshCw className='h-4 w-4' aria-hidden='true' />
              <span className='hidden 2xl:inline'>Refresh schema</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Refresh schema</TooltipContent>
        </Tooltip>

        {onAddCalculatedField ? (
          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>{addButton}</DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>Add field</TooltipContent>
            </Tooltip>
            <DropdownMenuContent
              align='end'
              onCloseAutoFocus={event => {
                const add = chosenAdd.current;
                if (!add) return;
                chosenAdd.current = null;
                event.preventDefault();
                add();
              }}
            >
              <DropdownMenuItem
                onSelect={() => {
                  chosenAdd.current = onAddField;
                }}
              >
                <Plus className='h-4 w-4' aria-hidden='true' />
                Field
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  chosenAdd.current = onAddCalculatedField;
                }}
              >
                <FunctionSquare className='h-4 w-4' aria-hidden='true' />
                Calculated field
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>{addButton}</TooltipTrigger>
            <TooltipContent>Add field</TooltipContent>
          </Tooltip>
        )}

        {schemaToolbar.previewAction}
      </div>
    </div>
  );
}
