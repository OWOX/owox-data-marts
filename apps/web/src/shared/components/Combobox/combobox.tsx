import * as React from 'react';
import { Check, ChevronsUpDown, X } from 'lucide-react';

import { Button } from '@owox/ui/components/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@owox/ui/components/command';
import { Popover, PopoverContent, PopoverTrigger } from '@owox/ui/components/popover';
import { cn } from '@owox/ui/lib/utils';

export interface ComboboxOption {
  value: string;
  label: string;
  /** What a search matches; the value and label when omitted. */
  keywords?: string[];
  /** Keeps the item listed whatever the search says; it renders last, outside any group. */
  forceMount?: boolean;
  group?: string;
  separator?: boolean;
  disabled?: boolean;
}

interface ComboboxProps {
  /** Id of the trigger, so a `<label htmlFor>` names the combobox. */
  id?: string;
  options: ComboboxOption[];
  value: string;
  onValueChange: (value: string) => void;
  onOpenChange?: (open: boolean) => void;
  placeholder?: string;
  emptyMessage?: string;
  className?: string;
  disabled?: boolean;
  ariaLabel?: string;
  ariaInvalid?: boolean;
  ariaDescribedBy?: string;
  /** Lets the member pick the typed text when it is not an option. */
  allowCustomValue?: boolean;
  /** Shows a button that clears the value. */
  clearable?: boolean;
  searchPlaceholder?: string;
  /** `active` is true for the list item that the pointer or the arrow keys point to. */
  renderLabel?: (
    option: ComboboxOption,
    context: 'trigger' | 'item',
    active: boolean
  ) => React.ReactNode;
}

function filterOptions(value: string, search: string, keywords?: string[]): number {
  const searchTarget = keywords?.join(' ') ?? value;
  return searchTarget.toLowerCase().includes(search.toLowerCase()) ? 1 : 0;
}

export function Combobox({
  id,
  options,
  value,
  onValueChange,
  onOpenChange,
  placeholder = 'Select an option',
  emptyMessage = 'No results found.',
  className,
  disabled = false,
  ariaLabel,
  ariaInvalid,
  ariaDescribedBy,
  allowCustomValue = false,
  clearable = false,
  searchPlaceholder = 'Search...',
  renderLabel,
}: ComboboxProps) {
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const [open, setOpen] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState('');
  const [activeValue, setActiveValue] = React.useState(value);

  const handleOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen);
      if (nextOpen) {
        setActiveValue(value);
        setSearchQuery('');
      }
      onOpenChange?.(nextOpen);
    },
    [onOpenChange, value]
  );

  const groupedOptions = React.useMemo(() => {
    const groups: Record<string, ComboboxOption[]> = {};

    options.forEach(option => {
      if (option.forceMount) return;
      const groupName = option.group ?? '';
      if (!Object.prototype.hasOwnProperty.call(groups, groupName)) {
        groups[groupName] = [];
      }
      groups[groupName].push(option);
    });

    return groups;
  }, [options]);

  const selectedOption = options.find(option => option.value === value);

  const handleSelect = React.useCallback(
    (optionValue: string) => {
      onValueChange(optionValue);
      requestAnimationFrame(() => {
        setSearchQuery('');
        setOpen(false);
      });
    },
    [onValueChange]
  );

  const renderItem = (option: ComboboxOption) => (
    <React.Fragment key={option.value}>
      {option.separator && <CommandSeparator />}
      <CommandItem
        value={option.value}
        onSelect={() => {
          handleSelect(option.value);
        }}
        keywords={option.keywords ?? [option.value, option.label]}
        forceMount={option.forceMount}
        disabled={option.disabled}
        className='min-w-0 justify-between'
      >
        {renderLabel ? (
          renderLabel(option, 'item', option.value === activeValue)
        ) : (
          <span className='min-w-0 flex-1 truncate'>{option.label}</span>
        )}
        <Check
          className={cn(
            'ml-2 h-4 w-4 shrink-0',
            value === option.value ? 'opacity-100' : 'opacity-0'
          )}
        />
      </CommandItem>
    </React.Fragment>
  );

  const pinnedOptions = options.filter(option => option.forceMount);
  const customText = searchQuery.trim();
  const showCustom =
    allowCustomValue && customText !== '' && !options.some(option => option.value === customText);

  const showClear = clearable && value !== '' && !disabled;

  const popover = (
    <Popover open={open} onOpenChange={handleOpenChange} modal={true}>
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          id={id}
          variant='outline'
          role='combobox'
          aria-label={ariaLabel}
          aria-expanded={open}
          aria-invalid={ariaInvalid}
          aria-describedby={ariaDescribedBy}
          className={cn('w-full justify-between', !value && 'text-muted-foreground', className)}
          disabled={disabled}
        >
          {selectedOption ? (
            renderLabel ? (
              <span className='min-w-0 flex-1 text-left'>
                {renderLabel(selectedOption, 'trigger', false)}
              </span>
            ) : (
              <span className='min-w-0 flex-1 truncate text-left'>{selectedOption.label}</span>
            )
          ) : allowCustomValue && value ? (
            <span className='min-w-0 flex-1 truncate text-left'>{value}</span>
          ) : (
            <span className='min-w-0 flex-1 truncate text-left'>{placeholder}</span>
          )}
          {/* Keeps the text clear of the Clear button, which sits over this space. */}
          {showClear && <span className='w-6 shrink-0' aria-hidden='true' />}
          <ChevronsUpDown className='ml-2 h-4 w-4 shrink-0 opacity-50' />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className='w-[var(--radix-popover-trigger-width)] p-0'
        align='start'
        sideOffset={5}
      >
        <Command
          value={activeValue}
          onValueChange={setActiveValue}
          filter={filterOptions}
          className='[&_[data-slot=command-input-wrapper]]:gap-3 [&_[data-slot=command-input-wrapper]]:px-4'
        >
          <CommandInput
            placeholder={searchPlaceholder}
            value={searchQuery}
            onValueChange={setSearchQuery}
          />
          <CommandList className='max-h-[200px] overflow-auto'>
            {/* The custom item is force-mounted, so it would sit under "No results". */}
            {!showCustom && <CommandEmpty>{emptyMessage}</CommandEmpty>}
            {Object.entries(groupedOptions).map(([groupName, groupOptions]) => {
              return (
                <CommandGroup key={groupName || 'default'} heading={groupName}>
                  {groupOptions.map(renderItem)}
                </CommandGroup>
              );
            })}
            {(pinnedOptions.length > 0 || showCustom) && (
              <CommandGroup forceMount>
                {pinnedOptions.map(renderItem)}
                {showCustom && (
                  <CommandItem
                    value={`custom:${customText}`}
                    forceMount
                    onSelect={() => {
                      handleSelect(customText);
                    }}
                    className='min-w-0'
                  >
                    <span className='min-w-0 flex-1 truncate'>{`Use "${customText}"`}</span>
                  </CommandItem>
                )}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );

  if (!clearable) return popover;
  return (
    <div className='relative'>
      {popover}
      {showClear && (
        // A button cannot sit inside the trigger button, so it lies over the trigger's spacer.
        <Button
          type='button'
          variant='ghost'
          size='sm'
          className='text-muted-foreground hover:text-foreground absolute top-1/2 right-11 h-6 w-6 -translate-y-1/2 p-0'
          aria-label='Clear'
          onClick={() => {
            onValueChange('');
            triggerRef.current?.focus();
          }}
        >
          <X className='h-4 w-4' />
        </Button>
      )}
    </div>
  );
}
