import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@owox/ui/components/alert';
import { Button } from '@owox/ui/components/button';
import { AppWizardStepItem } from '@owox/ui/components/common/wizard';
import { apiErrorMessage } from '../../../app/api';
import { UpgradePlanText } from '../../cloud-billing/CreditConsumptionLink';
import { RunType } from '../../connectors/shared/enums/run-type.enum';
import type { DataMartRunResponseDto } from '../../data-marts/shared/types/api';
import type { QuickSetupApi } from '../model/api';
import { pollProgress, progressView, type ProgressState } from '../model/progress';
import { isGone } from '../model/recheck';
import type { QuickSetupStore } from '../model/state';
import { DataPreview } from './DataPreview';
import { useProjectRoute } from '../../../shared/hooks';
import { trackQuickSetup } from '../model/events';
import { runErrorText } from '../model/run-error';
import { LoadStatusStrip } from '../../data-marts/edit/components/DataMartRunHistoryView/LoadStatusStrip';
import { parseLogEntry } from '../../data-marts/edit/components/DataMartRunHistoryView/utils';

const POLL_MS = 5000;

const MESSAGE: Record<Exclude<ProgressState, 'restricted' | 'failed'>, string> = {
  waiting: 'Waiting for the first load to start.',
  loading: 'Loading your data. You can leave this page: the load continues in the background.',
  cancelled: 'Load was cancelled',
  loaded: 'Your data is loaded',
};

export const RESTRICTED =
  'This project has reached its credit limit, so the load did not run. Upgrade your plan, then start the load again.';

export function ProgressView({
  api,
  store,
  onTerminal,
  onGone,
}: {
  api: QuickSetupApi;
  store: QuickSetupStore;
  onTerminal: (run: DataMartRunResponseDto) => void;
  /** The Data Mart was removed or its access lost while the load was followed */
  onGone: () => void;
}) {
  const [polled, setPolled] = useState<{
    run?: DataMartRunResponseDto;
    nowMs: number;
    tick: number;
  }>();
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string>();
  const pollNow = useRef<() => Promise<void>>(() => Promise.resolve());
  const dataMartId = store.state.ids.dataMartId ?? '';

  useEffect(() => {
    let mounted = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const handled = new Set<string>();

    const poll = async () => {
      const nowMs = Date.now();
      const run = await pollProgress({ api, store, handled, nowMs });
      if (!mounted) return;
      setPolled(p => ({ run, nowMs, tick: (p?.tick ?? 0) + 1 }));
      const { state } = progressView(run, 0);
      if (run && (state === 'loaded' || state === 'failed')) onTerminal(run);
    };
    const loop = async () => {
      const gone = await poll().then(
        () => false,
        (e: unknown) => isGone(e)
      );
      if (!mounted) return;
      if (gone) onGone();
      else timer = setTimeout(() => void loop(), POLL_MS);
    };
    pollNow.current = poll;
    void loop();
    return () => {
      mounted = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one poll loop per mount; the shell is re-keyed per project and user
  }, []);

  const { scope } = useProjectRoute();
  const run = polled?.run;
  // The same counters the run history shows: rows so far, the date in work and the time spent
  const entries = useMemo(() => {
    const logs = run?.logs ?? [];
    return [
      ...logs.map((log, i) => parseLogEntry(log, i)),
      ...(run?.errors ?? []).map((e, i) => parseLogEntry(e, logs.length + i, true)),
    ];
  }, [run?.logs, run?.errors]);
  const { state, canStartLoad } = progressView(
    run,
    polled ? polled.nowMs - (store.state.startedAtMs ?? 0) : 0
  );

  const startLoad = () => {
    setStarting(true);
    setStartError(undefined);
    void api
      .runDataMart(dataMartId, { runType: RunType.INCREMENTAL })
      .then(
        () => pollNow.current().catch(() => undefined),
        (e: unknown) => {
          setStartError(apiErrorMessage(e, 'The load could not be started.'));
        }
      )
      .finally(() => {
        setStarting(false);
      });
  };

  const errorText = runErrorText(run?.errors);

  return (
    <>
      <AppWizardStepItem>
        {state === 'restricted' ? (
          <Alert>
            <AlertTriangle className='h-4 w-4' />
            <AlertTitle>The load did not run</AlertTitle>
            <AlertDescription>
              <p>
                <UpgradePlanText text={RESTRICTED} source='quick_setup' />
              </p>
            </AlertDescription>
          </Alert>
        ) : state === 'failed' ? (
          <Alert variant='destructive'>
            <AlertTriangle className='h-4 w-4' />
            <AlertTitle>The load failed</AlertTitle>
            {errorText && <AlertDescription>{errorText}</AlertDescription>}
          </Alert>
        ) : (
          <span className='text-muted-foreground flex items-center gap-2 text-sm'>
            {(state === 'waiting' || state === 'loading') && (
              <Loader2 className='h-4 w-4 animate-spin' />
            )}
            {MESSAGE[state]}
          </span>
        )}
        {run && (
          <LoadStatusStrip
            entries={entries}
            startedAt={run.startedAt ? new Date(run.startedAt) : null}
            finishedAt={run.finishedAt ? new Date(run.finishedAt) : null}
            isLive={state === 'loading'}
          />
        )}
        <div className='flex flex-wrap gap-2'>
          {state !== 'loaded' && state !== 'failed' && (
            <Button
              size='sm'
              variant='outline'
              disabled={!canStartLoad || starting}
              onClick={startLoad}
            >
              Start load
            </Button>
          )}
          <Button size='sm' variant='outline' asChild>
            <Link
              to={scope(`/data-marts/${dataMartId}/run-history`)}
              onClick={() => {
                trackQuickSetup('handoff_clicked', { step: 'run-history', dataMartId });
              }}
            >
              Open run logs
            </Link>
          </Button>
          <Button size='sm' variant='outline' asChild>
            <Link
              to={scope(`/data-marts/${dataMartId}/data-setup`)}
              onClick={() => {
                trackQuickSetup('handoff_clicked', { step: 'data-mart', dataMartId });
              }}
            >
              Open Data Mart
            </Link>
          </Button>
        </div>
        {startError && (
          <p className='text-destructive text-sm'>
            <UpgradePlanText text={startError} source='quick_setup' />
          </p>
        )}
      </AppWizardStepItem>
      <DataPreview
        api={api}
        dataMartId={dataMartId}
        tick={polled?.tick ?? 0}
        runKey={run ? `${run.id}:${run.status}` : ''}
      />
    </>
  );
}
