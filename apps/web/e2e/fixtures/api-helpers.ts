import { type APIRequestContext, type Page, expect } from '@playwright/test';
import { resolve } from 'path';
import { randomUUID } from 'crypto';
import { createRequire } from 'module';

/**
 * Deletes all rows from all non-system tables in the SQLite DB.
 * Prevents data leakage between spec files that causes flaky tests.
 */
export function resetDatabase(): void {
  const dbPath = process.env.SQLITE_DB_PATH;
  if (!dbPath) return; // skip if no DB path (e.g. :memory:)

  const absPath = resolve(dbPath);
  const esmRequire = createRequire(import.meta.url);
  const Database = esmRequire('better-sqlite3');

  let db;
  try {
    db = new Database(absPath);
  } catch {
    return; // DB file doesn't exist yet
  }

  try {
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name != 'migrations'"
      )
      .all() as { name: string }[];

    db.pragma('foreign_keys = OFF');
    for (const { name } of tables) {
      db.prepare(`DELETE FROM "${name}"`).run();
    }
    db.pragma('foreign_keys = ON');
  } finally {
    db.close();
  }
}

function openTestDatabase() {
  const dbPath = process.env.SQLITE_DB_PATH;
  if (!dbPath) throw new Error('SQLITE_DB_PATH not set — cannot seed the test database');

  const esmRequire = createRequire(import.meta.url);
  const Database = esmRequire('better-sqlite3');
  return new Database(resolve(dbPath));
}

/**
 * Seeds storage config and a dummy credential directly in the SQLite DB.
 * Required for CONNECTOR definitions — the update-storage API validates
 * against real cloud services, so we bypass it by writing to the DB file.
 */
function seedStorageConfig(storageId: string): void {
  const db = openTestDatabase();

  try {
    const credentialId = randomUUID();
    db.prepare(
      `INSERT INTO data_storage_credentials (id, projectId, type, credentials, createdAt, modifiedAt)
       VALUES (?, '0', 'google_service_account', '{"type":"test-credentials"}', datetime('now'), datetime('now'))`
    ).run(credentialId);
    db.prepare(`UPDATE data_storage SET config = ?, credentialId = ? WHERE id = ?`).run(
      JSON.stringify({ projectId: 'test-project', dataset: 'test_dataset' }),
      credentialId,
      storageId
    );
  } finally {
    db.close();
  }
}

/**
 * Field statuses are server-owned: the save keeps every native field it cannot verify against
 * the storage DISCONNECTED, and the e2e storage has no warehouse, so the schema is seeded with
 * the statuses given before it is saved through the API.
 */
function seedDataMartSchema(dataMartId: string, schema: Record<string, unknown>): void {
  const db = openTestDatabase();

  try {
    db.prepare(`UPDATE data_mart SET schema = ? WHERE id = ?`).run(
      JSON.stringify(schema),
      dataMartId
    );
  } finally {
    db.close();
  }
}

/**
 * Adds the token that the API needs to the direct API calls of a spec. The app's own requests do
 * not get it, so a request that the app sends without its token still fails.
 */
export function sendApiToken(request: APIRequestContext): void {
  const send = request.fetch.bind(request);
  request.fetch = (url, options) =>
    send(url, {
      ...options,
      headers: { 'x-owox-authorization': 'Bearer accessToken', ...options?.headers },
    });
}

export class ApiHelpers {
  constructor(private page: Page) {
    sendApiToken(page.request);
  }

  /**
   * Seeds storage config and credential directly in the SQLite DB.
   * Call after createStorage() when the storage will be used for CONNECTOR definitions.
   */
  seedStorageConfig(storageId: string): void {
    seedStorageConfig(storageId);
  }

  async createStorage(type = 'GOOGLE_BIGQUERY'): Promise<{ id: string }> {
    const res = await this.page.request.post('/api/data-storages', {
      data: { type },
    });
    expect(res.ok()).toBeTruthy();
    return res.json();
  }

  async createDataMart(storageId: string, title?: string): Promise<{ id: string }> {
    const res = await this.page.request.post('/api/data-marts', {
      data: { title: title ?? `E2E DataMart ${Date.now()}`, storageId },
    });
    expect(res.ok()).toBeTruthy();
    return res.json();
  }

  async setDefinition(dataMartId: string, sqlQuery = 'SELECT 1 AS test_column'): Promise<void> {
    const res = await this.page.request.put(`/api/data-marts/${dataMartId}/definition`, {
      data: { definitionType: 'SQL', definition: { sqlQuery } },
    });
    expect(res.ok()).toBeTruthy();
  }

  /**
   * Seeds the output schema with the statuses given, then saves it through the API so calculated
   * fields get the real save. `fields` is the storage-specific field list — BigQuery's shape here,
   * matching the `bigquery-data-mart-schema` type the default test storage uses.
   */
  async setSchema(dataMartId: string, fields: Record<string, unknown>[]): Promise<void> {
    const schema = { type: 'bigquery-data-mart-schema', fields };
    seedDataMartSchema(dataMartId, schema);
    const res = await this.page.request.put(`/api/data-marts/${dataMartId}/schema`, {
      data: { schema },
    });
    expect(res.ok()).toBeTruthy();
  }

  /**
   * Joins `targetDataMartId` onto `sourceDataMartId` under `targetAlias`. Both must live in the
   * same storage, and the target must be PUBLISHED before its fields reach the blendable schema.
   */
  async createRelationship(
    sourceDataMartId: string,
    targetDataMartId: string,
    targetAlias: string,
    joinConditions: { sourceFieldName: string; targetFieldName: string }[] = [
      { sourceFieldName: 'id', targetFieldName: 'id' },
    ]
  ): Promise<{ id: string }> {
    const res = await this.page.request.post(`/api/data-marts/${sourceDataMartId}/relationships`, {
      data: { targetDataMartId, targetAlias, joinConditions },
    });
    expect(res.ok()).toBeTruthy();
    return res.json();
  }

  async publish(dataMartId: string): Promise<void> {
    const res = await this.page.request.put(`/api/data-marts/${dataMartId}/publish`);
    expect(res.ok()).toBeTruthy();
  }

  /**
   * Composite: creates a storage, data mart, sets definition, and publishes.
   * Mirrors the backend setupPublishedDataMart pattern.
   */
  async createPublishedDataMart(
    title?: string
  ): Promise<{ storage: { id: string }; datamart: { id: string } }> {
    const storage = await this.createStorage();
    const datamart = await this.createDataMart(storage.id, title);
    await this.setDefinition(datamart.id);
    await this.publish(datamart.id);
    return { storage, datamart };
  }

  /**
   * Sets a Bank of Canada connector definition on a datamart via the
   * PUT /api/data-marts/{id}/definition endpoint.
   */
  async setConnectorDefinition(dataMartId: string): Promise<void> {
    const res = await this.page.request.put(`/api/data-marts/${dataMartId}/definition`, {
      data: {
        definitionType: 'CONNECTOR',
        definition: {
          connector: {
            source: {
              name: 'BankOfCanada',
              configuration: [{ ReimportLookbackWindow: 2 }],
              node: 'observations/group',
              fields: ['date', 'label', 'rate'],
            },
            storage: {
              fullyQualifiedName: 'test_dataset.bank_of_canada_rates',
            },
          },
        },
      },
    });
    expect(res.ok()).toBeTruthy();
  }

  /**
   * Composite: creates a storage, data mart, sets a connector definition,
   * and publishes. Returns a published connector-type datamart suitable
   * for manual run tests.
   */
  async createPublishedConnectorDataMart(
    title?: string
  ): Promise<{ storage: { id: string }; datamart: { id: string } }> {
    const storage = await this.createStorage();
    // Seed config + credentials directly in DB — the update-storage API
    // validates against real cloud services which is not possible in tests.
    seedStorageConfig(storage.id);
    const datamart = await this.createDataMart(storage.id, title);
    await this.setConnectorDefinition(datamart.id);
    await this.publish(datamart.id);
    // Cancel auto-run triggered by publish so tests can trigger their own manual runs.
    await this.cancelActiveRuns(datamart.id);
    return { storage, datamart };
  }

  /**
   * Cancels any PENDING/RUNNING runs for a data mart.
   * PublishDataMartService now auto-runs connector DMs on publish (fire-and-forget).
   * This prevents "Connector is already running" errors in tests that trigger manual runs.
   */
  async cancelActiveRuns(dataMartId: string): Promise<void> {
    // Brief delay to let the fire-and-forget create the run record
    await new Promise(resolve => setTimeout(resolve, 100));
    const res = await this.page.request.get(`/api/data-marts/${dataMartId}/runs`);
    if (!res.ok()) return;
    const body = await res.json();
    for (const run of (body.runs ?? []) as { id: string; status: string }[]) {
      if (run.status === 'PENDING' || run.status === 'RUNNING') {
        await this.page.request.post(`/api/data-marts/${dataMartId}/runs/${run.id}/cancel`);
      }
    }
  }

  /**
   * Returns the credential payload required by the backend for the given
   * destination type. EMAIL, MS_TEAMS and GOOGLE_CHAT use email credentials
   * (a Chat webhook is a Credential, created separately); LOOKER_STUDIO has its
   * own; GOOGLE_SHEETS requires a Credential and is left undefined here.
   */
  private getCredentialsForType(type: string): Record<string, unknown> | undefined {
    switch (type) {
      case 'LOOKER_STUDIO':
        return { type: 'looker-studio-credentials' };
      case 'EMAIL':
        return { type: 'email-credentials', to: ['test@example.com'] };
      case 'MS_TEAMS':
        return { type: 'email-credentials', to: ['test-teams@example.com'] };
      case 'GOOGLE_CHAT':
        return { type: 'email-credentials', to: ['test-chat@example.com'] };
      default:
        return undefined;
    }
  }

  async createDestination(
    type = 'LOOKER_STUDIO',
    title?: string,
    credentials?: Record<string, unknown>
  ): Promise<{ id: string }> {
    const res = await this.page.request.post('/api/data-destinations', {
      data: {
        title: title ?? `E2E Destination ${Date.now()}`,
        type,
        credentials: credentials ?? this.getCredentialsForType(type),
      },
    });
    expect(res.ok()).toBeTruthy();
    return res.json();
  }

  async deleteDestination(id: string): Promise<void> {
    const res = await this.page.request.delete(`/api/data-destinations/${id}`);
    expect(res.ok()).toBeTruthy();
  }

  async setStorageAvailability(
    id: string,
    availableForUse: boolean,
    availableForMaintenance: boolean
  ): Promise<void> {
    const res = await this.page.request.put(`/api/data-storages/${id}/availability`, {
      data: { availableForUse, availableForMaintenance },
    });
    expect(res.status()).toBe(204);
  }

  async setDestinationAvailability(
    id: string,
    availableForUse: boolean,
    availableForMaintenance: boolean
  ): Promise<void> {
    const res = await this.page.request.put(`/api/data-destinations/${id}/availability`, {
      data: { availableForUse, availableForMaintenance },
    });
    expect(res.status()).toBe(204);
  }

  async setDataMartAvailability(
    id: string,
    availableForReporting: boolean,
    availableForMaintenance: boolean
  ): Promise<void> {
    const res = await this.page.request.put(`/api/data-marts/${id}/availability`, {
      data: { availableForReporting, availableForMaintenance },
    });
    expect(res.status()).toBe(204);
  }

  async createReport(
    dataMartId: string,
    dataDestinationId: string,
    title?: string
  ): Promise<{ id: string }> {
    const res = await this.page.request.post('/api/reports', {
      data: {
        title: title ?? `E2E Report ${Date.now()}`,
        dataMartId,
        dataDestinationId,
        destinationConfig: { type: 'looker-studio-config', cacheLifetime: 3600 },
      },
    });
    expect(res.ok()).toBeTruthy();
    return res.json();
  }

  async createTrigger(dataMartId: string): Promise<{ id: string }> {
    const res = await this.page.request.post(`/api/data-marts/${dataMartId}/scheduled-triggers`, {
      data: {
        type: 'CONNECTOR_RUN',
        cronExpression: '0 9 * * *',
        timeZone: 'UTC',
        isActive: true,
      },
    });
    expect(res.ok()).toBeTruthy();
    return res.json();
  }

  async updateDefinition(
    dataMartId: string,
    definitionType: string,
    definition: Record<string, unknown>
  ): Promise<{ ok: boolean; status: number; body: unknown }> {
    const res = await this.page.request.put(`/api/data-marts/${dataMartId}/definition`, {
      data: { definitionType, definition },
    });
    return { ok: res.ok(), status: res.status(), body: await res.json().catch(() => null) };
  }

  async getDataMart(dataMartId: string): Promise<{
    definitionType: string | null;
    definition: Record<string, unknown> | null;
  }> {
    const res = await this.page.request.get(`/api/data-marts/${dataMartId}`);
    expect(res.ok()).toBeTruthy();
    return res.json();
  }

  /**
   * Composite: creates a destination and a report linked to a data mart.
   * Mirrors the backend setupReportPrerequisites pattern.
   */
  async setupDestinationWithReport(
    dataMartId: string
  ): Promise<{ destinationId: string; reportId: string }> {
    const dest = await this.createDestination();
    const report = await this.createReport(dataMartId, dest.id);
    return { destinationId: dest.id, reportId: report.id };
  }
}
