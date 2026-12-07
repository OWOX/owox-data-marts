import { describe, expect, it } from 'vitest';
import type { DataMartRunItem } from '../../edit/model/types/data-mart-run';
import { DataMartRunStatus } from '../../shared/enums/data-mart-run-status.enum';
import { DataMartRunType } from '../../shared/enums/data-mart-run-type.enum';
import { DataMartHealthStatus } from '../../shared/types';
import { computeHealthStatusFromLatestRuns } from './data-mart-health-status.utils';

const run = (type: DataMartRunType, status: DataMartRunStatus) =>
  ({ type, status }) as DataMartRunItem;

describe('computeHealthStatusFromLatestRuns', () => {
  it('counts an interrupted connector run as in progress', () => {
    const connector = run(DataMartRunType.CONNECTOR, DataMartRunStatus.INTERRUPTED);
    expect(computeHealthStatusFromLatestRuns({ connector, report: null, insight: null })).toBe(
      DataMartHealthStatus.RUNS_IN_PROGRESS
    );
  });
});
