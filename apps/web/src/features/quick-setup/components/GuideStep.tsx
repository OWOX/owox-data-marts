import { cn } from '@owox/ui/lib/utils';
import { useIsMobile } from '@owox/ui/hooks/use-mobile';
import {
  CollapsibleCard,
  CollapsibleCardContent,
  CollapsibleCardFooter,
  CollapsibleCardHeader,
  CollapsibleCardHeaderActions,
  CollapsibleCardHeaderTitle,
} from '../../../shared/components/CollapsibleCard';
import { Button } from '@owox/ui/components/button';
import { Pencil } from 'lucide-react';
import type { AppIcon } from '../../../shared/icons';
import { AppWizardStepLabel } from '@owox/ui/components/common/wizard';

export type StepStatus = 'done' | 'current' | 'upcoming';

interface GuideStepProps {
  icon: AppIcon;
  title: string;
  tooltip?: string;
  status: StepStatus;
  summary?: string;
  /** Replaces the title once the step is done */
  doneTitle?: React.ReactNode;
  /** Done but still open on wide screens, showing this instead of the step */
  doneContent?: React.ReactNode;
  /** Reopens a done step for changes; pinned done content opens its own parts instead */
  onEdit?: () => void;
  /** Buttons in the header, next to the status */
  actions?: React.ReactNode;
  /** The plan above the steps, set apart from them */
  plan?: boolean;
  children?: React.ReactNode;
}

export function GuideStep({
  icon,
  title,
  tooltip,
  status,
  summary,
  doneTitle,
  doneContent,
  onEdit,
  actions,
  plan,
  children,
}: GuideStepProps) {
  const isMobile = useIsMobile();
  // Phones keep the one-line title: open cards would push the current step off screen
  const pinned = status === 'done' && doneContent !== undefined && !isMobile;
  return (
    <CollapsibleCard
      // ponytail: remount on status change, so the card opens or closes with the step
      key={`${status}-${String(pinned)}`}
      defaultCollapsed={status !== 'current' && !pinned}
      className={cn(
        '[&_[data-slot=card-footer]]:py-3 [&_[data-slot=card-header]]:py-3',
        status === 'upcoming' && 'opacity-60',
        plan && 'bg-muted border-primary/40 dark:border-primary/50 mb-4 border dark:bg-white/8'
      )}
    >
      <CollapsibleCardHeader>
        <CollapsibleCardHeaderTitle
          icon={icon}
          tooltip={tooltip}
          subtitle={status === 'done' && !isMobile ? summary : undefined}
        >
          {status === 'done' && doneTitle && !pinned ? doneTitle : title}
        </CollapsibleCardHeaderTitle>
        {((status === 'done' && !!onEdit && !pinned) || !!actions) && (
          <CollapsibleCardHeaderActions>
            {actions}
            {status === 'done' && onEdit && !pinned && (
              <Button variant='ghost' size='sm' aria-label='Change' onClick={onEdit}>
                <Pencil className='size-4' />
                <span className='hidden sm:inline'>Change</span>
              </Button>
            )}
          </CollapsibleCardHeaderActions>
        )}
      </CollapsibleCardHeader>
      <CollapsibleCardContent>
        <div className={cn('flex flex-col gap-4', pinned && 'pb-3')}>
          {pinned ? doneContent : children}
        </div>
      </CollapsibleCardContent>
      {!pinned && <CollapsibleCardFooter />}
    </CollapsibleCard>
  );
}

/** The title of a block inside a step, styled as section titles across the product */
export function BlockTitle({
  className,
  ...props
}: React.ComponentProps<typeof AppWizardStepLabel>) {
  return (
    <AppWizardStepLabel
      className={cn(
        'text-muted-foreground/75 text-xs font-semibold tracking-wide uppercase',
        className
      )}
      {...props}
    />
  );
}
