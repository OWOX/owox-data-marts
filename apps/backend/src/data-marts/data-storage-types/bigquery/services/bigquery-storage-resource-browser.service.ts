import { BigQuery } from '@google-cloud/bigquery';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { JWT, OAuth2Client } from 'google-auth-library';
import { google } from 'googleapis';
import { raceWithTimeout } from '../../../../common/utils/promise.util';
import { DataStorage } from '../../../entities/data-storage.entity';
import { isBigQueryManagedCredentials } from '../../data-storage-credentials.guards';
import type { DataStorageCredentials } from '../../data-storage-credentials.type';
import { DataStorageCredentialsResolver } from '../../data-storage-credentials-resolver.service';
import { DataStorageType } from '../../enums/data-storage-type.enum';
import type {
  IStorageResourceBrowserProvider,
  StorageLocationSummary,
  StorageResourceFilter,
  StorageResourceLeaf,
  StorageResourceNode,
} from '../../interfaces/storage-resource-browser.interface';
import {
  BIGQUERY_AUTODETECT_LOCATION,
  BigQueryConfigSchema,
} from '../schemas/bigquery-config.schema';
import {
  BIGQUERY_OAUTH_TYPE,
  BigQueryCredentials,
  BigQueryOAuthCredentialsSchema,
  BigQueryServiceAccountCredentialsSchema,
} from '../schemas/bigquery-credentials.schema';
import { flagLocationMismatches } from './bigquery-resource-location.util';
import { applyResourceFilter, type RawTableListing } from './bigquery-sharded-tables.util';

// Page size and result cap keep latency bounded on accounts with many datasets/tables.
const GBQ_LIST_PAGE_SIZE = 500;
const GBQ_LIST_RESULT_CAP = 2000;
// Time budget for reading the dataset pages of one project.
const GBQ_DATASETS_LIST_BUDGET_MS = 30_000;
// Concurrency cap for per-dataset table listing when enumerating a whole project.
const GBQ_PROJECT_FANOUT_CONCURRENCY = 8;
// Overall time budget for listing all tables/views in a project, across every dataset.
const GBQ_PROJECT_TABLES_BUDGET_MS = 75_000;
// Per-dataset timeout inside the fanout — one slow dataset must not stall the whole batch.
const GBQ_PROJECT_TABLES_PER_DATASET_TIMEOUT_MS = 20_000;
// Bounds for the potentially slow bigquery.projects.list REST call.
const GBQ_PROJECTS_PAGE_SIZE = 100;
const GBQ_PROJECTS_PAGE_TIMEOUT_MS = 15_000;
const GBQ_PROJECTS_OVERALL_BUDGET_MS = 45_000;
const GBQ_PROJECTS_MAX_PAGES = 10;
const GBQ_PROJECTS_RESULT_CAP = 1000;
// Share of the datasets with a location that one location needs to be suggested.
const LOCATION_SUGGESTION_THRESHOLD = 0.95;

interface GbqProjectListing {
  id: string;
  friendlyName?: string;
  source?: 'service_account_key';
}

interface GbqDatasetListing {
  id: string;
  location?: string;
}

/**
 * Raw table descriptor used internally by the listing helpers.
 * Re-exported as {@link RawTableListing} from the sharded-tables util for testability.
 */
type GbqTableListing = RawTableListing;

/**
 * Internal filter used by {@link BigQueryStorageResourceBrowser.listTablesInProject}.
 * Note: this is the SDK-level filter (matches the underlying BigQuery `type` field) and
 * therefore does not include `TABLE_PATTERN` — the wildcard rollup is computed after
 * the listing call returns, in {@link applyResourceFilter}.
 */
type GbqTableTypeFilter = 'TABLE' | 'VIEW';

interface BigQueryClients {
  bigQuery: BigQuery;
  authClient: JWT | OAuth2Client;
  location?: string;
  /** Set for an OWOX Storage: browsing never leaves this project and dataset. */
  managed?: { projectId: string; datasetId: string };
  /** Shown when listing projects yields nothing: the saved project, else the key's project. */
  fallbackProject?: GbqProjectListing;
}

/**
 * Singleton provider that implements resource browsing (namespace / leaf listing)
 * for Google BigQuery storages.
 *
 * All listing logic lives here; {@link BigQueryApiAdapter} is kept focused on
 * query execution.  The service is stateless — it resolves credentials and
 * creates ephemeral BigQuery clients on every call.
 */
@Injectable()
export class BigQueryStorageResourceBrowser implements IStorageResourceBrowserProvider {
  readonly type: DataStorageType = DataStorageType.GOOGLE_BIGQUERY;

  protected readonly logger = new Logger(BigQueryStorageResourceBrowser.name);

  constructor(protected readonly credentialsResolver: DataStorageCredentialsResolver) {}

  // ── IStorageResourceBrowserProvider ───────────────────────────────────────

  async listNamespaces(
    storage: DataStorage,
    credentials?: DataStorageCredentials
  ): Promise<StorageResourceNode[]> {
    const clients = await this.createClients(storage, credentials);
    if (clients.managed) return [{ id: clients.managed.projectId, displayName: 'OWOX Storage' }];
    const projects = await this.listProjects(clients, clients.fallbackProject);
    return projects.map(p => ({ id: p.id, label: p.friendlyName, source: p.source }));
  }

  async listLocations(
    storage: DataStorage,
    namespaceId: string,
    credentials?: DataStorageCredentials
  ): Promise<StorageLocationSummary> {
    const clients = await this.createClients(storage, credentials);
    // The managed project holds the datasets of every OWOX Storage: never list them.
    if (clients.managed) {
      throw new BadRequestException('Location suggestion is not supported for OWOX Storage.');
    }
    const { datasets, incomplete } = await raceWithTimeout(
      this.listDatasets(clients, namespaceId),
      GBQ_PROJECTS_OVERALL_BUDGET_MS,
      `listLocations ${namespaceId}`
    );
    const counts = new Map<string, number>();
    for (const { location } of datasets) {
      if (location) counts.set(location, (counts.get(location) ?? 0) + 1);
    }
    const locations = [...counts]
      .map(([location, datasetCount]) => ({ location, datasetCount }))
      .sort((a, b) => b.datasetCount - a.datasetCount);
    const withLocation = locations.reduce((sum, l) => sum + l.datasetCount, 0);
    const top = locations[0];
    // An incomplete listing counts only some datasets, so it must not suggest a location.
    return !incomplete && top && top.datasetCount / withLocation >= LOCATION_SUGGESTION_THRESHOLD
      ? { locations, suggestedLocation: top.location }
      : { locations };
  }

  async listLeafResources(
    storage: DataStorage,
    namespaceId: string,
    filter?: StorageResourceFilter
  ): Promise<StorageResourceLeaf[]> {
    const clients = await this.createClients(storage);
    // Always pull both tables and views so the wildcard rollup can group by dataset
    // regardless of the caller filter. The filter is applied as a post-step.
    // A managed storage lists only its own dataset, whatever namespace is asked for.
    const rawTables = clients.managed
      ? await this.listManagedTables(clients, clients.managed)
      : await this.listTablesInProject(clients, namespaceId);
    this.logger.debug?.(
      `listLeafResources(${namespaceId}, ${filter ?? 'unfiltered'}): ` +
        `${rawTables.length} raw rows from BQ`
    );
    const result = flagLocationMismatches(
      applyResourceFilter(rawTables, namespaceId, filter),
      clients.location
    );
    this.logger.debug?.(
      `listLeafResources(${namespaceId}, ${filter ?? 'unfiltered'}): ` +
        `${result.length} leaves after wildcard collapsing`
    );
    return result;
  }

  // ── Client creation ────────────────────────────────────────────────────────

  protected async createClients(
    storage: DataStorage,
    givenCredentials?: DataStorageCredentials
  ): Promise<BigQueryClients> {
    // A Storage that is not saved yet has no project, so the config is read partially.
    const config = BigQueryConfigSchema.partial().parse(storage.config ?? {});
    const resolved = givenCredentials ?? (await this.credentialsResolver.resolve(storage));
    const autodetect = !config.location || config.location === BIGQUERY_AUTODETECT_LOCATION;
    if (isBigQueryManagedCredentials(resolved)) {
      if (!config.projectId) throw new Error('Managed BigQuery storage has no project');
      const authClient = resolved.authClient;
      const bigQuery = new BigQuery({
        projectId: config.projectId,
        authClient,
        ...(autodetect ? {} : { location: config.location }),
      });
      return {
        bigQuery,
        authClient,
        location: autodetect ? undefined : config.location,
        managed: { projectId: config.projectId, datasetId: resolved.datasetId },
      };
    }
    const saParsed = BigQueryServiceAccountCredentialsSchema.safeParse(resolved);
    const oauthParsed = BigQueryOAuthCredentialsSchema.safeParse(resolved);
    if (!saParsed.success && !oauthParsed.success) {
      throw new Error('Google BigQuery credentials are not properly configured');
    }
    const credentials: BigQueryCredentials = saParsed.success ? saParsed.data : oauthParsed.data!;

    const authClient: JWT | OAuth2Client =
      credentials.type === BIGQUERY_OAUTH_TYPE
        ? credentials.oauth2Client
        : new JWT({
            email: credentials.client_email,
            key: credentials.private_key,
            scopes: [
              'https://www.googleapis.com/auth/bigquery',
              'https://www.googleapis.com/auth/drive.readonly',
            ],
          });

    const bigQuery = new BigQuery({
      projectId: config.projectId,
      authClient,
      ...(autodetect ? {} : { location: config.location }),
    });

    const keyProject: GbqProjectListing | undefined = saParsed.success
      ? { id: saParsed.data.project_id, source: 'service_account_key' }
      : undefined;
    // A selected Credential never falls back to the saved project, which it may not reach.
    const fallbackProject = givenCredentials
      ? keyProject
      : config.projectId
        ? { id: config.projectId }
        : keyProject;
    return {
      bigQuery,
      authClient,
      location: autodetect ? undefined : config.location,
      fallbackProject,
    };
  }

  // ── Listing helpers ────────────────────────────────────────────────────────

  /**
   * Lists GCP projects visible to the credentials.
   *
   * Guarded by per-page timeouts, an overall time budget, and a result cap —
   * `projects.list` is very slow for OAuth users with many visible GCP projects.
   *
   * Falls back to the given project (saved, else the Service Account key's) when listing
   * returns nothing or fails. Without a fallback, a failure before the first project is rethrown.
   */
  private async listProjects(
    { authClient }: BigQueryClients,
    fallback?: GbqProjectListing
  ): Promise<GbqProjectListing[]> {
    const bq = google.bigquery({ version: 'v2', auth: authClient });
    const results: GbqProjectListing[] = [];
    const seen = new Set<string>();
    const startedAt = Date.now();
    let pageToken: string | undefined;

    try {
      for (let page = 0; page < GBQ_PROJECTS_MAX_PAGES; page++) {
        const elapsed = Date.now() - startedAt;
        if (elapsed >= GBQ_PROJECTS_OVERALL_BUDGET_MS) {
          this.logger.warn(
            `listProjects: overall budget (${GBQ_PROJECTS_OVERALL_BUDGET_MS}ms) exceeded after ${elapsed}ms, returning ${results.length} projects`
          );
          break;
        }
        const remainingBudget = GBQ_PROJECTS_OVERALL_BUDGET_MS - elapsed;
        const pageTimeout = Math.min(GBQ_PROJECTS_PAGE_TIMEOUT_MS, remainingBudget);

        const pageRequest = bq.projects.list(
          {
            maxResults: GBQ_PROJECTS_PAGE_SIZE,
            pageToken,
            fields: 'projects(id,friendlyName,projectReference/projectId),nextPageToken',
          },
          { timeout: pageTimeout }
        );
        const { data } = await raceWithTimeout(
          pageRequest,
          pageTimeout,
          `bigquery.projects.list page ${String(page)}`
        );

        for (const project of data.projects ?? []) {
          const id = project.id ?? project.projectReference?.projectId ?? '';
          if (!id || seen.has(id)) continue;
          seen.add(id);
          results.push({ id, friendlyName: project.friendlyName ?? undefined });
          if (results.length >= GBQ_PROJECTS_RESULT_CAP) break;
        }

        if (results.length >= GBQ_PROJECTS_RESULT_CAP) {
          this.logger.warn(
            `listProjects: reached cap of ${GBQ_PROJECTS_RESULT_CAP} projects, truncating`
          );
          break;
        }

        pageToken = data.nextPageToken ?? undefined;
        if (!pageToken) break;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `listProjects: failed after ${Date.now() - startedAt}ms (${results.length} projects collected): ${message}`
      );
      if (!fallback && results.length === 0) throw error;
    }

    if (results.length === 0 && fallback) {
      this.logger.log(`listProjects: returning project "${fallback.id}" as a fallback`);
      return [fallback];
    }

    return results;
  }

  /** Pages by hand: the paginator turns auto-paging off whenever `maxResults` is set. */
  private async listDatasets(
    clients: BigQueryClients,
    projectId: string
  ): Promise<{ datasets: GbqDatasetListing[]; incomplete: boolean }> {
    const bq = this.cloneForProject(clients, projectId);
    const startedAt = Date.now();
    const datasets: GbqDatasetListing[] = [];
    let pageToken: string | undefined;
    let incomplete = false;
    do {
      if (Date.now() - startedAt >= GBQ_DATASETS_LIST_BUDGET_MS) {
        incomplete = true;
        break;
      }
      const [page, nextQuery] = await bq.getDatasets({
        autoPaginate: false,
        maxResults: GBQ_LIST_PAGE_SIZE,
        pageToken,
      });
      for (const dataset of page) {
        const metadata = (dataset.metadata ?? {}) as {
          location?: string;
          datasetReference?: { datasetId?: string };
        };
        const id = dataset.id ?? metadata.datasetReference?.datasetId ?? '';
        // Only the API row is trusted: `dataset.location` falls back to the client's own
        // location (the storage's) when the row has none, which would hide a mismatch.
        if (id) datasets.push({ id, location: metadata.location });
      }
      pageToken = (nextQuery as { pageToken?: string } | null | undefined)?.pageToken;
      if (pageToken && datasets.length >= GBQ_LIST_RESULT_CAP) incomplete = true;
    } while (pageToken && !incomplete);
    // Short pages can pass the cap on the last page, with no token left.
    if (datasets.length > GBQ_LIST_RESULT_CAP) incomplete = true;
    return { datasets: datasets.slice(0, GBQ_LIST_RESULT_CAP), incomplete };
  }

  private async listTables(
    clients: BigQueryClients,
    projectId: string,
    { id: datasetId, location }: GbqDatasetListing
  ): Promise<GbqTableListing[]> {
    const bq = this.cloneForProject(clients, projectId);
    const [tables] = await bq
      .dataset(datasetId, { projectId })
      .getTables({ autoPaginate: true, maxResults: GBQ_LIST_PAGE_SIZE });
    return tables
      .slice(0, GBQ_LIST_RESULT_CAP)
      .map(table => {
        const metadata = (table.metadata ?? {}) as {
          type?: string;
          tableReference?: { tableId?: string };
        };
        const id = table.id ?? metadata.tableReference?.tableId ?? '';
        const rawType = metadata.type;
        const type: 'TABLE' | 'VIEW' =
          rawType === 'VIEW' || rawType === 'MATERIALIZED_VIEW' ? 'VIEW' : 'TABLE';
        return {
          id,
          datasetId,
          type,
          fullyQualifiedName: `${projectId}.${datasetId}.${id}`,
          location,
        };
      })
      .filter(table => table.id);
  }

  private async listManagedTables(
    clients: BigQueryClients,
    { projectId, datasetId }: { projectId: string; datasetId: string }
  ): Promise<GbqTableListing[]> {
    // The project holds the datasets of every OWOX Storage: read only this one.
    const [metadata] = await this.cloneForProject(clients, projectId)
      .dataset(datasetId, { projectId })
      .getMetadata();
    const location = (metadata as { location?: string } | undefined)?.location;
    return this.listTables(clients, projectId, { id: datasetId, location });
  }

  private async listTablesInProject(
    clients: BigQueryClients,
    projectId: string,
    filter?: GbqTableTypeFilter
  ): Promise<GbqTableListing[]> {
    const startedAt = Date.now();
    const { datasets } = await this.listDatasets(clients, projectId);
    if (datasets.length === 0) return [];

    const results: GbqTableListing[] = [];
    for (let i = 0; i < datasets.length; i += GBQ_PROJECT_FANOUT_CONCURRENCY) {
      if (results.length >= GBQ_LIST_RESULT_CAP) break;
      const elapsed = Date.now() - startedAt;
      if (elapsed >= GBQ_PROJECT_TABLES_BUDGET_MS) {
        this.logger.warn(
          `listTablesInProject(${projectId}): budget (${GBQ_PROJECT_TABLES_BUDGET_MS}ms) exceeded after ${elapsed}ms; returning ${results.length} of ${datasets.length} datasets' worth`
        );
        break;
      }
      const batch = datasets.slice(i, i + GBQ_PROJECT_FANOUT_CONCURRENCY);
      const settled = await Promise.allSettled(
        batch.map(dataset =>
          raceWithTimeout(
            this.listTables(clients, projectId, dataset),
            GBQ_PROJECT_TABLES_PER_DATASET_TIMEOUT_MS,
            `listTables ${projectId}.${dataset.id}`
          )
        )
      );
      for (const outcome of settled) {
        if (outcome.status === 'fulfilled') {
          for (const table of outcome.value) {
            if (filter && table.type !== filter) continue;
            results.push(table);
            if (results.length >= GBQ_LIST_RESULT_CAP) break;
          }
        } else {
          this.logger.warn(
            `Failed to list tables for a dataset in ${projectId}: ${
              outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason)
            }`
          );
        }
      }
    }
    return results;
  }

  private cloneForProject({ authClient, location }: BigQueryClients, projectId: string): BigQuery {
    const config: { projectId: string; authClient: JWT | OAuth2Client; location?: string } = {
      projectId,
      authClient,
    };
    if (location) {
      config.location = location;
    }
    return new BigQuery(config);
  }
}
