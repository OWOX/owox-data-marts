import { describe, expect, it, vi } from 'vitest';
import { DataMartHealthStatus } from '../types';
import {
  fetchAndCacheBatchHealthStatus,
  getCachedHealthStatus,
} from './data-mart-health-status.service';
import { dataMartService } from './data-mart.service';

vi.mock('./data-mart.service', () => ({
  dataMartService: { getBatchDataMartHealthStatus: vi.fn() },
}));
vi.mock('../../list', () => ({ computeHealthStatusFromLatestRuns: () => 'success' }));
vi.mock('../../edit/model/mappers', () => ({
  mapDataMartRunResponseDtoToEntity: (run: unknown) => run,
}));

describe('fetchAndCacheBatchHealthStatus', () => {
  it('caches an ID that the response leaves out as having no runs', async () => {
    vi.mocked(dataMartService.getBatchDataMartHealthStatus).mockResolvedValue({
      items: [{ dataMartId: 'visible', connector: { id: 'run-1' }, report: null, insight: null }],
    } as never);

    await fetchAndCacheBatchHealthStatus(['visible', 'hidden']);

    expect(getCachedHealthStatus('visible')?.healthStatus).toBe('success');
    expect(getCachedHealthStatus('hidden')).toEqual({
      latestRunsByType: { connector: null, report: null, insight: null },
      healthStatus: DataMartHealthStatus.NO_RUNS,
    });
  });
});
