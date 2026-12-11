/**
 * Generic contract for browsing resources in a data storage.
 *
 * Terminology is storage-agnostic:
 *  - namespace  = top-level container  (BigQuery project, Snowflake database, Databricks catalog …)
 *  - group      = second-level grouping (BigQuery dataset, Snowflake schema …) — carried as
 *                 `groupId` on every StorageResourceLeaf so the UI can cluster leaves without
 *                 a separate fetch
 *  - leaf       = selectable end resource (table or view)
 */

import type { TypedComponent } from '../../../common/resolver/typed-component.resolver';
import type { DataStorageType } from '../enums/data-storage-type.enum';
import type { DataStorage } from '../../entities/data-storage.entity';
import type { DataStorageCredentials } from '../data-storage-credentials.type';

export interface StorageResourceNode {
  id: string;
  /** Human-friendly name when it differs from the id (e.g. GBQ project friendlyName). */
  label?: string;
  /** Shown instead of the id. Fully qualified names keep the id. */
  displayName?: string;
  /** Set when the id comes from the Service Account key, not from a project listing. */
  source?: 'service_account_key';
}

export interface StorageResourceLeaf extends StorageResourceNode {
  /** Parent group identifier (dataset, schema, …). */
  groupId: string;
  type: 'TABLE' | 'VIEW';
  /** Fully qualified reference ready to be pasted into the Data Mart definition field. */
  fullyQualifiedName: string;
  /** Where the resource's data lives (e.g. BigQuery dataset location `US`, `europe-west1`). */
  location?: string;
  /**
   * True when {@link location} differs from the location the storage runs queries in, so a
   * data mart on this storage cannot read the resource. Omitted when either location is
   * unknown — for example, when the storage auto-detects its location.
   */
  locationMismatch?: boolean;
}

export interface StorageLocationCount {
  location: string;
  datasetCount: number;
}

export interface StorageLocationSummary {
  /** Dataset counts per location, the most common first. */
  locations: StorageLocationCount[];
  /** The dominant location, when nearly all datasets with a location share it. */
  suggestedLocation?: string;
}

export interface StorageWarehouse {
  id: string;
  name: string;
  httpPath: string;
}

/**
 * Resource filter accepted by {@link IStorageResourceBrowserProvider.listLeafResources}.
 *
 * - `TABLE`         — concrete tables only (no views, no wildcard rollups).
 * - `VIEW`          — concrete views only.
 * - `TABLE_PATTERN` — wildcard rollups for sharded tables (e.g. BigQuery date-suffixed
 *                    `events_YYYYMMDD` shards collapsed into a single `events_*` entry).
 *                    No individual shards or non-sharded tables are included.
 *
 * When omitted, the result combines: all views, all non-sharded tables, and the wildcard
 * rollups for sharded tables (the individual shards are folded into their wildcard).
 */
export type StorageResourceFilter = 'TABLE' | 'VIEW' | 'TABLE_PATTERN';

/**
 * Capability interface for singleton provider services that support resource browsing.
 * Extends {@link TypedComponent} so instances can be registered with {@link TypeResolver}.
 *
 * Each implementation receives the full {@link DataStorage} entity on every call so that
 * it can resolve credentials and config at call time (the service itself is stateless).
 */
export interface IStorageResourceBrowserProvider extends TypedComponent<DataStorageType> {
  /**
   * Returns all top-level containers visible with the storage credentials.
   * For BigQuery these are GCP projects; for Snowflake these are databases; etc.
   *
   * @param credentials  Optional credentials to use instead of the storage's saved ones.
   */
  listNamespaces?(
    storage: DataStorage,
    credentials?: DataStorageCredentials
  ): Promise<StorageResourceNode[]>;

  /**
   * Suggests a location for a namespace.
   * BigQuery: counts the datasets per location and suggests the dominant one.
   * Athena: the namespace is the Output Bucket, and the result is the Region of that bucket.
   * Optional: only providers with locations implement it.
   */
  listLocations?(
    storage: DataStorage,
    namespaceId: string,
    credentials?: DataStorageCredentials
  ): Promise<StorageLocationSummary>;

  /**
   * Returns all leaf resources (tables / views) within the given namespace, as a flat
   * array enriched with `groupId` for client-side grouping.
   *
   * @param storage      The data storage entity (provides credentials and config).
   * @param namespaceId  Top-level container identifier returned by {@link listNamespaces}.
   * @param filter       Optional type filter — omit to return both tables and views.
   */
  listLeafResources?(
    storage: DataStorage,
    namespaceId: string,
    filter?: StorageResourceFilter
  ): Promise<StorageResourceLeaf[]>;

  /**
   * Lists the SQL warehouses of a workspace (Databricks).
   *
   * @param host         Workspace host to list from; the saved `config.host` when omitted.
   * @param credentials  Optional credentials to use instead of the storage's saved ones.
   */
  listWarehouses?(
    storage: DataStorage,
    host?: string,
    credentials?: DataStorageCredentials
  ): Promise<StorageWarehouse[]>;
}
