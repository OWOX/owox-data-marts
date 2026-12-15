import { Button } from '@owox/ui/components/button';
import { Input } from '@owox/ui/components/input';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useBuilder } from '../../../shared/model/hooks/useBuilder';
import { type RecordFilter, type RecordFilterOperator } from '../../../shared/model/manifest.types';
import { getAtPath, setAtPath, toDotPath } from '../../../shared/model/manifestPath';
import { OptionSelect } from '../fields';

const OPERATORS: RecordFilterOperator[] = [
  'equals',
  'notEquals',
  'contains',
  'isNotNull',
  'isNull',
  'inList',
];
const NEEDS_VALUE = new Set<RecordFilterOperator>(['equals', 'notEquals', 'contains']);

/** `T` with the keys in `K` admitted as possibly-absent. */
type Loosen<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;

/**
 * A record filter as it actually arrives here, before anything has validated it. Code mode
 * is a first-class authoring surface (and the shape an AI-authored manifest can arrive in),
 * and `parseManifestJson` normalizes only the top level — so a node body reaches this editor
 * verbatim. The engine does reject a `recordFilter` without a non-empty string `path`, so
 * this shape never runs; it is still what a half-finished Code-mode paste looks like, and the
 * pane has to stay editable long enough for the author to finish it. `RecordFilter` declares
 * `path` as required, so read it through a shape that admits its absence.
 */
type UnvalidatedRecordFilter = Loosen<RecordFilter, 'path'>;

const NEW_CONDITION: RecordFilter = { path: [], operator: 'isNotNull' };

/** Writes `value` at `rel` inside one condition; an empty `rel` replaces the condition. */
type SetInCondition = (rel: string[], value: unknown) => void;

function ConditionFields({ set, raw }: { set: SetInCondition; raw: unknown }) {
  // Code mode can put anything into the array; a non-object entry shows as an empty condition.
  const rf = (raw && typeof raw === 'object' ? raw : {}) as UnvalidatedRecordFilter;
  const rawPath = rf.path;
  // Same tolerance as the record path: anything that is not an array of segments is empty.
  const filterPath = Array.isArray(rawPath) ? rawPath : [];

  return (
    <>
      <label className='flex flex-col'>
        <span className='text-[13px]'>Field path</span>
        {/* UNCONTROLLED on purpose: a controlled dot-path input round-trips through
              split/join on every keystroke, so typing the dot in `a.b` drops the empty
              trailing segment and deletes the dot as it is typed -- a nested path could
              not be entered at all. Every other dot-path field here is uncontrolled. */}
        <Input
          defaultValue={filterPath.join('.')}
          onChange={e => {
            set(['path'], toDotPath(e.target.value));
          }}
          placeholder='sheetType'
          className='h-[34px] font-mono'
        />
      </label>
      <label className='flex flex-col'>
        <span className='text-[13px]'>Operator</span>
        <OptionSelect
          ariaLabel='Filter operator'
          value={rf.operator}
          onValueChange={picked => {
            const operator = picked as RecordFilterOperator;
            const next: RecordFilter = { path: filterPath, operator };
            if (
              (operator === 'equals' ||
                operator === 'notEquals' ||
                operator === 'contains' ||
                operator === 'inList') &&
              rf.value !== undefined
            ) {
              next.value = rf.value;
            }
            if (operator === 'inList' && rf.valuesFromParameter !== undefined) {
              next.valuesFromParameter = rf.valuesFromParameter;
            }
            set([], next);
          }}
          options={OPERATORS.map(op => ({ value: op, label: op }))}
          className='h-[34px] text-[13px]'
        />
      </label>
      {NEEDS_VALUE.has(rf.operator) && (
        <label className='flex flex-col'>
          <span className='text-[13px]'>Value</span>
          <Input
            value={rf.value ?? ''}
            onChange={e => {
              set(['value'], e.target.value || undefined);
            }}
            placeholder='GRID'
            className='h-[34px] font-mono'
          />
        </label>
      )}
      {rf.operator === 'inList' && (
        <>
          <label className='flex flex-col'>
            <span className='text-[13px]'>Values (comma-separated)</span>
            <Input
              value={rf.value ?? ''}
              onChange={e => {
                set(['value'], e.target.value || undefined);
              }}
              placeholder='1, 2, 3'
              className='h-[34px] font-mono'
            />
          </label>
          <label className='flex flex-col'>
            <span className='text-[13px]'>Or values from parameter</span>
            <Input
              value={rf.valuesFromParameter ?? ''}
              onChange={e => {
                set(['valuesFromParameter'], e.target.value || undefined);
              }}
              placeholder='SurveyIds'
              className='h-[34px] font-mono'
            />
          </label>
        </>
      )}
    </>
  );
}

/** Edits a node's record filter, or the one at `basePath` (e.g. `parameters.X.optionsFrom.recordFilter`). */
export function RecordFilterEditor({
  nodeName,
  basePath,
}: {
  nodeName?: string;
  basePath?: (string | number)[];
}) {
  const { manifest, setPath } = useBuilder();
  const base = basePath ?? ['nodes', nodeName ?? '', 'recordFilter'];
  const stored = getAtPath(manifest, base);
  // The manifest holds one condition as an object, and more than one as an array.
  const isList = Array.isArray(stored);
  const conditions: unknown[] = isList ? stored : stored ? [stored] : [];

  // setPath turns an array on its way into an object, so a change replaces the whole list.
  const setInCondition = (i: number, rel: string[], value: unknown) => {
    setPath(
      base,
      conditions.map((c, idx) =>
        idx === i ? setAtPath(c && typeof c === 'object' ? c : {}, rel, value) : c
      )
    );
  };
  // The path input is uncontrolled, so a removed condition must remount the ones after it.
  const [removals, setRemovals] = useState(0);
  const removeAt = (i: number) => {
    const rest = conditions.filter((_, idx) => idx !== i);
    const [only] = rest;
    setRemovals(n => n + 1);
    // No condition left: no filter. One left: an object, unless Code mode put a non-object there.
    setPath(
      base,
      rest.length === 0
        ? undefined
        : rest.length === 1 && only && typeof only === 'object'
          ? only
          : rest
    );
  };

  return (
    <div className='flex flex-col gap-3' data-testid='record-filter-editor'>
      <label className='flex items-center gap-2 text-[13px]'>
        <input
          type='checkbox'
          checked={!!stored}
          onChange={e => {
            setPath(base, e.target.checked ? NEW_CONDITION : undefined);
          }}
          aria-label='Enable record filter'
        />
        Keep only records matching a condition
      </label>
      {conditions.length > 1 && (
        <p className='text-muted-foreground text-xs'>
          A record stays only when all conditions match.
        </p>
      )}
      {conditions.length === 1 && !isList && (
        <ConditionFields
          set={(rel, value) => {
            setPath([...base, ...rel], value);
          }}
          raw={stored}
        />
      )}
      {isList &&
        conditions.map((c, i) => (
          <div
            key={`${removals}-${i}`}
            className='flex flex-col gap-3 rounded-lg border p-3'
            data-testid={`record-filter-condition-${i}`}
          >
            <div className='flex items-center'>
              <span className='text-[13px] font-medium'>Condition {i + 1}</span>
              <Button
                type='button'
                variant='ghost'
                size='icon'
                onClick={() => {
                  removeAt(i);
                }}
                aria-label={`Remove condition ${i + 1}`}
                className='text-muted-foreground ml-auto h-8 w-8'
              >
                <Trash2 className='h-[15px] w-[15px]' />
              </Button>
            </div>
            <ConditionFields
              set={(rel, value) => {
                setInCondition(i, rel, value);
              }}
              raw={c}
            />
          </div>
        ))}
      {!!stored && (
        <Button
          type='button'
          variant='outline'
          onClick={() => {
            setPath(base, [...conditions, NEW_CONDITION]);
          }}
          aria-label='Add condition'
          className='h-[34px] w-fit gap-1.5'
        >
          <Plus className='h-[15px] w-[15px]' /> Add condition
        </Button>
      )}
    </div>
  );
}
