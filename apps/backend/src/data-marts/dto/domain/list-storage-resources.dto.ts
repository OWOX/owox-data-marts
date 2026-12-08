import type {
  StorageLocationCount,
  StorageResourceLeaf,
  StorageResourceNode,
} from '../../data-storage-types/interfaces/storage-resource-browser.interface';

export interface ListStorageResourcesDto {
  namespaces?: StorageResourceNode[];
  resources?: StorageResourceLeaf[];
  locations?: StorageLocationCount[];
  suggestedLocation?: string;
}
