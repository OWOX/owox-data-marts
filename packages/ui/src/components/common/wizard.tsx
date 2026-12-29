'use client';

import * as React from 'react';
import { useRef } from 'react';
import { cn } from '@owox/ui/lib/utils';
import { Label } from '@owox/ui/components/label';
import { Tooltip, TooltipContent, TooltipTrigger } from '@owox/ui/components/tooltip';
import { Info, ExternalLinkIcon, ChevronRight } from 'lucide-react';
import { Button } from '@owox/ui/components/button';
import { Link } from 'react-router';
import { Skeleton } from '@owox/ui/components/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@owox/ui/components/tabs';
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from '@owox/ui/components/collapsible';

/**
 * AppWizard — base wrapper for multi-step wizard flows.
 * Provides the outer flex container and ensures full-height layout.
 *
 * Example:
 * <AppWizard>
 *   <AppWizardLayout> ...steps... </AppWizardLayout>
 *   <AppWizardActions variant="horizontal"> ... </AppWizardActions>
 * </AppWizard>
 */
function AppWizard({ children, className = '', ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('flex flex-1 flex-col overflow-hidden', className)} {...props}>
      {children}
    </div>
  );
}

/**
 * AppWizardLayout — scrollable content area for wizard steps.
 * Applies background, padding, and spacing between steps.
 *
 * Example:
 * <AppWizardLayout>
 *   {renderCurrentStep()}
 * </AppWizardLayout>
 */
function AppWizardLayout({
  children,
  className = '',
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('bg-muted dark:bg-sidebar flex-1 overflow-y-auto p-4', className)}
      {...props}
    >
      <div className='flex min-h-full flex-col gap-4'>{children}</div>
    </div>
  );
}

/**
 * AppWizardActions — standardized container for wizard action buttons.
 * Supports horizontal (footer-style) or vertical (stacked) layout.
 *
 * Example:
 * <AppWizardActions variant="horizontal">
 *   <StepNavigation ... />
 * </AppWizardActions>
 *
 * <AppWizardActions variant="vertical">
 *   <Button>Back</Button>
 *   <Button>Next</Button>
 * </AppWizardActions>
 */
function AppWizardActions({
  children,
  className = '',
  variant = 'horizontal',
  ...props
}: {
  children: React.ReactNode;
  className?: string;
  variant?: 'horizontal' | 'vertical';
} & React.HTMLAttributes<HTMLDivElement>) {
  const wrapperClass =
    variant === 'vertical'
      ? 'flex flex-col gap-1.5 pt-4'
      : 'flex items-center justify-between border-t px-4 py-3';

  return (
    <div className={cn(wrapperClass, className)} {...props}>
      {children}
    </div>
  );
}

/**
 * AppWizardStepItem — wrapper for a single step field.
 * Provides consistent spacing & container styles.
 */
function AppWizardStepItem({
  children,
  className = '',
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot='wizard-step-item'
      className={cn(
        'group border-border flex flex-col gap-2 rounded-md border-b bg-white px-4 py-3 transition-shadow duration-200 hover:shadow-sm dark:border-white/4 dark:bg-white/4',
        className
      )}
      {...props}
    >
      {children}
    </div>
  );
}

interface AppWizardStepItemOneOfProps extends React.HTMLAttributes<HTMLDivElement> {
  label: string;
  options: { value: string; label: string }[];
  value: string;
  onValueChange: (value: string) => void;
  required?: boolean;
  tooltip?: React.ReactNode | string;
}

function AppWizardStepItemOneOf({
  label,
  children,
  className = '',
  options,
  value,
  onValueChange,
  required = false,
  tooltip,
  ...props
}: AppWizardStepItemOneOfProps) {
  return (
    <div
      data-slot='wizard-step-item-one-of'
      className={cn(
        'group border-border flex flex-col gap-2 rounded-md border-b bg-white px-4 py-3 transition-shadow duration-200 hover:shadow-sm dark:border-white/4 dark:bg-white/4',
        className
      )}
      {...props}
    >
      <Tabs value={value} onValueChange={onValueChange}>
        <div className='flex items-center'>
          <AppWizardStepLabel
            required={required}
            tooltip={tooltip}
            className='flex-1 justify-start'
          >
            {label}
          </AppWizardStepLabel>
          {options.length > 1 && (
            <TabsList>
              {options.map((option: { value: string; label: string }) => (
                <TabsTrigger key={option.value} value={option.value}>
                  {option.label}
                </TabsTrigger>
              ))}
            </TabsList>
          )}
        </div>
        {children}
      </Tabs>
    </div>
  );
}

interface AppWizardCollapsibleProps {
  title: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
  className?: string;
}

function AppWizardCollapsible({
  title,
  children,
  defaultOpen = false,
  className = '',
}: AppWizardCollapsibleProps) {
  const [isOpen, setIsOpen] = React.useState(defaultOpen);

  return (
    <Collapsible
      open={isOpen}
      onOpenChange={setIsOpen}
      data-slot='wizard-collapsible'
      className={cn('group/collapsible flex flex-col gap-2 py-3', className)}
    >
      <CollapsibleTrigger asChild>
        <button type='button' className={cn('flex cursor-pointer items-center gap-1')}>
          <span className='text-muted-foreground/75 text-xs font-semibold tracking-wide uppercase'>
            {title}
          </span>
          <ChevronRight
            className={cn(
              'text-foreground/75 h-3.5 w-3.5 transition-transform duration-200',
              isOpen && 'rotate-90'
            )}
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className='data-[state=open]:animate-collapsible-down data-[state=closed]:animate-collapsible-up overflow-hidden'>
        <div className='flex flex-col gap-2 pt-2'>{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * Props for AppWizardStepLabel
 */
interface AppWizardStepLabelProps extends React.ComponentProps<typeof Label> {
  required?: boolean;
  tooltip?: React.ReactNode | string;
  tooltipProps?: React.ComponentProps<typeof Tooltip>;
}

/**
 * AppWizardStepLabel — standardized label for wizard step fields.
 * Supports required marker and optional tooltip.
 */
function AppWizardStepLabel({
  children,
  required = false,
  tooltip,
  tooltipProps,
  className = '',
  ...props
}: AppWizardStepLabelProps) {
  return (
    <Label
      data-slot='wizard-step-label'
      className={cn(
        'text-foreground flex items-center justify-between gap-2 text-sm font-medium',
        className
      )}
      {...props}
    >
      {required ? (
        <Tooltip {...tooltipProps}>
          <TooltipTrigger asChild>
            <span className='flex items-center gap-1'>
              {children}
              <span className='ml-1 text-red-500'>*</span>
            </span>
          </TooltipTrigger>
          <TooltipContent side='top' align='center' role='tooltip'>
            Required
          </TooltipContent>
        </Tooltip>
      ) : (
        <span>{children}</span>
      )}

      {tooltip && (
        <Tooltip {...tooltipProps}>
          <TooltipTrigger asChild>
            <button
              type='button'
              tabIndex={-1}
              className='pointer-events-none opacity-0 transition group-hover:pointer-events-auto group-hover:opacity-100'
              aria-label='Help information'
            >
              <Info
                className='text-muted-foreground/50 hover:text-muted-foreground size-4 shrink-0 transition-colors'
                aria-hidden='true'
              />
            </button>
          </TooltipTrigger>
          <TooltipContent side='top' align='center' role='tooltip'>
            {tooltip}
          </TooltipContent>
        </Tooltip>
      )}
    </Label>
  );
}

/**
 * Section for grouping wizard step fields with optional title.
 * Styled consistently with FormSection.
 */
function AppWizardStepSection({
  title,
  children,
  className = '',
  ...props
}: {
  title?: string;
  children: React.ReactNode;
} & React.HTMLAttributes<HTMLElement>) {
  return (
    <section data-slot='wizard-step-section' className={cn('mb-8', className)} {...props}>
      {title && (
        <h3 className='text-muted-foreground/75 mb-2 text-xs font-semibold tracking-wide uppercase'>
          {title}
        </h3>
      )}
      <div className='flex flex-col gap-2'>{children}</div>
    </section>
  );
}

/**
 * AppWizardStepHero — Hero-style header block for a wizard step.
 * Shows a centered logo, prominent title, and optional documentation link.
 */
function AppWizardStepHero({
  icon,
  title,
  subtitle,
  docUrl,
  variant = 'default',
  className,
  ...props
}: {
  icon?: React.ReactNode;
  title: string;
  subtitle?: string;
  docUrl?: string | null;
  variant?: 'default' | 'compact';
} & React.HTMLAttributes<HTMLDivElement>) {
  if (variant === 'compact') {
    return (
      <div
        data-slot='wizard-step-hero'
        className={cn(
          'border-border mb-6 flex items-center justify-between gap-4 border-b pb-4',
          className
        )}
        {...props}
      >
        <div className='flex items-center gap-2'>
          {icon && <div>{icon}</div>}
          <h2 className='text-md font-medium'>{title}</h2>
        </div>

        {docUrl != null && (
          <Button variant='outline' asChild>
            <Link to={docUrl} target='_blank' rel='noopener noreferrer'>
              Documentation
              <ExternalLinkIcon className='h-4 w-4' />
            </Link>
          </Button>
        )}
      </div>
    );
  }

  // Default variant (original design)
  return (
    <div
      data-slot='wizard-step-hero'
      className={cn('mb-6 flex flex-col items-center justify-center text-center', className)}
      {...props}
    >
      {icon && <div className='mt-6 mb-3'>{icon}</div>}

      <h2 className='text-xl font-medium'>{title}</h2>

      {subtitle && <p className='text-muted-foreground mt-2 text-sm'>{subtitle}</p>}

      {docUrl != null && (
        <Button variant='outline' className='mt-3 mb-6' asChild>
          <Link to={docUrl} target='_blank' rel='noopener noreferrer'>
            Documentation
            <ExternalLinkIcon className='h-4 w-4' />
          </Link>
        </Button>
      )}
    </div>
  );
}

/**
 * AppWizardStep — Wrapper for a single wizard step.
 * Adds consistent vertical spacing between step elements.
 */
function AppWizardStep({
  children,
  className = '',
  ...props
}: {
  children: React.ReactNode;
  className?: string;
} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div data-slot='wizard-step' className={cn('space-y-4', className)} {...props}>
      {children}
    </div>
  );
}

/**
 * Generic grid wrapper for wizard entities (connectors, storages, etc.).
 */
function AppWizardGrid({
  children,
  className = '',
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('grid grid-cols-1 gap-4 md:grid-cols-2', className)} {...props}>
      {children}
    </div>
  );
}

/**
 * Selectable item in AppWizardGrid (connector, storage, etc.).
 * Uses styles similar to AppWizardStepItem for consistency.
 */
type AppWizardGridItemProps = {
  icon?: React.ReactNode;
  title: React.ReactNode;
  selected?: boolean;
  disabled?: boolean;
  /** Shown on hover while disabled; `null` shows none */
  disabledTooltip?: React.ReactNode;
  onClick?: () => void;
  onDoubleClick?: () => void;
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'title'>;

function AppWizardGridItem({
  icon,
  title,
  selected = false,
  disabled = false,
  disabledTooltip = 'Coming soon',
  onClick,
  onDoubleClick,
  onKeyDown,
  className = '',
  ...props
}: AppWizardGridItemProps) {
  // An item without onClick sits inside a link or button that takes the focus itself
  const interactive = Boolean(onClick) && !disabled;
  return (
    <div
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      className={cn(
        'border-border flex items-center gap-4 rounded-md border-b bg-white px-4 py-3 transition-shadow duration-200 select-none hover:shadow-sm dark:border-white/4 dark:bg-white/4',
        disabled
          ? 'cursor-not-allowed opacity-50 hover:shadow-none'
          : 'cursor-pointer hover:shadow-sm dark:hover:bg-white/8',
        selected && !disabled ? 'ring-primary border-transparent ring-2 dark:bg-white/8' : '',
        className
      )}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onKeyDown={e => {
        onKeyDown?.(e);
        if (interactive && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onClick?.();
        }
      }}
      {...props}
    >
      {icon && <span className='shrink-0'>{icon}</span>}
      {disabled && disabledTooltip != null ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className='cursor-not-allowed text-sm font-medium opacity-70'>{title}</span>
          </TooltipTrigger>
          <TooltipContent side='top' align='center'>
            {disabledTooltip}
          </TooltipContent>
        </Tooltip>
      ) : (
        <span className='text-sm font-medium'>{title}</span>
      )}
    </div>
  );
}

/**
 * AppWizardStepCards — a container for a group of cards inside a step.
 */

interface AppWizardStepCardsProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
  className?: string;
}

function AppWizardStepCards({ children, className = '', ...props }: AppWizardStepCardsProps) {
  return (
    <div
      className={cn(
        'flex flex-col gap-0.5 rounded-md border-b bg-white p-2 transition-shadow duration-200 select-none hover:shadow-sm dark:bg-white/4',
        className
      )}
      {...props}
    >
      {children}
    </div>
  );
}

/**
 * AppWizardStepCardItem — standardized "card-style" field component.
 *
 * Supports radio, checkbox, and text inputs with consistent wizard styling.
 *
 * Features:
 * - Works inside AppWizardStepItem for layout consistency.
 * - Supports "selected" (highlighted) and "disabled" states, styled same as AppWizardGridItem.
 * - Integrates with AppWizardStepLabel for consistent typography and accessibility.
 * - Optional tooltip for extra context/help.
 *
 * Example (radio):
 * <AppWizardStepCardItem
 *   type="radio"
 *   name="selectedField"
 *   value="users"
 *   label="Users table"
 *   checked={selectedField === "users"}
 *   onChange={setSelectedField}
 *   tooltip="This table stores user accounts"
 *   selected={selectedField === "users"}
 * />
 */
type AppWizardStepCardItemProps = {
  type: 'radio' | 'checkbox' | 'text';
  id: string;
  name: string;
  value?: string;
  label?: React.ReactNode;
  subtitle?: React.ReactNode;
  checked?: boolean;
  selected?: boolean;
  disabled?: boolean;
  tooltip?: React.ReactNode;
  rightIcon?: React.ReactNode;
  onChange?: (value: string | boolean) => void;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value' | 'type'>;

function AppWizardStepCardItem({
  type,
  id,
  name,
  value,
  label,
  subtitle,
  checked,
  selected = false,
  disabled = false,
  tooltip,
  rightIcon,
  onChange,
  className = '',
  ...props
}: AppWizardStepCardItemProps) {
  // Normalize onChange callback (different for checkbox vs. others)
  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!onChange) return;
    if (type === 'checkbox') {
      onChange(e.target.checked);
    } else {
      onChange(e.target.value);
    }
  };

  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <div
      data-slot='wizard-step-card-item'
      onClick={e => {
        if (disabled) return;
        const target = e.target as HTMLElement;
        if (target.tagName === 'INPUT' || target.tagName === 'LABEL' || target.closest('label')) {
          return;
        }
        if (inputRef.current) {
          inputRef.current.click();
        }
      }}
      className={cn(
        'group flex gap-2 rounded-sm px-4 py-3 transition-shadow duration-200 select-none',
        subtitle ? 'items-start' : 'items-center',
        disabled ? 'cursor-not-allowed' : 'hover:bg-accent cursor-pointer dark:hover:bg-white/4',
        selected ? 'bg-primary/8 hover:bg-primary/8 dark:bg-white/8 dark:hover:bg-white/8' : '',
        className
      )}
    >
      {/* Input element (radio / checkbox / text) */}
      <input
        ref={inputRef}
        id={id}
        type={type}
        name={name}
        value={value}
        checked={checked}
        disabled={disabled}
        onChange={handleChange}
        className={cn(
          'text-primary focus:ring-primary border-border cursor-pointer',
          // Radios/checkboxes are compact, text inputs expand
          type === 'radio' || type === 'checkbox'
            ? 'accent-primary dark:accent-primary h-4 w-4'
            : 'h-8 w-full rounded-md border px-2',
          subtitle && 'mt-0.5'
        )}
        {...props}
      />

      {/* Label + optional subtitle */}
      {(label || subtitle) && (
        <div className='flex min-w-0 flex-1 flex-col'>
          {label && (
            <AppWizardStepLabel
              htmlFor={id}
              className={cn('cursor-pointer', disabled && 'cursor-not-allowed')}
            >
              {label}
            </AppWizardStepLabel>
          )}
          {subtitle && <p className='text-muted-foreground text-xs font-normal'>{subtitle}</p>}
        </div>
      )}

      {/* Right side container (tooltip + rightIcon) */}
      {(tooltip || rightIcon) && (
        <div className='ml-auto flex shrink-0 items-center gap-2'>
          {tooltip && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Info
                  className='text-muted-foreground/75 pointer-events-none h-4 w-4 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100'
                  data-tooltip-trigger
                />
              </TooltipTrigger>
              <TooltipContent side='top' align='center'>
                {tooltip}
              </TooltipContent>
            </Tooltip>
          )}

          {rightIcon && <div className='flex items-center'>{rightIcon}</div>}
        </div>
      )}
    </div>
  );
}

/**
 * AppWizardStepLoading — loading state for wizard steps.
 * Shows a grid of skeletons for grid layout or a list of skeletons for list layout.
 */
interface AppWizardStepLoadingProps {
  variant?: 'grid' | 'list';
  items?: number;
  className?: string;
}

function AppWizardStepLoading({
  variant = 'grid',
  items,
  className = '',
}: AppWizardStepLoadingProps) {
  const itemCount = items ?? (variant === 'grid' ? 12 : 6);

  const containerClass =
    variant === 'grid' ? 'grid grid-cols-1 gap-4 md:grid-cols-2' : 'flex flex-col gap-4';

  return (
    <div data-slot='wizard-step-loading' className={cn(containerClass, className)}>
      {Array.from({ length: itemCount }).map((_, index) => (
        <Skeleton
          key={index}
          className='border-border h-12 rounded-md border-b bg-white dark:bg-white/4'
        />
      ))}
    </div>
  );
}

// Re-export for unified import
export {
  AppWizard,
  AppWizardLayout,
  AppWizardActions,
  AppWizardStepItem,
  AppWizardStepLabel,
  AppWizardStepSection,
  AppWizardStepHero,
  AppWizardStep,
  AppWizardGrid,
  AppWizardGridItem,
  AppWizardStepCardItem,
  AppWizardStepLoading,
  AppWizardStepItemOneOf,
  AppWizardCollapsible,
  AppWizardStepCards,
};
