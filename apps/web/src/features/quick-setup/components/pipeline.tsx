import { GOOGLE_SHEETS_CONNECTOR_NAME } from '../../connectors/shared/utils/google-sheets-fields.utils';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArchiveRestore,
  ArrowDown,
  ArrowRight,
  Check,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CodeIcon,
  DatabaseIcon,
  Loader2,
  Pencil,
  Plus,
  X,
} from 'lucide-react';
import { cn } from '@owox/ui/lib/utils';
import { Button } from '@owox/ui/components/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@owox/ui/components/tooltip';
import { AppWizardGridItem, AppWizardStepItem } from '@owox/ui/components/common/wizard';
import { StatusLabel, StatusTypeEnum } from '../../../shared/components/StatusLabel';
import {
  ChatGPTIcon,
  ClaudeIcon,
  EmailIcon,
  GoogleChatIcon,
  GoogleSheetsIcon,
  LookerStudioIcon,
  MicrosoftExcelIcon,
  MicrosoftTeamsIcon,
  RawBase64Icon,
  SlackIcon,
  type AppIcon,
} from '../../../shared/icons';
import { ConnectorContextProvider } from '../../connectors/shared/model/context';
import { useConnector } from '../../connectors/shared/model/hooks/useConnector';
import type { ConnectorListItem } from '../../connectors/shared/model/types/connector';
import { DataStorageTypeModel } from '../../data-storage/shared/types/data-storage-type.model';
import { SETTING_UP_STATUS_LABEL } from '../../data-storage/shared/services/data-storage-health-status.service';
import type { QuickSetupApi } from '../model/api';
import type { StorageChoice } from '../model/project-storages';
import { TITLE } from '../model/start';
import { McpPromoCard, buildMcpPrompt, useIsMcpPromoAvailable } from '../../mcp-promo';
import { isAiKind, type DestinationKind, type QuickSetupGoal } from '../model/types';

const DESTINATION_ICONS: Record<DestinationKind, AppIcon> = {
  'google-sheets': GoogleSheetsIcon,
  'looker-studio': LookerStudioIcon,
  excel: MicrosoftExcelIcon,
  email: EmailIcon,
  slack: SlackIcon,
  'ms-teams': MicrosoftTeamsIcon,
  'google-chat': GoogleChatIcon,
  claude: ClaudeIcon,
  chatgpt: ChatGPTIcon,
};

export const DESTINATIONS = (Object.keys(DESTINATION_ICONS) as DestinationKind[]).map(kind => ({
  kind,
  title: TITLE[kind],
  icon: DESTINATION_ICONS[kind],
}));

/** The destinations a goal can choose: AI assistants only where the product offers MCP */
export function useDestinationChoices() {
  const mcp = useIsMcpPromoAvailable();
  return mcp ? DESTINATIONS : DESTINATIONS.filter(d => !isAiKind(d.kind));
}

const POPULAR_DESTINATIONS: DestinationKind[] = ['google-sheets', 'claude', 'chatgpt', 'email'];

/** What a destination can be, for a card with none chosen yet */
export function DestinationLogos({ onClick }: { onClick?: () => void }) {
  const choices = useDestinationChoices();
  const shown = choices.filter(d => POPULAR_DESTINATIONS.includes(d.kind));
  shown.sort((a, b) => POPULAR_DESTINATIONS.indexOf(a.kind) - POPULAR_DESTINATIONS.indexOf(b.kind));
  const rest = choices.filter(d => !POPULAR_DESTINATIONS.includes(d.kind));
  const Tag = onClick ? 'button' : 'span';
  return (
    <Tag
      {...(onClick && { type: 'button' as const, onClick })}
      className={cn(
        'text-muted-foreground flex items-center gap-1.5 text-sm',
        onClick && 'hover:text-foreground cursor-pointer rounded-sm'
      )}
      aria-label={`For example ${[...shown, ...rest].map(d => d.title).join(', ')}`}
    >
      {shown.map(({ kind, title, icon: Icon }) => (
        <span key={kind} title={title} className='inline-flex'>
          <Icon size={16} />
        </span>
      ))}
      {rest.length > 0 && <span title={rest.map(d => d.title).join(', ')}>+{rest.length}</span>}
    </Tag>
  );
}

export const destinationOf = (kind: DestinationKind) =>
  DESTINATIONS.find(d => d.kind === kind) ?? DESTINATIONS[0];

export function storageTitle(storage: StorageChoice) {
  if (storage.id === null) return 'New OWOX Storage';
  return storage.owox && storage.location ? `OWOX Storage · ${storage.location}` : storage.title;
}

export function DestinationIcon({ kind }: { kind: DestinationKind }) {
  const { icon: Icon } = destinationOf(kind);
  return <Icon size={20} />;
}

export function StorageIcon({ storage, size = 20 }: { storage: StorageChoice; size?: number }) {
  const { icon: Icon } = DataStorageTypeModel.getStorageInfo({
    type: storage.type,
    owoxStorage: storage.owox || undefined,
  });
  return <Icon size={size} />;
}

/** A connector's logo; Google Sheets uses the app's own icon, the one its destination shows */
export function ConnectorLogo({ logo, name }: { logo?: string | null; name?: string }) {
  if (name === GOOGLE_SHEETS_CONNECTOR_NAME) return <DestinationIcon kind='google-sheets' />;
  return logo ? <RawBase64Icon base64={logo} size={20} /> : null;
}

/** AppWizardStepSection heading with the entity icon from the sidebar */
export function EntitySectionTitle({ icon: Icon, children }: { icon: AppIcon; children: string }) {
  return (
    <h3 className='text-muted-foreground/75 flex items-center gap-1.5 text-xs font-semibold tracking-wide uppercase'>
      <Icon size={14} />
      {children}
    </h3>
  );
}

export function PipelineSlot({
  entity,
  entityIcon,
  icon,
  title,
  active,
  empty = false,
  missing = false,
  onChange,
  onClear,
  onSelect,
  hint,
  state,
}: {
  entity: string;
  entityIcon: AppIcon;
  icon?: React.ReactNode;
  title: string;
  active: boolean;
  /** Nothing chosen yet: the button reads "Choose" */
  empty?: boolean;
  /** Still to be chosen before the setup can go on */
  missing?: boolean;
  /** No button: the card only shows the choice */
  onChange?: () => void;
  /** Shows a remove button, so a choice can be undone without opening the list */
  onClear?: () => void;
  /** The whole card opens its choice */
  onSelect?: () => void;
  /** Next to the button, e.g. what can be chosen */
  hint?: React.ReactNode;
  /** In the corner unless the card can be cleared: whether it needs anything more, on hover */
  state?: SlotState;
}) {
  return (
    <AppWizardStepItem
      className={cn(
        'relative min-w-0 flex-1 flex-row items-center justify-between sm:flex-col sm:items-stretch',
        active && 'ring-primary ring-2',
        missing && 'ring-1 ring-yellow-500',
        onSelect && 'hover:ring-primary/50 cursor-pointer hover:ring-1'
      )}
      {...(onSelect && {
        role: 'button',
        tabIndex: 0,
        'aria-label': `Change ${entity.toLowerCase()}: ${title}`,
        onClick: onSelect,
        onKeyDown: (e: React.KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect();
          }
        },
      })}
    >
      <div className='flex min-w-0 flex-col gap-1.5'>
        <div className='flex items-center justify-between gap-2'>
          <EntitySectionTitle icon={entityIcon}>{entity}</EntitySectionTitle>
          {state && !onClear && <SlotStateIcon state={state} />}
          {onClear && (
            <ClearButton
              entity={entity}
              onClear={onClear}
              className='-my-1.5 hidden sm:inline-flex'
            />
          )}
        </div>
        <div className='flex items-center gap-2'>
          {icon}
          <span className='truncate text-sm font-medium'>{title}</span>
        </div>
      </div>
      <div className='flex items-center gap-1'>
        {onChange && (
          <Button variant='ghost' size='sm' className='sm:-ml-2' onClick={onChange}>
            {active ? (
              <>
                <Check className='size-4' />
                Done
              </>
            ) : empty ? (
              <>
                <Plus className='size-4' />
                Choose
              </>
            ) : (
              <>
                <Pencil className='size-4' />
                Change
              </>
            )}
          </Button>
        )}
        {hint}
        {onClear && <ClearButton entity={entity} onClear={onClear} className='sm:hidden' />}
      </div>
    </AppWizardStepItem>
  );
}

export interface SlotState {
  /** setup: chosen but still to be finished, so the card draws the eye; pending: OWOX is on it */
  kind: 'ok' | 'todo' | 'setup' | 'pending' | 'optional';
  hint: string;
}

const STATE_ICON = {
  ok: <CircleCheck className='size-4 text-green-600 dark:text-green-400' />,
  todo: <CircleAlert className='size-4 text-yellow-600 dark:text-yellow-400' />,
  setup: <CircleAlert className='size-4 text-yellow-600 dark:text-yellow-400' />,
  optional: <CircleDashed className='text-muted-foreground size-4' />,
  pending: <Loader2 className='text-muted-foreground size-4 animate-spin' />,
};

function SlotStateIcon({ state }: { state: SlotState }) {
  const [pinging, setPinging] = useState(true);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className='relative inline-flex' tabIndex={0} aria-label={state.hint}>
          {/* Five pulses draw the eye, then the icon stays still */}
          {state.kind === 'setup' && pinging && (
            <span
              className='absolute inset-0 rounded-full bg-yellow-500 opacity-50 motion-safe:animate-ping motion-reduce:hidden'
              style={{ animationIterationCount: 5 }}
              onAnimationEnd={() => {
                setPinging(false);
              }}
            />
          )}
          {STATE_ICON[state.kind]}
        </span>
      </TooltipTrigger>
      <TooltipContent side='top'>{state.hint}</TooltipContent>
    </Tooltip>
  );
}

/** In the card corner on wide cards, next to Change on phones */
function ClearButton({
  entity,
  onClear,
  className,
}: {
  entity: string;
  onClear: () => void;
  className: string;
}) {
  return (
    <Button
      variant='ghost'
      size='icon'
      className={cn('text-muted-foreground size-7 shrink-0', className)}
      aria-label={`Remove ${entity.toLowerCase()}`}
      onClick={onClear}
    >
      <X className='size-4' />
    </Button>
  );
}

export function PipelineArrow() {
  return (
    <>
      <ArrowRight className='text-muted-foreground hidden size-4 shrink-0 sm:block' />
      <ArrowDown className='text-muted-foreground size-4 shrink-0 self-center sm:hidden' />
    </>
  );
}

const FAN_WIDTH = 48;

/** Destinations stacked, each with its own curved arrow from the storage, like a diagram */
export function DestinationFan({
  children,
  footer,
}: {
  children: React.ReactNode[];
  /** Below the column, so it does not shift the centre the arrows start from */
  footer?: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState({ height: 0, ends: [] as number[] });
  useLayoutEffect(() => {
    const column = ref.current;
    if (!column) return;
    const measure = () => {
      const items = [...column.querySelectorAll<HTMLElement>(':scope > [data-fan-item]')];
      setLayout({
        height: column.offsetHeight,
        ends: items.map(item => item.offsetTop + item.offsetHeight / 2),
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(column);
    return () => {
      observer.disconnect();
    };
  }, [children.length]);
  const start = layout.height / 2;
  const w = FAN_WIDTH;
  // One destination takes the same plain arrow as the rest of the row
  const fan = children.length > 1;

  return (
    <>
      {fan ? (
        <ArrowDown className='text-muted-foreground size-4 shrink-0 self-center sm:hidden' />
      ) : (
        <PipelineArrow />
      )}
      <div
        ref={ref}
        className={cn(
          'relative flex min-w-0 flex-1 flex-col gap-2',
          // A card's 2rem padding counts on top of its equal share; the column has none,
          // so it starts from the same 2rem (plus the arrows' 3rem) to keep the cards one width
          fan ? 'sm:flex-[1_1_5rem] sm:pl-12' : 'sm:flex-[1_1_2rem]'
        )}
      >
        {fan && (
          <svg
            aria-hidden
            className='text-muted-foreground absolute top-0 left-0 hidden sm:block'
            width={w}
            height={layout.height}
            fill='none'
            stroke='currentColor'
            strokeWidth={1.33}
            strokeLinecap='round'
            strokeLinejoin='round'
          >
            {layout.ends.map(y => (
              <g key={y}>
                <path
                  d={`M0 ${String(start)} C${String(w / 2)} ${String(start)} ${String(w / 2)} ${String(y)} ${String(w - 4)} ${String(y)}`}
                />
                <path
                  d={`M${String(w - 8)} ${String(y - 4.5)} L${String(w - 3.5)} ${String(y)} L${String(w - 8)} ${String(y + 4.5)}`}
                />
              </g>
            ))}
          </svg>
        )}
        {children.map((child, i) => (
          <div key={i} data-fan-item>
            {child}
          </div>
        ))}
        {footer && (
          <div className={cn('sm:absolute sm:top-full sm:mt-2', fan && 'sm:left-12')}>{footer}</div>
        )}
      </div>
    </>
  );
}

export function StorageItem({
  storage,
  needsSetup,
  settingUp = false,
  disabled = false,
  selected,
  onClick,
}: {
  storage: StorageChoice;
  needsSetup: boolean;
  /** Setting up its access, so there is nothing to finish yet */
  settingUp?: boolean;
  /** Being created, so it cannot be chosen again */
  disabled?: boolean;
  selected: boolean;
  onClick: () => void;
}) {
  const title = storageTitle(storage);
  return (
    <AppWizardGridItem
      icon={<StorageIcon storage={storage} />}
      title={
        disabled ? (
          <span className='flex flex-wrap items-center gap-2'>
            {title}
            <StatusLabel type={StatusTypeEnum.INFO} variant='subtle'>
              Creating
            </StatusLabel>
          </span>
        ) : needsSetup ? (
          <span className='flex flex-wrap items-center gap-2'>
            {title}
            {settingUp ? (
              <StatusLabel type={StatusTypeEnum.INFO} variant='subtle'>
                Setting up
              </StatusLabel>
            ) : (
              <StatusLabel type={StatusTypeEnum.WARNING} variant='subtle'>
                Needs setup
              </StatusLabel>
            )}
          </span>
        ) : (
          title
        )
      }
      selected={selected}
      disabled={disabled}
      disabledTooltip={null}
      onClick={disabled ? undefined : onClick}
    />
  );
}

export type PipelineSlotKey = 'source' | 'storage' | 'destination';
/** A card of the goal: which choice to open, and which destination it replaces */
export interface GoalFocus {
  slot: PipelineSlotKey;
  index?: number;
}

interface SummaryProps {
  api: QuickSetupApi;
  goal: QuickSetupGoal;
  /** Clicking a card reopens the goal with that card's choice open */
  onOpen?: (focus: GoalFocus) => void;
  /** Source and destinations still set up in their own steps */
  ready?: { source: boolean; destination: (kind: DestinationKind) => boolean };
}

export const OK: SlotState = { kind: 'ok', hint: 'Ready' };
/** A storage setting up its access, which needs nothing from the user */
export const SETTING_UP: SlotState = { kind: 'pending', hint: SETTING_UP_STATUS_LABEL };
export const NO_DESTINATION: SlotState = {
  kind: 'optional',
  hint: 'Optional: add one to get the data delivered',
};
const DESTINATION_TODO: Partial<Record<DestinationKind, string>> = {
  'google-sheets': 'Sign in with Google in Destinations',
  email: 'Add the recipients in Destinations',
  slack: 'Add the channel in Destinations',
  'ms-teams': 'Add the channel in Destinations',
  'google-chat': 'Add the space in Destinations',
};

/** The chosen goal as cards */
export function PipelineSummary(props: SummaryProps) {
  return (
    <ConnectorContextProvider>
      <Summary {...props} />
    </ConnectorContextProvider>
  );
}

/** The goal's connector and storage as the project lists them; needs ConnectorContextProvider */
export function useGoalParts(api: QuickSetupApi, goal: QuickSetupGoal) {
  const { connectors, fetchAvailableConnectors } = useConnector();
  const [storage, setStorage] = useState<StorageChoice>();
  const connector = goal.sourceKind === 'connector';

  useEffect(() => {
    if (connector) void fetchAvailableConnectors();
  }, [connector, fetchAvailableConnectors]);
  useEffect(() => {
    if (!goal.storageId) return;
    let active = true;
    api.getStorage(goal.storageId).then(
      s => {
        if (active)
          setStorage({
            id: s.id,
            type: s.type,
            title: s.title,
            owox: Boolean(s.owoxStorage),
            location: s.owoxStorage?.location,
          });
      },
      () => undefined
    );
    return () => {
      active = false;
    };
  }, [api, goal.storageId]);

  return { listed: connectors.find(c => c.name === goal.connectorName), storage };
}

function Summary({ api, goal, onOpen, ready }: SummaryProps) {
  const sourceState: SlotState | undefined =
    ready &&
    (ready.source
      ? OK
      : {
          kind: 'todo',
          hint:
            goal.sourceKind === 'connector'
              ? 'Connect the account and pick the fields in Source'
              : 'Pick the table or write the SQL in Source',
        });
  const destinationState = (kind: DestinationKind): SlotState | undefined =>
    ready &&
    (ready.destination(kind) || !DESTINATION_TODO[kind]
      ? OK
      : { kind: 'todo', hint: DESTINATION_TODO[kind] });
  const select = (focus: GoalFocus) =>
    onOpen
      ? () => {
          onOpen(focus);
        }
      : undefined;
  const connector = goal.sourceKind === 'connector';
  const { listed, storage } = useGoalParts(api, goal);
  return (
    <div className='flex flex-col gap-2 sm:flex-row sm:items-center'>
      {connector ? (
        <>
          <PipelineSlot
            entity='Source'
            entityIcon={CodeIcon}
            state={sourceState}
            icon={<ConnectorLogo logo={listed?.logoBase64} name={listed?.name} />}
            title={listed?.displayName ?? goal.connectorName ?? ''}
            active={false}
            onSelect={select({ slot: 'source' })}
          />
          <PipelineArrow />
          <PipelineSlot
            entity='Storage'
            entityIcon={DatabaseIcon}
            state={ready && OK}
            icon={storage && <StorageIcon storage={storage} />}
            title={storage ? storageTitle(storage) : ''}
            active={false}
            onSelect={select({ slot: 'storage' })}
          />
        </>
      ) : (
        <PipelineSlot
          entity='Source'
          entityIcon={CodeIcon}
          state={sourceState}
          icon={storage && <StorageIcon storage={storage} />}
          title={storage ? storageTitle(storage) : ''}
          active={false}
          onSelect={select({ slot: 'source' })}
        />
      )}
      <DestinationFan>
        {goal.destinationKinds.length === 0
          ? [
              <PipelineSlot
                key='none'
                entity='Destination'
                entityIcon={ArchiveRestore}
                title='No destination'
                state={ready && NO_DESTINATION}
                active={false}
                onSelect={select({ slot: 'destination' })}
              />,
            ]
          : goal.destinationKinds.map((kind, index) => {
              const { title, icon: Icon } = destinationOf(kind);
              return (
                <PipelineSlot
                  key={kind}
                  entity='Destination'
                  entityIcon={ArchiveRestore}
                  icon={<Icon size={20} />}
                  title={title}
                  state={destinationState(kind)}
                  active={false}
                  onSelect={select({ slot: 'destination', index })}
                />
              );
            })}
      </DestinationFan>
    </div>
  );
}

const QUERIED: Record<Exclude<QuickSetupGoal['sourceKind'], 'connector'>, string> = {
  table: 'a table',
  view: 'a view',
  pattern: 'a table pattern',
  sql: 'an SQL query',
};

/** The choices made so far in the setup, as a sentence for the AI assistant */
export function setupIntent(
  goal: QuickSetupGoal,
  parts: {
    connector?: Pick<ConnectorListItem, 'displayName' | 'isCustom' | 'id'>;
    storageId?: string;
  }
): string {
  const { connector, storageId } = parts;
  const where = storageId
    ? ` Storage ${storageId}`
    : goal.owoxRegion
      ? ` a new OWOX Storage in ${goal.owoxRegion}`
      : '';
  const what =
    goal.sourceKind === 'connector'
      ? `load ${connector?.isCustom ? `custom connector ${connector.id}` : (connector?.displayName ?? 'connector')} data${where && ` into${where}`}`
      : `query ${QUERIED[goal.sourceKind]}${where && ` in${where}`}`;
  const to = DESTINATIONS.filter(d => goal.destinationKinds.includes(d.kind)).map(d => d.title);
  const uses = to.length ? ` and use it in ${to.join(', ')}` : '';
  return `I have started quick setup: I want to ${what}${uses}.`;
}

/** The AI assistant icon of the setup, whose prompt carries the choices made so far */
export function SetupAiButton({
  api,
  projectId,
  goal,
  dataMartId,
}: {
  api: QuickSetupApi;
  projectId: string;
  goal?: QuickSetupGoal;
  dataMartId?: string;
}) {
  return (
    <ConnectorContextProvider>
      {goal ? (
        <GoalAiButton api={api} projectId={projectId} goal={goal} dataMartId={dataMartId} />
      ) : (
        <AiButton prompt={buildMcpPrompt('quick_setup', { projectId })} />
      )}
    </ConnectorContextProvider>
  );
}

function GoalAiButton({
  api,
  projectId,
  goal,
  dataMartId,
}: {
  api: QuickSetupApi;
  projectId: string;
  goal: QuickSetupGoal;
  dataMartId?: string;
}) {
  const { listed, storage } = useGoalParts(api, goal);
  const intent = setupIntent(goal, { connector: listed, storageId: storage?.id ?? undefined });
  return <AiButton prompt={buildMcpPrompt('quick_setup', { projectId, dataMartId, intent })} />;
}

function AiButton({ prompt }: { prompt: string }) {
  return (
    <McpPromoCard
      variant='label'
      placement='quick_setup'
      mcpPart='setup'
      title='Set up in Claude or ChatGPT'
      prompt={prompt}
    />
  );
}
