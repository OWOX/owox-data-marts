import type { AxiosRequestConfig } from '../../../../../app/api';
import { scheduledTriggerService } from '../../services';
import type {
  CreateScheduledTriggerRequestApiDto,
  ScheduledTriggerResponseApiDto,
} from '../../model/api';
import { getBrowserTimezone } from '../../utils/schedule-utils';
import type { ScheduleItem } from './ScheduleItemsEditor';

export const DEFAULT_SCHEDULE_CRON = '0 9 * * *';

export const newScheduleItem = (): ScheduleItem => ({
  id: null,
  cron: DEFAULT_SCHEDULE_CRON,
  timezone: getBrowserTimezone(),
  enabled: true,
});

export function mapTriggerToItem(t: ScheduledTriggerResponseApiDto): ScheduleItem {
  return {
    id: t.id,
    cron: t.cronExpression,
    timezone: t.timeZone,
    savedTimezone: t.timeZone,
    enabled: t.isActive,
    lastRun: t.lastRunTimestamp ?? null,
    nextRun: t.nextRunTimestamp ?? null,
  };
}

export async function fetchScheduleItems(
  dataMartId: string,
  belongs: (trigger: ScheduledTriggerResponseApiDto) => boolean,
  config?: AxiosRequestConfig
): Promise<ScheduleItem[]> {
  const triggers = await scheduledTriggerService.getScheduledTriggers(dataMartId, config);
  return triggers.filter(belongs).map(mapTriggerToItem);
}

/** Deletes the removed schedules, updates the changed ones and creates the new ones. */
export async function persistScheduleItems(
  dataMartId: string,
  initial: ScheduleItem[],
  items: ScheduleItem[],
  newTrigger: Pick<CreateScheduledTriggerRequestApiDto, 'type' | 'triggerConfig'>
) {
  const currentById = new Map(items.filter(i => i.id).map(i => [i.id, i]));

  for (const init of initial) {
    if (!init.id) continue;
    const curr = currentById.get(init.id);
    if (!curr) {
      await scheduledTriggerService.deleteScheduledTrigger(dataMartId, init.id);
    } else if (
      init.cron !== curr.cron ||
      init.timezone !== curr.timezone ||
      init.enabled !== curr.enabled
    ) {
      await scheduledTriggerService.updateScheduledTrigger(dataMartId, init.id, {
        cronExpression: curr.cron,
        timeZone: curr.timezone,
        isActive: curr.enabled,
      });
    }
  }

  for (const it of items.filter(i => !i.id)) {
    await scheduledTriggerService.createScheduledTrigger(dataMartId, {
      ...newTrigger,
      cronExpression: it.cron,
      timeZone: it.timezone,
      isActive: it.enabled,
    });
  }
}
