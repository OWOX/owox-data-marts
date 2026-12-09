import { ExternalLink } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@owox/ui/components/tooltip';
import { useProjectId } from '../../../shared/hooks';
import { buildProjectPath } from '../../../utils/path';
import type { Credential } from '../types';
import { useCredentialPermissions } from '../useCredentialPermissions';

/** Opens the Credential in its sheet on the Credentials page, in a new tab. */
export function CredentialOpenLink({
  credential,
  onOpen,
}: {
  credential: Credential;
  onOpen: () => void;
}) {
  const projectId = useProjectId();
  const { canMaintain } = useCredentialPermissions();
  if (!projectId || !canMaintain(credential)) return null;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <a
          href={buildProjectPath(
            projectId,
            `/credentials?credential=${encodeURIComponent(credential.id)}`
          )}
          target='_blank'
          rel='noopener noreferrer'
          aria-label={`Open ${credential.title} in a new tab`}
          // Keeps focus in the search input.
          onMouseDown={event => {
            event.preventDefault();
          }}
          // The row selects on click, so the click must not reach it.
          onClick={event => {
            event.stopPropagation();
            onOpen();
          }}
          onAuxClick={onOpen}
          onContextMenu={onOpen}
          // Enter must not reach the list, which selects on it; the browser still opens the link.
          onKeyDown={event => {
            if (event.key === 'Enter') event.stopPropagation();
          }}
          className='focus-visible:ring-ring/50 pointer-events-none -m-1 shrink-0 rounded-sm p-1 opacity-0 outline-none focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:ring-[3px] in-data-[selected=true]:pointer-events-auto in-data-[selected=true]:opacity-100'
        >
          <ExternalLink className='text-muted-foreground size-4' aria-hidden='true' />
        </a>
      </TooltipTrigger>
      <TooltipContent>Open in a new tab</TooltipContent>
    </Tooltip>
  );
}
