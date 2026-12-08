import { useId } from 'react';
import type {
  CredentialPermission,
  NormalizedPluginCredentialRequirement,
} from '../../credentials/types';

function PermissionList({
  id,
  heading,
  labelledBy,
  items,
}: {
  id: string;
  heading: string;
  labelledBy?: string;
  items: readonly CredentialPermission[];
}) {
  if (items.length === 0) return null;
  return (
    <div className='flex flex-col gap-1'>
      <span id={id} className='text-muted-foreground text-xs font-medium tracking-wide uppercase'>
        {heading}
      </span>
      <ul
        aria-labelledby={labelledBy ? `${labelledBy} ${id}` : id}
        className='marker:text-muted-foreground list-disc space-y-1 pl-4'
      >
        {items.map(item => (
          <li key={item.name} className='text-sm break-words'>
            <span className='text-foreground font-medium'>{item.name}</span>
            {item.reason && (
              <span className='text-muted-foreground'>
                {' — '}
                <span>{item.reason}</span>
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The provider permissions a plugin lists for a Credential; plain text, as the publisher wrote it.
 * `labelledBy` is the id of the requirement label, so two requirements' lists get different names.
 */
export function CredentialPermissionLists({
  permissions,
  labelledBy,
}: {
  permissions: NormalizedPluginCredentialRequirement['permissions'];
  labelledBy?: string;
}) {
  const baseId = useId();
  if (permissions.required.length === 0 && permissions.recommended.length === 0) return null;
  return (
    <div className='mt-1 flex flex-col gap-3'>
      <PermissionList
        id={`${baseId}-required`}
        heading='Required permissions'
        labelledBy={labelledBy}
        items={permissions.required}
      />
      <PermissionList
        id={`${baseId}-recommended`}
        heading='Recommended permissions'
        labelledBy={labelledBy}
        items={permissions.recommended}
      />
    </div>
  );
}
