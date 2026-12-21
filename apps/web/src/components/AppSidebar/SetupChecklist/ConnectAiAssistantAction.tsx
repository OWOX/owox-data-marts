import { ClaudeIcon, ChatGPTIcon } from '../../../shared/icons';
import { Button } from '@owox/ui/components/button';

import {
  CustomConnectorHint,
  type McpPromoAction,
  setupGuideUrl,
  trackMcpPromoClicked,
  useConnectorLinks,
  useMcpPromoShown,
} from '../../../features/mcp-promo';

const PROMO_CTX = { placement: 'setup_checklist', mcpPart: 'both', mode: 'connector' } as const;

interface ConnectAiAssistantActionProps {
  onClick?: () => void;
}

export function ConnectAiAssistantAction({ onClick }: ConnectAiAssistantActionProps) {
  useMcpPromoShown(PROMO_CTX, true);
  const { claudeUrl, chatGptUrl, guideUrl, guideLabel } = useConnectorLinks();
  const handleClick = (action: McpPromoAction) => () => {
    trackMcpPromoClicked({ ...PROMO_CTX, action });
    if (action !== 'docs') onClick?.();
  };
  return (
    <div className='mt-1 flex flex-col gap-2 text-center'>
      <div className='flex gap-2'>
        <Button size='sm' variant='outline' className='flex-1' asChild>
          <a
            href={claudeUrl}
            target='_blank'
            rel='noopener noreferrer'
            onClick={handleClick('claude')}
          >
            <ClaudeIcon size={16} />
            Claude
          </a>
        </Button>
        <Button size='sm' variant='outline' className='flex-1' asChild>
          <a
            href={chatGptUrl}
            target='_blank'
            rel='noopener noreferrer'
            onClick={handleClick('chatgpt')}
          >
            <ChatGPTIcon size={16} />
            ChatGPT
          </a>
        </Button>
      </div>
      <CustomConnectorHint ctx={PROMO_CTX} className='items-center' />
      <a
        href={setupGuideUrl(PROMO_CTX.placement, undefined, guideUrl)}
        target='_blank'
        rel='noopener noreferrer'
        onClick={handleClick('docs')}
        className='text-muted-foreground hover:text-foreground text-xs underline underline-offset-2'
      >
        {guideLabel}
      </a>
    </div>
  );
}
