import type { Ref } from 'react';
import { DropdownMenuTrigger } from '@owox/ui/components/dropdown-menu';
import { ChevronDown, MessageCircleQuestionIcon, Sparkles } from 'lucide-react';

interface HelpMenuTriggerProps {
  isOpen: boolean;
  withAiAssistant: boolean;
  ref?: Ref<HTMLButtonElement>;
}

export function HelpMenuTrigger({ isOpen, withAiAssistant, ref }: HelpMenuTriggerProps) {
  const label = withAiAssistant ? 'Help & AI Assistant' : 'Help';
  return (
    <DropdownMenuTrigger asChild>
      <button
        ref={ref}
        type='button'
        aria-label={label}
        data-slot='dropdown-menu-trigger'
        data-sidebar='menu-button'
        data-size='lg'
        data-active={isOpen ? 'true' : 'false'}
        aria-haspopup='menu'
        aria-expanded={isOpen}
        data-state={isOpen ? 'open' : 'closed'}
        className={`peer/menu-button ring-sidebar-ring active:bg-sidebar-accent active:text-sidebar-accent-foreground data-[active=true]:bg-sidebar-accent data-[active=true]:text-sidebar-accent-foreground data-[state=open]:hover:bg-sidebar-accent data-[state=open]:hover:text-sidebar-accent-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground flex h-12 w-full items-center gap-2 overflow-hidden rounded-md p-2 text-left text-sm outline-hidden transition-[width,height,padding] group-has-data-[sidebar=menu-action]/menu-item:pr-8 group-data-[collapsible=icon]:size-8! group-data-[collapsible=icon]:p-0! focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 [&>span:last-child]:truncate [&>svg]:size-4 [&>svg]:shrink-0`}
      >
        <div className='text-foreground flex aspect-square size-8 items-center justify-center rounded-md border bg-white dark:bg-white/10'>
          <MessageCircleQuestionIcon
            className='text-muted-foreground'
            size={18}
            strokeWidth={1.5}
          />
        </div>

        <div className='grid flex-1 text-left text-sm leading-tight group-data-[collapsible=icon]:hidden'>
          <span className='truncate font-medium'>
            {withAiAssistant ? (
              <>
                Help & <Sparkles aria-hidden className='inline size-3.5 align-text-bottom' /> AI
                Assistant
              </>
            ) : (
              label
            )}
          </span>
          <span className='text-muted-foreground hidden truncate text-xs'>Chat, Docs, Videos</span>
        </div>

        <ChevronDown
          className={`ml-auto size-4 transition-transform duration-200 group-data-[collapsible=icon]:hidden ${
            isOpen ? '-rotate-90' : ''
          }`}
        />
      </button>
    </DropdownMenuTrigger>
  );
}
