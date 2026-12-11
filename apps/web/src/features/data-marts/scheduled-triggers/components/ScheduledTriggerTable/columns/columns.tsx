import type { ScheduledTrigger } from '../../../model/scheduled-trigger.model';
import type { ColumnDef } from '@tanstack/react-table';
import { Badge } from '@owox/ui/components/badge';
import { TriggerRunTime } from '../../TriggerRunTime/TriggerRunTime';
import { ScheduleDisplay } from '../../ScheduleDisplay/ScheduleDisplay';
import { ScheduledTriggerActionsCell } from '../ScheduledTriggerActionsCell';
import { StatusLabel, StatusTypeEnum } from '../../../../../../shared/components/StatusLabel';
import { ScheduledTriggerRunTarget } from '../ScheduledTriggerRunTarget';
import { SortableHeader, ToggleColumnsHeader } from '../../../../../../shared/components/Table';
import { ScheduledTriggerColumnLabels } from './columnLabels';
import { ScheduledTriggerColumnKey } from './columnKeys';
import { UserReference } from '../../../../../../shared/components/UserReference';
import { getScheduledTriggerTypeLabel } from '../../../utils/scheduled-trigger-labels';

interface ScheduledTriggerTableColumnsProps {
  onEditTrigger: (id: string) => void;
  onDeleteTrigger: (id: string) => void;
  /** A draft Data Mart runs no trigger until it is published */
  waitsForPublish?: boolean;
}

export const getScheduledTriggerColumns = ({
  onEditTrigger,
  onDeleteTrigger,
  waitsForPublish = false,
}: ScheduledTriggerTableColumnsProps): ColumnDef<ScheduledTrigger>[] => [
  {
    accessorKey: ScheduledTriggerColumnKey.TYPE,
    meta: { title: ScheduledTriggerColumnLabels[ScheduledTriggerColumnKey.TYPE] },
    size: 180,
    header: ({ column }) => (
      <SortableHeader column={column}>
        {ScheduledTriggerColumnLabels[ScheduledTriggerColumnKey.TYPE]}
      </SortableHeader>
    ),
    cell: ({ row }) => {
      const type = String(row.getValue(ScheduledTriggerColumnKey.TYPE));
      const label = getScheduledTriggerTypeLabel(type);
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
    size: 160,
    header: ({ column }) => (
      <SortableHeader column={column}>
        {ScheduledTriggerColumnLabels[ScheduledTriggerColumnKey.CRON_EXPRESSION]}
      </SortableHeader>
    ),
    cell: ({ row }) => {
      const cronExpression = row.getValue(ScheduledTriggerColumnKey.CRON_EXPRESSION);
      const timeZone = row.original.timeZone;
      const isActive = row.getValue('isActive');
      return (
        <ScheduleDisplay
          cronExpression={String(cronExpression)}
          timeZone={timeZone}
          isEnabled={isActive as boolean}
        />
      );
    },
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
    cell: ({ row }) => {
      const nextRunTimestamp = row.original.nextRun;
      return (
        <div className='text-muted-foreground text-sm'>
          {waitsForPublish && row.original.isActive ? (
            'After publishing'
          ) : nextRunTimestamp ? (
            <TriggerRunTime date={nextRunTimestamp} timeZone={row.original.timeZone} />
          ) : (
            'Not scheduled'
          )}
        </div>
      );
    },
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
    cell: ({ row }) => {
      const lastRunTimestamp = row.original.lastRun;
      return (
        <div className='text-sm'>
          {lastRunTimestamp ? (
            <TriggerRunTime date={lastRunTimestamp} timeZone={row.original.timeZone} />
          ) : (
            <span className='text-muted-foreground text-sm'>Never run</span>
          )}
        </div>
      );
    },
  },
  {
    accessorKey: ScheduledTriggerColumnKey.IS_ACTIVE,
    meta: { title: ScheduledTriggerColumnLabels[ScheduledTriggerColumnKey.IS_ACTIVE] },
    size: 160,
    header: ({ column }) => (
      <SortableHeader column={column}>
        {ScheduledTriggerColumnLabels[ScheduledTriggerColumnKey.IS_ACTIVE]}
      </SortableHeader>
    ),
    cell: ({ row }) => {
      const isActive: boolean = row.getValue(ScheduledTriggerColumnKey.IS_ACTIVE);
      return (
        <StatusLabel
          type={isActive ? StatusTypeEnum.SUCCESS : StatusTypeEnum.NEUTRAL}
          variant='ghost'
          showIcon={false}
        >
          {isActive ? 'Enabled' : 'Disabled'}
        </StatusLabel>
      );
    },
  },
  {
    id: ScheduledTriggerColumnKey.CREATED_BY,
    accessorFn: row => {
      const u = row.createdByUser;
      return u?.fullName ?? u?.email;
    },
    meta: { title: ScheduledTriggerColumnLabels[ScheduledTriggerColumnKey.CREATED_BY] },
    size: 160,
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
    header: ({ table }) => <ToggleColumnsHeader table={table} />,
    cell: ({ row }) => (
      <ScheduledTriggerActionsCell
        trigger={row.original}
        onEditTrigger={onEditTrigger}
        onDeleteTrigger={onDeleteTrigger}
      />
    ),
  },
];
