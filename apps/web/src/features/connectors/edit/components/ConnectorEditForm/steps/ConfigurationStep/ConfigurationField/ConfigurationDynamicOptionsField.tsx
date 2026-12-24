import { useEffect, useId, useRef, useState } from 'react';
import { Input } from '@owox/ui/components/input';
import { Button } from '@owox/ui/components/button';
import type { ConnectorSpecificationResponseApiDto } from '../../../../../../shared/api/types';
import { Combobox } from '../../../../../../../../shared/components/Combobox/combobox.tsx';
import { IdWithName } from '../../../../../../../../shared/components/Combobox/IdWithName.tsx';
import type { ConnectorFieldOptionsState } from '../../../../../../shared/model/hooks/useConnectorFieldOptions';
import {
  findListOption,
  isMultipleField,
  listNouns,
  splitListValue,
} from '../../../../../../shared/utils/dynamic-options.utils';
import { DynamicOptionsChips } from './DynamicOptionsChips';

/** An extra list item that does something instead of picking a value, e.g. adding a file. */
export interface DynamicOptionsAction {
  label: string;
  onSelect: () => Promise<void> | void;
  disabled?: boolean;
  /** Why the action is disabled. */
  hint?: string;
}

/** What a form adds to its dynamic options fields, keyed by field name. */
export interface DynamicOptionsExtras {
  actions?: Readonly<Record<string, DynamicOptionsAction>>;
  /** The state of every list of the form, keyed by field name. */
  lists?: Readonly<Record<string, ConnectorFieldOptionsState>>;
  /** A custom connector's fields take typed values and name their values options. */
  custom?: boolean;
  /** Why the form filled in a field's value, while the field still holds it. */
  hints?: Readonly<Record<string, string>>;
  /** What is wrong with the picked values, without blocking Save. */
  warnings?: Readonly<Record<string, string>>;
  onLabelChange?: (field: string, label: string | undefined) => void;
}

interface ConfigurationDynamicOptionsFieldProps {
  specification: ConnectorSpecificationResponseApiDto;
  configuration: Record<string, unknown>;
  onValueChange: (name: string, value: unknown) => void;
  /** Loaded by the form, so every list of the form has one state map. */
  state: ConnectorFieldOptionsState | undefined;
  /** Rendered as the last list item, and as a button when the list fails or is empty. */
  action?: DynamicOptionsAction;
  /** The label of the selected option, undefined when the list does not hold the value. */
  onLabelChange?: (label: string | undefined) => void;
  /** A custom connector's field: it takes a typed value and names its values options. */
  custom?: boolean;
  /** Why the form filled in the value, e.g. `Only account available.` */
  hint?: string;
  /** What is wrong with the picked values, e.g. options of different customers. */
  warning?: string;
}

const ACTION_VALUE = '__dynamic_options_action__';

// The form reports a list's state just after the list's first render.
const NOT_REPORTED: ConnectorFieldOptionsState = {
  status: 'waiting',
  options: [],
  truncated: false,
  error: null,
  errorKind: null,
  loadedKey: null,
  reload: () => undefined,
};

const sentence = (text: string) => {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
};

/**
 * Field whose allowed values come from the source (DYNAMIC_OPTIONS): shows the
 * list the form loads for it, and falls back to free-text input when
 * the options cannot be loaded so the user is never blocked.
 *
 * A MULTIPLE field holds its values as chips and saves them comma-joined. A MULTIPLE field
 * and a custom connector field also take a typed value, at any time.
 * Values match by the field's `parse` rule.
 *
 * The member's values are never changed: a value stays visible while the options are
 * loading or unavailable, and a value the source no longer offers is flagged instead of
 * being cleared. The form fills in an empty field from the list.
 */
export function ConfigurationDynamicOptionsField({
  specification,
  configuration,
  onValueChange,
  state,
  action,
  onLabelChange,
  custom = false,
  hint,
  warning,
}: ConfigurationDynamicOptionsFieldProps) {
  const { name, placeholder, parse } = specification;
  const displayName = (specification.title ?? specification.name).toLowerCase();
  const plural = listNouns(specification, custom).many;
  const multiple = isMultipleField(specification);
  const rawValue = configuration[name];
  const currentValue = typeof rawValue === 'string' ? rawValue : '';

  const { status, options, truncated, error, errorKind, reload } = state ?? NOT_REPORTED;
  const hintId = useId();
  const fillInHintId = useId();
  const warningId = useId();

  const settled = status === 'loaded' || status === 'error';
  const selected = findListOption(options, currentValue, parse);
  const selectedLabel = selected?.label;
  // A ref, so a caller passing a new function each render does not re-report the same label.
  const onLabelChangeRef = useRef(onLabelChange);
  onLabelChangeRef.current = onLabelChange;
  useEffect(() => {
    if (settled) onLabelChangeRef.current?.(selectedLabel);
  }, [settled, selectedLabel]);

  const [running, setRunning] = useState(false);
  // A ref too: two clicks in one tick both run before the disabled state renders.
  const runningRef = useRef(false);
  const runAction = async () => {
    if (!action || runningRef.current) return;
    runningRef.current = true;
    setRunning(true);
    try {
      await action.onSelect();
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
    reload();
  };

  const actionButton = action && (
    <Button
      type='button'
      variant='outline'
      size='sm'
      disabled={running || action.disabled}
      aria-describedby={action.disabled && action.hint ? hintId : undefined}
      onClick={() => void runAction()}
    >
      {action.label}
    </Button>
  );
  const actionHint = action?.disabled && action.hint && (
    <p id={hintId} className='text-muted-foreground text-xs'>
      {action.hint}
    </p>
  );

  const errorLine =
    errorKind === 'retryable'
      ? 'Could not load the list. Try again.'
      : `Could not load the list of ${plural}.` + (error ? ` ${sentence(error)}` : '');
  const retry = (
    <Button type='button' variant='ghost' size='sm' onClick={reload}>
      Retry
    </Button>
  );
  const truncatedNote = status === 'loaded' && truncated && (
    <p className='text-muted-foreground text-sm'>
      {`Shows the first ${options.length.toLocaleString('en-US')}.` +
        (multiple || custom ? ' Type a value that is not in the list.' : '')}
    </p>
  );
  const hintLine = hint && (
    <p id={fillInHintId} className='text-muted-foreground text-sm'>
      {hint}
    </p>
  );
  const warningLine = warning && (
    <p id={warningId} role='status' className='text-warning text-sm'>
      {warning}
    </p>
  );
  // The lines under the field are read out with it.
  const describedBy =
    [hint && fillInHintId, warning && warningId, actionHint && hintId].filter(Boolean).join(' ') ||
    undefined;
  const isWaiting = status === 'waiting';
  const isLoading = status === 'loading';
  const waitingText = `Complete the settings above to load ${plural}`;
  const loadingText = `Loading ${plural}...`;
  // A cut list cannot say a typed value is missing; the Google Sheets field keeps its alert.
  const complete = status === 'loaded' && (!truncated || !(multiple || custom));
  const notFound = (value: string) => (
    <p key={value} role='alert' className='text-destructive text-sm'>
      &quot;{value}&quot; was not found among the available {plural}. Pick another one or check the
      settings above.
    </p>
  );

  if (multiple) {
    const missing =
      complete && options.length > 0
        ? splitListValue(currentValue).filter(value => !findListOption(options, value, parse))
        : [];
    return (
      <div className='space-y-2'>
        <DynamicOptionsChips
          id={name}
          value={currentValue}
          onValueChange={value => {
            onValueChange(name, value);
          }}
          options={options}
          listLoaded={status === 'loaded' && options.length > 0}
          parse={parse}
          placeholder={
            isWaiting ? waitingText : isLoading ? loadingText : (placeholder ?? `Select ${plural}`)
          }
          emptyMessage={isWaiting ? waitingText : isLoading ? loadingText : `No ${plural} found`}
          ariaInvalid={missing.length > 0}
          ariaDescribedBy={describedBy}
        />
        {hintLine}
        {warningLine}
        {missing.map(notFound)}
        {status === 'loaded' && options.length === 0 && (
          <p className='text-muted-foreground text-sm'>No {plural} were found.</p>
        )}
        {truncatedNote}
        {status === 'error' && (
          <>
            <p role='alert' className='text-destructive text-sm'>
              {errorLine}
            </p>
            <div>{retry}</div>
          </>
        )}
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div className='space-y-2'>
        <Input
          id={name}
          name={name}
          type='text'
          value={currentValue}
          placeholder={placeholder ?? `Enter ${displayName}`}
          onChange={event => {
            onValueChange(name, event.target.value);
          }}
        />
        <p role='alert' className='text-destructive text-sm'>
          {errorLine}
        </p>
        <div className='flex flex-wrap items-center gap-2'>
          {retry}
          {actionButton}
        </div>
        {actionHint}
      </div>
    );
  }

  if (status === 'loaded' && options.length === 0) {
    return (
      <div className='space-y-2'>
        <Input
          id={name}
          name={name}
          type='text'
          value={currentValue}
          placeholder={placeholder ?? `Enter ${displayName}`}
          onChange={event => {
            onValueChange(name, event.target.value);
          }}
        />
        <p className='text-muted-foreground text-sm'>No {plural} were found.</p>
        {actionButton}
        {actionHint}
      </div>
    );
  }

  const isMissingValue = complete && currentValue !== '' && !selected;
  // While a new list loads, the previous one only names the value: its values may not fit the new settings.
  const pickable = status === 'loaded' ? options : [];
  // Keep the stored value on screen even when the list does not (yet) contain it:
  // the combobox renders its placeholder for a value it has no option for.
  const shown =
    selected ?? (currentValue !== '' ? { value: currentValue, label: currentValue } : null);
  const visibleOptions = shown && !pickable.includes(shown) ? [shown, ...pickable] : pickable;
  const listedOptions = action
    ? [
        ...visibleOptions,
        {
          value: ACTION_VALUE,
          label: action.label,
          forceMount: true,
          separator: visibleOptions.length > 0,
          disabled: running || action.disabled,
        },
      ]
    : visibleOptions;

  return (
    <div className='space-y-2'>
      <Combobox
        id={name}
        options={listedOptions}
        // A value that matches by the parse rule selects its option; the stored text stays.
        value={selected?.value ?? currentValue}
        onValueChange={(value: string) => {
          if (value === ACTION_VALUE) {
            void runAction();
            return;
          }
          onValueChange(name, value);
        }}
        // Only a field with an action or a custom one renders its labels, so Google Sheets keeps its markup.
        renderLabel={
          action
            ? (option, context) =>
                option.value === ACTION_VALUE &&
                context === 'item' &&
                action.disabled &&
                action.hint ? (
                  <span className='flex min-w-0 flex-1 flex-col'>
                    <span>{option.label}</span>
                    <span className='text-muted-foreground text-xs'>{action.hint}</span>
                  </span>
                ) : (
                  // The trigger wraps the label in a flex item, so only a block span truncates there.
                  <span
                    className={context === 'trigger' ? 'block truncate' : 'min-w-0 flex-1 truncate'}
                  >
                    {option.label}
                  </span>
                )
            : custom
              ? option => <IdWithName id={option.label} name={option.value} truncateId />
              : undefined
        }
        placeholder={
          isWaiting
            ? waitingText
            : isLoading
              ? loadingText
              : (placeholder ?? `Select ${displayName}`)
        }
        emptyMessage={isWaiting ? waitingText : isLoading ? loadingText : `No ${plural} found`}
        allowCustomValue={custom}
        // An optional field can be emptied: a second pick does not unselect.
        clearable={!specification.required}
        // A custom connector field takes a typed value while its list waits or loads.
        disabled={!custom && (isWaiting || isLoading)}
        ariaInvalid={isMissingValue}
        // cmdk skips a disabled item, so its hint is also read out with the combobox.
        ariaDescribedBy={describedBy}
        className='w-full'
      />
      {hintLine}
      {warningLine}
      {actionHint}
      {isMissingValue && notFound(currentValue)}
      {truncatedNote}
    </div>
  );
}
