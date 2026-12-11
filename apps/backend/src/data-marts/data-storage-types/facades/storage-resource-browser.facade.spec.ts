import { BadRequestException } from '@nestjs/common';
import type { DataStorage } from '../../entities/data-storage.entity';
import { DataStorageType } from '../enums/data-storage-type.enum';
import { StorageResourceBrowserFacade } from './storage-resource-browser.facade';

describe('StorageResourceBrowserFacade', () => {
  const storage = { type: DataStorageType.AWS_ATHENA } as DataStorage;
  const message = 'Resource browsing is not supported for storage type: AWS_ATHENA';
  const facade = new StorageResourceBrowserFacade({
    tryResolve: jest.fn().mockResolvedValue({ type: storage.type, listLocations: jest.fn() }),
  } as never);

  it('gives the old error when a provider has no listNamespaces', async () => {
    await expect(facade.listNamespaces(storage)).rejects.toThrow(new BadRequestException(message));
  });

  it('gives the old error when a provider has no listLeafResources', async () => {
    await expect(facade.listLeafResources(storage, 'ns')).rejects.toThrow(
      new BadRequestException(message)
    );
  });

  it('listWarehouses refuses a type without a warehouse browser', async () => {
    const bigQuery = { type: DataStorageType.GOOGLE_BIGQUERY } as DataStorage;
    await expect(facade.listWarehouses(bigQuery)).rejects.toThrow(
      new BadRequestException(
        'Warehouse listing is not supported for storage type: GOOGLE_BIGQUERY'
      )
    );
  });
});
