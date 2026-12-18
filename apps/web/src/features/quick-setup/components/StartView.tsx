import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { Alert, AlertDescription } from '@owox/ui/components/alert';
import { Button } from '@owox/ui/components/button';
import { AppWizardStepItem } from '@owox/ui/components/common/wizard';
import { apiErrorMessage } from '../../../app/api/extract-api-error.util';
import { invalidateDataStorageHealthStatus } from '../../data-storage/shared/services/data-storage-health-status.service';
import type { QuickSetupApi } from '../model/api';
import { goalParams, trackQuickSetup } from '../model/events';
import {
  DataMartGoneError,
  isStorageAccessError,
  SourceInvalidError,
  type StartStep,
} from '../model/start';
import { startInLock, type StartLock } from '../model/start-lock';
import type { QuickSetupStore } from '../model/state';

const STEP: Record<StartStep, string> = {
  revalidate: 'Checking your setup',
  storage: 'Preparing your storage',
  publish: 'Publishing the Data Mart',
  schema: 'Reading the data structure',
  destinations: 'Creating destinations',
  spreadsheets: 'Creating the spreadsheet',
  reports: 'Creating reports',
  looker: 'Connecting Looker Studio',
  triggers: 'Scheduling updates',
  'first-run': 'Sending the first reports',
};

export function StartView({
  api,
  store,
  lock,
  waitForLock,
  onDone,
}: {
  api: QuickSetupApi;
  store: QuickSetupStore;
  lock: StartLock;
  waitForLock: () => Promise<void>;
  onDone: (sourceInvalidReason?: string, storageAccessLost?: boolean) => void;
}) {
  const [step, setStep] = useState<StartStep>();
  const [running, setRunning] = useState(false);
  const [otherTab, setOtherTab] = useState(false);
  const [error, setError] = useState<string>();
  const mounted = useRef(true);

  const run = async () => {
    setRunning(true);
    setError(undefined);
    const live = () => mounted.current;
    try {
      await startInLock({
        api,
        store,
        lock,
        waitForLock,
        onStep: s => {
          if (live()) setStep(s);
        },
        onBusy: () => {
          if (live()) setOtherTab(true);
        },
      });
      if (live()) onDone();
    } catch (e) {
      if (e instanceof SourceInvalidError) {
        store.setTimes({ startPressedAtMs: undefined, sourceCompletedAtMs: undefined });
      }
      if (!live()) return;
      if (isStorageAccessError(e)) {
        const storageId = store.current().goal?.storageId;
        if (storageId) invalidateDataStorageHealthStatus(storageId);
        onDone(undefined, true);
      } else if (e instanceof SourceInvalidError) onDone(e.message);
      else if (e instanceof DataMartGoneError) onDone();
      else setError(apiErrorMessage(e, 'Start failed'));
    } finally {
      if (live()) {
        setRunning(false);
        setOtherTab(false);
      }
    }
  };

  useEffect(() => {
    mounted.current = true;
    if (store.current().startPressedAtMs) void run();
    return () => {
      mounted.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a pressed Start continues once per mount
  }, []);

  const press = () => {
    store.setTimes({ startPressedAtMs: Date.now() });
    void goalParams(store.current()).then(params => {
      trackQuickSetup('start_pressed', params);
    });
    void run();
  };

  if (error) {
    return (
      <>
        <Alert variant='destructive'>
          <AlertTriangle className='h-4 w-4' />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
        <div className='flex justify-end gap-2'>
          <Button
            variant='outline'
            onClick={() => {
              store.setTimes({ startPressedAtMs: undefined });
              setError(undefined);
            }}
          >
            Edit setup
          </Button>
          <Button
            onClick={() => {
              void run();
            }}
          >
            Retry
          </Button>
        </div>
      </>
    );
  }

  if (running) {
    return (
      <AppWizardStepItem>
        <span className='text-muted-foreground flex items-center gap-2 text-sm'>
          <Loader2 className='h-4 w-4 animate-spin' />
          {otherTab ? 'Setup is running in another tab.' : step ? STEP[step] : STEP.revalidate}
        </span>
        <p className='text-muted-foreground text-sm'>Keep this tab open until it has started.</p>
      </AppWizardStepItem>
    );
  }

  return (
    <Button className='w-full' onClick={press} data-testid='quickSetupStart'>
      Launch
    </Button>
  );
}
