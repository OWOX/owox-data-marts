/** Destinations OWOX sends the data to, each with a destination of its own */
export type DeliveryKind =
  | 'google-sheets'
  | 'looker-studio'
  | 'excel'
  | 'email'
  | 'slack'
  | 'ms-teams'
  | 'google-chat';

/** AI assistants read the Data Mart through the OWOX MCP connector, so OWOX creates nothing for them */
export const AI_KINDS = ['claude', 'chatgpt'] as const;
export type AiKind = (typeof AI_KINDS)[number];

export type DestinationKind = DeliveryKind | AiKind;

export const isAiKind = (kind: DestinationKind): kind is AiKind =>
  (AI_KINDS as readonly string[]).includes(kind);
export const isDeliveryKind = (kind: DestinationKind): kind is DeliveryKind => !isAiKind(kind);

export interface QuickSetupGoal {
  sourceKind: 'connector' | 'table' | 'view' | 'pattern' | 'sql';
  connectorName?: string;
  storageId?: string;
  owoxRegion?: string;
  destinationKinds: DestinationKind[];
  schedules?: { cron: string; timezone: string; enabled: boolean }[];
  recipients?: string[];
  channelAddresses?: Partial<Record<'slack' | 'ms-teams' | 'google-chat', string>>;
  googleChatMode?: 'webhook' | 'email';
  customSourceSettings?: boolean;
}

export interface QuickSetupIds {
  storageId?: string;
  credentialIds: Record<string, string>;
  dataMartId?: string;
  destinationIds: Partial<Record<DeliveryKind, string>>;
  spreadsheet?: {
    spreadsheetId: string;
    sheetId: number;
    placedInRoot?: boolean;
    sharedWithRequester?: boolean;
  };
  reportIds: Partial<Record<DeliveryKind, string>>;
  triggerIds: string[];
}

export interface QuickSetupState {
  goal?: QuickSetupGoal;
  ids: QuickSetupIds;
  startPressedAtMs?: number;
  startedAtMs?: number;
  startCompletedAtMs?: number;
  sourceCompletedAtMs?: number;
  destinationsCompletedAtMs?: number;
  scheduleCompletedAtMs?: number;
  failedKinds?: DestinationKind[];
  failedReasons?: Partial<Record<DestinationKind, string>>;
  terminalSeenAtMs?: Record<string, number>;
  adoptedDraft?: true;
  /** The title the wizard gave the Data Mart, so a new source renames it until the user does */
  dataMartTitle?: string;
  handoffs: Partial<Record<'looker-studio' | 'excel', true>>;
  skipRecovery?: true;
}
