import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { TableMetadata } from '@google-cloud/bigquery';
import { castError, runWithConcurrency } from '@owox/internal-helpers';
import { randomBytes } from 'crypto';
import { OwoxStorageIdentity } from '../owox-storage-identity.service';
import { OwoxStorageProvisioningException } from '../owox-storage.exceptions';
import type { OwoxStorageLocation } from '../owox-storage-settings';
import {
  type IbProvisionedStorage,
  OwoxStorageProvisioningClient,
} from './owox-storage-provisioning.client';
import type {
  ManagedStorageEngine,
  ManagedTable,
  ProvisionedManagedStorage,
} from './managed-storage-engine';

// A storage usually holds a handful of tables; this caps the metadata reads in flight.
const TABLE_METADATA_CONCURRENCY = 8;

type GoogleError = {
  code?: number | string;
  errors?: { reason?: string }[];
  response?: { data?: { error?: { status?: string } } };
};

/** HTTP code and Google status/reason only: messages can carry emails and project ids. */
export function describeGoogleError(error: unknown): string {
  const e = (error ?? {}) as GoogleError;
  const status = e.response?.data?.error?.status ?? e.errors?.[0]?.reason;
  return ` (code ${e.code ?? 'unknown'}${status ? `, ${status}` : ''})`;
}

/**
 * Integrated Backend creates and deletes the datasets and gives them to the service account of
 * the project, one for its storages in US and EU; ODM runs the customer's work as that account.
 */
@Injectable()
export class BigQueryManagedStorageEngine implements ManagedStorageEngine {
  private readonly logger = new Logger(BigQueryManagedStorageEngine.name);

  // Replaceable in tests.
  newShortId = () => randomBytes(6).toString('hex');

  constructor(
    private readonly client: OwoxStorageProvisioningClient,
    private readonly identity: OwoxStorageIdentity
  ) {}

  async provision(input: {
    projectId: string;
    location: OwoxStorageLocation;
  }): Promise<ProvisionedManagedStorage> {
    // The location in the name keeps the storages of one project apart in the console.
    const datasetId = `owox_${input.location.toLowerCase()}_${this.newShortId()}`;
    let created: IbProvisionedStorage;
    try {
      created = await this.client.provision(input.projectId, datasetId, input.location);
    } catch (error) {
      this.logger.error(
        `OWOX Storage ${datasetId} provisioning failed (${castError(error).message})`
      );
      // The call may have created a dataset before it failed.
      try {
        await this.client.deprovision(input.projectId, datasetId);
      } catch (undoError) {
        this.logger.error(
          `OWOX Storage ${datasetId} undo failed (${castError(undoError).message})`
        );
      }
      const exception = new OwoxStorageProvisioningException();
      exception.cause = error;
      throw exception;
    }
    // IAM applies the new grants later: OwoxStorageReadinessService reports that state.
    return { engine: 'bigquery', projectId: input.projectId, ...created };
  }

  async restore(
    target: ProvisionedManagedStorage,
    projectId: string,
    leftovers: boolean
  ): Promise<void> {
    const { datasetId, serviceAccountEmail } = target;
    // The deletion took the account's grants away: start with a new token.
    this.identity.forget(serviceAccountEmail);
    try {
      // A deletion that failed half-way can leave a dataset without its account: start clean.
      if (leftovers) await this.client.deprovision(projectId, datasetId);
      const restored = await this.client.provision(projectId, datasetId, target.location);
      if (restored.serviceAccountEmail !== serviceAccountEmail) {
        // Every run impersonates the stored account; a different one would fail them all.
        throw new Error(`OWOX Storage ${datasetId} restore returned another service account`);
      }
      if (restored.processProjectId !== target.processProjectId) {
        // Every run starts its jobs in the stored process project.
        throw new Error(`OWOX Storage ${datasetId} restore returned another process project`);
      }
      if (restored.gcpProjectId !== target.gcpProjectId) {
        // Every table name of the storage names the stored datasets project.
        throw new Error(`OWOX Storage ${datasetId} restore returned another datasets project`);
      }
    } catch (error) {
      this.logger.error(`OWOX Storage ${datasetId} restore failed (${castError(error).message})`);
      throw error;
    }
  }

  async deprovision(target: ProvisionedManagedStorage): Promise<void> {
    this.identity.forget(target.serviceAccountEmail);
    await this.client.deprovision(target.projectId, target.datasetId);
  }

  async listTables(target: ProvisionedManagedStorage): Promise<ManagedTable[]> {
    // ODM's own identity, metadata calls only: it may not read table data, and no job runs.
    const [tables] = await this.identity
      .bigQuery(target.gcpProjectId, target.location)
      .dataset(target.datasetId)
      .getTables();
    const listed = await runWithConcurrency(tables, TABLE_METADATA_CONCURRENCY, async table => {
      // The list carries no size; a view has none.
      const [metadata] = await table.getMetadata();
      const { numBytes, numRows } = metadata as TableMetadata;
      return {
        name: table.id ?? '',
        sizeBytes: Number(numBytes ?? 0),
        rowCount: Number(numRows ?? 0),
      };
    });
    return listed.sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  async dropTable(
    target: ProvisionedManagedStorage,
    tableName: string,
    generation?: string
  ): Promise<void> {
    // Only a name the dataset itself lists reaches the delete call.
    const listed = (await this.listTables(target)).some(table => table.name === tableName);
    if (!listed) {
      throw new NotFoundException(`Table ${tableName} was not found in this OWOX Storage.`);
    }
    const bigQuery = await this.identity.bigQueryAs(
      target.serviceAccountEmail,
      target.gcpProjectId,
      target.location,
      generation
    );
    await bigQuery.dataset(target.datasetId).table(tableName).delete();
  }
}
