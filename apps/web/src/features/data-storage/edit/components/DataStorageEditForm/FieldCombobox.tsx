import type { ComponentProps, ReactNode } from 'react';
import {
  Combobox,
  type ComboboxOption,
} from '../../../../../shared/components/Combobox/combobox.tsx';
import { IdWithName } from '../../../../../shared/components/Combobox/IdWithName.tsx';

// FormControl passes the field's ARIA state as DOM attributes; the Combobox takes them as props.
export function FieldCombobox({
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedBy,
  ...props
}: ComponentProps<typeof Combobox> & { 'aria-invalid'?: boolean; 'aria-describedby'?: string }) {
  return <Combobox {...props} ariaInvalid={ariaInvalid} ariaDescribedBy={ariaDescribedBy} />;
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
