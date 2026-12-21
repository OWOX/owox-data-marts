import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription } from '@owox/ui/components/alert';
import { Button } from '@owox/ui/components/button';
import { AppWizardStepItem, AppWizardStepLoading } from '@owox/ui/components/common/wizard';
import {
  ScheduleItemsEditor,
  type ScheduleItem,
} from '../../data-marts/scheduled-triggers/components/ScheduleItemsEditor/ScheduleItemsEditor';
import type { QuickSetupApi } from '../model/api';
import { useConnectorSchedule } from '../model/reads';
import { PULL_KINDS, schedulesOf } from '../model/start';
import type { QuickSetupStore } from '../model/state';
import { BlockTitle } from './GuideStep';

export function ScheduleStep({
  api,
  store,
  onDone,
}: {
  api: QuickSetupApi;
  store: QuickSetupStore;
  onDone: () => void;
}) {
  const { goal, ids } = store.state;
  const connector = goal?.sourceKind === 'connector';
  const schedule = useConnectorSchedule(
    api,
    connector ? ids.dataMartId : undefined,
    ids.triggerIds
  );
  const existing = connector && ids.dataMartId ? schedule.data : null;
  const error = schedule.error;
  const [items, setItems] = useState<ScheduleItem[]>(() =>
    goal ? schedulesOf(goal).map(s => ({ ...s, id: null })) : []
  );

  const finish = () => {
    store.setTimes({ scheduleCompletedAtMs: Date.now() });
    onDone();
  };
  const skip = () => {
    store.setGoal({ schedules: undefined });
    finish();
  };

  useEffect(() => {
    const { goal } = store.current();
    if (
      goal &&
      goal.sourceKind !== 'connector' &&
      goal.destinationKinds.every(k => PULL_KINDS.includes(k))
    ) {
      skip();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- checked once per step
  }, []);

  if (!goal) return null;
  if (error) {
    return (
      <Alert variant='destructive'>
        <AlertTriangle className='h-4 w-4' />
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    );
  }
  if (existing === undefined) return <AppWizardStepLoading />;

  const continueButton = (onClick: () => void, manual?: () => void, disabled?: boolean) => (
    <div className='flex gap-2'>
      {manual && (
        <Button variant='outline' onClick={manual}>
          Manual only
        </Button>
      )}
      <Button
        className='ml-auto'
        onClick={onClick}
        disabled={disabled}
        data-testid='quickSetupScheduleContinue'
      >
        Continue
      </Button>
    </div>
  );

  if (existing) {
    return (
      <>
        <AppWizardStepItem>
          <BlockTitle>Schedule</BlockTitle>
          <p className='text-muted-foreground text-sm'>
            This Data Mart already loads on its own schedule: {existing}. Change it in the Data
            Mart&apos;s triggers.
          </p>
        </AppWizardStepItem>
        {continueButton(skip)}
      </>
    );
  }

  return (
    <>
      <AppWizardStepItem>
        <BlockTitle>Schedule</BlockTitle>
        <ScheduleItemsEditor
          items={items}
          onItemsChange={setItems}
          addLabel='+ Add schedule'
          deleteDescription='This removes the schedule from the setup.'
        />
      </AppWizardStepItem>
      {continueButton(
        () => {
          store.setGoal({
            schedules: items.map(({ cron, timezone, enabled }) => ({ cron, timezone, enabled })),
          });
          finish();
        },
        () => {
          store.setGoal({ schedules: [] });
          finish();
        },
        // A schedule without days or a time has no valid time to run
        items.some(it => it.cron.trim().split(/\s+/).length !== 5 || /undefined|NaN/.test(it.cron))
      )}
    </>
  );
}
