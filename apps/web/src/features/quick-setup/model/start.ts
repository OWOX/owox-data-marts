import { apiErrorMessage } from '../../../app/api/extract-api-error.util';
import { TaskStatus } from '../../../shared/types/task-status.enum';
import {
  DataDestinationCredentialsType,
  DataDestinationType,
} from '../../data-destination/shared/enums';
import type { CreateDataDestinationRequestDto } from '../../data-destination/shared/services/types';
import { DataMartStatus } from '../../data-marts/shared/enums';
import {
  DestinationTypeConfigEnum,
  TemplateSourceTypeEnum,
} from '../../data-marts/reports/shared/enums';
import { ReportConditionEnum } from '../../data-marts/reports/shared/enums/report-condition.enum';
import type { CreateReportRequestDto } from '../../data-marts/reports/shared/services/types';
import { newScheduleItem } from '../../data-marts/scheduled-triggers/components/ScheduleItemsEditor/schedule-items';
import {
  ScheduledTriggerType,
  TRIGGER_CONFIG_TYPES,
} from '../../data-marts/scheduled-triggers/enums';
import type {
  CreateScheduledTriggerRequestApiDto,
  ScheduledTriggerResponseApiDto,
} from '../../data-marts/scheduled-triggers/model/api';
import {
  DataStorageHealthStatus,
  fetchAndCacheDataStorageHealthStatus,
  getCachedDataStorageHealthStatus,
  invalidateDataStorageHealthStatus,
  subscribeToDataStorageHealthStatusUpdates,
} from '../../data-storage/shared/services/data-storage-health-status.service';
import type { QuickSetupApi } from './api';
import {
  DESTINATION_TYPE,
  addressesOf,
  findReusableDestination,
  withDefaultRecipients,
} from './destination-reuse';
import { recheckIds } from './recheck';
import type { QuickSetupStore } from './state';
import {
  AI_KINDS,
  isDeliveryKind,
  type DeliveryKind,
  type DestinationKind,
  type QuickSetupGoal,
  type QuickSetupIds,
} from './types';

export type StartStep =
  | 'revalidate'
  | 'storage'
  | 'publish'
  | 'schema'
  | 'destinations'
  | 'spreadsheets'
  | 'reports'
  | 'looker'
  | 'triggers'
  | 'first-run';

export class DataMartGoneError extends Error {
  constructor() {
    super('The Data Mart of this setup no longer exists');
  }
}

export class SourceInvalidError extends Error {
  constructor(
    message: string,
    readonly code?: string
  ) {
    super(message);
  }
}

const STORAGE_ACCESS_CODES = [
  'DATA_MART_STORAGE_CONFIG_NOT_FOUND',
  'DATA_MART_STORAGE_CREDENTIALS_NOT_FOUND',
];

/** The storage has no settings or credentials to read the source with */
export const isStorageAccessError = (e: unknown) =>
  e instanceof SourceInvalidError && STORAGE_ACCESS_CODES.includes(e.code ?? '');

export class StorageNotReadyError extends Error {
  constructor(
    readonly status: DataStorageHealthStatus,
    message = 'The storage is not ready'
  ) {
    super(message);
  }
}

const SCHEMA_POLL_MS = 1000;
const SCHEMA_FINAL = new Set([TaskStatus.SUCCESS, TaskStatus.ERROR, TaskStatus.CANCELLED]);
export const PULL_KINDS: DestinationKind[] = ['looker-studio', 'excel', ...AI_KINDS];

export const TITLE: Record<DestinationKind, string> = {
  'google-sheets': 'Google Sheets',
  'looker-studio': 'Looker Studio',
  excel: 'Microsoft Excel',
  email: 'Email',
  slack: 'Slack',
  'ms-teams': 'Microsoft Teams',
  'google-chat': 'Google Chat',
  claude: 'Claude',
  chatgpt: 'ChatGPT',
};

/** A goal that has not chosen its schedules loads daily at 09:00 in the browser time zone */
export function schedulesOf(goal: QuickSetupGoal): NonNullable<QuickSetupGoal['schedules']> {
  if (goal.schedules) return goal.schedules;
  const { cron, timezone, enabled } = newScheduleItem();
  return [{ cron, timezone, enabled }];
}

export function waitForStorage(storageId: string): Promise<void> {
  invalidateDataStorageHealthStatus(storageId);
  return new Promise((resolve, reject) => {
    const settle = () => {
      const health = getCachedDataStorageHealthStatus(storageId);
      if (!health || health.status === DataStorageHealthStatus.SETTING_UP) return;
      unsubscribe();
      if (health.status === DataStorageHealthStatus.VALID) resolve();
      else reject(new StorageNotReadyError(health.status, health.errorMessage));
    };
    const unsubscribe = subscribeToDataStorageHealthStatusUpdates(settle);
    fetchAndCacheDataStorageHealthStatus(storageId);
  });
}

async function actualizeSchema(api: QuickSetupApi, dataMartId: string): Promise<void> {
  const { triggerId } = await api.createSchemaActualizeTrigger(dataMartId);
  let status = await api.getSchemaActualizeTriggerStatus(dataMartId, triggerId);
  while (!SCHEMA_FINAL.has(status)) {
    await new Promise(resolve => setTimeout(resolve, SCHEMA_POLL_MS));
    status = await api.getSchemaActualizeTriggerStatus(dataMartId, triggerId);
  }
  const response = await api.getSchemaActualizeTriggerResponse(dataMartId, triggerId);
  if (!response.success) throw new Error(response.error ?? 'Schema actualization failed');
}

function destinationBody(
  kind: DeliveryKind,
  goal: QuickSetupGoal,
  ids: QuickSetupIds
): CreateDataDestinationRequestDto {
  const title = TITLE[kind];
  if (kind === 'looker-studio') {
    return {
      title,
      type: DataDestinationType.LOOKER_STUDIO,
      credentials: { type: DataDestinationCredentialsType.LOOKER_STUDIO_CREDENTIALS },
    };
  }
  if (kind === 'google-sheets' || (kind === 'google-chat' && goal.googleChatMode === 'webhook')) {
    const reusableCredentialId = ids.credentialIds[kind === 'google-sheets' ? 'google' : kind];
    if (!reusableCredentialId) throw new Error(`${title} has no credential to create it with`);
    return {
      title,
      type: DESTINATION_TYPE[kind],
      reusableCredentialId,
    } as CreateDataDestinationRequestDto;
  }
  const to = addressesOf(kind, goal);
  if (!to?.length) throw new Error(`${title} has no address`);
  return {
    title,
    type: DESTINATION_TYPE[kind],
    credentials: { type: DataDestinationCredentialsType.EMAIL_CREDENTIALS, to },
  } as CreateDataDestinationRequestDto;
}

function reportConfig(
  kind: DeliveryKind,
  title: string,
  ids: QuickSetupIds
): CreateReportRequestDto['destinationConfig'] {
  if (kind === 'looker-studio') {
    return { type: DestinationTypeConfigEnum.LOOKER_STUDIO_CONFIG, cacheLifetime: 300 };
  }
  if (kind === 'google-sheets') {
    if (!ids.spreadsheet) throw new Error('Google Sheets has no spreadsheet');
    const { spreadsheetId, sheetId } = ids.spreadsheet;
    return { type: DestinationTypeConfigEnum.GOOGLE_SHEETS_CONFIG, spreadsheetId, sheetId };
  }
  return {
    type: DestinationTypeConfigEnum.EMAIL_CONFIG,
    reportCondition: ReportConditionEnum.ALWAYS,
    subject: title,
    templateSource: {
      type: TemplateSourceTypeEnum.CUSTOM_MESSAGE,
      config: { messageTemplate: '{{table}}' },
    },
  };
}

async function adoptReports(api: QuickSetupApi, store: QuickSetupStore, dataMartId: string) {
  const reports = await api.listReports(dataMartId);
  const { goal } = store.current();
  for (const kind of goal?.destinationKinds.filter(isDeliveryKind) ?? []) {
    const { destinationIds, reportIds, spreadsheet } = store.current().ids;
    if (reportIds[kind]) continue;
    const destinationId = destinationIds[kind];
    const report = reports.find(r =>
      destinationId
        ? r.dataDestinationAccess.id === destinationId
        : r.dataDestinationAccess.type === DESTINATION_TYPE[kind]
    );
    if (!report) continue;
    if (!destinationId) store.recordId(`destinationIds.${kind}`, report.dataDestinationAccess.id);
    store.recordId(`reportIds.${kind}`, report.id);
    const config = report.destinationConfig;
    if (!spreadsheet && config.type === DestinationTypeConfigEnum.GOOGLE_SHEETS_CONFIG) {
      store.recordSpreadsheet({ spreadsheetId: config.spreadsheetId, sheetId: config.sheetId });
    }
  }
}

/**
 * Schedules the connector run, or each report run, at these times. A kind the user already
 * scheduled outside this setup is left alone.
 */
export async function createScheduleTriggers(ctx: {
  api: QuickSetupApi;
  store: QuickSetupStore;
  dataMartId: string;
  schedules: NonNullable<QuickSetupGoal['schedules']>;
  connector: boolean;
  /** Calls fn for each report to schedule */
  each: (fn: (reportId: string) => Promise<void>) => Promise<void>;
}): Promise<void> {
  const { api, store, dataMartId, schedules, connector, each } = ctx;
  if (schedules.length === 0) return;
  const createTriggers = async (
    type: ScheduledTriggerType,
    triggerConfig: CreateScheduledTriggerRequestApiDto['triggerConfig'],
    existing: ScheduledTriggerResponseApiDto[]
  ) => {
    // A trigger this setup did not create means the user already scheduled it
    if (!existing.every(t => store.current().ids.triggerIds.includes(t.id))) return;
    for (const s of schedules) {
      if (existing.some(t => t.cronExpression === s.cron && t.timeZone === s.timezone)) continue;
      const trigger = await api.createTrigger(dataMartId, {
        type,
        cronExpression: s.cron,
        timeZone: s.timezone,
        isActive: s.enabled,
        triggerConfig,
      });
      store.addTriggerId(trigger.id);
    }
  };
  if (connector) {
    const triggers = (await api.listTriggers(dataMartId)).filter(
      t => t.type === ScheduledTriggerType.CONNECTOR_RUN
    );
    await createTriggers(ScheduledTriggerType.CONNECTOR_RUN, null, triggers);
    return;
  }
  await each(async reportId => {
    const triggers = (await api.listTriggers(dataMartId)).filter(
      t =>
        t.type === ScheduledTriggerType.REPORT_RUN &&
        t.triggerConfig &&
        'reportId' in t.triggerConfig &&
        t.triggerConfig.reportId === reportId
    );
    await createTriggers(
      ScheduledTriggerType.REPORT_RUN,
      { type: TRIGGER_CONFIG_TYPES.SCHEDULED_REPORT_RUN, reportId },
      triggers
    );
  });
}

export async function runStart(ctx: {
  api: QuickSetupApi;
  store: QuickSetupStore;
  onStep: (step: StartStep) => void;
}): Promise<{ failedKinds: DestinationKind[] }> {
  const { api, store, onStep } = ctx;
  const stored = store.current().goal;
  if (!stored) throw new Error('Quick setup has no goal');
  let projectDestinations: Awaited<ReturnType<QuickSetupApi['listDestinations']>> | undefined =
    stored.destinationKinds.includes('email') && !stored.recipients?.length
      ? await api.listDestinations()
      : undefined;
  // Recipients not confirmed in the step are only ever the user, whatever the destination holds now
  const goal =
    stored.destinationKinds.includes('email') && !stored.recipients?.length && store.email
      ? { ...stored, recipients: [store.email] }
      : withDefaultRecipients(stored, store.email, projectDestinations, store.userId);
  const ids = () => store.current().ids;
  const connector = goal.sourceKind === 'connector';
  const kinds = goal.destinationKinds.filter(isDeliveryKind);
  const pushKinds = kinds.filter(k => !PULL_KINDS.includes(k));

  onStep('revalidate');
  await recheckIds(store, api);
  const dataMartId = ids().dataMartId;
  if (!dataMartId) throw new DataMartGoneError();
  let dataMart = await api.getDataMart(dataMartId);
  if (dataMart.status === DataMartStatus.DRAFT) {
    const validation = await api.validateDefinition(dataMartId);
    if (!validation.valid) {
      throw new SourceInvalidError(
        validation.errorMessage ?? 'The source is not valid',
        validation.code
      );
    }
  }
  await adoptReports(api, store, dataMartId);

  onStep('storage');
  await waitForStorage(dataMart.storage.id);

  onStep('publish');
  if (dataMart.status === DataMartStatus.DRAFT) {
    store.setTimes({ startedAtMs: Date.now() });
    dataMart = await api.publishDataMart(dataMartId);
  } else if (!store.current().startedAtMs) {
    store.setTimes({ startedAtMs: Date.now() });
  }

  if (!connector && !dataMart.schema?.fields.length) {
    onStep('schema');
    await actualizeSchema(api, dataMartId);
  }

  const failed = new Set<DestinationKind>();
  const reasons: Partial<Record<DestinationKind, string>> = {};
  const each = async (list: DeliveryKind[], fn: (kind: DeliveryKind) => Promise<void>) => {
    for (const kind of list) {
      if (failed.has(kind)) continue;
      try {
        await fn(kind);
      } catch (e) {
        failed.add(kind);
        reasons[kind] = apiErrorMessage(e, '');
      }
    }
  };
  const idOf = (group: 'destinationIds' | 'reportIds', kind: DeliveryKind) => {
    const id = ids()[group][kind];
    if (!id) throw new Error(`${TITLE[kind]} has no ${group}`);
    return id;
  };
  const reportTitle = `Report: ${dataMart.title}`;

  onStep('destinations');
  // The Excel add-in resolves its own destination
  await each(
    kinds.filter(k => k !== 'excel'),
    async kind => {
      if (ids().destinationIds[kind]) return;
      projectDestinations ??= await api.listDestinations();
      const id =
        findReusableDestination(kind, goal, projectDestinations, store.userId)?.id ??
        (await api.createDestination(destinationBody(kind, goal, ids()))).id;
      store.recordId(`destinationIds.${kind}`, id);
    }
  );

  onStep('spreadsheets');
  await each(
    kinds.filter(k => k === 'google-sheets'),
    async kind => {
      if (ids().spreadsheet || ids().reportIds[kind]) return;
      const { spreadsheetId, sheetId, placedInRoot, sharedWithRequester } =
        await api.createGoogleSheetDocument(idOf('destinationIds', kind), {
          title: dataMart.title,
        });
      store.recordSpreadsheet({ spreadsheetId, sheetId, placedInRoot, sharedWithRequester });
    }
  );

  const createReport = async (kind: DeliveryKind) => {
    if (ids().reportIds[kind]) return;
    const dataDestinationId = idOf('destinationIds', kind);
    const reports = await api.listReports(dataMartId);
    const existing = reports.find(r => r.dataDestinationAccess.id === dataDestinationId);
    const report =
      existing ??
      (await api.createReport({
        title: reportTitle,
        dataMartId,
        dataDestinationId,
        destinationConfig: reportConfig(kind, reportTitle, ids()),
        ...(connector && pushKinds.includes(kind) ? { runAfterConnectorRun: true } : {}),
      }));
    store.recordId(`reportIds.${kind}`, report.id);
  };
  onStep('reports');
  await each(pushKinds, createReport);
  onStep('looker');
  await each(
    kinds.filter(k => k === 'looker-studio'),
    createReport
  );

  onStep('triggers');
  await createScheduleTriggers({
    api,
    store,
    dataMartId,
    schedules: schedulesOf(goal),
    connector,
    // A report that failed to set up is skipped, and one that fails here is marked failed
    each: fn => each(pushKinds, kind => fn(idOf('reportIds', kind))),
  });

  if (!connector) {
    onStep('first-run');
    await each(pushKinds, async kind => {
      const report = await api.getReport(idOf('reportIds', kind));
      if (report.lastRunAt == null) await api.runReport(report.id);
    });
  }

  const failedKinds = kinds.filter(k => failed.has(k));
  store.setFailedKinds(failedKinds, reasons);
  store.setTimes({ startCompletedAtMs: Date.now() });
  return { failedKinds };
}
