import { Input } from '@owox/ui/components/input';
import { cn } from '@owox/ui/lib/utils';
import { Search } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Props for the SearchInput component
 */
interface SearchInputProps {
  /** Unique identifier for the input element */
  id: string;
  /** Placeholder text to display when the input is empty */
  placeholder?: string;
  /** Current value of the input */
  value: string;
  /** Callback function to call when the value changes (after debounce) */
  onChange: (value: string) => void;
  /** Time in milliseconds to wait before calling onChange */
  debounceTime?: number;
  /** Optional CSS class name */
  className?: string;
  /** Width classes for the wrapper. Replaces the default fixed widths. */
  wrapperClassName?: string;
  /** Accessibility label for the input */
  'aria-label'?: string;
}

/**
 * Search input component with debounce functionality
 * Provides a search input with an icon and debounced onChange callback
 */
export function SearchInput({
  id,
  placeholder = 'Search',
  value,
  onChange,
  debounceTime = 500,
  className,
  wrapperClassName,
  'aria-label': ariaLabel,
}: SearchInputProps) {
  // Local state to track input value before debouncing
  const [inputValue, setInputValue] = useState(value);

  // Only update local state from external value on initial render or when value is cleared externally
  const isFirstRender = useRef(true);
  // The one pending debounce. A later keystroke, a clear from outside or an unmount cancels it.
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    // Only update if value is empty or on first render
    if (value === '' || isFirstRender.current) {
      clearTimeout(timer.current);
      setInputValue(value);
      isFirstRender.current = false;
    }
  }, [value]);

  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    []
  );

  // Handle input change with debounce
  const handleInputChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const newValue = event.target.value;
      setInputValue(newValue);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        onChange(newValue);
      }, debounceTime);
    },
    [onChange, debounceTime]
  );

  return (
    <div className={cn('relative', wrapperClassName ?? 'w-48 md:w-52 lg:w-96 xl:w-128')}>
      <Search
        className='text-muted-foreground absolute top-2.5 left-2 h-4 w-4'
        aria-hidden='true'
      />
      <Input
        id={id}
        placeholder={placeholder}
        value={inputValue}
        onChange={handleInputChange}
        className={
          className ??
          'border-muted dark:border-muted/50 rounded-md border bg-white pl-8 text-sm dark:bg-white/4 dark:hover:bg-white/8'
        }
        aria-label={ariaLabel ?? placeholder}
      />
    </div>
  );
}
