import { isAxiosError } from 'axios';
import { cronToScheduleConfig } from '../../data-marts/scheduled-triggers/components/ScheduleConfig/cron-parser';
import { ScheduledTriggerType } from '../../data-marts/scheduled-triggers/enums';
import type { ScheduledTriggerResponseApiDto } from '../../data-marts/scheduled-triggers/model/api';
import { getScheduleDescription } from '../../data-marts/scheduled-triggers/utils/schedule-utils';
import type { QuickSetupApi } from './api';
import { RUNS_LIMIT, latestConnectorRun } from './catch-up';
import type { ResumeServerState } from './resume';
import type { IdPath, QuickSetupStore } from './state';
import type { DeliveryKind } from './types';

export const isGone = (e: unknown) =>
  isAxiosError(e) && [403, 404].includes(e.response?.status ?? 0);

/** A connector schedule the Data Mart has that this setup did not create, in words */
export function otherConnectorSchedule(
  triggers: ScheduledTriggerResponseApiDto[],
  ownIds: string[]
): string | undefined {
  const other = triggers.find(
    t => t.type === ScheduledTriggerType.CONNECTOR_RUN && !ownIds.includes(t.id)
  );
  return (
    other &&
    getScheduleDescription(
      cronToScheduleConfig(other.cronExpression, other.timeZone),
      other.isActive
    )
  );
}

export async function recheckIds(
  store: QuickSetupStore,
  api: QuickSetupApi
): Promise<ResumeServerState> {
  const server: ResumeServerState = { runs: [], reports: [] };
  const { ids, goal } = store.current();

  const check = async (path: IdPath, get: () => Promise<unknown>) => {
    try {
      await get();
    } catch (e) {
      if (isGone(e)) store.dropId(path);
    }
  };

  const storage = async (storageId: string) => {
    try {
      await api.getStorage(storageId);
    } catch (e) {
      if (!isGone(e)) return;
      if (ids.storageId === storageId) store.dropId('storageId');
      if (goal?.storageId === storageId) store.setGoal({ storageId: undefined });
    }
  };

  const dataMart = async (dataMartId: string) => {
    try {
      const dm = await api.getDataMart(dataMartId);
      server.dataMartStatus = dm.status;
      server.hasDefinition = dm.definition !== null;
    } catch (e) {
      if (isGone(e)) store.clearDataMartScope();
      return;
    }
    const [runs, reports, triggers] = await Promise.allSettled([
      api.getRuns(dataMartId, RUNS_LIMIT),
      api.listReports(dataMartId),
      api.listTriggers(dataMartId),
    ]);
    if (runs.status === 'fulfilled') {
      const run = latestConnectorRun(runs.value.runs);
      server.runs = run ? [run] : [];
    }
    if (reports.status === 'fulfilled') server.reports = reports.value;
    if (triggers.status === 'fulfilled') {
      server.connectorSchedule = otherConnectorSchedule(triggers.value, ids.triggerIds);
      const live = new Set(triggers.value.map(t => t.id));
      ids.triggerIds
        .filter(id => !live.has(id))
        .forEach(id => {
          store.dropTriggerId(id);
        });
    }
    await Promise.all(
      (Object.entries(ids.reportIds) as [DeliveryKind, string][]).map(([kind, id]) =>
        check(`reportIds.${kind}`, () => api.getReport(id))
      )
    );
  };

  await Promise.all([
    ...[...new Set([ids.storageId, goal?.storageId])].map(id => (id ? storage(id) : undefined)),
    ...Object.entries(ids.credentialIds).map(([kind, id]) =>
      check(`credentialIds.${kind}`, () => api.getCredential(id))
    ),
    ...(Object.entries(ids.destinationIds) as [DeliveryKind, string][]).map(([kind, id]) =>
      check(`destinationIds.${kind}`, () => api.getDestination(id))
    ),
    ids.dataMartId ? dataMart(ids.dataMartId) : undefined,
  ]);
  return server;
}
