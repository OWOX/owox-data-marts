import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { Badge } from '@owox/ui/components/badge';
import { SkeletonList } from '@owox/ui/components/common/skeleton-list';
import { extractApiError } from '../../../app/api';
import { ConnectorContextProvider } from '../../../features/connectors/shared/model/context';
import { useConnector } from '../../../features/connectors/shared/model/hooks/useConnector';
import { loadCustomConnectors } from '../../../features/connectors/shared/utils';
import type { ConnectorListItem } from '../../../features/connectors/shared/model/types/connector';
import { ScheduledTriggerType } from '../../../features/data-marts/scheduled-triggers/enums';
import { ScheduleDisplay } from '../../../features/data-marts/scheduled-triggers/components/ScheduleDisplay/ScheduleDisplay';
import { TriggerRunTime } from '../../../features/data-marts/scheduled-triggers/components/TriggerRunTime/TriggerRunTime';
import { ScheduledTriggerActionsCell } from '../../../features/data-marts/scheduled-triggers/components/ScheduledTriggerTable/ScheduledTriggerActionsCell';
import { ScheduledTriggerRunTarget } from '../../../features/data-marts/scheduled-triggers/components/ScheduledTriggerTable/ScheduledTriggerRunTarget';
import { ScheduledTriggerMapper } from '../../../features/data-marts/scheduled-triggers/model/mappers';
import type { ProjectScheduledTrigger } from '../../../features/data-marts/scheduled-triggers/model/scheduled-trigger.model';
import type {
  ScheduledConnectorRunConfig,
  ScheduledReportRunConfig,
} from '../../../features/data-marts/scheduled-triggers/model/trigger-config.types';
import { scheduledTriggerService } from '../../../features/data-marts/scheduled-triggers/services';
import {
  ScheduledTriggerColumnKey,
  ScheduledTriggerColumnLabels,
} from '../../../features/data-marts/scheduled-triggers/components/ScheduledTriggerTable/columns';
import { StatusLabel, StatusTypeEnum } from '../../../shared/components/StatusLabel';
import { BaseTable, SortableHeader, ToggleColumnsHeader } from '../../../shared/components/Table';
import {
  applyFiltersToData,
  type FilterAccessors,
  type FilterConfigItem,
} from '../../../shared/components/TableFilters';
import { collectOptionsFromData } from '../../../shared/components/TableFilters/collectOptions.utils';
import { UserReference } from '../../../shared/components/UserReference';
import {
  useBaseTable,
  usePersistentFilters,
  useProjectRoute,
  useRecordSheet,
} from '../../../shared/hooks';
import { ProjectDataMartSectionHeader } from '../shared/ProjectDataMartSectionHeader';
import { ProjectDataMartTableFilters } from '../shared/ProjectDataMartTableFilters';
import { ProjectDataMartTableSearch } from '../shared/ProjectDataMartTableSearch';
import {
  buildProjectTableUserLabelMapper,
  matchesProjectTableSearch,
} from '../shared/ProjectDataMartTableFilters.utils';
import { ProjectDataMartEmptyState } from '../shared/ProjectDataMartEmptyState';
import { ProjectDataMartTitleLink } from '../shared/ProjectDataMartTitleLink';
import { ProjectScheduledTriggerEditSheet } from './ProjectScheduledTriggerEditSheet';
import { getScheduledTriggerTypeLabel } from '../../../features/data-marts/scheduled-triggers/utils/scheduled-trigger-labels';

const DATA_MART_SCHEDULES_PAGE_SIZE = 15;
const PROJECT_SCHEDULED_TRIGGERS_TABLE_ID = 'project-scheduled-triggers-table';

type ProjectScheduledTriggerFilterKey =
  | 'dataMart'
  | 'triggerType'
  | 'runTarget'
  | 'triggerStatus'
  | 'createdBy';

function buildProjectScheduledTriggerFilterAccessors(
  connectors: ConnectorListItem[]
): FilterAccessors<ProjectScheduledTriggerFilterKey, ProjectScheduledTrigger> {
  return {
    dataMart: row => row.dataMart.title,
    triggerType: row => row.type,
    runTarget: row => getScheduledTriggerRunTargetTitle(row, connectors),
    triggerStatus: row => String(row.isActive),
    createdBy: row => row.createdByUser?.userId,
  };
}

function getScheduledTriggerRunTargetTitle(
  trigger: ProjectScheduledTrigger,
  connectors: ConnectorListItem[] = []
) {
  if (trigger.type === ScheduledTriggerType.REPORT_RUN) {
    const config = trigger.triggerConfig as ScheduledReportRunConfig | undefined;
    return config?.report?.title ?? config?.reportId ?? 'Report';
  }
  if (trigger.type === ScheduledTriggerType.DATA_QUALITY_RUN) {
    return 'Data Quality checks';
  }

  const config = trigger.triggerConfig as ScheduledConnectorRunConfig | undefined;
  const connectorSourceName = config?.connector?.connector.source.name;
  const connector = connectors.find(item => item.name === connectorSourceName);
  return (
    connector?.displayName ??
    config?.connector?.connector.info?.displayName ??
    connectorSourceName ??
    'Connector'
  );
}

function buildProjectScheduledTriggerFilters(
  data: ProjectScheduledTrigger[],
  connectors: ConnectorListItem[]
): FilterConfigItem<ProjectScheduledTriggerFilterKey>[] {
  const filterAccessors = buildProjectScheduledTriggerFilterAccessors(connectors);
  const userLabelMapper = buildProjectTableUserLabelMapper(
    data.map(trigger => trigger.createdByUser)
  );

  return [
    {
      id: 'dataMart',
      label: 'Data Mart',
      dataType: 'string',
      operators: ['contains', 'not_contains', 'eq', 'neq'],
      options: collectOptionsFromData(data, filterAccessors.dataMart),
    },
    {
      id: 'triggerType',
      label: 'Trigger Type',
      dataType: 'enum',
      operators: ['eq', 'neq'],
      options: collectOptionsFromData(data, filterAccessors.triggerType, {
        labelMapper: getScheduledTriggerTypeLabel,
      }),
    },
    {
      id: 'runTarget',
      label: 'Run Target',
      dataType: 'string',
      operators: ['contains', 'not_contains', 'eq', 'neq'],
      options: collectOptionsFromData(data, filterAccessors.runTarget),
    },
    {
      id: 'triggerStatus',
      label: 'Trigger Status',
      dataType: 'enum',
      operators: ['eq', 'neq'],
      options: collectOptionsFromData(data, filterAccessors.triggerStatus, {
        labelMapper: value => (value === 'true' ? 'Enabled' : 'Disabled'),
      }),
    },
    {
      id: 'createdBy',
      label: 'Created By',
      dataType: 'enum',
      operators: ['eq', 'neq'],
      options: collectOptionsFromData(data, filterAccessors.createdBy, {
        labelMapper: userLabelMapper,
      }),
    },
  ];
}

function DataMartSchedulesPageContent() {
  const { projectId = '' } = useParams<{ projectId: string }>();
  const { scope } = useProjectRoute();
  const { connectors, fetchAvailableConnectors } = useConnector();
  const [triggers, setTriggers] = useState<ProjectScheduledTrigger[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  // `isLoading` turns true again on every reload; the open sheet must stay open then.
  const [hasLoaded, setHasLoaded] = useState(false);
  const {
    record: editingTrigger,
    open: openTrigger,
    close: handleCloseTriggerEditSheet,
    link: editingTriggerLink,
  } = useRecordSheet({
    param: 'trigger',
    records: hasLoaded ? triggers.filter(trigger => trigger.canEdit) : undefined,
    getId: trigger => trigger.id,
    notFoundMessage: () => 'This schedule was deleted or is not available to you.',
  });

  const loadTriggers = useCallback(async () => {
    setIsLoading(true);
    setError(null);

    try {
      const [response, customConnectors] = await Promise.all([
        scheduledTriggerService.getProjectScheduledTriggers(),
        loadCustomConnectors({ skipErrorToast: true, skipLoadingIndicator: true }).catch(
          () => [] as ConnectorListItem[]
        ),
      ]);
      setTriggers(
        ScheduledTriggerMapper.withCustomConnectorInfo(
          ScheduledTriggerMapper.mapProjectFromDtoList(response),
          customConnectors
        )
      );
      setHasLoaded(true);
    } catch (caught) {
      setError(extractApiError(caught).message ?? 'Failed to fetch Data Mart triggers');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTriggers();
  }, [loadTriggers]);

  useEffect(() => {
    void fetchAvailableConnectors();
  }, [fetchAvailableConnectors]);

  const handleTriggerSaved = useCallback(async () => {
    await loadTriggers();
  }, [loadTriggers]);

  const handleDeleteTrigger = useCallback(
    async (trigger: ProjectScheduledTrigger) => {
      await scheduledTriggerService.deleteScheduledTrigger(trigger.dataMart.id, trigger.id);
      await loadTriggers();
    },
    [loadTriggers]
  );

  const filterAccessors = useMemo(
    () => buildProjectScheduledTriggerFilterAccessors(connectors),
    [connectors]
  );

  const filtersConfig = useMemo(
    () => buildProjectScheduledTriggerFilters(triggers, connectors),
    [connectors, triggers]
  );

  const { appliedState, apply, clear } = usePersistentFilters<ProjectScheduledTriggerFilterKey>({
    projectId,
    tableId: PROJECT_SCHEDULED_TRIGGERS_TABLE_ID,
    urlParam: 'filters',
    config: filtersConfig,
  });

  const filteredTriggers = useMemo(
    () =>
      applyFiltersToData<ProjectScheduledTriggerFilterKey, ProjectScheduledTrigger>(
        triggers,
        appliedState,
        filterAccessors
      ),
    [appliedState, filterAccessors, triggers]
  );

  const searchedTriggers = useMemo(
    () =>
      filteredTriggers.filter(trigger =>
        matchesProjectTableSearch(searchQuery, [
          trigger.dataMart.title,
          getScheduledTriggerTypeLabel(trigger.type),
          getScheduledTriggerRunTargetTitle(trigger, connectors),
          trigger.type === ScheduledTriggerType.CONNECTOR_RUN
            ? (trigger.triggerConfig as ScheduledConnectorRunConfig | undefined)?.connector
                ?.connector.source.name
            : undefined,
          trigger.cronExpression,
          trigger.isActive ? 'Enabled' : 'Disabled',
          trigger.createdByUser?.fullName,
          trigger.createdByUser?.email,
        ])
      ),
    [connectors, filteredTriggers, searchQuery]
  );

  const columns = useMemo<ColumnDef<ProjectScheduledTrigger>[]>(
    () => [
      {
        id: 'dataMart',
        accessorFn: row => row.dataMart.title,
        meta: { title: 'Data Mart' },
        size: 260,
        header: ({ column }) => <SortableHeader column={column}>Data Mart</SortableHeader>,
        cell: ({ row }) => (
          <ProjectDataMartTitleLink
            to={scope(`/data-marts/${row.original.dataMart.id}/triggers`)}
            title={row.original.dataMart.title}
          />
        ),
      },
      {
        accessorKey: ScheduledTriggerColumnKey.TYPE,
        meta: { title: ScheduledTriggerColumnLabels[ScheduledTriggerColumnKey.TYPE] },
        size: 170,
        header: ({ column }) => (
          <SortableHeader column={column}>
            {ScheduledTriggerColumnLabels[ScheduledTriggerColumnKey.TYPE]}
          </SortableHeader>
        ),
        cell: ({ row }) => {
          const label = getScheduledTriggerTypeLabel(row.original.type);
          return <Badge variant='outline'>{label}</Badge>;
        },
      },
      {
        accessorKey: ScheduledTriggerColumnKey.TRIGGER_CONFIG,
        meta: { title: ScheduledTriggerColumnLabels[ScheduledTriggerColumnKey.TRIGGER_CONFIG] },
        // Room for the title plus the row-hover details and open-document buttons
        size: 280,
        header: ({ column }) => (
          <SortableHeader column={column}>
            {ScheduledTriggerColumnLabels[ScheduledTriggerColumnKey.TRIGGER_CONFIG]}
          </SortableHeader>
        ),
        cell: ({ row }) => <ScheduledTriggerRunTarget trigger={row.original} />,
      },
      {
        accessorKey: ScheduledTriggerColumnKey.CRON_EXPRESSION,
        meta: { title: ScheduledTriggerColumnLabels[ScheduledTriggerColumnKey.CRON_EXPRESSION] },
        size: 190,
        header: ({ column }) => (
          <SortableHeader column={column}>
            {ScheduledTriggerColumnLabels[ScheduledTriggerColumnKey.CRON_EXPRESSION]}
          </SortableHeader>
        ),
        cell: ({ row }) => (
          <ScheduleDisplay
            cronExpression={row.original.cronExpression}
            timeZone={row.original.timeZone}
            isEnabled={row.original.isActive}
          />
        ),
      },
      {
        accessorKey: ScheduledTriggerColumnKey.NEXT_RUN,
        meta: { title: ScheduledTriggerColumnLabels[ScheduledTriggerColumnKey.NEXT_RUN] },
        size: 160,
        header: ({ column }) => (
          <SortableHeader column={column}>
            {ScheduledTriggerColumnLabels[ScheduledTriggerColumnKey.NEXT_RUN]}
          </SortableHeader>
        ),
        cell: ({ row }) => (
          <div className='text-muted-foreground text-sm'>
            {row.original.nextRun ? (
              <TriggerRunTime date={row.original.nextRun} timeZone={row.original.timeZone} />
            ) : (
              'Not scheduled'
            )}
          </div>
        ),
      },
      {
        accessorKey: ScheduledTriggerColumnKey.LAST_RUN,
        meta: { title: ScheduledTriggerColumnLabels[ScheduledTriggerColumnKey.LAST_RUN] },
        size: 150,
        header: ({ column }) => (
          <SortableHeader column={column}>
            {ScheduledTriggerColumnLabels[ScheduledTriggerColumnKey.LAST_RUN]}
          </SortableHeader>
        ),
        cell: ({ row }) => (
          <div className='text-sm'>
            {row.original.lastRun ? (
              <TriggerRunTime date={row.original.lastRun} timeZone={row.original.timeZone} />
            ) : (
              <span className='text-muted-foreground text-sm'>Never run</span>
            )}
          </div>
        ),
      },
      {
        accessorKey: ScheduledTriggerColumnKey.IS_ACTIVE,
        meta: { title: ScheduledTriggerColumnLabels[ScheduledTriggerColumnKey.IS_ACTIVE] },
        size: 150,
        header: ({ column }) => (
          <SortableHeader column={column}>
            {ScheduledTriggerColumnLabels[ScheduledTriggerColumnKey.IS_ACTIVE]}
          </SortableHeader>
        ),
        cell: ({ row }) => (
          <StatusLabel
            type={row.original.isActive ? StatusTypeEnum.SUCCESS : StatusTypeEnum.NEUTRAL}
            variant='ghost'
            showIcon={false}
          >
            {row.original.isActive ? 'Enabled' : 'Disabled'}
          </StatusLabel>
        ),
      },
      {
        id: ScheduledTriggerColumnKey.CREATED_BY,
        accessorFn: row => row.createdByUser?.fullName ?? row.createdByUser?.email,
        meta: { title: ScheduledTriggerColumnLabels[ScheduledTriggerColumnKey.CREATED_BY] },
        size: 180,
        header: ({ column }) => (
          <SortableHeader column={column}>
            {ScheduledTriggerColumnLabels[ScheduledTriggerColumnKey.CREATED_BY]}
          </SortableHeader>
        ),
        cell: ({ row }) => {
          const user = row.original.createdByUser;
          if (!user) return <span className='text-muted-foreground'>-</span>;
          return <UserReference userProjection={user} />;
        },
      },
      {
        id: 'actions',
        size: 80,
        enableResizing: false,
        enableSorting: false,
        header: ({ table }) => <ToggleColumnsHeader table={table} />,
        cell: ({ row }) => (
          <ScheduledTriggerActionsCell
            trigger={row.original}
            canEdit={row.original.canEdit}
            canDelete={row.original.canDelete}
            onEditTrigger={() => {
              openTrigger(row.original.id);
            }}
            onDeleteTrigger={() => {
              void handleDeleteTrigger(row.original);
            }}
          />
        ),
      },
    ],
    [handleDeleteTrigger, openTrigger, scope]
  );

  const { table } = useBaseTable<ProjectScheduledTrigger>({
    data: searchedTriggers,
    columns,
    storageKeyPrefix: 'project-data-mart-scheduled-triggers',
    defaultSortingColumn: ScheduledTriggerColumnKey.NEXT_RUN,
    defaultPageSize: DATA_MART_SCHEDULES_PAGE_SIZE,
    enableRowSelection: false,
  });

  return (
    <div className='dm-page' data-testid='dataMartSchedulesPage'>
      <ProjectDataMartSectionHeader title='Triggers' />

      <div className='dm-page-content'>
        {isLoading ? (
          <SkeletonList />
        ) : error ? (
          <div className='dm-card-block text-destructive text-sm'>{error}</div>
        ) : triggers.length === 0 ? (
          <div className='dm-card'>
            <ProjectDataMartEmptyState variant='triggers' />
          </div>
        ) : (
          <div className='dm-card' data-testid='projectScheduledTriggersTable'>
            <BaseTable
              tableId={PROJECT_SCHEDULED_TRIGGERS_TABLE_ID}
              table={table}
              ariaLabel='Project Data Mart Triggers'
              paginationProps={{ displaySelected: false }}
              renderToolbarLeft={() => (
                <>
                  <ProjectDataMartTableFilters
                    appliedState={appliedState}
                    config={filtersConfig}
                    onApply={apply}
                    onClear={clear}
                  />
                  <ProjectDataMartTableSearch value={searchQuery} onChange={setSearchQuery} />
                </>
              )}
              renderEmptyState={() => (
                <div
                  className='flex h-32 items-center justify-center text-center'
                  role='status'
                  aria-live='polite'
                >
                  No triggers found for accessible Data Marts
                </div>
              )}
              onRowClick={row => {
                if (row.original.canEdit) {
                  openTrigger(row.original.id);
                }
              }}
            />
          </div>
        )}
      </div>

      <ProjectScheduledTriggerEditSheet
        trigger={editingTrigger}
        link={editingTriggerLink}
        isOpen={editingTrigger !== null}
        onClose={handleCloseTriggerEditSheet}
        onSaved={handleTriggerSaved}
      />
    </div>
  );
}

export default function DataMartSchedulesPage() {
  return (
    <ConnectorContextProvider>
      <DataMartSchedulesPageContent />
    </ConnectorContextProvider>
  );
}
