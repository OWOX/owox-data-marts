import { awsRegionOptions, normalizeRegion } from '../../../shared';
import { FieldCombobox, renderLocationLabel } from './FieldCombobox';

interface AwsRegionComboboxProps {
  value: string;
  onValueChange: (value: string) => void;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
}

export function AwsRegionCombobox({ value, onValueChange, ...aria }: AwsRegionComboboxProps) {
  return (
    <FieldCombobox
      {...aria}
      options={awsRegionOptions}
      value={value}
      onValueChange={next => {
        onValueChange(normalizeRegion(next));
      }}
      allowCustomValue
      renderLabel={renderLocationLabel}
      placeholder='Select a region'
      searchPlaceholder='Search or enter a region'
      emptyMessage='No regions found'
      className='w-full'
    />
  );
}
