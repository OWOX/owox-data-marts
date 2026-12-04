'use client';

import * as React from 'react';
import { Button } from '@owox/ui/components/button';
import { Link } from 'react-router';

interface ChildrenProps {
  children: React.ReactNode;
}

/* --------------------------------------------------------------------------
 * Main wrapper: EmptyStateCard
 * -------------------------------------------------------------------------- */
export function EmptyStateCard({ children }: ChildrenProps) {
  return (
    <div className='dm-card'>
      <div className='-m-4 flex flex-col gap-8 overflow-hidden p-8 lg:grid lg:grid-cols-[minmax(0,1fr)_min(20rem,40%)]'>
        {children}
      </div>
    </div>
  );
}

/* --------------------------------------------------------------------------
 * Header: EmptyStateCardHeader
 * -------------------------------------------------------------------------- */
export function EmptyStateCardHeader({ children }: ChildrenProps) {
  return <div className='relative lg:col-span-2'>{children}</div>;
}

/* --------------------------------------------------------------------------
 * Card title: EmptyStateCardTitle
 * -------------------------------------------------------------------------- */
export function EmptyStateCardTitle({ children }: ChildrenProps) {
  return <h2 className='mb-2 text-3xl font-semibold'>{children}</h2>;
}

/* --------------------------------------------------------------------------
 * Card Sub title: EmptyStateCardSubTitle
 * -------------------------------------------------------------------------- */
export function EmptyStateCardSubTitle({ children }: ChildrenProps) {
  return <p className='text-muted-foreground text-base'>{children}</p>;
}

/* --------------------------------------------------------------------------
 * Illustration: EmptyStateCardIllustration
 * -------------------------------------------------------------------------- */
export function EmptyStateCardIllustration({ children }: ChildrenProps) {
  // First in the DOM, so a narrow screen shows it on top. From lg it goes to the right column.
  // The rings reach over the content. They take no clicks. The content is `relative` to stay on top.
  return (
    <div
      aria-hidden
      className='pointer-events-none relative flex items-center justify-center lg:col-start-2 lg:row-start-2'
    >
      <div className='absolute inset-0 flex items-center justify-center'>
        {Array.from({ length: 7 }, (_, i) => {
          const size = `${(16 * (i + 1) + 24).toString()}vmin`;
          return (
            <div
              key={i}
              className='animate-ring-pulse'
              style={{
                height: size,
                width: size,
                animationDelay: `${(i * 0.3).toString()}s`,
                animationDuration: '4s',
                opacity: 0.2 + i * 0.1,
                filter: i === 0 ? 'blur(1px)' : 'none',
              }}
            />
          );
        })}
      </div>

      <div className='animate-glow-burst' />

      <div className='animate-icon-entrance'>{children}</div>
    </div>
  );
}

/* --------------------------------------------------------------------------
 * Content wrapper: EmptyStateCardContent
 * -------------------------------------------------------------------------- */
export function EmptyStateCardContent({ children }: ChildrenProps) {
  return <div className='space-y-6'>{children}</div>;
}

/* --------------------------------------------------------------------------
 * Section wrapper: EmptyStateCardSection
 * -------------------------------------------------------------------------- */
export function EmptyStateCardSection({ children }: ChildrenProps) {
  return (
    <section className='after:from-border relative pb-6 after:absolute after:bottom-0 after:left-0 after:h-px after:w-full after:bg-gradient-to-r after:to-transparent'>
      {children}
    </section>
  );
}

/* --------------------------------------------------------------------------
 * Section title: EmptyStateCardSectionTitle
 * -------------------------------------------------------------------------- */
export function EmptyStateCardSectionTitle({ children }: ChildrenProps) {
  return <h3 className='mb-3 text-lg font-medium'>{children}</h3>;
}

/* --------------------------------------------------------------------------
 * Section content wrapper: EmptyStateCardSectionContent
 * -------------------------------------------------------------------------- */
export function EmptyStateCardSectionContent({ children }: ChildrenProps) {
  return <div className='relative flex flex-wrap items-center gap-2'>{children}</div>;
}

/* --------------------------------------------------------------------------
 * Action button: EmptyStateCardActionButton
 * -------------------------------------------------------------------------- */
interface EmptyStateCardActionButtonProps {
  href: string;
  icon?: React.ReactNode;
  title: React.ReactNode;
  variant: 'outline' | 'ghost';
  target?: string;
}

export function EmptyStateCardActionButton({
  href,
  icon,
  title,
  variant,
  target,
}: EmptyStateCardActionButtonProps) {
  const isGhost = variant === 'ghost';
  return (
    <Button
      asChild
      variant={variant}
      size={isGhost ? 'sm' : 'default'}
      className={isGhost ? 'text-muted-foreground' : undefined}
    >
      <Link to={href} target={target}>
        <span className='flex items-center gap-2'>
          {icon}
          {title}
        </span>
      </Link>
    </Button>
  );
}
