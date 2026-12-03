import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import toast from 'react-hot-toast';
import { apiErrorMessage, wasErrorToastShown } from '../../../../app/api';
import { dataQualityService } from '../api/data-quality.service';
import { dataQualityQueryKeys } from './use-data-quality-workspace';

/**
 * Starts a Data Quality run for one Data Mart, reports the result in a toast and rereads the Data
 * Quality queries. `isStarting` stays true until they are reread. A failed start resolves too.
 */
export function useStartDataQualityRun(projectId: string) {
  const queryClient = useQueryClient();
  const { mutateAsync, isPending } = useMutation({
    mutationFn: (dataMartId: string) => dataQualityService.startRun(dataMartId),
    onSuccess: async (_response, dataMartId) => {
      toast.success('Data Quality run queued');
      // The Data Mart's own queries feed the header and the Data Setup chip; the summaries feed
      // the Joinable Data Marts cards.
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: dataQualityQueryKeys.root(projectId, dataMartId),
        }),
        queryClient.invalidateQueries({ queryKey: dataQualityQueryKeys.summariesRoot(projectId) }),
      ]);
    },
    onError: caught => {
      // A refused run (no right to edit that Data Mart, say) already has its toast.
      if (!wasErrorToastShown(caught)) {
        toast.error(apiErrorMessage(caught, 'Failed to start Data Quality run'));
      }
    },
  });

  const startRun = useCallback(
    async (dataMartId: string) => {
      try {
        await mutateAsync(dataMartId);
      } catch {
        // onError has reported it.
      }
    },
    [mutateAsync]
  );

  return { startRun, isStarting: isPending };
}
