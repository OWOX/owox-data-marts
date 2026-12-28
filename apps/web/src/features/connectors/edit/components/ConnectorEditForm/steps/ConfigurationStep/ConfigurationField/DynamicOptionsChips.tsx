import { useMemo, useState } from 'react';
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxValue,
  useComboboxAnchor,
} from '@owox/ui/components/combobox';
import type {
  ConnectorFieldOptionResponseApiDto,
  ConnectorSpecificationResponseApiDto,
} from '../../../../../../shared/api/types';
import { IdWithName } from '../../../../../../../../shared/components/Combobox/IdWithName.tsx';
import {
  findListOption,
  sameListValue,
  splitListValue,
} from '../../../../../../shared/utils/dynamic-options.utils';

interface DynamicOptionsChipsProps {
  /** Id of the input, so a `<label htmlFor>` names the combobox. */
  id: string;
  /** The comma-joined values. */
  value: string;
  onValueChange: (value: string) => void;
  /** The options to pick from when `listLoaded`; otherwise they only name the chips. */
  options: readonly ConnectorFieldOptionResponseApiDto[];
  /** The list loaded with options, so typed text is a search, not a value. */
  listLoaded: boolean;
  parse: ConnectorSpecificationResponseApiDto['parse'];
  placeholder: string;
  emptyMessage: string;
  ariaInvalid?: boolean;
  ariaDescribedBy?: string;
}

/** A MULTIPLE field: the picked and typed values as chips, saved as one comma-joined string. */
export function DynamicOptionsChips({
  id,
  value,
  onValueChange,
  options,
  listLoaded,
  parse,
  placeholder,
  emptyMessage,
  ariaInvalid,
  ariaDescribedBy,
}: DynamicOptionsChipsProps) {
  const anchorRef = useComboboxAnchor();
  const [query, setQuery] = useState('');
  const picked = splitListValue(value);
  // A map, so a search over a long list does not scan the list for each row.
  const labels = useMemo(
    () => new Map(options.map(option => [option.value, option.label])),
    [options]
  );
  const labelOf = (item: string) =>
    labels.get(item) ?? findListOption(options, item, parse)?.label ?? item;

  // While a new list loads, the previous one only names the chips: its values may not fit the new settings.
  const pickable = listLoaded ? options : [];
  const typed = query.trim();
  // A picked value is not offered again: the combobox would remove it instead.
  const typedItem =
    typed !== '' &&
    !pickable.some(option => sameListValue(option.value, typed, parse)) &&
    !picked.some(item => sameListValue(item, typed, parse))
      ? typed
      : null;
  const items = pickable.map(option => option.value);
  if (typedItem !== null) items.push(typedItem);

  const commit = (next: string[]) => {
    // Typed text may hold several values; the saved list always joins them with commas.
    onValueChange(splitListValue(next.join(',')).join(','));
    setQuery('');
  };

  return (
    <Combobox
      multiple
      items={items}
      value={picked}
      onValueChange={commit}
      inputValue={query}
      onInputValueChange={setQuery}
      filter={(item: string, search: string) =>
        item === typedItem ||
        [labelOf(item), item].some(text => text.toLowerCase().includes(search.toLowerCase())) ||
        // The typed text is not offered when it is this value by the parse rule, so list the value.
        sameListValue(item, search.trim(), parse)
      }
      isItemEqualToValue={(item: string, other: string) => sameListValue(item, other, parse)}
      itemToStringLabel={labelOf}
      autoHighlight
    >
      <ComboboxChips ref={anchorRef}>
        <ComboboxValue>
          {(values: string[]) => (
            <>
              {values.map(item => (
                <ComboboxChip
                  key={item}
                  className='max-w-[200px]'
                  removeLabel={`Remove ${labelOf(item)}`}
                >
                  <span className='truncate'>{labelOf(item)}</span>
                </ComboboxChip>
              ))}
              <ComboboxChipsInput
                id={id}
                placeholder={values.length === 0 ? placeholder : undefined}
                aria-invalid={ariaInvalid}
                aria-describedby={ariaDescribedBy}
                // Without a list, typing is the only way in, so a pasted list is not lost on Next.
                onBlur={() => {
                  if (
                    !listLoaded &&
                    typed !== '' &&
                    !picked.some(item => sameListValue(item, typed, parse))
                  ) {
                    commit([...picked, findListOption(options, typed, parse)?.value ?? typed]);
                  }
                }}
              />
            </>
          )}
        </ComboboxValue>
      </ComboboxChips>
      <ComboboxContent anchor={anchorRef}>
        <ComboboxEmpty>{emptyMessage}</ComboboxEmpty>
        <ComboboxList>
          {(item: string) => (
            <ComboboxItem key={item} value={item}>
              {item === typedItem ? (
                `Use "${item}"`
              ) : (
                <IdWithName id={labelOf(item)} name={item} truncateId />
              )}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
