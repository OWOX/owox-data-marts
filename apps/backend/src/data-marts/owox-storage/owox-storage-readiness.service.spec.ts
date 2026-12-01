import { Logger } from '@nestjs/common';
import type { ManagedStorage } from '../entities/managed-storage.entity';
import type { ManagedStorageService } from './managed-storage.service';
import type { OwoxStorageIdentity } from './owox-storage-identity.service';
import {
  OWOX_STORAGE_SETUP_WINDOW_MS,
  OwoxStorageReadinessService,
} from './owox-storage-readiness.service';
import { OwoxStorageSettingUpException } from './owox-storage.exceptions';

const EMAIL = 'owox-st-abcdef012345@owox-storage-sa.iam.gserviceaccount.com';
const CREATED_AT = Date.parse('2026-11-30T13:16:00Z');
const MINUTE = 60_000;

const record = (modifiedAt = CREATED_AT): ManagedStorage =>
  ({
    storageId: 'storage-1',
    serviceAccountEmail: EMAIL,
    processProjectId: 'owox-process',
    location: 'US',
    datasetId: 'owox_us_abcdef012345',
    modifiedAt: new Date(modifiedAt),
  }) as ManagedStorage;

/** What google-auth-library throws when IAM refuses the token; its message names the account. */
const googleError = (status: number) =>
  Object.assign(new Error(`unable to impersonate ${EMAIL}`), { status, code: status });

function setup(stored: ManagedStorage | null = record()) {
  const getAccessToken = jest.fn().mockResolvedValue({ token: 'token' });
  const createQueryJob = jest.fn().mockResolvedValue([{}]);
  const identity = {
    impersonate: jest.fn(() => Promise.resolve({ getAccessToken })),
    bigQueryAs: jest.fn(() => Promise.resolve({ createQueryJob })),
  };
  const managedStorages = { findByStorageId: jest.fn().mockResolvedValue(stored) };
  const service = new OwoxStorageReadinessService(
    identity as unknown as OwoxStorageIdentity,
    managedStorages as unknown as ManagedStorageService
  );
  let now = CREATED_AT + MINUTE;
  service.now = () => now;
  const sleep = jest.fn((ms: number) => {
    now += ms;
    return Promise.resolve();
  });
  service.sleep = sleep;
  return {
    service,
    identity,
    getAccessToken,
    createQueryJob,
    sleep,
    setNow: (t: number) => (now = t),
  };
}

describe('OwoxStorageReadinessService', () => {
  afterEach(() => jest.restoreAllMocks());

  describe('assertReady', () => {
    it('does nothing outside the setup window', async () => {
      const { service, identity, setNow } = setup();
      setNow(CREATED_AT + OWOX_STORAGE_SETUP_WINDOW_MS + MINUTE);

      await service.assertReady(record());

      expect(identity.impersonate).not.toHaveBeenCalled();
    });

    it('throws OwoxStorageSettingUpException on 403 in the window', async () => {
      const { service, getAccessToken } = setup();
      getAccessToken.mockRejectedValue(googleError(403));

      const error = await service.assertReady(record()).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(OwoxStorageSettingUpException);
      expect((error as Error).message).toBe(
        'This OWOX Storage is still setting up access. This usually takes 1 to 5 minutes after it is created or restored. Try again in a minute.'
      );
    });

    it('throws on 404 from the dry run in the window', async () => {
      const { service, identity, createQueryJob } = setup();
      createQueryJob.mockRejectedValue(googleError(404));

      await expect(service.assertReady(record())).rejects.toBeInstanceOf(
        OwoxStorageSettingUpException
      );
      expect(identity.bigQueryAs).toHaveBeenCalledWith(
        EMAIL,
        'owox-process',
        'US',
        String(CREATED_AT)
      );
      expect(createQueryJob).toHaveBeenCalledWith({ query: 'SELECT 1', dryRun: true });
    });

    it('leaves other errors to the caller and logs only their code', async () => {
      const { service, getAccessToken } = setup();
      getAccessToken.mockRejectedValue(
        Object.assign(new Error(`internal error for ${EMAIL} in owox-process`), { code: 500 })
      );
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

      await expect(service.assertReady(record())).resolves.toBeUndefined();

      const logged = warn.mock.calls.flat().join(' ');
      expect(logged).toContain('owox_us_abcdef012345');
      expect(logged).toContain('code 500');
      expect(logged).not.toContain(EMAIL);
      expect(logged).not.toContain('owox-process');
    });

    it('checks a storage once per generation on a pod', async () => {
      const { service, identity, getAccessToken } = setup();

      await service.assertReady(record());
      await service.assertReady(record());
      expect(getAccessToken).toHaveBeenCalledTimes(1);
      expect(identity.impersonate).toHaveBeenCalledWith(EMAIL, String(CREATED_AT), 'storage-1');

      // A restore changes the record, so the recreated account is checked again.
      await service.assertReady(record(CREATED_AT + 30_000));
      expect(getAccessToken).toHaveBeenCalledTimes(2);
    });
  });

  describe('waitUntilReady', () => {
    it('waits until the check passes', async () => {
      const { service, getAccessToken, sleep } = setup();
      getAccessToken
        .mockRejectedValueOnce(googleError(403))
        .mockRejectedValueOnce(googleError(403))
        .mockResolvedValue({ token: 'token' });

      await service.waitUntilReady('storage-1');

      expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([5_000, 10_000]);
      expect(getAccessToken).toHaveBeenCalledTimes(3);
    });

    it('reports once that it waits, before its first wait', async () => {
      const { service, getAccessToken, sleep } = setup();
      getAccessToken
        .mockRejectedValueOnce(googleError(403))
        .mockRejectedValueOnce(googleError(403))
        .mockResolvedValue({ token: 'token' });
      const onWaiting = jest.fn();

      await service.waitUntilReady('storage-1', () => false, onWaiting);

      expect(onWaiting).toHaveBeenCalledTimes(1);
      expect(onWaiting.mock.invocationCallOrder[0]).toBeLessThan(sleep.mock.invocationCallOrder[0]);
    });

    it('does not report a wait when the access is ready at once', async () => {
      const { service } = setup();
      const onWaiting = jest.fn();

      await service.waitUntilReady('storage-1', () => false, onWaiting);

      expect(onWaiting).not.toHaveBeenCalled();
    });

    it('returns when the window ends and logs without the email', async () => {
      const { service, getAccessToken, sleep } = setup();
      getAccessToken.mockRejectedValue(googleError(403));
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

      await service.waitUntilReady('storage-1');

      const waited = sleep.mock.calls.reduce((sum, [ms]) => sum + ms, 0);
      expect(MINUTE + waited).toBeGreaterThanOrEqual(OWOX_STORAGE_SETUP_WINDOW_MS);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls.flat().join(' ')).toContain('owox_us_abcdef012345');
      expect(warn.mock.calls.flat().join(' ')).not.toContain(EMAIL);
    });

    it('does nothing and logs nothing outside the setup window', async () => {
      const { service, identity, setNow } = setup();
      setNow(CREATED_AT + OWOX_STORAGE_SETUP_WINDOW_MS + MINUTE);
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

      await service.waitUntilReady('storage-1');

      expect(identity.impersonate).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it('treats a dry-run refusal that has only a code as not ready', async () => {
      const { service, createQueryJob, sleep } = setup();
      // BigQuery's ApiError carries a numeric `code` and no `status`.
      createQueryJob
        .mockRejectedValueOnce(Object.assign(new Error('Access Denied'), { code: 403 }))
        .mockResolvedValue([{}]);

      await service.waitUntilReady('storage-1');

      expect(sleep).toHaveBeenCalledTimes(1);
      expect(createQueryJob).toHaveBeenCalledTimes(2);
    });

    it('returns at once for a storage that is not managed', async () => {
      const { service, identity } = setup(null);

      await service.waitUntilReady('storage-1');

      expect(identity.impersonate).not.toHaveBeenCalled();
    });

    it('stops when shouldStop returns true', async () => {
      const { service, getAccessToken, sleep } = setup();
      getAccessToken.mockRejectedValue(googleError(403));

      await service.waitUntilReady('storage-1', () => true);

      expect(getAccessToken).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
    });

    it('lets the run go on after another error and logs only its code', async () => {
      const { service, getAccessToken, sleep } = setup();
      getAccessToken.mockRejectedValue(googleError(500));
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

      await expect(service.waitUntilReady('storage-1')).resolves.toBeUndefined();
      expect(sleep).not.toHaveBeenCalled();
      expect(warn.mock.calls.flat().join(' ')).not.toContain(EMAIL);
    });
  });
});
