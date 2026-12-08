import { useId } from 'react';
import type {
  CredentialPermission,
  NormalizedPluginCredentialRequirement,
} from '../../credentials/types';

function PermissionList({
  id,
  heading,
  items,
}: {
  id: string;
  heading: string;
  items: readonly CredentialPermission[];
}) {
  if (items.length === 0) return null;
  return (
    <>
      <span id={id}>{heading}</span>
      <ul aria-labelledby={id} className='flex flex-col gap-0.5'>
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

/** The provider permissions a plugin lists for a Credential; plain text, as the publisher wrote it. */
export function CredentialPermissionLists({
  permissions,
}: {
  permissions: NormalizedPluginCredentialRequirement['permissions'];
}) {
  const baseId = useId();
  if (permissions.required.length === 0 && permissions.recommended.length === 0) return null;
  return (
    <div className='text-muted-foreground flex flex-col gap-1 text-xs'>
      <PermissionList
        id={`${baseId}-required`}
        heading='Required permissions'
        items={permissions.required}
      />
      <PermissionList
        id={`${baseId}-recommended`}
        heading='Recommended permissions'
        items={permissions.recommended}
      />
    </div>
  );
}
