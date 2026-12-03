import { useRef, useState } from 'react';
import { DropdownMenu } from '@owox/ui/components/dropdown-menu';
import { Popover, PopoverAnchor, PopoverContent } from '@owox/ui/components/popover';
import { AiAssistantHandoff, useIsMcpPromoAvailable } from '../../../features/mcp-promo';
import { helpMenuItems } from './items';
import { HelpMenuTrigger } from './HelpMenuTrigger';
import { HelpMenuContent } from './HelpMenuContent';
import { useHelpMenu } from './useHelpMenu';
import { useContentPopovers } from '../../../app/store/hooks/useContentPopovers';

interface HelpMenuProps {
  openSetupChecklist: () => void;
  withAiAssistant?: boolean;
}

export function HelpMenu({ openSetupChecklist, withAiAssistant = false }: HelpMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [isAiAssistantOpen, setIsAiAssistantOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closedByEscapeRef = useRef(false);
  const aiAssistantPendingRef = useRef(false);
  const { open } = useContentPopovers();
  const isMcpPromoAvailable = useIsMcpPromoAvailable();
  const showAiAssistant = withAiAssistant && isMcpPromoAvailable;

  const rawItems = helpMenuItems(
    open,
    openSetupChecklist,
    showAiAssistant
      ? () => {
          aiAssistantPendingRef.current = true;
        }
      : undefined
  );
  const { visibleItems } = useHelpMenu(rawItems);

  return (
    <div data-slot='sidebar-header' data-sidebar='header' className='flex flex-col gap-2'>
      <ul
        data-slot='sidebar-menu'
        data-sidebar='menu'
        className='flex w-full min-w-0 flex-col gap-1'
      >
        <li
          data-slot='sidebar-menu-item'
          data-sidebar='menu-item'
          className='group/menu-item relative'
        >
          <Popover open={isAiAssistantOpen} onOpenChange={setIsAiAssistantOpen}>
            <DropdownMenu open={isOpen} onOpenChange={setIsOpen}>
              <PopoverAnchor asChild>
                <HelpMenuTrigger
                  ref={triggerRef}
                  isOpen={isOpen}
                  withAiAssistant={showAiAssistant}
                />
              </PopoverAnchor>
              <HelpMenuContent
                items={visibleItems}
                onClose={() => {
                  setIsOpen(false);
                }}
                onCloseAutoFocus={event => {
                  // The panel opens after the closing menu is gone, so the menu cannot take its focus.
                  if (!aiAssistantPendingRef.current) return;
                  aiAssistantPendingRef.current = false;
                  event.preventDefault();
                  setIsAiAssistantOpen(true);
                }}
              />
            </DropdownMenu>
            {showAiAssistant && (
              <PopoverContent
                side='right'
                align='end'
                className='w-96'
                aria-label='Connect your AI assistant'
                onEscapeKeyDown={() => {
                  closedByEscapeRef.current = true;
                }}
                onCloseAutoFocus={event => {
                  // The panel has no trigger of its own, so Escape returns focus to the Help item.
                  event.preventDefault();
                  if (closedByEscapeRef.current) triggerRef.current?.focus();
                  closedByEscapeRef.current = false;
                }}
              >
                <AiAssistantHandoff
                  mode='connector'
                  placement='sidebar_connect'
                  mcpPart='both'
                  title='Connect your AI assistant'
                  subtitle='Ask your Data Marts and set up OWOX from Claude or ChatGPT.'
                />
              </PopoverContent>
            )}
          </Popover>
        </li>
      </ul>
    </div>
  );
}
