import type { ComponentProps, ReactNode } from 'react';
import {
  Combobox,
  type ComboboxOption,
} from '../../../../../shared/components/Combobox/combobox.tsx';

// FormControl passes the field's ARIA state as DOM attributes; the Combobox takes them as props.
export function FieldCombobox({
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedBy,
  ...props
}: ComponentProps<typeof Combobox> & { 'aria-invalid'?: boolean; 'aria-describedby'?: string }) {
  return <Combobox {...props} ariaInvalid={ariaInvalid} ariaDescribedBy={ariaDescribedBy} />;
}

// The id, then its name in parentheses: smaller, muted, and truncated when long.
export function IdWithName({ id, name }: { id: string; name?: string }) {
  return (
    <span className='flex min-w-0 flex-1 items-baseline gap-1.5'>
      <span className='shrink-0'>{id}</span>
      {name && name !== id && (
        <>
          {/* A flex row does not draw this space; it keeps the text "id (name)". */}{' '}
          <span className='text-muted-foreground min-w-0 truncate text-xs'>({name})</span>
        </>
      )}
    </span>
  );
}

export function renderLocationLabel(option: ComboboxOption): ReactNode {
  // Location labels read "<id> (<place>)".
  const prefix = `${option.value} (`;
  return option.label.startsWith(prefix) && option.label.endsWith(')') ? (
    <IdWithName id={option.value} name={option.label.slice(prefix.length, -1)} />
  ) : (
    <IdWithName id={option.label} />
  );
}
