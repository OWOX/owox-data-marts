import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { EyeOff, Info, MoreHorizontal, Eye, Search, Sigma } from 'lucide-react';
import { Button } from '@owox/ui/components/button';
import { FormItem } from '@owox/ui/components/form';
import { ExternalAnchor } from '@owox/ui/components/common/external-anchor';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@owox/ui/components/dropdown-menu';
import { AllowedAggregationsSelect } from './AllowedAggregationsSelect';
import { Input } from '@owox/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@owox/ui/components/select';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@owox/ui/components/table';
import { Tabs, TabsList, TabsTrigger } from '@owox/ui/components/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@owox/ui/components/tooltip';
import { cn } from '@owox/ui/lib/utils';
import {
  AGGREGATE_FUNCTIONS,
  type AggregateFunction,
  type BlendedField,
  type BlendedFieldOverride,
} from '../../../shared/types/relationship.types';
import {
  effectiveAggregationType,
  resolveFieldGovernance,
  sameAggregationCategory,
} from '../../../shared/utils/aggregation-governance';
import { useDebounce } from '../../../../../hooks/useDebounce';
import { isArrayFieldType, isBoolType } from '../ReportColumnPicker/output-controls-operators';

type FilterMode = 'all' | 'visible' | 'hidden';

const DEDUP_DOCS_URL =
  'https://docs.owox.com/docs/getting-started/setup-guide/joinable-data-marts/#dedup';

interface SourceFieldsTableProps {
  fields: BlendedField[];
  onFieldOverrideChange: (fieldName: string, override: Partial<BlendedFieldOverride>) => void;
  /**
   * Optional slot rendered to the left of the filtering block in the toolbar.
   * Used by RelationshipAccordionItem to render the Output Alias input in the
   * same row as the field filters, matching the Join Settings layout.
   */
  leadingToolbar?: ReactNode;
  /**
   * `inline` (default): muted panels side by side, for the Data Setup row. `sheet`: white cards
   * one under another, the table in a card of its own, for a side sheet's muted body.
   */
  variant?: 'inline' | 'sheet';
}

function FieldAliasInput({
  initialValue,
  onSave,
}: {
  initialValue: string;
  onSave: (value: string) => void;
}) {
  const [value, setValue] = useState(initialValue);
  const debouncedValue = useDebounce(value, 500);
  const lastSaved = useRef(initialValue);
  // Hold the latest `onSave` in a ref so the debounced effect below only fires
  // when `debouncedValue` actually changes — wiring `onSave` directly into the
  // dep array would restart debounce on every parent render that passes an
  // inline callback.
  const onSaveRef = useRef(onSave);
  useEffect(() => {
    onSaveRef.current = onSave;
  }, [onSave]);

  useEffect(() => {
    if (debouncedValue !== lastSaved.current) {
      onSaveRef.current(debouncedValue);
      lastSaved.current = debouncedValue;
    }
  }, [debouncedValue]);

  return (
    <Input
      value={value}
      onChange={e => {
        setValue(e.target.value);
      }}
      onBlur={() => {
        if (value !== lastSaved.current) {
          onSave(value);
          lastSaved.current = value;
        }
      }}
      className='h-8 w-full'
    />
  );
}

const COLUMN_COUNT = 6;

export function SourceFieldsTable({
  fields,
  onFieldOverrideChange,
  leadingToolbar,
  variant = 'inline',
}: SourceFieldsTableProps) {
  const isSheet = variant === 'sheet';
  const [searchValue, setSearchValue] = useState('');
  // Re-run the filter on the debounced value so typing stays responsive on
  // schemas with hundreds of fields (the input itself always reflects the
  // latest keystroke).
  const debouncedSearch = useDebounce(searchValue, 250);
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [hiddenOverrides, setHiddenOverrides] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setHiddenOverrides({});
  }, [fields]);

  const isFieldHidden = useCallback(
    (fieldName: string): boolean => {
      if (fieldName in hiddenOverrides) return hiddenOverrides[fieldName];
      const field = fields.find(f => f.originalFieldName === fieldName);
      return field?.isHidden ?? false;
    },
    [fields, hiddenOverrides]
  );

  const filteredFields = useMemo(() => {
    let result = fields;
    if (debouncedSearch.trim()) {
      const q = debouncedSearch.toLowerCase();
      result = result.filter(
        f =>
          f.originalFieldName.toLowerCase().includes(q) ||
          (f.sourceFieldType ?? f.type).toLowerCase().includes(q) ||
          f.alias.toLowerCase().includes(q) ||
          f.description.toLowerCase().includes(q)
      );
    }
    if (filterMode === 'visible') {
      result = result.filter(f => !isFieldHidden(f.originalFieldName));
    } else if (filterMode === 'hidden') {
      result = result.filter(f => isFieldHidden(f.originalFieldName));
    }
    return result;
  }, [fields, debouncedSearch, filterMode, isFieldHidden]);

  const toggleHidden = (fieldName: string) => {
    const newHidden = !isFieldHidden(fieldName);
    setHiddenOverrides(prev => ({ ...prev, [fieldName]: newHidden }));
    onFieldOverrideChange(fieldName, { isHidden: newHidden });
  };

  const totalCount = fields.length;
  const hiddenCount = fields.filter(f => isFieldHidden(f.originalFieldName)).length;
  const visibleCount = totalCount - hiddenCount;

  const headCellClass = 'bg-secondary dark:bg-background sticky top-0 z-10';

  const filteringBlock = (
    <FormItem
      {...(isSheet
        ? { variant: 'default' }
        : {
            variant: 'light',
            className: 'bg-muted/50 flex flex-col gap-1.5 rounded-md p-3 dark:bg-white/5',
          })}
    >
      <label className='flex items-center gap-1.5 text-sm font-medium'>
        Fields filtering
        <Tooltip>
          <TooltipTrigger asChild>
            <span className='text-muted-foreground/50 hover:text-muted-foreground shrink-0 transition-colors'>
              <Info className='size-4 shrink-0' />
            </span>
          </TooltipTrigger>
          <TooltipContent side='top' className='max-w-xs'>
            Search and filter the fields exposed to reports from this data mart.
          </TooltipContent>
        </Tooltip>
      </label>
      <div className='flex items-center gap-2'>
        <div className='relative flex-1'>
          <Search className='text-muted-foreground pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2' />
          <Input
            placeholder='Search fields'
            value={searchValue}
            onChange={e => {
              setSearchValue(e.target.value);
            }}
            className='bg-background h-8 pl-7 text-sm dark:bg-white/5'
          />
        </div>
        <Tabs
          value={filterMode}
          onValueChange={v => {
            setFilterMode(v as FilterMode);
          }}
        >
          <TabsList>
            <TabsTrigger value='all'>All ({totalCount})</TabsTrigger>
            <TabsTrigger value='visible'>Visible ({visibleCount})</TabsTrigger>
            <TabsTrigger value='hidden'>Hidden ({hiddenCount})</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
    </FormItem>
  );

  return (
    <div className={isSheet ? 'flex flex-col gap-2' : 'space-y-3 py-2'}>
      {isSheet ? (
        <>
          {leadingToolbar}
          {filteringBlock}
        </>
      ) : leadingToolbar ? (
        <div className='grid grid-cols-2 gap-3'>
          {filteringBlock}
          {leadingToolbar}
        </div>
      ) : (
        filteringBlock
      )}

      <div
        className={cn(
          'relative max-h-[400px] w-full overflow-auto',
          isSheet && 'rounded-md bg-white dark:bg-white/4'
        )}
      >
        {/* Narrower than this (the relationship sheet on the Models canvas), the table scrolls
            sideways rather than squeezing the Alias inputs to a few characters. */}
        <table className='w-full min-w-[680px] table-auto caption-bottom text-sm'>
          <TableHeader className='bg-transparent'>
            <TableRow className='hover:bg-transparent'>
              <TableHead className={`${headCellClass} w-[24%]`}>
                <Tooltip>
                  <TooltipTrigger className='cursor-default'>Name</TooltipTrigger>
                  <TooltipContent>Field name in the source data mart</TooltipContent>
                </Tooltip>
              </TableHead>
              <TableHead className={`${headCellClass} w-[18%]`}>
                <Tooltip>
                  <TooltipTrigger className='cursor-default'>Alias</TooltipTrigger>
                  <TooltipContent>Alternative name for the field</TooltipContent>
                </Tooltip>
              </TableHead>
              <TableHead className={`${headCellClass} w-[12%]`}>
                <Tooltip>
                  <TooltipTrigger className='cursor-default'>Type</TooltipTrigger>
                  <TooltipContent>Data type of the field</TooltipContent>
                </Tooltip>
              </TableHead>
              <TableHead className={`${headCellClass} w-[18%]`}>
                <Tooltip>
                  <TooltipTrigger className='cursor-default'>Dedup</TooltipTrigger>
                  <TooltipContent>
                    <p>
                      Deduplication rollup — collapses a joined field to one row per join key so the
                      join never multiplies rows.{' '}
                      <ExternalAnchor
                        href={DEDUP_DOCS_URL}
                        className='hover:text-foreground underline'
                      >
                        Learn more
                      </ExternalAnchor>
                    </p>
                  </TooltipContent>
                </Tooltip>
              </TableHead>
              <TableHead className={`${headCellClass} w-[23%]`}>
                <Tooltip>
                  <TooltipTrigger
                    className='flex cursor-default items-center gap-1'
                    aria-label='Available aggregations'
                  >
                    <Sigma className='h-3.5 w-3.5' />
                    available
                  </TooltipTrigger>
                  <TooltipContent>
                    Available aggregations — functions a report may apply to this field after the
                    join.
                  </TooltipContent>
                </Tooltip>
              </TableHead>
              <TableHead className={`${headCellClass} w-[5%]`} />
            </TableRow>
          </TableHeader>
          <TableBody className='border-b border-gray-200 bg-white dark:border-white/4 dark:bg-white/1'>
            {filteredFields.map(field => {
              const hidden = isFieldHidden(field.originalFieldName);
              const sourceType = field.sourceFieldType ?? field.type;
              const isArray = isArrayFieldType(sourceType);
              return (
                <TableRow
                  key={field.originalFieldName}
                  className={`group ${hidden ? 'opacity-60' : ''}`}
                >
                  <TableCell style={{ paddingTop: 8, paddingBottom: 8 }}>
                    <div className='flex items-center gap-1.5'>
                      <span className='font-medium'>{field.originalFieldName}</span>
                      {hidden && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <EyeOff className='text-muted-foreground h-3.5 w-3.5 shrink-0' />
                          </TooltipTrigger>
                          <TooltipContent>Hidden from reports</TooltipContent>
                        </Tooltip>
                      )}
                      {field.description && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span className='text-muted-foreground/50 hover:text-muted-foreground inline-flex shrink-0 opacity-0 transition-opacity group-hover:opacity-100'>
                              <Info className='h-3.5 w-3.5' />
                            </span>
                          </TooltipTrigger>
                          <TooltipContent side='top' className='max-w-xs'>
                            {field.description}
                          </TooltipContent>
                        </Tooltip>
                      )}
                    </div>
                  </TableCell>
                  <TableCell style={{ paddingTop: 8, paddingBottom: 8 }}>
                    <FieldAliasInput
                      initialValue={field.alias}
                      onSave={value => {
                        onFieldOverrideChange(field.originalFieldName, { alias: value });
                      }}
                    />
                  </TableCell>
                  <TableCell
                    className='text-muted-foreground'
                    style={{ paddingTop: 8, paddingBottom: 8 }}
                  >
                    {sourceType}
                  </TableCell>
                  <TableCell style={{ paddingTop: 8, paddingBottom: 8 }}>
                    {isArray ? (
                      'JSON array'
                    ) : field.calculated?.level === 'metric' ? (
                      // Computed over the distinct joined rows of a group: no dedup applies.
                      'Aggregated formula'
                    ) : (
                      <Select
                        value={field.aggregateFunction}
                        onValueChange={value => {
                          const aggregateFunction = value as AggregateFunction;
                          const override: Partial<BlendedFieldOverride> = { aggregateFunction };
                          // Reset the analyst-allowed set to the new effective type's default ONLY
                          // when the dedup change crosses aggregation categories (e.g. string→number):
                          // that surfaces SUM for an integer-producing dedup instead of pruning to
                          // "none". A same-category change (SUM→MIN) keeps the current selection; and
                          // an explicit empty set (`[]` = analyst turned all off) is preserved, never
                          // silently re-enabled — omit postJoinAggregations in both cases.
                          if (
                            (field.postJoinAggregations?.length ?? 0) > 0 &&
                            !sameAggregationCategory(
                              effectiveAggregationType(sourceType, field.aggregateFunction),
                              effectiveAggregationType(sourceType, aggregateFunction)
                            )
                          ) {
                            const newEffectiveType = effectiveAggregationType(
                              sourceType,
                              aggregateFunction
                            );
                            override.postJoinAggregations =
                              resolveFieldGovernance(newEffectiveType).allowedAggregations;
                          }
                          onFieldOverrideChange(field.originalFieldName, override);
                        }}
                      >
                        <SelectTrigger size='sm' className='h-8 w-full'>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {AGGREGATE_FUNCTIONS.filter(
                            fn => !fn.startsWith('BOOL_') || isBoolType(sourceType)
                          ).map(fn => (
                            <SelectItem key={fn} value={fn}>
                              {fn}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </TableCell>
                  <TableCell style={{ paddingTop: 8, paddingBottom: 8 }}>
                    {isArray ? (
                      'None'
                    ) : (
                      <AllowedAggregationsSelect
                        value={field.postJoinAggregations ?? []}
                        fieldType={effectiveAggregationType(sourceType, field.aggregateFunction)}
                        onChange={next => {
                          onFieldOverrideChange(field.originalFieldName, {
                            postJoinAggregations: next,
                          });
                        }}
                        ariaLabel={`Available aggregations for ${field.originalFieldName}`}
                      />
                    )}
                  </TableCell>
                  <TableCell className='text-right' style={{ paddingTop: 8, paddingBottom: 8 }}>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant='ghost'
                          size='sm'
                          className='h-8 w-8 p-0 opacity-0 transition-opacity group-hover:opacity-100 data-[state=open]:opacity-100'
                          aria-label='Row actions'
                        >
                          <MoreHorizontal className='h-4 w-4' />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align='end'>
                        <DropdownMenuItem
                          className='cursor-pointer'
                          onClick={() => {
                            toggleHidden(field.originalFieldName);
                          }}
                        >
                          {hidden ? (
                            <>
                              <Eye className='mr-2 h-4 w-4' />
                              Show in reports
                            </>
                          ) : (
                            <>
                              <EyeOff className='mr-2 h-4 w-4' />
                              Hide from reports
                            </>
                          )}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              );
            })}
            {filteredFields.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={COLUMN_COUNT}
                  className='text-center text-gray-400'
                  style={{ whiteSpace: 'nowrap' }}
                >
                  {fields.length === 0
                    ? 'No fields are available in the source Data Mart'
                    : 'No fields match the current filter'}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </table>
      </div>
    </div>
  );
}
