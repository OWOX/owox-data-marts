import { useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Badge } from '@owox/ui/components/badge';
import { Button } from '@owox/ui/components/button';
import { cn } from '@owox/ui/lib/utils';
import type { NormalizedPluginCredentialRequirement } from '../../credentials/types';

/** Rows shown before "Show all"; a plugin may list up to 20 + 20. */
const COLLAPSED_ROWS = 5;

/**
 * The provider permissions a plugin lists for a Credential; plain text, as the publisher wrote it.
 * `labelledBy` is the id of the requirement label, so each list is named after its requirement.
 */
export function CredentialPermissionLists({
  permissions,
  labelledBy,
}: {
  permissions: NormalizedPluginCredentialRequirement['permissions'];
  labelledBy?: string;
}) {
  const baseId = useId();
  const [expanded, setExpanded] = useState(false);
  const rows = [
    ...permissions.required.map(item => ({ item, required: true })),
    ...permissions.recommended.map(item => ({ item, required: false })),
  ];
  if (rows.length === 0) return null;
  const headingId = `${baseId}-heading`;
  const listId = `${baseId}-list`;
  const collapsible = rows.length > COLLAPSED_ROWS;
  const visible = collapsible && !expanded ? rows.slice(0, COLLAPSED_ROWS) : rows;
  // Required rows come first, so only those past the fifth row are hidden.
  const hiddenRequired = permissions.required.length - COLLAPSED_ROWS;
  return (
    <div className='bg-background mt-1 flex flex-col gap-2 rounded-md border p-3'>
      <span id={headingId} className='text-foreground text-xs font-medium'>
        Provider permissions
      </span>
      {/* role keeps the list for Safari, which drops it from lists without markers */}
      <ul
        id={listId}
        role='list'
        aria-labelledby={labelledBy ? `${labelledBy} ${headingId}` : headingId}
        className='flex flex-col gap-2'
      >
        {visible.map(({ item, required }) => (
          <li key={item.name} className='flex flex-col gap-0.5'>
            <div className='flex flex-wrap items-center gap-x-2 gap-y-0.5'>
              <span className='text-foreground min-w-0 text-sm break-words'>{item.name}</span>
              <Badge variant={required ? 'secondary' : 'outline'}>
                {required ? 'Required' : 'Recommended'}
              </Badge>
            </div>
            {item.reason && (
              <span className='text-muted-foreground text-xs break-words'>{item.reason}</span>
            )}
          </li>
        ))}
      </ul>
      {collapsible && (
        <Button
          type='button'
          variant='ghost'
          size='sm'
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => {
            setExpanded(value => !value);
          }}
          className='text-muted-foreground -ml-2.5 h-7 w-fit gap-1 text-xs'
        >
          {expanded
            ? 'Show less'
            : `Show all ${String(rows.length)} permissions${hiddenRequired > 0 ? ` (${String(hiddenRequired)} more required)` : ''}`}
          <ChevronDown className={cn('size-3.5', expanded && 'rotate-180')} />
        </Button>
      )}
    </div>
  );
}
