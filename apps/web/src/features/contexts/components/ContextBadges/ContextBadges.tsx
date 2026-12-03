import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Badge } from '@owox/ui/components/badge';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@owox/ui/components/hover-card';
import { Tooltip, TooltipContent, TooltipTrigger } from '@owox/ui/components/tooltip';
import { cn } from '@owox/ui/lib/utils';
import { countChipsThatFit } from '../../../../shared/utils/chips-fit';
import type { ContextSummary } from '../../types/context.types';
import { ContextIconGlyph } from '../ContextIcon';

interface ContextBadgesProps {
  contexts?: ContextSummary[];
  /** Keep the chips on one line. The chips that do not fit go behind a "+N" chip. */
  singleLine?: boolean;
  /** Make each context a button that reports a click on it. */
  onContextClick?: (context: ContextSummary) => void;
}

// Tailwind `gap-1`, the spacing between chips and before the "+N" chip.
const CHIP_GAP_PX = 4;

export function ContextBadges({ contexts, singleLine, onContextClick }: ContextBadgesProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [fitting, setFitting] = useState<number | null>(null);

  useLayoutEffect(() => {
    const row = rowRef.current;
    const measure = measureRef.current;
    if (!row || !measure || typeof ResizeObserver === 'undefined') return;
    const fit = () => {
      const widths = Array.from(measure.children, child => (child as HTMLElement).offsetWidth);
      const overflowWidth = widths.pop() ?? 0;
      setFitting(countChipsThatFit(widths, row.clientWidth, CHIP_GAP_PX, overflowWidth));
    };
    // The first fit commits before paint, so a new row never shows every chip squeezed.
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(row);
    return () => {
      observer.disconnect();
    };
  }, [contexts]);

  if (!contexts || contexts.length === 0) return null;

  // A button when the caller handles clicks; plain text otherwise.
  const contextElement = (
    ctx: ContextSummary,
    children: ReactNode,
    clickableClassName: string,
    className?: string
  ) =>
    onContextClick ? (
      <button
        key={ctx.id}
        type='button'
        onClick={event => {
          // Keep the click from a table row, which opens the row's item.
          event.stopPropagation();
          onContextClick(ctx);
        }}
        className={cn('cursor-pointer', className, clickableClassName)}
      >
        {children}
      </button>
    ) : (
      <span key={ctx.id} className={className}>
        {children}
      </span>
    );

  const chipLabel = (ctx: ContextSummary) => (
    <>
      <ContextIconGlyph icon={ctx.icon} className='shrink-0' aria-hidden='true' />
      <span className='truncate text-xs'>{ctx.name}</span>
    </>
  );

  const chip = (ctx: ContextSummary, className?: string) => (
    <Tooltip key={ctx.id}>
      <TooltipTrigger asChild>
        <Badge
          asChild
          variant='secondary'
          // Cap badge width so a single very long context name doesn't
          // overflow the cell; full name is exposed via tooltip below.
          className={cn('max-w-[220px]', className)}
        >
          {/* An inset ring: the one-line row clips anything outside a chip. */}
          {contextElement(ctx, chipLabel(ctx), 'hover:bg-secondary/80 focus-visible:ring-inset')}
        </Badge>
      </TooltipTrigger>
      <TooltipContent side='top' align='start'>
        {ctx.name}
      </TooltipContent>
    </Tooltip>
  );

  if (!singleLine) {
    return <div className='flex max-w-full flex-wrap gap-1'>{contexts.map(ctx => chip(ctx))}</div>;
  }

  // At least one chip shows. It truncates when the row is too narrow for it.
  const shown = Math.max(1, fitting ?? contexts.length);
  const hidden = contexts.slice(shown);

  return (
    <div ref={rowRef} className='relative flex min-w-0 items-center gap-1 overflow-hidden'>
      {/* Every chip at its natural width, and the widest "+N" chip: the row is fitted from these. */}
      <div
        ref={measureRef}
        aria-hidden='true'
        className='pointer-events-none invisible absolute top-0 left-0 flex gap-1'
      >
        {contexts.map(ctx => (
          <Badge key={ctx.id} variant='secondary' className='max-w-[220px]'>
            {chipLabel(ctx)}
          </Badge>
        ))}
        <Badge variant='secondary'>
          <ContextIconGlyph icon={null} className='shrink-0' aria-hidden='true' />+{contexts.length}
        </Badge>
      </div>

      {contexts.slice(0, shown).map(ctx => chip(ctx, 'min-w-0 shrink'))}

      {hidden.length > 0 && (
        <MoreContexts contexts={hidden}>
          {hidden.map(ctx =>
            contextElement(
              ctx,
              <>
                <ContextIconGlyph icon={ctx.icon} className='size-4 shrink-0' aria-hidden='true' />
                <span className='truncate'>{ctx.name}</span>
              </>,
              'hover:bg-neutral-200 dark:hover:bg-neutral-800',
              'text-muted-foreground flex w-full min-w-0 items-center gap-2 rounded-full bg-neutral-100 px-3 py-1 text-sm dark:bg-neutral-900'
            )
          )}
        </MoreContexts>
      )}
    </div>
  );
}

/** The "+N" chip. Its card holds one row for each context that does not fit. */
function MoreContexts({ contexts, children }: { contexts: ContextSummary[]; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  return (
    <HoverCard open={open} onOpenChange={setOpen}>
      <HoverCardTrigger asChild>
        <Badge asChild variant='secondary'>
          <button
            ref={triggerRef}
            type='button'
            aria-label={`${String(contexts.length)} more ${contexts.length === 1 ? 'context' : 'contexts'}: ${contexts.map(ctx => ctx.name).join(', ')}`}
            onClick={event => {
              event.stopPropagation();
              // A hover card opens on hover and focus only; a tap opens it here.
              setOpen(true);
            }}
            className='hover:bg-secondary/80 cursor-pointer focus-visible:ring-inset'
          >
            <ContextIconGlyph icon={null} className='shrink-0' aria-hidden='true' />+
            {contexts.length}
          </button>
        </Badge>
      </HoverCardTrigger>
      <HoverCardContent
        side='top'
        align='start'
        className='w-auto p-2 sm:w-auto'
        // A press on "+N" is outside the card. Without this, it closes the card and the click opens it again.
        onPointerDownOutside={event => {
          if (triggerRef.current?.contains(event.target as Node)) event.preventDefault();
        }}
      >
        {/* A picked context filters the list; the card must not stay open over the result. */}
        <div
          className='flex flex-col gap-1'
          onClickCapture={() => {
            setOpen(false);
          }}
        >
          {children}
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}
