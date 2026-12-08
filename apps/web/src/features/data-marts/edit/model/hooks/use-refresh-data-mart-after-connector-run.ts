import { useEffect, useRef } from 'react';
import { DataMartRunStatus, DataMartRunType } from '../../../shared';
import type { DataMartRunItem } from '../types';

interface UseRefreshDataMartAfterConnectorRunOptions {
  dataMartId: string;
  isManualRunTriggered: boolean;
  hasUnsavedSchemaChanges: boolean;
  runs: DataMartRunItem[];
  refreshDataMart: (id: string) => Promise<void>;
}

// A successful connector run actualizes the Output Schema on the server; refetch so the page shows it.
export function useRefreshDataMartAfterConnectorRun({
  dataMartId,
  isManualRunTriggered,
  hasUnsavedSchemaChanges,
  runs,
  refreshDataMart,
}: UseRefreshDataMartAfterConnectorRunOptions): void {
  const lastObservedSuccessfulRunIdRef = useRef<string | null>(null);
  const hasInitializedRef = useRef(false);

  useEffect(() => {
    if (runs.length === 0 || !dataMartId || hasUnsavedSchemaChanges) {
      return;
    }
    const latestSuccessfulRun = runs.find(
      run => run.type === DataMartRunType.CONNECTOR && run.status === DataMartRunStatus.SUCCESS
    );

    if (!hasInitializedRef.current) {
      hasInitializedRef.current = true;
      if (latestSuccessfulRun && isManualRunTriggered && runs[0]?.id === latestSuccessfulRun.id) {
        lastObservedSuccessfulRunIdRef.current = latestSuccessfulRun.id;
        void refreshDataMart(dataMartId);
      } else {
        lastObservedSuccessfulRunIdRef.current = latestSuccessfulRun?.id ?? null;
      }
      return;
    }

    if (!latestSuccessfulRun || lastObservedSuccessfulRunIdRef.current === latestSuccessfulRun.id) {
      return;
    }

    lastObservedSuccessfulRunIdRef.current = latestSuccessfulRun.id;
    void refreshDataMart(dataMartId);
  }, [dataMartId, hasUnsavedSchemaChanges, isManualRunTriggered, refreshDataMart, runs]);
}
