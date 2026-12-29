import { useCallback, useEffect, useRef, useState } from 'react';
import { Database, Send, CalendarDays, Target } from 'lucide-react';
import { Button } from '@owox/ui/components/button';
import { DataMartRunStatus } from '../data-marts/shared/enums';
import { DataStorageProvider } from '../data-storage/shared/model/context';
import { useUser } from '../idp/hooks/useAuthState';
import { DestinationsStep } from './components/DestinationsStep';
import { DoneView } from './components/DoneView';
import { GoalStep } from './components/GoalStep';
import { GuideStep, type StepStatus } from './components/GuideStep';
import { PipelineSummary, SetupAiButton, type GoalFocus } from './components/pipeline';
import { ProgressView } from './components/ProgressView';
import { RecoveryView } from './components/RecoveryView';
import { DestinationsSummary, ScheduleSummary, SourceSummary } from './components/StepSummary';
import { ScheduleStep } from './components/ScheduleStep';
import { SourceStep } from './components/SourceStep';
import { StartView } from './components/StartView';
import { quickSetupApi } from './model/api';
import {
  destinationsReady,
  sheetsDestinationId,
  useDestinationList,
  withDefaultRecipients,
} from './model/destination-reuse';
import { goalParams, trackQuickSetup } from './model/events';
import { recheckIds } from './model/recheck';
import type { SetupHint } from './model/setup-hint';
import { resumeStep, stepNeeded, type ResumeServerState, type Step } from './model/resume';
import { waitForStartLock, withStartLock } from './model/start-lock';
import { useQuickSetupState } from './model/state';
import { isDeliveryKind } from './model/types';

const CARDS = [
  { id: 'goal', icon: Target, title: 'Your data and where it goes' },
  { id: 'source', icon: Database, title: 'Connect your data source' },
  { id: 'destinations', icon: Send, title: 'Choose where the data goes' },
  { id: 'schedule', icon: CalendarDays, title: 'Keep it up to date' },
] as const;

const OTHER: Partial<Record<Step, string>> = {
  recovery: 'Continue where you left off',
  progress: 'Loading your data',
};

export default function QuickSetupPage() {
  const user = useUser();
  if (!user) return null;
  return (
    <Shell
      key={`${user.projectId}:${user.id}`}
      projectId={user.projectId}
      userId={user.id}
      email={user.email}
    />
  );
}

type Collected = 'goal' | 'source' | 'destinations' | 'schedule';

function Shell({
  projectId,
  userId,
  email,
}: {
  projectId: string;
  userId: string;
  email?: string;
}) {
  const store = useQuickSetupState(projectId, userId, email);
  const [server, setServer] = useState<ResumeServerState>();
  const [open, setOpen] = useState<Collected>();
  const [goalFocus, setGoalFocus] = useState<GoalFocus>();
  const [sourceReason, setSourceReason] = useState<string>();
  const [sourceAccessLost, setSourceAccessLost] = useState(false);
  const lock = useCallback(
    <T,>(fn: () => Promise<T>) => withStartLock(projectId, userId, fn),
    [projectId, userId]
  );
  const waitForLock = useCallback(() => waitForStartLock(projectId, userId), [projectId, userId]);
  const mounted = useRef(true);
  const destinationList = useDestinationList(
    quickSetupApi,
    !!store.state.goal?.destinationKinds.some(isDeliveryKind)
  );

  const refresh = useCallback(async () => {
    const result = await recheckIds(store, quickSetupApi);
    if (!mounted.current) return;
    setServer(result);
    if (resumeStep(store.current(), result) === 'goal') setOpen('goal');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the store reads storage through current()
  }, []);

  useEffect(() => {
    mounted.current = true;
    // A link with ?new starts the setup over instead of continuing or offering recovery
    const url = new URL(window.location.href);
    if (url.searchParams.has('new')) {
      store.reset();
      trackQuickSetup('started', {});
      url.searchParams.delete('new');
      window.history.replaceState(window.history.state, '', url);
    }
    void refresh();
    return () => {
      mounted.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the link is read once per mount
  }, [refresh]);

  const startPressed = store.state.startPressedAtMs;
  useEffect(() => {
    if (startPressed) setOpen(undefined);
  }, [startPressed]);

  const completed = (step: Collected, storageType?: string, hint?: SetupHint) => {
    void goalParams(store.current()).then(params => {
      trackQuickSetup('step_completed', {
        ...params,
        step,
        storageType,
        ...(hint?.from && { hint }),
      });
    });
    setOpen(undefined);
  };
  const startNew = () => {
    // The pick that opened the setup was for the first one; the goal step reads it until then
    const url = new URL(window.location.href);
    for (const key of ['preset', 'connector', 'from']) url.searchParams.delete(key);
    window.history.replaceState(window.history.state, '', url);
    store.reset();
    setServer({ runs: [], reports: [] });
    destinationList.reload();
    trackQuickSetup('started', {});
  };

  if (!server) return null;
  const { ids } = store.state;
  const listed = destinationList.listed;
  const goal = store.state.goal && withDefaultRecipients(store.state.goal, email, listed, userId);
  const ready = store.state.goal && destinationsReady(store.state.goal, ids, listed, userId, email);
  const resumed = resumeStep(store.state, { ...server, destinationsReady: ready });
  const step = (startPressed ? undefined : open) ?? resumed;
  // Readiness still waits on the destinations list, so no step is chosen yet
  if (step === 'destinations' && !open && ready === undefined && !destinationList.error) {
    return null;
  }
  // Destinations stays open until it is completed, even once they turn ready
  if (step === 'destinations' && !open) setOpen('destinations');
  const cards = CARDS.filter(
    c => !goal || (c.id !== 'destinations' && c.id !== 'schedule') || stepNeeded(c.id, goal)
  );
  const index = step === 'start' ? cards.length : cards.findIndex(c => c.id === step);
  const reopen = (id: Collected) =>
    store.state.startPressedAtMs
      ? undefined
      : () => {
          setGoalFocus(undefined);
          setOpen(id);
        };
  const statusOf = (i: number): StepStatus =>
    i < index ? 'done' : i === index ? 'current' : 'upcoming';

  return (
    <div className='dm-page' data-testid='quickSetupPage' data-step={step}>
      <div className='mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pt-12 pb-24 md:pt-10 xl:max-w-4xl'>
        <header className='mb-2 flex flex-col gap-1'>
          <div className='flex items-start justify-between gap-4'>
            <h1 className='dm-page-header-title'>
              {step !== 'done'
                ? 'Let’s Build Your Data\u00a0Mart'
                : server.runs.at(0)?.status === (DataMartRunStatus.FAILED as string)
                  ? 'Almost there — fix the load'
                  : 'Everything is set up'}
            </h1>
            {step !== 'done' && (
              <SetupAiButton
                api={quickSetupApi}
                projectId={projectId}
                goal={store.state.goal}
                dataMartId={ids.dataMartId}
              />
            )}
          </div>
          {step !== 'done' && (
            <p className='text-muted-foreground text-sm'>
              Connect the source you need or query the data you already have in storage.
            </p>
          )}
        </header>
        {step === 'done' ? (
          <DoneView
            api={quickSetupApi}
            projectId={projectId}
            store={store}
            lock={lock}
            waitForLock={waitForLock}
            onSetUpAnother={startNew}
            onRun={run => {
              setServer(s => s && { ...s, runs: [run] });
            }}
            onGone={() => void refresh()}
          />
        ) : index === -1 ? (
          <GuideStep icon={Target} title={OTHER[step] ?? step} status='current'>
            {step === 'recovery' && (
              <RecoveryView
                api={quickSetupApi}
                store={store}
                userId={userId}
                onContinued={() => void refresh()}
                onStartNew={startNew}
              />
            )}
            {step === 'progress' && (
              <ProgressView
                api={quickSetupApi}
                store={store}
                onTerminal={run => {
                  setServer(s => s && { ...s, runs: [run] });
                }}
                onGone={() => void refresh()}
              />
            )}
          </GuideStep>
        ) : (
          cards.map((card, i) => (
            <GuideStep
              key={card.id}
              icon={card.icon}
              title={card.title}
              status={statusOf(i)}
              plan={card.id === 'goal'}
              actions={
                // The goal saves only on a change, so a reopened goal needs a way back without one
                i === index &&
                card.id === 'goal' &&
                resumed !== 'goal' && (
                  <Button
                    variant='ghost'
                    size='sm'
                    onClick={() => {
                      setGoalFocus(undefined);
                      setOpen(undefined);
                    }}
                  >
                    Cancel
                  </Button>
                )
              }
              doneContent={
                goal && card.id === 'source' ? (
                  <SourceSummary
                    api={quickSetupApi}
                    goal={goal}
                    dataMartId={store.state.ids.dataMartId}
                    onOpen={reopen('source')}
                  />
                ) : goal && card.id === 'destinations' ? (
                  <DestinationsSummary
                    api={quickSetupApi}
                    goal={goal}
                    destinationIds={{
                      ...ids.destinationIds,
                      'google-sheets': sheetsDestinationId(goal, ids, listed, userId),
                    }}
                    onOpen={reopen('destinations')}
                  />
                ) : goal && card.id === 'schedule' ? (
                  <ScheduleSummary
                    goal={goal}
                    existing={
                      goal.sourceKind === 'connector' ? server.connectorSchedule : undefined
                    }
                    onOpen={reopen('schedule')}
                  />
                ) : card.id === 'goal' && store.state.goal ? (
                  <PipelineSummary
                    api={quickSetupApi}
                    goal={store.state.goal}
                    ready={{
                      source: !!store.state.sourceCompletedAtMs,
                      destination: kind =>
                        !store.state.failedKinds?.includes(kind) &&
                        (!!store.state.destinationsCompletedAtMs || ready === true),
                    }}
                    onOpen={
                      store.state.startPressedAtMs
                        ? undefined
                        : focus => {
                            setGoalFocus(focus);
                            setOpen('goal');
                          }
                    }
                  />
                ) : undefined
              }
              onEdit={
                !store.state.startPressedAtMs
                  ? () => {
                      setGoalFocus(undefined);
                      setOpen(card.id);
                    }
                  : undefined
              }
            >
              {i === index && card.id === 'goal' && (
                <DataStorageProvider>
                  <GoalStep
                    api={quickSetupApi}
                    store={store}
                    projectId={projectId}
                    focus={goalFocus}
                    onDone={(storageType, hint) => {
                      setGoalFocus(undefined);
                      completed('goal', storageType, hint);
                    }}
                  />
                </DataStorageProvider>
              )}
              {i === index && card.id === 'source' && (
                <SourceStep
                  api={quickSetupApi}
                  store={store}
                  lock={lock}
                  reason={sourceReason}
                  accessLost={sourceAccessLost}
                  onDone={() => {
                    setServer(s => s && { ...s, hasDefinition: true });
                    setSourceReason(undefined);
                    setSourceAccessLost(false);
                    completed('source');
                  }}
                />
              )}
              {i === index && card.id === 'destinations' && (
                <DestinationsStep
                  api={quickSetupApi}
                  store={store}
                  destinations={destinationList}
                  onDone={() => {
                    completed('destinations');
                  }}
                />
              )}
              {i === index && card.id === 'schedule' && (
                <ScheduleStep
                  api={quickSetupApi}
                  store={store}
                  onDone={() => {
                    completed('schedule');
                  }}
                />
              )}
            </GuideStep>
          ))
        )}
        {step === 'start' && (
          <div className='bg-muted/50 flex flex-col gap-3 rounded-md border-b border-gray-200 px-4 py-3 dark:border-white/4 dark:bg-white/4'>
            <StartView
              api={quickSetupApi}
              store={store}
              lock={lock}
              waitForLock={waitForLock}
              onDone={(reason, accessLost) => {
                setSourceReason(reason);
                setSourceAccessLost(accessLost === true);
                void refresh();
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
