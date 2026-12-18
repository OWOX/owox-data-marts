import { describe, expect, it, vi } from 'vitest';
import { credentialsService } from '../../credentials/credentials.service';
import { dataDestinationService } from '../../data-destination/shared/services/data-destination.service';
import { dataStorageApiService } from '../../data-storage/shared/api/data-storage-api.service';
import { reportService } from '../../data-marts/reports/shared/services/report.service';
import { scheduledTriggerService } from '../../data-marts/scheduled-triggers/services/scheduled-trigger.service';
import { dataMartService } from '../../data-marts/shared/services/data-mart.service';
import { quickSetupApi } from './api';

const quiet = { skipLoadingIndicator: true, skipErrorToast: true };

describe('quickSetupApi', () => {
  it.each([
    ['getStorage', dataStorageApiService, 'getDataStorageById', ['s1'], ['s1', quiet]],
    ['getCredential', credentialsService, 'getById', ['c1'], ['c1', quiet]],
    ['getDataMart', dataMartService, 'getDataMartById', ['dm1'], ['dm1', quiet]],
    ['getRuns', dataMartService, 'getDataMartRuns', ['dm1', 50], ['dm1', 50, undefined, quiet]],
    ['getDestination', dataDestinationService, 'getDataDestinationById', ['d1'], ['d1', quiet]],
    ['getReport', reportService, 'getReportById', ['r1'], ['r1', quiet]],
    ['listReports', reportService, 'getReportsByDataMartId', ['dm1'], ['dm1', quiet]],
    ['listTriggers', scheduledTriggerService, 'getScheduledTriggers', ['dm1'], ['dm1', quiet]],
  ] as const)(
    '%s reads without the global loader or error toasts',
    async (method, service, serviceMethod, args, expected) => {
      const spy = vi
        .spyOn(service as unknown as Record<string, () => Promise<unknown>>, serviceMethod)
        .mockResolvedValue({});
      await (quickSetupApi[method] as (...a: unknown[]) => Promise<unknown>)(...args);
      expect(spy).toHaveBeenCalledWith(...expected);
    }
  );

  it('keeps the default loader and toasts for writes', async () => {
    const spy = vi.spyOn(dataMartService, 'runDataMart').mockResolvedValue({} as never);
    await quickSetupApi.runDataMart('dm1', {} as never);
    expect(spy).toHaveBeenCalledWith('dm1', {});
  });
});
