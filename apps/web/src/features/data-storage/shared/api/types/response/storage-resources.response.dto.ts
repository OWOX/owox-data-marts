export interface StorageNamespaceNodeDto {
  id: string;
  label?: string;
  /** Shown instead of the id. Fully qualified names keep the id. */
  displayName?: string;
  /** Set when the project comes from the Service Account key. */
  source?: 'service_account_key';
}

export interface StorageLocationCountDto {
  location: string;
  datasetCount: number;
}

export interface StorageLocationSummaryDto {
  locations: StorageLocationCountDto[];
  suggestedLocation?: string;
}

export interface StorageResourceLeafDto {
  id: string;
  /** Parent group identifier (dataset, schema, …) */
  groupId: string;
  type: 'TABLE' | 'VIEW';
  fullyQualifiedName: string;
  /** Where the resource's data lives (BigQuery dataset location, e.g. `US`, `europe-west1`). */
  location?: string;
  /**
   * True when the resource lives outside the location the storage runs queries in, so a
   * data mart on this storage cannot read it. Absent when either location is unknown.
   */
  locationMismatch?: boolean;
}

/**
 * Filter accepted by the storage-resources listing API.
 *
 * - `TABLE`         — concrete tables only (no views, no wildcard rollups).
 * - `VIEW`          — concrete views only.
 * - `TABLE_PATTERN` — wildcard rollups for sharded tables (e.g. `events_*`).
 *                    Backend returns one entry per `(group, prefix)` whose
 *                    `fullyQualifiedName` already contains the `*` wildcard.
 *
 * When omitted the response combines: views + non-sharded tables + wildcard rollups
 * (the individual shards are folded into their wildcard).
 */
export type StorageResourceFilter = 'TABLE' | 'VIEW' | 'TABLE_PATTERN';

export interface StorageWarehouseDto {
  id: string;
  name: string;
  httpPath: string;
}

export interface ListStorageResourcesResponseDto {
  namespaces?: StorageNamespaceNodeDto[];
  resources?: StorageResourceLeafDto[];
  locations?: StorageLocationCountDto[];
  suggestedLocation?: string;
  warehouses?: StorageWarehouseDto[];
}
