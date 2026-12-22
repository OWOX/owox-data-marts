import { Table as TableIcon, Timer } from 'lucide-react';
import { cn } from '@owox/ui/lib/utils';
import { parseScheduleFromCron } from '../../data-marts/scheduled-triggers/utils/schedule-utils';
import { ConnectorContextProvider } from '../../connectors/shared/model/context';
import { DataMartDefinitionType } from '../../data-marts/shared/enums';
import type { QuickSetupApi } from '../model/api';
import { useDataMart, useDestinationNames } from '../model/reads';
import { schedulesOf } from '../model/start';
import {
  isAiKind,
  isDeliveryKind,
  type DeliveryKind,
  type DestinationKind,
  type QuickSetupGoal,
} from '../model/types';
import { ConnectorLogo, destinationOf, storageTitle, useGoalParts } from './pipeline';

type DataMart = Awaited<ReturnType<QuickSetupApi['getDataMart']>>;

/** A compact row of a done step: what was set up, and where */
export function SummaryItem({
  icon,
  title,
  details,
  onOpen,
  testId,
}: {
  icon?: React.ReactNode;
  title: string;
  details: React.ReactNode[];
  /** Reopens the step */
  onOpen?: () => void;
  testId?: string;
}) {
  return (
    <div
      data-testid={testId}
      className={cn(
        'border-border flex min-w-0 flex-1 basis-60 items-start gap-3 rounded-md border bg-white px-3 py-2 dark:border-white/4 dark:bg-white/4',
        onOpen && 'cursor-pointer transition-shadow duration-200 hover:shadow-sm'
      )}
      {...(onOpen && {
        role: 'button',
        tabIndex: 0,
        'aria-label': `Change ${title}`,
        onClick: onOpen,
        onKeyDown: (e: React.KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onOpen();
          }
        },
      })}
    >
      {/* Level with the title; the details sit under the title, not under the icon */}
      {icon && <span className='flex h-5 shrink-0 items-center'>{icon}</span>}
      <div className='flex min-w-0 flex-col'>
        <span className='truncate text-sm font-medium'>{title}</span>
        {details.filter(Boolean).map((d, i) => (
          <span
            key={i}
            className='text-muted-foreground flex min-w-0 items-center gap-1 truncate text-xs'
          >
            {d}
          </span>
        ))}
      </div>
    </div>
  );
}

const Grid = ({ children, testId }: { children: React.ReactNode; testId?: string }) => (
  <div className='flex flex-wrap gap-2' data-testid={testId}>
    {children}
  </div>
);

/** What a Data Mart reads, as a summary card's title and detail */
function definitionParts(dataMart: DataMart): [string, string] | undefined {
  const definition = dataMart.definition as Record<string, unknown> | null;
  if (!definition) return undefined;
  switch (dataMart.definitionType) {
    case DataMartDefinitionType.SQL:
      return ['SQL', String(definition.sqlQuery).replace(/\s+/g, ' ').trim()];
    case DataMartDefinitionType.TABLE_PATTERN:
      return ['Tables', String(definition.pattern)];
    case DataMartDefinitionType.VIEW:
      return ['View', String(definition.fullyQualifiedName)];
    case DataMartDefinitionType.TABLE:
      return ['Table', String(definition.fullyQualifiedName)];
    default:
      return undefined;
  }
}

interface SourceProps {
  api: QuickSetupApi;
  goal: QuickSetupGoal;
  dataMartId?: string;
  onOpen?: () => void;
}

/** The data of a done Source step: connector, fields and table, or the table or query read */
export function SourceSummary(props: SourceProps) {
  return (
    <ConnectorContextProvider>
      <Source {...props} />
    </ConnectorContextProvider>
  );
}

function Source({ api, goal, dataMartId, onOpen }: SourceProps) {
  const { listed, storage } = useGoalParts(api, goal);
  const { data: dataMart } = useDataMart(api, dataMartId);

  const where = storage && storageTitle(storage);
  if (goal.sourceKind === 'connector') {
    return (
      <Grid testId='quickSetupSourceSummary'>
        <SummaryItem
          icon={<ConnectorLogo logo={listed?.logoBase64} name={listed?.name} />}
          title={listed?.displayName ?? goal.connectorName ?? 'Connector'}
          details={[]}
          onOpen={onOpen}
        />
      </Grid>
    );
  }
  const parts = dataMart && definitionParts(dataMart);
  return (
    <Grid testId='quickSetupSourceSummary'>
      <SummaryItem
        icon={<TableIcon className='text-muted-foreground size-5' />}
        title={parts?.[0] ?? where ?? ''}
        details={[parts?.[1]]}
        onOpen={onOpen}
      />
    </Grid>
  );
}

function detailOf(kind: DestinationKind, goal: QuickSetupGoal): string | undefined {
  if (isAiKind(kind)) return 'Ask questions about this data';
  if (kind === 'email') return goal.recipients?.join(', ');
  if (kind === 'google-chat' && goal.googleChatMode === 'webhook') return 'Webhook';
  if (kind === 'slack' || kind === 'ms-teams' || kind === 'google-chat') {
    return goal.channelAddresses?.[kind];
  }
  return undefined;
}

interface DestinationsProps {
  api: QuickSetupApi;
  goal: QuickSetupGoal;
  destinationIds: Partial<Record<DeliveryKind, string>>;
  onOpen?: () => void;
}

/** The destinations of a done Destinations step, by their names */
export function DestinationsSummary({ api, goal, destinationIds, onOpen }: DestinationsProps) {
  const { data: names = {} } = useDestinationNames(
    api,
    goal.destinationKinds.filter(isDeliveryKind),
    destinationIds
  );

  return (
    <Grid>
      {goal.destinationKinds.map(kind => {
        const { title, icon: Icon } = destinationOf(kind);
        const name = isDeliveryKind(kind) ? names[kind] : undefined;
        return (
          <SummaryItem
            key={kind}
            icon={<Icon size={20} />}
            title={name ?? title}
            details={[name && name !== title ? title : undefined, detailOf(kind, goal)]}
            onOpen={onOpen}
          />
        );
      })}
    </Grid>
  );
}

/** The schedules of a done Schedule step, or of its default, in words */
export function ScheduleSummary({
  goal,
  existing,
  onOpen,
}: {
  goal: QuickSetupGoal;
  /** A connector schedule the Data Mart already has */
  existing?: string;
  onOpen?: () => void;
}) {
  const schedules = schedulesOf(goal);
  return (
    <Grid>
      {existing ? (
        <SummaryItem
          icon={<Timer className='text-muted-foreground size-5' />}
          title={existing}
          details={['Already set on this Data Mart']}
          onOpen={onOpen}
        />
      ) : schedules.length === 0 ? (
        <SummaryItem
          icon={<Timer className='text-muted-foreground size-5' />}
          title='Runs only when you start it'
          details={[]}
          onOpen={onOpen}
        />
      ) : (
        schedules.map((s, i) => (
          <SummaryItem
            key={i}
            icon={<Timer className='text-muted-foreground size-5' />}
            title={parseScheduleFromCron(s.cron, s.timezone, s.enabled)}
            details={[s.timezone]}
            onOpen={onOpen}
          />
        ))
      )}
    </Grid>
  );
}
