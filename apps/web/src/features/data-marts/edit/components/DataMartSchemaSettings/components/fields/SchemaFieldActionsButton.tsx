import { Button } from '@owox/ui/components/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@owox/ui/components/tooltip';
import { cn } from '@owox/ui/lib/utils';
import { type Row } from '@tanstack/react-table';
import { Eye, EyeOff, Plus, Trash2, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { ConfirmationDialog } from '../../../../../../../shared/components/ConfirmationDialog';

/**
 * Props for the SchemaFieldActionsButton component
 */
interface SchemaFieldActionsButtonProps<TData> {
  /** Row data for row-specific actions */
  row: Row<TData>;
  /** Callback function to delete a row */
  onDeleteRow?: (index: number) => void;
  /** Callback function to add a nested field to a record type */
  onAddNestedField?: (index: number) => void;
  /** Function to check if a field is a record type */
  isRecordType?: (index: number) => boolean;
  /** Whether the field is currently hidden from reports */
  isHiddenForReporting?: boolean;
  /** Callback to toggle the hidden-for-reporting state */
  onToggleHiddenForReporting?: (index: number) => void;
}

interface RowActionProps {
  label: string;
  /** Tooltip text, when it says more than the label. */
  tooltip?: string;
  icon: LucideIcon;
  onClick: () => void;
  destructive?: boolean;
  /** Makes the button a toggle: `aria-pressed` carries its state, the label stays the same. */
  pressed?: boolean;
  /** Shown without hovering the row — for a state worth seeing at a glance. */
  alwaysVisible?: boolean;
}

// Hidden until the row is hovered or the button has keyboard focus.
const REVEAL_ON_HOVER = 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100';

function RowAction({
  label,
  tooltip,
  icon: Icon,
  onClick,
  destructive,
  pressed,
  alwaysVisible,
}: RowActionProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type='button'
          variant='ghost'
          size='icon-sm'
          className={cn(
            'dm-card-table-body-row-actionbtn transition-opacity',
            !alwaysVisible && REVEAL_ON_HOVER
          )}
          aria-label={label}
          aria-pressed={pressed}
          onClick={onClick}
        >
          <Icon
            // The `dm-*` icon class is unlayered CSS, so it would beat `text-destructive`.
            className={
              destructive ? 'text-destructive h-4 w-4' : 'dm-card-table-body-row-actionbtn-icon'
            }
            aria-hidden='true'
          />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{tooltip ?? label}</TooltipContent>
    </Tooltip>
  );
}

interface ReportVisibilityToggleProps {
  hidden: boolean;
  /** Omit where the field cannot be changed: a hidden field then shows a plain mark. */
  onToggle?: () => void;
}

/**
 * A field's report visibility as an eye that shows its state, not the action — an open eye for a
 * field shown in reports, a crossed one for a hidden field — the way design tools show a layer's
 * visibility. The open eye waits for the row to be hovered; the crossed one stays in sight, as the
 * row's only hidden mark. Where the field cannot be changed, a hidden one shows the same mark as a
 * plain icon. Rows using it carry the `group` class.
 */
export function ReportVisibilityToggle({ hidden, onToggle }: ReportVisibilityToggleProps) {
  if (onToggle) {
    return (
      <RowAction
        label='Hide from reports'
        pressed={hidden}
        tooltip={hidden ? 'Hidden from reports. Click to show' : 'Shown in reports. Click to hide'}
        icon={hidden ? EyeOff : Eye}
        alwaysVisible={hidden}
        onClick={onToggle}
      />
    );
  }
  if (!hidden) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* Same box as a button, so the mark lines up with editable rows' eyes. */}
        <span
          role='img'
          aria-label='Hidden from reports'
          className='inline-flex size-8 items-center justify-center'
        >
          <EyeOff className='dm-card-table-body-row-actionbtn-icon' aria-hidden='true' />
        </span>
      </TooltipTrigger>
      <TooltipContent>Hidden from reports</TooltipContent>
    </Tooltip>
  );
}

/**
 * A schema field row's actions as icon buttons, shown while the row is hovered or one of them
 * has keyboard focus. They used to sit behind a kebab menu of two or three items, so hiding a
 * field took two clicks per field — on a schema of dozens of fields, the clicks added up.
 * Hide is a single click because it is undone the same way; Delete still asks first, since the
 * only other way back is Discard, which also drops every other unsaved edit.
 * The eye is a {@link ReportVisibilityToggle}.
 */
export function SchemaFieldActionsButton<TData>({
  row,
  onDeleteRow,
  onAddNestedField,
  isRecordType,
  isHiddenForReporting,
  onToggleHiddenForReporting,
}: SchemaFieldActionsButtonProps<TData>) {
  const [isDeleteConfirmOpen, setIsDeleteConfirmOpen] = useState(false);

  const handleDeleteConfirm = () => {
    if (onDeleteRow) {
      onDeleteRow(row.index);
    }
    setIsDeleteConfirmOpen(false);
  };

  const showAddNestedField = isRecordType && onAddNestedField && isRecordType(row.index);

  return (
    <div className='flex items-center justify-end gap-0.5 px-1'>
      {showAddNestedField && (
        <RowAction
          label='Add nested field'
          icon={Plus}
          onClick={() => {
            onAddNestedField(row.index);
          }}
        />
      )}

      <ReportVisibilityToggle
        hidden={!!isHiddenForReporting}
        onToggle={
          onToggleHiddenForReporting
            ? () => {
                onToggleHiddenForReporting(row.index);
              }
            : undefined
        }
      />

      {onDeleteRow && (
        <RowAction
          label='Delete field'
          icon={Trash2}
          destructive
          onClick={() => {
            setIsDeleteConfirmOpen(true);
          }}
        />
      )}

      <ConfirmationDialog
        open={isDeleteConfirmOpen}
        onOpenChange={setIsDeleteConfirmOpen}
        title='Delete field'
        description='Are you sure you want to delete this field?'
        confirmLabel='Delete'
        cancelLabel='Cancel'
        onConfirm={handleDeleteConfirm}
        variant='destructive'
      />
    </div>
  );
}
