import type {
  StorageLocationCount,
  StorageResourceLeaf,
  StorageResourceNode,
  StorageWarehouse,
} from '../../data-storage-types/interfaces/storage-resource-browser.interface';

export interface ListStorageResourcesDto {
  namespaces?: StorageResourceNode[];
  resources?: StorageResourceLeaf[];
  locations?: StorageLocationCount[];
  suggestedLocation?: string;
  warehouses?: StorageWarehouse[];
}
