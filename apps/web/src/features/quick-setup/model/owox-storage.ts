import type { OwoxStorageLocation } from '../../data-storage/shared/api/types/response/data-storage.response.dto';
import type { QuickSetupApi } from './api';
import type { QuickSetupStore } from './state';

export const owoxLocationFor = (timeZone: string): OwoxStorageLocation =>
  timeZone.startsWith('Europe/') ? 'EU' : 'US';

/** Creates OWOX Storage, or adopts the one in that location when Create says it exists */
export async function createOwoxStorage(
  api: QuickSetupApi,
  store: QuickSetupStore,
  location: OwoxStorageLocation
): Promise<string> {
  try {
    const created = await api.createOwoxStorage({ title: 'OWOX Storage', location });
    store.recordId('storageId', created.id);
    return created.id;
  } catch (e) {
    const listed = (await api.listStorages()).find(s => s.owoxStorage?.location === location);
    if (!listed) throw e;
    store.recordId('storageId', listed.id);
    return listed.id;
  }
}
