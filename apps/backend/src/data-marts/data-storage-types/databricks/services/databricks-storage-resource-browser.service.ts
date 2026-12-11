import { BadRequestException, Injectable } from '@nestjs/common';
import { raceWithTimeout } from '../../../../common/utils/promise.util';
import { DataStorage } from '../../../entities/data-storage.entity';
import { isDatabricksCredentials } from '../../data-storage-credentials.guards';
import type { DataStorageCredentials } from '../../data-storage-credentials.type';
import { DataStorageCredentialsResolver } from '../../data-storage-credentials-resolver.service';
import { DataStorageType } from '../../enums/data-storage-type.enum';
import type {
  IStorageResourceBrowserProvider,
  StorageWarehouse,
} from '../../interfaces/storage-resource-browser.interface';
import {
  DATABRICKS_WORKSPACE_HOST_MESSAGE,
  isDatabricksWorkspaceHost,
} from '../schemas/databricks-config.schema';

const MAX_PAGES = 20;
const PAGE_TIMEOUT_MS = 30_000;

interface WarehousesPage {
  warehouses?: { id: string; name: string; state?: string; odbc_params?: { path?: string } }[];
  next_page_token?: string;
}

@Injectable()
export class DatabricksStorageResourceBrowser implements IStorageResourceBrowserProvider {
  readonly type = DataStorageType.DATABRICKS;

  constructor(private readonly credentialsResolver: DataStorageCredentialsResolver) {}

  async listWarehouses(
    storage: DataStorage,
    host?: string,
    givenCredentials?: DataStorageCredentials
  ): Promise<StorageWarehouse[]> {
    const workspaceHost = host ?? (storage.config as { host?: string } | undefined)?.host;
    // The token goes to this host, so check it before the credentials are even resolved.
    if (!workspaceHost || !isDatabricksWorkspaceHost(workspaceHost)) {
      throw new BadRequestException(DATABRICKS_WORKSPACE_HOST_MESSAGE);
    }
    const credentials = givenCredentials ?? (await this.credentialsResolver.resolve(storage));
    if (!isDatabricksCredentials(credentials)) {
      throw new BadRequestException('Databricks credentials are not properly configured');
    }

    const warehouses: StorageWarehouse[] = [];
    let pageToken: string | undefined;
    for (let i = 0; i < MAX_PAGES; i++) {
      const page = await this.fetchPage(workspaceHost, credentials.token, pageToken);
      for (const w of page.warehouses ?? []) {
        const httpPath = w.odbc_params?.path;
        if (!httpPath || w.state === 'DELETING' || w.state === 'DELETED') continue;
        warehouses.push({ id: w.id, name: w.name, httpPath });
      }
      pageToken = page.next_page_token || undefined;
      if (!pageToken) break;
    }
    return warehouses.sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    );
  }

  private async fetchPage(
    host: string,
    token: string,
    pageToken?: string
  ): Promise<WarehousesPage> {
    const url = new URL(`https://${host}/api/2.0/sql/warehouses`);
    if (pageToken) url.searchParams.set('page_token', pageToken);
    let response: Response;
    try {
      response = await raceWithTimeout(
        fetch(url.toString(), {
          headers: { Authorization: `Bearer ${token}` },
          // The token must not follow a redirect to another host.
          redirect: 'error',
        }),
        PAGE_TIMEOUT_MS,
        'Databricks SQL warehouses'
      );
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Timed out after')) throw error;
      // A fetch error can quote the Authorization header, so its text is never passed on.
      throw new Error(
        `Databricks did not answer${
          error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : '.'
        }`
      );
    }
    if (!response.ok) {
      const body = (await response.json().catch(() => undefined)) as
        | { message?: string }
        | undefined;
      // A plain Error: a status or code property would be mapped to an HTTP answer by the caller.
      throw new Error(
        `Databricks answered ${String(response.status)}: ${body?.message ?? response.statusText}`
      );
    }
    return (await response.json()) as WarehousesPage;
  }
}
