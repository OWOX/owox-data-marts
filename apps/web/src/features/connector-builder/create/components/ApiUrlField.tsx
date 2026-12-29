import { useId } from 'react';
import { Input } from '@owox/ui/components/input';
import { PlainHttpNotice } from '../../shared/components/PlainHttpNotice';
import { apiSchemeOf } from '../../shared/model/apiScheme';
import { InfoLabel } from './fields';

/** An address that the connector sends keys to, with a warning while it uses plain HTTP. */
export function ApiUrlField({
  label,
  hint,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  hint: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  const plainHttpId = useId();
  const plainHttp = apiSchemeOf(value) === 'http';
  return (
    // Inside the label the warning would become a part of the input's name.
    <div className='flex flex-col gap-2'>
      <label className='flex flex-col'>
        <InfoLabel hint={hint}>{label}</InfoLabel>
        <Input
          value={value}
          onChange={e => {
            onChange(e.target.value);
          }}
          placeholder={placeholder}
          className='font-mono'
          aria-describedby={plainHttp ? plainHttpId : undefined}
        />
      </label>
      {plainHttp && (
        <PlainHttpNotice id={plainHttpId}>
          Requests to this address are not encrypted: others on the network can read the keys and
          the data. Use https:// if the API supports it.
        </PlainHttpNotice>
      )}
    </div>
  );
}
