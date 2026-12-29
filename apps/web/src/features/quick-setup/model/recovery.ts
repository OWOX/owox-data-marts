import type { DataMartListItem } from '../../data-marts/list/model/types';
import { DataMartDefinitionType, DataMartStatus } from '../../data-marts/shared/enums';
import type { DataMartResponseDto } from '../../data-marts/shared/types/api';
import type { QuickSetupApi } from './api';
import { DESTINATION_TYPE } from './destination-reuse';
import type { QuickSetupStore } from './state';
import type { DeliveryKind, QuickSetupGoal } from './types';

const WINDOW_MS = 24 * 60 * 60 * 1000;
const LEGACY_PLACEHOLDER_QUERY = 'SELECT 1';

const SOURCE_KIND: Record<DataMartDefinitionType, QuickSetupGoal['sourceKind']> = {
  [DataMartDefinitionType.CONNECTOR]: 'connector',
  [DataMartDefinitionType.TABLE]: 'table',
  [DataMartDefinitionType.VIEW]: 'view',
  [DataMartDefinitionType.TABLE_PATTERN]: 'pattern',
  [DataMartDefinitionType.SQL]: 'sql',
};

const recentOwn = (items: DataMartListItem[], userId: string, nowMs: number) =>
  items
    .filter(d => d.createdByUser?.userId === userId && nowMs - d.createdAt.getTime() <= WINDOW_MS)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

const hasDelivery = (d: DataMartListItem) => d.triggersCount > 0 || d.reportsCount > 0;

export function findRecoveryCandidates(
  items: DataMartListItem[],
  userId: string,
  nowMs: number
): DataMartListItem[] {
  return recentOwn(items, userId, nowMs).filter(
    d => d.status.code === DataMartStatus.DRAFT || !hasDelivery(d)
  );
}

export function findAlreadySetUp(
  items: DataMartListItem[],
  userId: string,
  nowMs: number
): DataMartListItem[] {
  return recentOwn(items, userId, nowMs).filter(
    d => d.status.code === DataMartStatus.PUBLISHED && hasDelivery(d)
  );
}

function sourceOf(dataMart: DataMartResponseDto): Partial<QuickSetupGoal> | undefined {
  const { definitionType, definition } = dataMart;
  if (!definitionType || !definition) return undefined;
  if ('sqlQuery' in definition && definition.sqlQuery.trim() === LEGACY_PLACEHOLDER_QUERY) {
    return undefined;
  }
  return {
    sourceKind: SOURCE_KIND[definitionType],
    connectorName: 'connector' in definition ? definition.connector.source.name : undefined,
  };
}

export async function continueSetup(
  api: QuickSetupApi,
  store: QuickSetupStore,
  dataMartId: string
): Promise<void> {
  const [dataMart, reports] = await Promise.all([
    api.getDataMart(dataMartId),
    api.listReports(dataMartId),
  ]);
  store.recordId('dataMartId', dataMart.id);
  store.setAdoptedDraft();
  const source = sourceOf(dataMart);
  if (!source) return;
  const types = new Set(reports.map(r => r.dataDestinationAccess.type));
  const destinationKinds = (Object.keys(DESTINATION_TYPE) as DeliveryKind[]).filter(k =>
    types.has(DESTINATION_TYPE[k])
  );
  store.setGoal({ ...source, storageId: dataMart.storage.id, destinationKinds });
  store.setTimes({ sourceCompletedAtMs: Date.now() });
}
