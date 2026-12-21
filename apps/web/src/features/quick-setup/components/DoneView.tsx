import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Box,
  Puzzle,
  CalendarDays,
  History,
  Loader2,
  Plus,
  Sparkles,
} from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@owox/ui/components/alert';
import { Button } from '@owox/ui/components/button';
import { ButtonGroup } from '@owox/ui/components/button-group';
import {
  AppWizardGrid,
  AppWizardGridItem,
  AppWizardStepItem,
} from '@owox/ui/components/common/wizard';
import { apiErrorMessage } from '../../../app/api/extract-api-error.util';
import { ConfirmationDialog } from '../../../shared/components/ConfirmationDialog';
import { StatusTypeEnum } from '../../../shared/components/StatusLabel';
import { useProjectRoute } from '../../../shared/hooks';
import { RunType } from '../../connectors/shared/enums/run-type.enum';
import {
  countBackfillSegments,
  isDatedBackfill,
} from '../../connectors/shared/constants/manual-backfill';
import { ConnectorContextProvider } from '../../connectors/shared/model/context';
import { useConnector } from '../../connectors/shared/model/hooks/useConnector';
import { getConnectorInfoByName } from '../../connectors/shared/utils';
import type { ConnectorDefinitionConfig } from '../../data-marts/edit/model/types/connector-definition-config';
import { generateLookerStudioJsonConfig } from '../../data-destination/shared/model/utils/looker-studio-config';
import { ReportStatusEnum } from '../../data-marts/reports/shared/enums/report-status.enum';
import { DestinationTypeConfigEnum } from '../../data-marts/reports/shared/enums/destination-type-config.enum';
import type { ReportResponseDto } from '../../data-marts/reports/shared/services/types';
import {
  getGoogleSheetDocumentWarning,
  getGoogleSheetTabUrl,
} from '../../data-marts/reports/shared/utils';
import {
  ScheduleItemsEditor,
  type ScheduleItem,
} from '../../data-marts/scheduled-triggers/components/ScheduleItemsEditor/ScheduleItemsEditor';
import { newScheduleItem } from '../../data-marts/scheduled-triggers/components/ScheduleItemsEditor/schedule-items';
import { DataMartDefinitionType, DataMartRunStatus } from '../../data-marts/shared/enums';
import type { DataMartRunResponseDto } from '../../data-marts/shared/types/api';
import { AiAssistantHandoff, buildMcpPrompt, useIsMcpPromoAvailable } from '../../mcp-promo';
import { stepNeeded } from '../model/resume';
import type { QuickSetupApi } from '../model/api';
import { trackQuickSetup } from '../model/events';
import { FINISHED } from '../model/catch-up';
import { deliverySettled, pollProgress, progressView } from '../model/progress';
import { isGone, otherConnectorSchedule } from '../model/recheck';
import { createScheduleTriggers, PULL_KINDS, schedulesOf, TITLE } from '../model/start';
import { startInLock, type StartLock } from '../model/start-lock';
import type { QuickSetupStore } from '../model/state';
import { isDeliveryKind, type DeliveryKind } from '../model/types';
import { DataPreview } from './DataPreview';
import { CreateSheetsReport } from './CreateSheetsReport';
import { GuideStep } from './GuideStep';
import { DestinationIcon } from './pipeline';
import { FailedLoad } from './FailedLoad';
import { RESTRICTED } from './ProgressView';
import { UpgradePlanText } from '../../cloud-billing/CreditConsumptionLink';

const POLL_MS = 5000;
const LOOKER_STUDIO_URL =
  'https://datastudio.google.com/datasources/create?connectorId=AKfycbz6kcYn3qGuG0jVNFjcDnkXvVDiz4hewKdAFjOm-_d4VkKVcBidPjqZO991AvGL3FtM4A';
const SHEETS_EXTENSION_URL =
  'https://workspace.google.com/marketplace/app/owox_data_marts/94902851409';
const EXCEL_ADD_IN_URL =
  'https://marketplace.microsoft.com/en-us/product/WA200011946?src=owox_data_marts&mktcmpid=quick-setup&ocid=quick-setup&utm_source=owox_data_marts&utm_medium=quick_setup&utm_campaign=quick-setup';
const LOOKER_LOAD_ERROR =
  'Could not load the Looker Studio connection settings. Copy them from the Looker Studio destination.';
const LOOKER_COPY_ERROR =
  'Could not copy the Looker Studio connection settings. Copy them from the Looker Studio destination.';
const HISTORY = [
  { days: 90, label: '90 days' },
  { days: 180, label: '6 months' },
  { days: 365, label: '12 months' },
];
const DAY_MS = 24 * 60 * 60 * 1000;

interface Status {
  type: StatusTypeEnum;
  label: string;
  retry?: boolean;
  note?: string;
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function historyPeriod(days: number) {
  const now = Date.now();
  const period = { StartDate: isoDay(now - (days - 1) * DAY_MS), EndDate: isoDay(now) };
  return { ...period, loads: countBackfillSegments(period.StartDate, period.EndDate) };
}

interface DoneViewProps {
  api: QuickSetupApi;
  projectId: string;
  store: QuickSetupStore;
  lock: StartLock;
  waitForLock: () => Promise<void>;
  onSetUpAnother: () => void;
  /** The connector run, each time a poll finds it finished */
  onRun: (run: DataMartRunResponseDto) => void;
  /** The Data Mart was removed or its access lost */
  onGone: () => void;
}

/** An add-on is the app's icon with a puzzle piece, so it differs from opening the app itself */
const AddOnIcon = ({ kind }: { kind: 'google-sheets' | 'excel' }) => (
  <span className='relative flex'>
    <DestinationIcon kind={kind} />
    <Puzzle className='bg-background text-muted-foreground absolute -right-1.5 -bottom-1.5 size-3.5 rounded-sm p-px' />
  </span>
);

export function DoneView(props: DoneViewProps) {
  return (
    <ConnectorContextProvider>
      <Done {...props} />
    </ConnectorContextProvider>
  );
}

function Done({
  api,
  projectId,
  store,
  lock,
  waitForLock,
  onSetUpAnother,
  onRun,
  onGone,
}: DoneViewProps) {
  const { navigate } = useProjectRoute();
  const mcpAvailable = useIsMcpPromoAvailable();
  const {
    connectorSpecification,
    connectorFields,
    fetchConnectorSpecification,
    fetchConnectorFields,
  } = useConnector();
  const [backfillNode, setBackfillNode] = useState<string>();
  const { goal, ids, failedKinds = [], failedReasons, handoffs } = store.state;
  const dataMartId = ids.dataMartId ?? '';
  const connector = goal?.sourceKind === 'connector';
  const kinds = goal?.destinationKinds ?? [];
  const [polled, setPolled] = useState<{
    run?: DataMartRunResponseDto;
    reports: ReportResponseDto[];
    tick: number;
  }>();
  const [existingSchedule, setExistingSchedule] = useState<string>();
  const [lookerConfig, setLookerConfig] = useState<string>();
  const [lookerError, setLookerError] = useState<string>();
  const [retrying, setRetrying] = useState(false);
  const [historyDays, setHistoryDays] = useState(HISTORY[0].days);
  const [confirmHistory, setConfirmHistory] = useState(false);
  const [error, setError] = useState<string>();
  const [creatingReport, setCreatingReport] = useState(false);
  const [reportCreated, setReportCreated] = useState(false);
  const [settled, setSettled] = useState(false);
  const pollNow = useRef<() => Promise<void>>(() => Promise.resolve());

  useEffect(() => {
    let mounted = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const handled = new Set<string>();
    const poll = async () => {
      const run = connector
        ? await pollProgress({ api, store, handled, nowMs: Date.now() })
        : undefined;
      const reports = await api.listReports(dataMartId);
      if (mounted) {
        setPolled(p => ({ run, reports, tick: (p?.tick ?? 0) + 1 }));
        if (run && FINISHED.has(run.status)) onRun(run);
      }
      const { reportIds } = store.current().ids;
      const push = kinds
        .filter(isDeliveryKind)
        .filter(k => !PULL_KINDS.includes(k))
        .map(k => reportIds[k]);
      return deliverySettled(
        connector,
        run,
        reports.filter(r => push.includes(r.id))
      );
    };
    let generation = 0;
    const loop = async () => {
      const current = ++generation;
      clearTimeout(timer);
      const { settled, gone } = await poll().then(
        s => ({ settled: s, gone: false }),
        (e: unknown) => ({ settled: false, gone: isGone(e) })
      );
      if (mounted && current === generation) setSettled(settled);
      if (mounted && gone) onGone();
      else if (mounted && current === generation && !settled) {
        timer = setTimeout(() => void loop(), POLL_MS);
      }
    };
    pollNow.current = loop;
    void loop();

    if (connector) {
      const live = () => mounted;
      void (async () => {
        const dataMart = await api.getDataMart(dataMartId);
        if (dataMart.definitionType !== DataMartDefinitionType.CONNECTOR) return;
        const { source } = (dataMart.definition as ConnectorDefinitionConfig).connector;
        const info = await getConnectorInfoByName(source.name);
        if (!info) return;
        const pinned = { ...info, version: source.version ?? info.version };
        await Promise.all([fetchConnectorSpecification(pinned), fetchConnectorFields(pinned)]);
        if (live()) setBackfillNode(source.node);
      })().catch(() => undefined);
    }
    if (connector) {
      void api.listTriggers(dataMartId).then(
        triggers => {
          if (mounted) setExistingSchedule(otherConnectorSchedule(triggers, ids.triggerIds));
        },
        () => undefined
      );
    }
    return () => {
      mounted = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one poll loop per mount; the shell is re-keyed per project and user
  }, []);

  const lookerId = ids.destinationIds['looker-studio'];
  useEffect(() => {
    if (!lookerId) return;
    let mounted = true;
    setLookerError(undefined);
    void api.getDestination(lookerId).then(
      destination => {
        if (!mounted) return;
        const credentials = destination.credentials;
        if (credentials && 'destinationSecretKey' in credentials) {
          const { deploymentUrl, destinationId, destinationSecretKey } = credentials;
          setLookerConfig(
            generateLookerStudioJsonConfig({ deploymentUrl, destinationId, destinationSecretKey })
          );
        } else {
          setLookerError(LOOKER_LOAD_ERROR);
        }
      },
      () => {
        if (mounted) setLookerError(LOOKER_LOAD_ERROR);
      }
    );
    return () => {
      mounted = false;
    };
  }, [api, lookerId]);

  // A report made here from the preview has no spreadsheet in the store
  const sheetsReport = polled?.reports.find(r => {
    const c = r.destinationConfig as { type: DestinationTypeConfigEnum; spreadsheetId?: string };
    return c.type === DestinationTypeConfigEnum.GOOGLE_SHEETS_CONFIG && Boolean(c.spreadsheetId);
  });
  const reportSheet = sheetsReport?.destinationConfig as
    | { spreadsheetId: string; sheetId?: string | number }
    | undefined;
  // The new report reaches the list a moment after the sheet closes, then runs into the sheet
  const waitingForReport =
    reportCreated && (!sheetsReport || sheetsReport.lastRunStatus === ReportStatusEnum.RUNNING);
  useEffect(() => {
    if (!waitingForReport) return;
    const timer = setInterval(() => void pollNow.current().catch(() => undefined), POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [waitingForReport]);
  if (!goal) return null;
  const run = polled?.run;
  const loadState = progressView(run, 0).state;
  const runActive = loadState === 'loading';

  const statusOf = (kind: DeliveryKind): Status => {
    const reportId = ids.reportIds[kind];
    if (
      failedKinds.includes(kind) ||
      (kind !== 'excel' && (!ids.destinationIds[kind] || !reportId))
    ) {
      return {
        type: StatusTypeEnum.ERROR,
        label: 'Failed',
        note: failedReasons?.[kind],
        retry: true,
      };
    }
    if (PULL_KINDS.includes(kind)) {
      return handoffs[kind as 'looker-studio' | 'excel']
        ? { type: StatusTypeEnum.SUCCESS, label: 'Done' }
        : { type: StatusTypeEnum.NEUTRAL, label: 'Waiting for you' };
    }
    const report = polled?.reports.find(r => r.id === reportId);
    if (report?.lastRunStatus === ReportStatusEnum.ERROR) {
      return {
        type: StatusTypeEnum.ERROR,
        label: 'Failed',
        note: report.lastRunError ?? undefined,
      };
    }
    if (
      report?.lastRunStatus === ReportStatusEnum.RESTRICTED ||
      report?.lastRunStatus === ReportStatusEnum.CANCELLED
    ) {
      return {
        type: StatusTypeEnum.ERROR,
        label: 'Not sent',
        note: report.lastRunError ?? undefined,
      };
    }
    if (report?.lastRunAt && report.lastRunStatus !== ReportStatusEnum.RUNNING) {
      return { type: StatusTypeEnum.SUCCESS, label: 'Sent' };
    }
    return connector && report?.lastRunStatus !== ReportStatusEnum.RUNNING
      ? { type: StatusTypeEnum.INFO, label: 'Arrives when the load finishes' }
      : { type: StatusTypeEnum.INFO, label: 'Sending' };
  };

  const handoff = (kind: 'looker-studio' | 'excel') => {
    store.markHandoff(kind);
    trackQuickSetup('handoff_clicked', { step: kind, dataMartId });
  };

  const retry = () => {
    setRetrying(true);
    setError(undefined);
    startInLock({
      api,
      store,
      lock,
      waitForLock,
      onStep: () => undefined,
      onBusy: () => undefined,
    })
      .then(
        () => pollNow.current(),
        (e: unknown) => {
          setError(apiErrorMessage(e, 'Retry failed'));
        }
      )
      .catch(() => undefined)
      .finally(() => {
        setRetrying(false);
      });
  };

  const startLoad = () => {
    setError(undefined);
    api
      .runDataMart(dataMartId, { runType: RunType.INCREMENTAL })
      .then(
        () => pollNow.current(),
        (e: unknown) => {
          setError(apiErrorMessage(e, 'The load could not be started.'));
        }
      )
      .catch(() => undefined);
  };

  const addHistory = () => {
    setConfirmHistory(false);
    setError(undefined);
    const { StartDate, EndDate } = historyPeriod(historyDays);
    api
      .runDataMart(dataMartId, {
        runType: RunType.MANUAL_BACKFILL,
        data: { StartDate, EndDate },
      })
      .then(
        () => pollNow.current(),
        (e: unknown) => {
          setError(apiErrorMessage(e, 'The history load could not be started.'));
        }
      )
      .catch(() => undefined);
  };

  const schedules = stepNeeded('schedule', goal) ? schedulesOf(goal) : undefined;
  // Only a setup left to manual runs offers a schedule here
  const manualOnly = !existingSchedule && schedules?.length === 0;
  const sheet =
    ids.spreadsheet ??
    (reportSheet?.spreadsheetId && reportSheet.sheetId !== undefined
      ? { spreadsheetId: reportSheet.spreadsheetId, sheetId: reportSheet.sheetId }
      : undefined);
  const openDataMart = () => {
    trackQuickSetup('handoff_clicked', { step: 'data-mart', dataMartId });
    navigate(`/data-marts/${dataMartId}/data-setup`);
  };
  const sheetWarning = ids.spreadsheet && getGoogleSheetDocumentWarning(ids.spreadsheet);
  const history = historyPeriod(historyDays);
  const pushKinds = kinds.filter(isDeliveryKind).filter(k => !PULL_KINDS.includes(k));
  const delivery = kinds.filter(isDeliveryKind).map(kind => ({ kind, status: statusOf(kind) }));
  const problems = delivery.filter(d => d.status.type === StatusTypeEnum.ERROR);
  const works = (kind: DeliveryKind) =>
    delivery.some(d => d.kind === kind && !problems.includes(d));
  const showSheet = works('google-sheets');
  const showLooker = works('looker-studio');
  const showExcel = works('excel');

  const loadFailed = run?.status === DataMartRunStatus.FAILED;

  return (
    <>
      {loadFailed && (
        <FailedLoad
          api={api}
          dataMartId={dataMartId}
          run={run}
          onRestarted={() => void pollNow.current().catch(() => undefined)}
        />
      )}
      {(loadState === 'restricted' || loadState === 'cancelled') && (
        <Alert>
          <AlertTriangle className='h-4 w-4' />
          <AlertTitle>
            {loadState === 'restricted' ? 'The load did not run' : 'The load was cancelled'}
          </AlertTitle>
          <AlertDescription>
            {loadState === 'restricted' && (
              <p>
                <UpgradePlanText text={RESTRICTED} source='quick_setup' />
              </p>
            )}
            <Button size='sm' variant='outline' onClick={startLoad}>
              Start load
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {runActive && (
        <span className='text-muted-foreground flex items-center gap-2 text-sm'>
          <Loader2 className='h-4 w-4 animate-spin' />
          Loading your data. You can leave this page: the load continues in the background.
        </span>
      )}

      {problems.length > 0 && (
        <Alert variant='destructive'>
          <AlertTriangle className='h-4 w-4' />
          <AlertDescription>
            <div className='flex w-full flex-col gap-2'>
              {problems.map(({ kind, status }) => (
                <div
                  key={kind}
                  data-testid={`quickSetupDone-${kind}`}
                  className='flex flex-wrap items-center justify-between gap-2'
                >
                  <span>
                    {TITLE[kind]} {status.label.toLowerCase()}
                    {status.note ? `: ${status.note}` : '.'}
                  </span>
                  {status.retry && (
                    <Button size='sm' variant='outline' disabled={retrying} onClick={retry}>
                      {retrying && <Loader2 className='h-4 w-4 animate-spin' />}
                      Retry
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </AlertDescription>
        </Alert>
      )}
      {showSheet && sheetWarning && (
        <p className='text-muted-foreground flex items-start gap-1.5 text-sm'>
          <AlertTriangle className='mt-0.5 h-4 w-4 shrink-0' />
          {sheetWarning}
        </p>
      )}

      {mcpAvailable && (
        <GuideStep icon={Sparkles} title='Ask your AI assistant' status='current'>
          <AppWizardStepItem>
            <AiAssistantHandoff
              placement='quick_setup_done'
              mcpPart='consumption'
              mode='prompt'
              prompt={buildMcpPrompt('quick_setup_done', { projectId, dataMartId })}
              subtitle='Open a chat about this Data Mart, or copy the prompt.'
            />
          </AppWizardStepItem>
        </GuideStep>
      )}

      {/* After a failed load the next steps wait for the fix */}
      <GuideStep icon={ArrowRight} title="What's next" status={loadFailed ? 'upcoming' : 'current'}>
        <AppWizardGrid>
          {(showSheet || reportSheet) && sheet && !waitingForReport && (
            <a
              href={getGoogleSheetTabUrl(sheet.spreadsheetId, sheet.sheetId)}
              target='_blank'
              rel='noopener noreferrer'
            >
              <AppWizardGridItem
                icon={<DestinationIcon kind='google-sheets' />}
                title='Open report in Google Sheets'
              />
            </a>
          )}
          {waitingForReport && (
            <AppWizardGridItem
              icon={<Loader2 className='text-muted-foreground size-5 animate-spin' />}
              title='Open report in Google Sheets'
              disabled
              disabledTooltip={null}
            />
          )}
          {showLooker && (
            <AppWizardGridItem
              role='button'
              icon={<DestinationIcon kind='looker-studio' />}
              title='Open Looker Studio'
              disabled={!lookerConfig}
              disabledTooltip={null}
              aria-disabled={!lookerConfig || undefined}
              onClick={() => {
                if (!lookerConfig) return;
                setLookerError(undefined);
                // Copy before the new tab takes focus: the clipboard refuses unfocused pages
                const copied =
                  (navigator.clipboard as Clipboard | undefined)?.writeText(lookerConfig) ??
                  Promise.reject(new Error('Clipboard is not available'));
                window.open(LOOKER_STUDIO_URL, '_blank', 'noopener,noreferrer');
                copied.then(
                  () => {
                    handoff('looker-studio');
                  },
                  () => {
                    setLookerError(LOOKER_COPY_ERROR);
                  }
                );
              }}
            />
          )}
          {showExcel && (
            <a
              href={EXCEL_ADD_IN_URL}
              target='_blank'
              rel='noopener noreferrer'
              onClick={() => {
                handoff('excel');
              }}
            >
              <AppWizardGridItem icon={<AddOnIcon kind='excel' />} title='Get the Excel add-in' />
            </a>
          )}
          <a
            href={SHEETS_EXTENSION_URL}
            target='_blank'
            rel='noopener noreferrer'
            onClick={() => {
              trackQuickSetup('handoff_clicked', { step: 'sheets-extension', dataMartId });
            }}
          >
            <AppWizardGridItem
              icon={<AddOnIcon kind='google-sheets' />}
              title='Get the Google Sheets add-on'
            />
          </a>
          <AppWizardGridItem
            role='button'
            icon={<Plus className='size-5' />}
            title='Set up another'
            onClick={retrying ? undefined : onSetUpAnother}
            disabled={retrying}
            disabledTooltip={null}
          />
          <AppWizardGridItem
            role='button'
            icon={<Box className='size-5' />}
            title='Open Data Mart'
            onClick={openDataMart}
          />
        </AppWizardGrid>
        {lookerError && <p className='text-destructive text-sm'>{lookerError}</p>}
        {showLooker && (
          <p className='text-muted-foreground text-sm'>
            Open Looker Studio copies the connection settings. Paste them into the OWOX connector
            there.
          </p>
        )}
      </GuideStep>

      {manualOnly && (
        <ScheduleNow
          onSave={async items => {
            await createScheduleTriggers({
              api,
              store,
              dataMartId,
              schedules: items,
              connector,
              each: async fn => {
                for (const kind of pushKinds) {
                  const reportId = ids.reportIds[kind];
                  if (reportId) await fn(reportId);
                }
              },
            });
            store.setGoal({ schedules: items });
          }}
        />
      )}

      {error && (
        <Alert variant='destructive'>
          <AlertTriangle className='h-4 w-4' />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {connector &&
        !loadFailed &&
        backfillNode !== undefined &&
        isDatedBackfill(
          connectorSpecification,
          connectorFields?.find(f => f.name === backfillNode)?.isFetchedByDate
        ) && (
          <GuideStep icon={History} title='Add history' status='current'>
            <AppWizardStepItem>
              <p className='text-muted-foreground text-sm'>
                Load earlier data to see trends and compare periods. It loads in the background, one
                month per load.
              </p>
              <div className='flex flex-wrap items-center gap-2'>
                <ButtonGroup>
                  {HISTORY.map(p => (
                    <Button
                      key={p.days}
                      size='sm'
                      variant={historyDays === p.days ? 'default' : 'outline'}
                      onClick={() => {
                        setHistoryDays(p.days);
                      }}
                    >
                      {p.label}
                    </Button>
                  ))}
                </ButtonGroup>
                <Button
                  size='sm'
                  variant='outline'
                  disabled={!polled || runActive}
                  onClick={() => {
                    setConfirmHistory(true);
                  }}
                >
                  Add history
                </Button>
              </div>
            </AppWizardStepItem>
          </GuideStep>
        )}

      <DataPreview
        api={api}
        dataMartId={dataMartId}
        tick={polled?.tick ?? 0}
        runKey={run ? `${run.id}:${run.status}` : 'done'}
        loading={
          !run ||
          [DataMartRunStatus.PENDING, DataMartRunStatus.RUNNING].includes(run.status) ||
          (run.status === DataMartRunStatus.SUCCESS && !settled)
        }
        actions={
          !kinds.includes('google-sheets') &&
          !reportSheet &&
          !reportCreated && (
            <Button
              variant='outline'
              size='sm'
              onClick={() => {
                setCreatingReport(true);
              }}
            >
              <DestinationIcon kind='google-sheets' />
              Create report
            </Button>
          )
        }
      />
      {creatingReport && (
        <CreateSheetsReport
          api={api}
          dataMartId={dataMartId}
          onClose={() => {
            setCreatingReport(false);
          }}
          onCreated={() => {
            setCreatingReport(false);
            setReportCreated(true);
            void pollNow.current().catch(() => undefined);
          }}
        />
      )}

      <ConfirmationDialog
        open={confirmHistory}
        onOpenChange={setConfirmHistory}
        variant='default'
        title={`Add ${HISTORY.find(p => p.days === historyDays)?.label ?? ''} of history?`}
        description={`It loads in ${String(history.loads)} monthly loads, and each load counts as a run.${
          pushKinds.length ? ' Your reports run once, when the history load ends.' : ''
        }`}
        confirmLabel='Add history'
        cancelLabel='Cancel'
        onConfirm={addHistory}
      />
    </>
  );
}

/** A schedule for a setup left to manual runs; it hides once saved */
function ScheduleNow({
  onSave,
}: {
  onSave: (schedules: { cron: string; timezone: string; enabled: boolean }[]) => Promise<void>;
}) {
  const [items, setItems] = useState<ScheduleItem[]>(() => [{ ...newScheduleItem(), id: null }]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <GuideStep icon={CalendarDays} title='Keep it up to date' status='current'>
      <AppWizardStepItem>
        <p className='text-muted-foreground text-sm'>Nothing updates until you run it yourself.</p>
        <ScheduleItemsEditor
          items={items}
          onItemsChange={setItems}
          addLabel='+ Add schedule'
          deleteDescription='This removes the schedule from the setup.'
        />
        {error && <p className='text-destructive text-sm'>{error}</p>}
        <div className='flex justify-end'>
          <Button
            disabled={saving || items.length === 0}
            onClick={() => {
              setSaving(true);
              setError(undefined);
              onSave(items.map(({ cron, timezone, enabled }) => ({ cron, timezone, enabled })))
                .catch((e: unknown) => {
                  setError(apiErrorMessage(e, 'Could not save the schedule'));
                })
                .finally(() => {
                  setSaving(false);
                });
            }}
          >
            {saving && <Loader2 className='h-4 w-4 animate-spin' />}
            Save schedule
          </Button>
        </div>
      </AppWizardStepItem>
    </GuideStep>
  );
}
