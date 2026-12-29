import { CopyButton } from '@owox/ui/components/common/copy-button';
import { cn } from '@owox/ui/lib/utils';
import { useClipboard } from '../../../hooks/useClipboard';
import { type McpPromoEventContext, trackMcpPromoClicked } from '../analytics';
import { useConnectorLinks } from '../hooks';

interface CustomConnectorHintProps {
  ctx: McpPromoEventContext;
  className?: string;
}

/** Self-managed only: the MCP URL to add, or why Claude and ChatGPT cannot use it yet. */
export function CustomConnectorHint({ ctx, className }: CustomConnectorHintProps) {
  const { customUrl, needsHttps } = useConnectorLinks();
  const { copiedSection, handleCopy } = useClipboard();
  if (!customUrl) return null;

  return (
    <div className={cn('text-muted-foreground flex flex-col gap-1 text-xs', className)}>
      {needsHttps ? (
        <p>Claude and ChatGPT need a public HTTPS address.</p>
      ) : (
        <>
          <p>Your MCP URL</p>
          <div className='bg-muted flex max-w-full items-center gap-1 rounded-sm py-1 pr-1 pl-2'>
            <span className='text-left font-mono break-all'>{customUrl}</span>
            <CopyButton
              text={customUrl}
              section='MCP URL'
              copiedSection={copiedSection}
              onCopy={(text, section) => {
                trackMcpPromoClicked({ ...ctx, action: 'copy' });
                handleCopy(text, section);
              }}
              iconOnly
            />
          </div>
        </>
      )}
    </div>
  );
}
