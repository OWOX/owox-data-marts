import { useState } from 'react';
import { Button } from '@owox/ui/components/button';
import { Label } from '@owox/ui/components/label';
import { Switch } from '@owox/ui/components/switch';
import { Trash2 } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@owox/ui/components/alert-dialog';
import { TriggerRunTime } from '../TriggerRunTime/TriggerRunTime';
import { ScheduleConfig } from '../ScheduleConfig/ScheduleConfig';
import { getBrowserTimezone } from '../../utils/schedule-utils';

export interface ScheduleItem {
  id: string | null; // null => new (not yet created)
  cron: string;
  timezone: string;
  // The saved zone: the server computed nextRun in it, and run times show in it until a save.
  savedTimezone?: string;
  enabled: boolean;
  lastRun?: string | null;
  nextRun?: string | null;
}

export const DEFAULT_SCHEDULE_CRON = '0 9 * * *';

type EditableFields = Pick<ScheduleItem, 'cron' | 'timezone' | 'enabled'>;

interface ScheduleItemsEditorProps {
  items: ScheduleItem[];
  onItemsChange: (update: (items: ScheduleItem[]) => ScheduleItem[]) => void;
  addLabel?: string;
  deleteDescription?: string;
  /** A draft Data Mart runs no schedule until it is published */
  waitsForPublish?: boolean;
}

/** Inline list of schedules; with none it previews a disabled daily schedule next to the add button. */
export function ScheduleItemsEditor({
  items,
  onItemsChange: setItems,
  addLabel = '+ Add trigger',
  deleteDescription = 'This action will remove this schedule.',
  waitsForPublish = false,
}: ScheduleItemsEditorProps) {
  const [deleteIndex, setDeleteIndex] = useState<number | null>(null);

  const addTrigger = () => {
    setItems(prev => [
      ...prev,
      {
        id: null,
        cron: DEFAULT_SCHEDULE_CRON,
        timezone: getBrowserTimezone(),
        enabled: true,
      },
    ]);
  };

  const removeTrigger = (index: number) => {
    setItems(prev => prev.filter((_, i) => i !== index));
  };

  const updateItem = (index: number, data: Partial<EditableFields>) => {
    setItems(prev => prev.map((it, i) => (i === index ? { ...it, ...data } : it)));
  };

  const hasItems = items.length > 0;

  return (
    <div className='flex flex-col gap-4'>
      {hasItems ? (
        items.map((it, idx) => (
          <div
            key={`${it.id ?? 'new'}:${String(idx)}`}
            className={
              'border-border flex flex-col gap-1.5 rounded-md border-b bg-white px-4 py-3 transition-shadow duration-200 hover:shadow-sm dark:border-white/4 dark:bg-white/4'
            }
          >
            <div className='mb-2 flex items-center justify-between'>
              <div className='flex items-center gap-2'>
                <Switch
                  id={`trigger-enabled-${String(idx)}`}
                  checked={it.enabled}
                  onCheckedChange={checked => {
                    updateItem(idx, { enabled: checked });
                  }}
                />
                <Label
                  htmlFor={`trigger-enabled-${String(idx)}`}
                  className='cursor-pointer text-sm font-normal'
                >
                  {it.enabled ? 'Enabled' : 'Disabled'}
                </Label>
              </div>
              <div>
                <Button
                  variant='ghost'
                  size='sm'
                  type='button'
                  aria-label='Delete trigger'
                  onClick={() => {
                    setDeleteIndex(idx);
                  }}
                >
                  <Trash2 className='h-4 w-4' aria-hidden='true' />
                </Button>
              </div>
            </div>
            <ScheduleConfig
              cron={it.cron}
              timezone={it.timezone}
              enabled={it.enabled}
              onChange={updateItem.bind(null, idx)}
              showPreview={false}
              showSaveButton={false}
              hideEnableSwitch
            />
            {(it.lastRun ?? it.nextRun) && (
              <div className='text-muted-foreground mt-3 grid gap-1 text-xs sm:grid-cols-2'>
                {it.lastRun && (
                  <div>
                    <span className='text-foreground/80 font-medium'>Last run: </span>
                    <TriggerRunTime date={it.lastRun} timeZone={it.savedTimezone ?? it.timezone} />
                  </div>
                )}
                {it.nextRun && (
                  <div>
                    <span className='text-foreground/80 font-medium'>Next run: </span>
                    {waitsForPublish && it.enabled ? (
                      'after publishing'
                    ) : (
                      <TriggerRunTime date={it.nextRun} timeZone={it.savedTimezone ?? it.timezone} />
                    )}
                  </div>
                )}
              </div>
            )}
            {deleteIndex === idx && (
              <AlertDialog
                open={deleteIndex === idx}
                onOpenChange={open => {
                  if (!open) {
                    setDeleteIndex(null);
                  }
                }}
              >
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Delete trigger?</AlertDialogTitle>
                    <AlertDialogDescription>{deleteDescription}</AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel
                      onClick={() => {
                        setDeleteIndex(null);
                      }}
                    >
                      Cancel
                    </AlertDialogCancel>
                    <AlertDialogAction
                      className='bg-red-600 hover:bg-red-700'
                      onClick={() => {
                        removeTrigger(idx);
                        setDeleteIndex(null);
                      }}
                    >
                      Delete
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
          </div>
        ))
      ) : (
        <div
          className={
            'border-border flex flex-col gap-1.5 rounded-md border-b bg-white px-4 py-3 transition-shadow duration-200 hover:shadow-sm dark:border-white/4 dark:bg-white/4'
          }
        >
          <ScheduleConfig
            cron={DEFAULT_SCHEDULE_CRON}
            timezone={getBrowserTimezone()}
            enabled={false}
            showPreview={false}
            showSaveButton={false}
            hideEnableSwitch
          />
          <div className='gp-2 mt-3 flex items-center justify-between text-sm'>
            <Button variant='outline' type='button' onClick={addTrigger} size='sm'>
              {addLabel}
            </Button>
          </div>
        </div>
      )}

      {hasItems && (
        <div>
          <Button variant='outline' type='button' onClick={addTrigger}>
            {addLabel}
          </Button>
        </div>
      )}
    </div>
  );
}
