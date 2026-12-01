import { Injectable, Logger } from '@nestjs/common';
import { ManagedStorage } from '../entities/managed-storage.entity';
import { ManagedStorageService } from './managed-storage.service';
import { OwoxStorageIdentity } from './owox-storage-identity.service';
import { OwoxStorageSettingUpException } from './owox-storage.exceptions';
import { describeGoogleError } from './engine/bigquery-managed-storage.engine';

// Google applies IAM changes in up to 7 minutes; a create or a restore sets `modifiedAt`.
export const OWOX_STORAGE_SETUP_WINDOW_MS = 10 * 60_000;
const READY_WAITS_MS = [5_000, 10_000, 15_000];
const LAST_WAIT_MS = 30_000;

const generationOf = (managed: ManagedStorage) => managed.modifiedAt.getTime().toString();

/**
 * Integrated Backend gives the grants of a new storage at once, but IAM applies them in seconds
 * to minutes. Until then ODM cannot use the storage's account.
 */
@Injectable()
export class OwoxStorageReadinessService {
  private readonly logger = new Logger(OwoxStorageReadinessService.name);
  // Per record generation: a restore recreates the account and is checked again.
  private readonly passed = new Set<string>();

  // Replaceable in tests.
  now = () => Date.now();
  sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

  constructor(
    private readonly identity: OwoxStorageIdentity,
    private readonly managedStorages: ManagedStorageService
  ) {}

  /**
   * Throws OwoxStorageSettingUpException while IAM still refuses the account of a new storage.
   * Other errors are left to the caller's own access, which reports them as before.
   */
  async assertReady(managed: ManagedStorage): Promise<void> {
    if (!this.mustCheck(managed)) return;
    let ready: boolean;
    try {
      ready = await this.check(managed);
    } catch (error) {
      this.logCheckFailure(managed, error);
      return;
    }
    if (!ready) throw new OwoxStorageSettingUpException();
  }

  /**
   * For runs: waits until ODM can use the account, or the setup window ends. Calls `onWaiting`
   * once, before the first wait.
   */
  async waitUntilReady(
    storageId: string,
    shouldStop: () => boolean = () => false,
    onWaiting: () => void = () => undefined
  ): Promise<void> {
    const managed = await this.managedStorages.findByStorageId(storageId);
    if (!managed || !this.mustCheck(managed)) return;
    for (let attempt = 0; this.mustCheck(managed); attempt++) {
      try {
        if (await this.check(managed)) return;
      } catch (error) {
        // Not an IAM refusal: the run goes on and reports its own error.
        this.logCheckFailure(managed, error);
        return;
      }
      if (shouldStop()) return;
      if (attempt === 0) onWaiting();
      await this.sleep(READY_WAITS_MS[attempt] ?? LAST_WAIT_MS);
    }
    if (!this.passed.has(`${managed.storageId}:${generationOf(managed)}`)) {
      this.logger.warn(
        `OWOX Storage ${managed.datasetId}: access is not ready after the setup window`
      );
    }
  }

  // Google's message can name the account and the project: log the code and status only.
  private logCheckFailure(managed: ManagedStorage, error: unknown): void {
    this.logger.warn(
      `OWOX Storage ${managed.datasetId}: access check failed${describeGoogleError(error)}`
    );
  }

  private mustCheck(managed: ManagedStorage): boolean {
    return (
      this.now() - managed.modifiedAt.getTime() < OWOX_STORAGE_SETUP_WINDOW_MS &&
      !this.passed.has(`${managed.storageId}:${generationOf(managed)}`)
    );
  }

  /** True when ODM can use the account; false while IAM refuses it (403, 404). */
  private async check(managed: ManagedStorage): Promise<boolean> {
    const { serviceAccountEmail, processProjectId, location, storageId } = managed;
    const generation = generationOf(managed);
    try {
      const client = await this.identity.impersonate(serviceAccountEmail, generation, storageId);
      await client.getAccessToken();
      // roles/bigquery.jobUser in the process project is a second grant that can apply later.
      const bigQuery = await this.identity.bigQueryAs(
        serviceAccountEmail,
        processProjectId,
        location,
        generation
      );
      await bigQuery.createQueryJob({ query: 'SELECT 1', dryRun: true });
    } catch (error) {
      const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown };
      const refused = status ?? code;
      if (refused === 403 || refused === 404) return false;
      throw error;
    }
    this.passed.add(`${storageId}:${generation}`);
    return true;
  }
}
