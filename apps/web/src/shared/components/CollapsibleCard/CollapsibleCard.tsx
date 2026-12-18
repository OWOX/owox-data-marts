import { useState, useEffect, useCallback, useId, Children, isValidElement } from 'react';
import { cn } from '@owox/ui/lib/utils';
import { storageService } from '../../../services/localstorage.service';
import { Card } from '@owox/ui/components/card';
import { CollapsibleCardHeader } from './CollapsibleCardHeader';
import { CollapsibleCardContent } from './CollapsibleCardContent';
import { CollapsibleCardFooter } from './CollapsibleCardFooter';
import { CollapsibleCardContext } from './CollapsibleCardContext';
import type { ReactElement } from 'react';
import type { CollapsibleCardProps } from './types';

const STORAGE_KEY_PREFIX = 'collapsed-card-';

export type CollapsibleCardAllowedChild =
  | ReactElement<typeof CollapsibleCardHeader>
  | ReactElement<typeof CollapsibleCardContent>
  | ReactElement<typeof CollapsibleCardFooter>;

export interface StrictCollapsibleCardProps extends Omit<CollapsibleCardProps, 'children'> {
  children: CollapsibleCardAllowedChild | CollapsibleCardAllowedChild[];
}

export function CollapsibleCard({
  children,
  className,
  variant = 'default',
  collapsible = false,
  defaultCollapsed = false,
  onCollapsedChange,
  name,
}: CollapsibleCardProps) {
  const titleId = useId();
  const initialCollapsed = name
    ? (storageService.get(`${STORAGE_KEY_PREFIX}${name}`, 'boolean') ?? defaultCollapsed)
    : defaultCollapsed;

  const [savedCollapsed, setSavedCollapsed] = useState(initialCollapsed);
  const [temporarilyExpanded, setTemporarilyExpanded] = useState(false);
  const isCollapsed = savedCollapsed && !temporarilyExpanded;
  const revealTemporarily = useCallback(() => {
    setTemporarilyExpanded(true);
    return () => {
      setTemporarilyExpanded(false);
    };
  }, []);

  useEffect(() => {
    if (name) {
      storageService.set(`${STORAGE_KEY_PREFIX}${name}`, savedCollapsed);
    }
  }, [savedCollapsed, name]);

  const handleCollapse = () => {
    const newValue = !isCollapsed;
    setTemporarilyExpanded(false);
    setSavedCollapsed(newValue);
    onCollapsedChange?.(newValue);
  };

  let header, content, footer;
  Children.forEach(children, child => {
    if (!isValidElement(child)) return;
    switch (child.type) {
      case CollapsibleCardHeader:
        header = child;
        break;
      case CollapsibleCardContent:
        content = child;
        break;
      case CollapsibleCardFooter:
        footer = child;
        break;
      default:
        break;
    }
  });

  const cardVariants = {
    default:
      'rounded-md p-0 gap-0 bg-muted/50 dark:bg-white/4 border-0 border-b border-gray-200 dark:border-white/4 shadow-none',
    dense:
      'rounded-md p-0 gap-0 bg-muted/50 dark:bg-white/4 border-0 border-b border-gray-200 dark:border-white/4 shadow-none text-sm',
    flat: 'rounded-md p-0 gap-0 border-0 border-b-0 shadow-none',
  };

  return (
    <CollapsibleCardContext.Provider
      value={{ isCollapsed, collapsible, handleCollapse, revealTemporarily, titleId }}
    >
      <Card className={cn(cardVariants[variant], className)}>
        {header}
        <div
          className={cn(
            'grid transition-all duration-200',
            isCollapsed ? 'grid-rows-[0fr]' : 'grid-rows-[1fr]'
          )}
        >
          {/* `overflow-clip`, not `overflow-hidden`: it clips the collapse animation the same way
            but is not a scroll container, so `sticky` content inside the card (the Output Schema's
            save bar) sticks to the page as it scrolls instead of to this box. Not being a scroll
            container, it also keeps the grid item's automatic minimum size at its content's on
            both axes: `min-h-0` lets the `0fr` row collapse it, and `min-w-0` keeps the column at
            the card's width, so a wide table scrolls inside the card instead of widening the page. */}
          <div className='min-h-0 min-w-0 overflow-clip' inert={isCollapsed}>
            {content}
            {footer}
          </div>
        </div>
      </Card>
    </CollapsibleCardContext.Provider>
  );
}
