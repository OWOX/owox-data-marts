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
    <>
      <span id={id}>{heading}</span>
      {/* role='list': Safari drops the list role from a <ul> without markers. */}
      <ul
        role='list'
        aria-labelledby={labelledBy ? `${labelledBy} ${id}` : id}
        className='flex flex-col gap-0.5'
      >
        {items.map(item => (
          <li key={item.name} className='flex flex-col'>
            <span className='text-foreground break-words'>{item.name}</span>
            {item.reason && (
              <span className='text-muted-foreground break-words'>{item.reason}</span>
            )}
          </li>
        ))}
      </ul>
    </>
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
    <div className='text-muted-foreground flex flex-col gap-1 text-xs'>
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
