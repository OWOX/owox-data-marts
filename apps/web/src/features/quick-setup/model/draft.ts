import { buildTargetFqn, type TargetParts } from '../../connectors/shared/utils/target-defaults';
import { DataMartStatus } from '../../data-marts/shared/enums';
import type { UpdateDataMartDefinitionRequestDto } from '../../data-marts/shared/types/api';
import type { DataStorageType } from '../../data-storage/shared/model/types/data-storage-type.enum';
import type { QuickSetupApi } from './api';
import { isGone } from './recheck';
import { SourceInvalidError } from './start';
import type { QuickSetupStore } from './state';
import type { DestinationKind, QuickSetupGoal } from './types';

export const DEFAULT_TITLE = 'New Data Mart';

export type GoalChange = 'keep' | 'update' | 'update-new-config-id' | 'recreate' | 'blocked';

export function applyGoalChange(
  prev: QuickSetupGoal,
  next: QuickSetupGoal,
  ctx: { hasDraft: boolean; started: boolean; storageReady: boolean }
): GoalChange {
  if (!ctx.hasDraft) return 'keep';
  const storageChanged = prev.storageId !== next.storageId;
  const kindChanged = prev.sourceKind !== next.sourceKind;
  const connectorChanged = prev.connectorName !== next.connectorName;
  if (!storageChanged && !kindChanged && !connectorChanged) return 'keep';
  if (ctx.started) return 'blocked';
  const wasConnector = prev.sourceKind === 'connector';
  if (storageChanged || wasConnector !== (next.sourceKind === 'connector')) return 'recreate';
  if (wasConnector) return 'update-new-config-id';
  return ctx.storageReady ? 'update' : 'blocked';
}

export async function ensureDraft(api: QuickSetupApi, store: QuickSetupStore): Promise<string> {
  const { ids, goal } = store.current();
  if (ids.dataMartId) {
    try {
      await api.getDataMart(ids.dataMartId);
      return ids.dataMartId;
    } catch (e) {
      if (!isGone(e)) throw e;
      store.clearDataMartScope();
    }
  }
  if (!goal?.storageId) throw new Error('Quick setup has no storage');
  const { id } = await api.createDataMart({ title: DEFAULT_TITLE, storageId: goal.storageId });
  store.recordId('dataMartId', id);
  return id;
}

export async function planGoalChange(
  api: QuickSetupApi,
  store: QuickSetupStore,
  next: QuickSetupGoal,
  storageReady: boolean
): Promise<GoalChange> {
  const { goal, ids } = store.current();
  if (!ids.dataMartId) return 'keep';
  let dataMart: Awaited<ReturnType<QuickSetupApi['getDataMart']>>;
  try {
    dataMart = await api.getDataMart(ids.dataMartId);
  } catch (e) {
    if (!isGone(e)) throw e;
    store.clearDataMartScope();
    return 'keep';
  }
  const prev = goal ?? { ...next, storageId: dataMart.storage.id };
  const started = dataMart.status === DataMartStatus.PUBLISHED;
  return applyGoalChange(prev, next, { hasDraft: true, started, storageReady });
}

export async function executeGoalChange(
  api: QuickSetupApi,
  store: QuickSetupStore,
  next: QuickSetupGoal,
  change: Exclude<GoalChange, 'blocked'>
): Promise<void> {
  const { dataMartId } = store.current().ids;
  if (change === 'recreate' && dataMartId) {
    await api.deleteDataMart(dataMartId).catch((e: unknown) => {
      if (!isGone(e)) throw e;
    });
    store.clearDataMartScope();
  }
  const prev = store.current().goal;
  const keepsCustom = change === 'update' || (change === 'keep' && store.current().ids.dataMartId);
  store.setGoal(keepsCustom ? next : { ...next, customSourceSettings: undefined });
  if (change === 'update' || change === 'update-new-config-id') {
    store.setTimes({ sourceCompletedAtMs: undefined });
  }
  if (!prev) return;
  if (!sameKinds(prev.destinationKinds, next.destinationKinds)) {
    store.setTimes({ destinationsCompletedAtMs: undefined, scheduleCompletedAtMs: undefined });
  } else if (prev.sourceKind !== next.sourceKind) {
    store.setTimes({ scheduleCompletedAtMs: undefined });
  }
}

const sameKinds = (a: DestinationKind[], b: DestinationKind[]) =>
  a.length === b.length && a.every(k => b.includes(k));

export async function freeTarget(
  api: QuickSetupApi,
  dataMartId: string,
  parts: TargetParts,
  storageType: DataStorageType
): Promise<TargetParts & { fullyQualifiedName: string }> {
  for (let n = 1; ; n++) {
    const candidate = {
      ...parts,
      tableName: n === 1 ? parts.tableName : `${parts.tableName}_${String(n)}`,
    };
    const fullyQualifiedName = buildTargetFqn(candidate, storageType);
    const { conflict } = await api.getConnectorTargetConflict(dataMartId, fullyQualifiedName);
    if (!conflict) return { ...candidate, fullyQualifiedName };
  }
}

export async function saveSource(
  api: QuickSetupApi,
  store: QuickSetupStore,
  dataMartId: string,
  body: UpdateDataMartDefinitionRequestDto,
  title: string,
  onSaved?: () => void
): Promise<void> {
  const dataMart = await api.updateDataMartDefinition(dataMartId, body);
  onSaved?.();
  if (dataMart.title === DEFAULT_TITLE || dataMart.title === store.current().dataMartTitle) {
    if (dataMart.title !== title) await api.updateDataMartTitle(dataMartId, title);
    store.setDataMartTitle(title);
  }
  const validation = await api.validateDefinition(dataMartId);
  if (!validation.valid) {
    throw new SourceInvalidError(
      validation.errorMessage ?? 'The source is not valid',
      validation.code
    );
  }
  store.setTimes({ sourceCompletedAtMs: Date.now() });
}
