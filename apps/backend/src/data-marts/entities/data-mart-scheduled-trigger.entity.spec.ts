import { DataMartScheduledTrigger } from './data-mart-scheduled-trigger.entity';
import { DataMartStatus } from '../enums/data-mart-status.enum';
import type { DataMart } from './data-mart.entity';

describe('DataMartScheduledTrigger', () => {
  const now = new Date('2026-12-10T08:00:00Z');

  const triggerOf = (status: DataMartStatus) => {
    const trigger = new DataMartScheduledTrigger();
    trigger.cronExpression = '0 9 * * *';
    trigger.timeZone = 'UTC';
    trigger.dataMart = { status } as DataMart;
    return trigger;
  };

  it('records the run of a published Data Mart', () => {
    const trigger = triggerOf(DataMartStatus.PUBLISHED);

    trigger.onSuccess(now);

    expect(trigger.lastRunTimestamp).toEqual(now);
    expect(trigger.nextRunTimestamp).toEqual(new Date('2026-12-10T09:00:00Z'));
  });

  it('moves a draft trigger to its next run without recording a run', () => {
    const trigger = triggerOf(DataMartStatus.DRAFT);

    trigger.onSuccess(now);

    expect(trigger.lastRunTimestamp).toBeUndefined();
    expect(trigger.nextRunTimestamp).toEqual(new Date('2026-12-10T09:00:00Z'));
  });
});
