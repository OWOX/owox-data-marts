import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@owox/ui/components/dropdown-menu';
import { Skeleton } from '@owox/ui/components/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@owox/ui/components/tooltip';
import { cn } from '@owox/ui/lib/utils';
import { ArrowLeft, CircleCheckBig, MoreVertical, Play, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-hot-toast';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useFlags } from '../../../../app/store/hooks';
import { Button } from '../../../../shared/components/Button';
import { ConfirmationDialog } from '../../../../shared/components/ConfirmationDialog';
import { InlineEditTitle } from '../../../../shared/components/InlineEditTitle/InlineEditTitle.tsx';
import { StatusLabel, StatusTypeEnum } from '../../../../shared/components/StatusLabel';
import { useProjectRoute } from '../../../../shared/hooks';
import { checkVisible } from '../../../../utils';
import { ConnectorRunView } from '../../../connectors/edit/components/ConnectorRunSheet/ConnectorRunView.tsx';
import { DataStorageType } from '../../../data-storage';
import { useAuth } from '../../../idp';
import { McpPromoCard, buildMcpPrompt, useIsMcpSetupPromoAvailable } from '../../../mcp-promo';
import { QuickSetupCard, useQuickSetupEnabled } from '../../../quick-setup';
import {
  DataMartDefinitionType,
  DataMartRunStatus,
  DataMartRunTriggerType,
  DataMartRunType,
  DataMartStatus,
  getRequiredSetupActions,
} from '../../shared';
import { useSchemaActualizeTrigger } from '../../shared/hooks/useSchemaActualizeTrigger';
import { getDataMartPreset } from '../../shared/utils/data-mart-presets';
import {
  isPromoShownOnce,
  PromoStep,
  useDataMartNextStepPromo,
} from '../hooks/useDataMartNextStepPromo';
import { scheduledTriggerService } from '../../scheduled-triggers/services';
import { ScheduledTriggerType } from '../../scheduled-triggers/enums';
import { useRefreshDataMartAfterConnectorRun, useSchemaUnsavedGuard } from '../model';
import {
  countSuccessfulManualConnectorRuns,
  findTerminalTrackedManualConnectorRun,
} from '../model/helpers/find-terminal-tracked-manual-connector-run.helper';
import { SchemaUnsavedChangesDialog } from './SchemaUnsavedChangesDialog';
import { useDataMart } from '../model';
import { useAiHelper, useAiHelperAvailability } from '../model';
import { DataMartMetadataScope } from '../../shared';
import { AiHelperButton } from './AiHelperButton';
import { DataMartIconPicker, type DataMartIconValue } from '../../shared/components/DataMartIcon';
import { containsNonBmpCharacters, LEGACY_TITLE_ERROR } from '../../shared';
import NotFound from '../../../../pages/NotFound.tsx';
import NoAccess from '../../../../pages/NoAccess.tsx';
import { useDataQualitySummary } from '../../data-quality/model/use-data-quality-workspace';
import {
  getDataMartRunActivityLabel,
  isDataQualityActivityState,
  RunActivityIndicator,
} from '../../shared/components/RunActivityIndicator';
import {
  ReferencingDataMartsNotice,
  trackReferencedDeleteConfirmed,
  useReferencingDataMarts,
} from '../../shared/components/ReferencingDataMartsNotice';

const NO_DATA_MARTS: string[] = [];

interface DataMartDetailsProps {
  id: string;
}

export function DataMartDetails({ id }: DataMartDetailsProps) {
  const { navigate } = useProjectRoute();
  const routerNavigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const { flags } = useFlags();
  const quickSetup = useQuickSetupEnabled();
  const projectId = user?.projectId ?? '';

  const {
    dataMart,
    deleteDataMart,
    updateDataMartTitle,
    updateDataMartDescription,
    updateDataMartIcon,
    updateDataMartOwners,
    updateDataMartDefinition,
    actualizeDataMartSchema,
    updateDataMartSchema,
    publishDataMart,
    runDataMart,
    cancelDataMartRun,
    getDataMartRuns,
    loadMoreDataMartRuns,
    isLoading,
    isLoadingMoreRuns,
    hasMoreRunsToLoad,
    hasActiveRuns,
    error,
    getErrorMessage,
    runs,
    getDataMart,
    refreshDataMart,
    isManualRunTriggered,
    manualRunId,
    resetManualRunTriggered,
  } = useDataMart(id);

  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [isConnectorRunSheetOpen, setIsConnectorRunSheetOpen] = useState(false);

  const {
    id: dataMartId = '',
    canPublish = false,
    canActualizeSchema = false,
    status: dataMartStatus = { code: null, displayName: '', description: '' },
    title: dataMartTitle = '',
    definition: dataMartDefinition = null,
    definitionType: dataMartDefinitionType = null,
    validationErrors: dataMartValidationErrors = [],
  } = dataMart ?? {};
  const { data: dataQualitySummary } = useDataQualitySummary(projectId, dataMartId);
  const storageId = dataMart?.storage.id;

  const isConnector = dataMartDefinitionType === DataMartDefinitionType.CONNECTOR;
  const isPublished = dataMartStatus.code === DataMartStatus.PUBLISHED;
  // Only a published Data Mart can be referenced from another one's SQL.
  const referencingDataMarts = useReferencingDataMarts(
    isPublished ? [dataMartId] : NO_DATA_MARTS,
    isDeleteDialogOpen
  );
  const isDraft = dataMartStatus.code === DataMartStatus.DRAFT;
  const hasActiveDataQualityRun = isDataQualityActivityState(dataQualitySummary?.state);
  const runActivityLabel = getDataMartRunActivityLabel(hasActiveRuns, hasActiveDataQualityRun);
  const schemaGuard = useSchemaUnsavedGuard();

  useRefreshDataMartAfterConnectorRun({
    dataMartId,
    isManualRunTriggered,
    hasUnsavedSchemaChanges: schemaGuard.isSchemaDirty,
    runs,
    refreshDataMart,
  });

  // Returns the refreshed Data Mart so the trigger can report what the new schema looks like.
  const onActualizeSuccess = useCallback(async () => {
    if (!dataMartId) return;
    return await getDataMart(dataMartId);
  }, [dataMartId, getDataMart]);

  const { run: runActualizeSchemaInternal, isLoading: isSchemaActualizationLoading } =
    useSchemaActualizeTrigger(dataMartId, onActualizeSuccess, storageId);

  const hasSuccessfulConnectorRun = runs.some(
    run => run.type === DataMartRunType.CONNECTOR && run.status === DataMartRunStatus.SUCCESS
  );

  // A connector Data Mart without connected fields may have no table yet, so automatic refreshes
  // stay blocked. A Refresh schema click also runs after a successful connector run: the saved
  // schema can lose its fields, for example after a save of a stale schema.
  const runSchemaActualization = useCallback(
    async ({ manual = false }: { manual?: boolean } = {}) => {
      if (!canActualizeSchema && !(manual && hasSuccessfulConnectorRun)) {
        return;
      }
      await runActualizeSchemaInternal();
    },
    [canActualizeSchema, hasSuccessfulConnectorRun, runActualizeSchemaInternal]
  );

  const shouldShowInsights = checkVisible('INSIGHTS_ENABLED', 'true', flags);

  const { showPromo, dismissAllPromos } = useDataMartNextStepPromo();

  // For CONNECTOR type — show SCHEDULE_DATA promo, for others — USE_DATA promo; once globally.
  // A connector Data Mart scheduled during the connector setup needs no prompt to schedule it.
  // A promo checked after the user has left the page is not shown.
  const showPublishedPromo = useCallback(
    async (isCancelled: () => boolean) => {
      if (!dataMartId) return;
      const step = isConnector ? PromoStep.SCHEDULE_DATA : PromoStep.USE_DATA;
      const alreadyDone =
        step === PromoStep.SCHEDULE_DATA &&
        !isPromoShownOnce(step) &&
        (await scheduledTriggerService
          .getScheduledTriggers(dataMartId, { skipErrorToast: true })
          .then(triggers => triggers.some(t => t.type === ScheduledTriggerType.CONNECTOR_RUN))
          .catch(() => false));
      if (isCancelled()) return;
      showPromo({
        step,
        projectId,
        dataMartId,
        isInsightsEnabled: shouldShowInsights,
        showOnce: true,
        alreadyDone,
      });
    },
    [dataMartId, isConnector, showPromo, projectId, shouldShowInsights]
  );
  const hasMcpServer = useIsMcpSetupPromoAvailable();

  // Router state is set once by the create page; clear it so a reload does not repeat the toast.
  useEffect(() => {
    const state = location.state as Record<string, unknown> | null;
    if (!dataMartId || !projectId || state?.createdDataMartId !== dataMartId) return;

    const remainingState = { ...state };
    delete remainingState.createdDataMartId;
    void routerNavigate(
      { pathname: location.pathname, search: location.search, hash: location.hash },
      { replace: true, state: remainingState }
    );

    // A connector or table preset opens a modal over the toast; the AI assistant button has the prompt.
    const params = new URLSearchParams(location.search);
    const presetType = getDataMartPreset(params.get('preset')?.toLowerCase())?.definitionType;
    const opensModal =
      params.has('connectorName') ||
      presetType === DataMartDefinitionType.CONNECTOR ||
      presetType === DataMartDefinitionType.TABLE;
    if (isDraft && hasMcpServer && !opensModal) {
      showPromo({ step: PromoStep.SETUP_DATA, projectId, dataMartId });
    }
  }, [dataMartId, projectId, isDraft, hasMcpServer, location, routerNavigate, showPromo]);

  // Show promo once a published data mart page is opened, including right after its publish.
  useEffect(() => {
    if (!isPublished) return;
    let cancelled = false;
    void showPublishedPromo(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [isPublished, showPublishedPromo]);

  // Dismiss all promo toasts when leaving the data mart page
  useEffect(() => {
    return () => {
      dismissAllPromos();
    };
  }, [dataMartId, dismissAllPromos]);

  const navigation = [
    { name: 'Overview', path: 'overview' },
    { name: 'Data Setup', path: 'data-setup' },
    { name: 'Data Quality', path: 'quality' },
    ...(shouldShowInsights ? [{ name: 'Insights', path: 'insights-v2' }] : []),
    { name: 'Destinations', path: 'reports' },
    { name: 'Triggers', path: 'triggers' },
    { name: 'Run History', path: 'run-history' },
  ];

  const handleTitleUpdate = useCallback(
    async (newTitle: string) => {
      if (!dataMartId) return;
      if (
        dataMart?.storage.type === DataStorageType.LEGACY_GOOGLE_BIGQUERY &&
        containsNonBmpCharacters(newTitle)
      ) {
        toast.error(LEGACY_TITLE_ERROR);
        throw new Error(LEGACY_TITLE_ERROR);
      }
      await updateDataMartTitle(dataMartId, newTitle);
    },
    [dataMartId, dataMart?.storage.type, updateDataMartTitle]
  );

  const handleIconChange = useCallback(
    async (icon: DataMartIconValue | null) => {
      if (!dataMartId) return;
      await updateDataMartIcon(dataMartId, icon);
    },
    [dataMartId, updateDataMartIcon]
  );

  const { enabled: isAiHelperEnabled } = useAiHelperAvailability();
  const { generateTitle, pendingScope: aiPendingScope } = useAiHelper();
  const isGeneratingTitle = aiPendingScope?.scope === DataMartMetadataScope.TITLE;
  const showAiTitleHelper = isAiHelperEnabled && !isConnector;

  const publishDataMartWithEffects = useCallback(async (): Promise<boolean> => {
    if (!dataMartId) return false;
    setIsPublishing(true);

    try {
      await publishDataMart(dataMartId);
      void runSchemaActualization();

      // Load runs for connector data marts
      if (isConnector) {
        void getDataMartRuns(dataMartId);
      }

      return true;
    } catch (error) {
      console.log(error instanceof Error ? error.message : 'Failed to publish Data Mart');
      return false;
    } finally {
      setIsPublishing(false);
    }
  }, [dataMartId, isConnector, publishDataMart, runSchemaActualization, getDataMartRuns]);

  const handleManualRun = useCallback(
    async (payload: Record<string, unknown>) => {
      if (!dataMartId) return;
      if (!isPublished) {
        toast.error('Manual run is only available for published Data Marts');
        return;
      }
      await runDataMart({ id: dataMartId, payload });
    },
    [dataMartId, isPublished, runDataMart]
  );

  // Show promo after the first successful manual connector run
  useEffect(() => {
    if (!isManualRunTriggered || !isConnector) return;
    const completedManualConnectorRun = findTerminalTrackedManualConnectorRun(runs, manualRunId);
    if (!completedManualConnectorRun) return;

    resetManualRunTriggered();

    // Show promo only if the completed run was a successful manual connector run
    if (
      completedManualConnectorRun.status === DataMartRunStatus.SUCCESS &&
      completedManualConnectorRun.triggerType === DataMartRunTriggerType.MANUAL &&
      completedManualConnectorRun.type === DataMartRunType.CONNECTOR
    ) {
      // Count the exact run once even when it is outside the current history page.
      const successfulManualConnectorRuns = countSuccessfulManualConnectorRuns(runs);

      // Show promo only after the very first successful manual connector run
      if (successfulManualConnectorRuns === 1) {
        showPromo({
          step: PromoStep.USE_DATA,
          projectId,
          dataMartId,
          isInsightsEnabled: shouldShowInsights,
          showOnce: true,
        });
      }
    }
  }, [
    dataMartId,
    isConnector,
    isManualRunTriggered,
    manualRunId,
    projectId,
    resetManualRunTriggered,
    runs,
    shouldShowInsights,
    showPromo,
  ]);

  if (isLoading) {
    // TODO:: Add skeleton loading indicator
  }

  if (error?.statusCode === 403) {
    return <NoAccess />;
  }

  if (error?.statusCode === 404) {
    return <NotFound />;
  }

  if (!dataMart) {
    return (
      <div className='dm-page-content flex flex-col gap-4 py-4 md:py-8'>
        <Skeleton key={0} className='h-16 w-full' />
        {Array.from({ length: 3 }).map((_, index) => (
          <Skeleton key={index + 1} className='h-48 w-full' />
        ))}
      </div>
    );
  }

  // Config for publish button and tooltip based on data mart type
  const publishText = {
    buttonLabel: isConnector ? 'Publish & Run Data Mart' : 'Publish Data Mart',
    tooltipText: isConnector
      ? 'Publish and start loading data'
      : 'Publish to enable reports and scheduled runs',
  };

  const aiAssistantPlacement = isPublished ? 'data_mart_header_maintain' : 'data_mart_header';

  // Config for connector run sheet
  const connectorRunSheet = (
    <ConnectorRunView
      open={isConnectorRunSheetOpen}
      onOpenChange={setIsConnectorRunSheetOpen}
      configuration={dataMartDefinition ?? null}
      onManualRun={data => {
        void handleManualRun({
          runType: data.runType,
          data: data.data,
        });
      }}
    />
  );

  return (
    <div
      className='min-w-[600px] px-4 py-6 md:min-w-0 md:px-8 md:py-4 lg:px-12 xl:px-16'
      data-testid='datamartDetails'
    >
      <div className='items-top -mt-2.5 mb-4 flex flex-col-reverse justify-between gap-2 md:-mt-0 md:flex-row md:items-start md:gap-4'>
        {/* Title and back button */}
        <div className='-ml-4 flex min-w-0 items-start md:-ml-6 md:gap-2 lg:-ml-11'>
          <Button
            onClick={() => {
              navigate('/data-marts');
            }}
            variant='ghost'
            className='mt-1 size-7 md:mt-0 md:size-8 lg:size-9'
            aria-label='Back to Data Marts'
            title='Back to Data Marts'
          >
            <ArrowLeft className='h-4 w-4 lg:h-5 lg:w-5' />
          </Button>
          <DataMartIconPicker
            icon={dataMart.icon ?? null}
            onChange={handleIconChange}
            className='mt-0.5 ml-1 md:mt-0 md:ml-0'
          />
          <div data-testid='datamartTitleInput' className='min-w-0 flex-1'>
            <InlineEditTitle
              title={dataMartTitle}
              onUpdate={handleTitleUpdate}
              className='text-2xl font-medium'
              aiButton={
                showAiTitleHelper
                  ? ({ setValue }) => (
                      <AiHelperButton
                        onClick={() => {
                          void (async () => {
                            const suggested = await generateTitle(dataMartId);
                            if (suggested) setValue(suggested);
                          })();
                        }}
                        isLoading={isGeneratingTitle}
                        disabled={!dataMartId || aiPendingScope !== null}
                        tooltip='Generate title with AI'
                      />
                    )
                  : undefined
              }
            />
          </div>
        </div>

        {/* Publish button and status */}
        <div
          className={cn(
            'flex w-full min-w-0 shrink-0 items-center justify-end gap-4 md:w-auto md:justify-start',
            isPublishing ? 'opacity-50' : ''
          )}
        >
          <div className='flex min-w-0 shrink-0 items-center gap-4'>
            <div className={cn('flex shrink-0 items-center gap-4', !canPublish ? 'md:pt-1' : '')}>
              <RunActivityIndicator
                active={runActivityLabel !== null}
                label={runActivityLabel ?? ''}
                separator
                onViewRuns={() => {
                  navigate(`/data-marts/${dataMartId}/run-history`);
                }}
              />
              <Tooltip>
                <TooltipTrigger asChild>
                  <div>
                    <StatusLabel
                      type={isPublished ? StatusTypeEnum.SUCCESS : StatusTypeEnum.NEUTRAL}
                      variant='subtle'
                    >
                      {dataMartStatus.displayName}
                    </StatusLabel>
                  </div>
                </TooltipTrigger>
                <TooltipContent side='bottom'>
                  {isPublished
                    ? 'Your published Data Mart is ready for scheduled runs'
                    : 'Draft Data Mart is not available for scheduled runs. Publish it to activate scheduling.'}
                </TooltipContent>
              </Tooltip>
            </div>
            {isDraft && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <div className='relative shrink-0'>
                    <Button
                      variant='default'
                      onClick={() => {
                        schemaGuard.runGuarded(
                          () => {
                            void publishDataMartWithEffects();
                          },
                          {
                            intent: 'publish',
                          }
                        );
                      }}
                      disabled={isPublishing || !canPublish}
                      className={cn(
                        'relative z-10',
                        canPublish && 'shadow-brand-blue-500/20 shadow-lg'
                      )}
                      data-testid='datamartPublishButton'
                    >
                      <CircleCheckBig className='h-4 w-4' />
                      {publishText.buttonLabel}
                    </Button>
                    <div
                      className={cn(
                        'bg-brand-blue-500/15 pointer-events-none absolute -top-1 -right-1 -bottom-1 -left-1 z-0 hidden rounded-lg md:-top-1.5 md:-right-1.5 md:-bottom-1.5 md:-left-1.5 md:block',
                        !canPublish
                          ? ''
                          : 'bg-brand-blue-500/25 motion-safe:animate-[soft-glow_3s_ease-in-out_infinite]'
                      )}
                    />
                  </div>
                </TooltipTrigger>
                <TooltipContent side='bottom' className='max-w-sm'>
                  {!canPublish ? (
                    <>
                      <p>Please complete the following steps:</p>
                      <ul className='mt-1 list-disc space-y-0.5 pl-4 font-medium'>
                        {getRequiredSetupActions(dataMartValidationErrors).map(action => (
                          <li key={action}>{action}</li>
                        ))}
                      </ul>
                    </>
                  ) : (
                    <p>{publishText.tooltipText}</p>
                  )}
                </TooltipContent>
              </Tooltip>
            )}
          </div>
          {projectId && (
            <McpPromoCard
              // The page stays mounted when the user goes to another Data Mart; each one counts as shown.
              key={`${dataMart.id}:${aiAssistantPlacement}`}
              variant='icon'
              placement={aiAssistantPlacement}
              mcpPart='setup'
              title={
                isPublished
                  ? 'Maintain it with your AI assistant'
                  : 'Set it up with your AI assistant'
              }
              prompt={buildMcpPrompt(aiAssistantPlacement, { projectId, dataMartId: dataMart.id })}
            />
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant='ghost' className='size-7 md:size-8 lg:size-9'>
                <MoreVertical className='h-4 w-4 lg:h-5 lg:w-5' />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align='end'>
              {isConnector && (
                <>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <div>
                        <DropdownMenuItem
                          disabled={hasActiveRuns || isDraft}
                          onClick={() => {
                            if (hasActiveRuns || isDraft) return;

                            setIsConnectorRunSheetOpen(true);
                          }}
                        >
                          <Play className='text-foreground h-4 w-4' />
                          <span>Manual Run...</span>
                        </DropdownMenuItem>
                      </div>
                    </TooltipTrigger>
                    {(hasActiveRuns || isDraft) && (
                      <TooltipContent side='left'>
                        {hasActiveRuns
                          ? 'Please wait for the current run to complete.'
                          : 'Manual run is available only for published Data Marts.'}
                      </TooltipContent>
                    )}
                  </Tooltip>
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuItem
                data-testid='datamartDeleteButton'
                onClick={() => {
                  setIsDeleteDialogOpen(true);
                }}
              >
                <Trash2 className='h-4 w-4 text-red-600' />
                <span className='text-red-600'>Delete Data Mart</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {quickSetup && user && dataMartId && (
        <QuickSetupCard
          projectId={projectId}
          userId={user.id}
          dataMartId={dataMartId}
          runs={runs}
        />
      )}

      <div className='relative'>
        <nav
          className='no-scrollbar -mb-px flex gap-2 overflow-x-auto border-b whitespace-nowrap'
          aria-label='Tabs'
          role='tablist'
          data-testid='datamartTabNav'
        >
          {navigation.map(item => {
            return (
              <NavLink
                key={item.name}
                to={item.path}
                className={({ isActive }) =>
                  cn(
                    'border-b-2 px-4 py-4 text-sm font-medium whitespace-nowrap',
                    isActive
                      ? 'border-primary text-primary'
                      : 'border-transparent text-gray-500 hover:border-gray-300 hover:text-gray-700 dark:text-gray-400 dark:hover:border-gray-200 dark:hover:text-gray-200'
                  )
                }
              >
                {item.name}
              </NavLink>
            );
          })}
        </nav>
        <div className='from-background pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l to-transparent' />
      </div>

      <div className='pt-4'>
        <Outlet
          context={{
            dataMart,
            isLoading,
            isLoadingMoreRuns,
            hasMoreRunsToLoad,
            hasActiveRuns,
            error,
            getErrorMessage,
            updateDataMartDescription,
            updateDataMartDefinition,
            updateDataMartOwners,
            actualizeDataMartSchema,
            updateDataMartSchema,
            runDataMart,
            cancelDataMartRun: cancelDataMartRun as (id: string, runId: string) => Promise<void>,
            getDataMartRuns,
            loadMoreDataMartRuns,
            runs,
            getDataMart,
            runSchemaActualization,
            isSchemaActualizationLoading,
            publishDataMartWithEffects,
            registerSchemaGuard: schemaGuard.registerSchemaGuard,
            runGuarded: schemaGuard.runGuarded,
            projectId,
          }}
        />
      </div>

      {isConnector && connectorRunSheet}

      <ConfirmationDialog
        open={isDeleteDialogOpen}
        onOpenChange={setIsDeleteDialogOpen}
        title='Delete Data Mart'
        description={
          <div className='mt-2 space-y-3'>
            <p className='break-words'>
              Are you sure you want to delete "
              <span className='font-semibold [overflow-wrap:anywhere]'>{dataMartTitle}</span>"? This
              action cannot be undone.
            </p>

            {dataMart.storage.type === DataStorageType.LEGACY_GOOGLE_BIGQUERY && (
              <p className='text-destructive text-sm'>
                Deleting this data mart will also make it unavailable in the Google Sheets
                extension.
              </p>
            )}

            <ReferencingDataMartsNotice {...referencingDataMarts} action='delete' />
          </div>
        }
        confirmLabel='Delete'
        cancelLabel='Cancel'
        variant='destructive'
        // Held until the user has seen which Data Marts reference this one.
        confirmDisabled={referencingDataMarts.isLoading}
        onConfirm={() => {
          trackReferencedDeleteConfirmed(dataMartId, referencingDataMarts.total);
          // Deleting destroys the whole data mart (schema included), so guarding
          // unsaved schema edits here is moot — it only stacks a second dialog and
          // could block the delete if a doomed schema save fails. Run delete
          // directly, and drop the schema guard registration first so the
          // post-delete navigation isn't intercepted by the dirty-schema blocker.
          void (async () => {
            try {
              await deleteDataMart(dataMartId);
              schemaGuard.registerSchemaGuard(null);
              setIsDeleteDialogOpen(false);
              navigate('/data-marts');
            } catch (error) {
              console.error('Failed to delete Data Mart:', error);
            }
          })();
        }}
      />
      <SchemaUnsavedChangesDialog
        open={schemaGuard.dialog.open}
        intent={schemaGuard.dialog.intent}
        changeLabel={schemaGuard.dialog.changeLabel}
        isSaving={schemaGuard.dialog.isSaving}
        errorMessage={schemaGuard.dialog.errorMessage}
        onSaveAndContinue={schemaGuard.dialog.onSaveAndContinue}
        onDiscardAndContinue={schemaGuard.dialog.onDiscardAndContinue}
        onCancel={schemaGuard.dialog.onCancel}
      />
    </div>
  );
}
