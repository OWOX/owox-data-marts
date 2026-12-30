import { useCallback, useEffect, useRef, useState } from 'react';
import { TaskStatus } from '../../../../shared/types/task-status.enum.ts';
import { dataMartService } from '../services/data-mart.service';

interface SqlValidationResult {
  isValid: boolean;
  /** The check did not finish, so the SQL can still be valid. */
  checkFailed?: boolean;
  error?: string;
  bytes?: number;
}

interface UseSqlDryRunTriggerReturn {
  validateSql: (sql: string) => Promise<void>;
  isLoading: boolean;
  result: SqlValidationResult | null;
  cancel: () => Promise<void>;
}

const POLLING_INTERVAL = 1000; // 1 second
const FINAL_STATUSES = [TaskStatus.SUCCESS, TaskStatus.ERROR, TaskStatus.CANCELLED] as const;

/**
 * Hook for SQL dry run validation using triggers.
 * Provides methods to validate SQL, check status, and cancel validation.
 */
export function useSqlDryRunTrigger(dataMartId: string): UseSqlDryRunTriggerReturn {
  const [isLoading, setIsLoading] = useState(false);
  const [result, setResult] = useState<SqlValidationResult | null>(null);

  const validationStateRef = useRef<{
    triggerId: string | null;
    abortController: AbortController | null;
  }>({
    triggerId: null,
    abortController: null,
  });

  // Each cancel starts a new generation, so a slow request cannot write over a newer one.
  const generationRef = useRef(0);

  const isCurrentTrigger = useCallback((triggerId: string): boolean => {
    return validationStateRef.current.triggerId === triggerId;
  }, []);

  const setErrorResult = useCallback((error: unknown): void => {
    // Extract backend error message from axios response (e.g. "You do not have permission to edit this DataMart")
    const axiosError = error as {
      response?: { status?: number; data?: { message?: string } };
    };
    const backendMessage = axiosError.response?.data?.message;
    const status = axiosError.response?.status;
    setResult({
      isValid: false,
      checkFailed: status === undefined || status === 408 || status >= 500,
      error: backendMessage ?? (error instanceof Error ? error.message : 'Validation failed'),
    });
    setIsLoading(false);
  }, []);

  /**
   * Cancels the current validation
   */
  const cancel = useCallback(async (): Promise<void> => {
    generationRef.current += 1;
    setIsLoading(false);
    const { triggerId, abortController } = validationStateRef.current;

    if (!triggerId) return;

    abortController?.abort();

    validationStateRef.current = { triggerId: null, abortController: null };
    setResult(null);

    try {
      await dataMartService.abortSqlDryRunTrigger(dataMartId, triggerId);
    } catch (error) {
      console.error('Failed to cancel trigger:', error);
    }
  }, [dataMartId]);

  const pollTriggerStatus = useCallback(
    async (triggerId: string, signal: AbortSignal): Promise<void> => {
      while (!signal.aborted && isCurrentTrigger(triggerId)) {
        try {
          const status = await dataMartService.getSqlDryRunTriggerStatus(dataMartId, triggerId);

          if (FINAL_STATUSES.includes(status as (typeof FINAL_STATUSES)[number])) {
            const response = await dataMartService.getSqlDryRunTriggerResponse(
              dataMartId,
              triggerId
            );
            if (!isCurrentTrigger(triggerId)) return;

            setResult({
              isValid: response.isValid,
              error: response.error ?? undefined,
              bytes: response.bytes,
            });

            setIsLoading(false);
            validationStateRef.current = { triggerId: null, abortController: null };
            return;
          }

          await new Promise(resolve => setTimeout(resolve, POLLING_INTERVAL));
        } catch (error) {
          if (!isCurrentTrigger(triggerId)) return;
          setErrorResult(error);
          validationStateRef.current = { triggerId: null, abortController: null };
          return;
        }
      }
    },
    [dataMartId, isCurrentTrigger, setErrorResult]
  );

  /**
   * Validates SQL by creating a trigger and polling for results
   */
  const validateSql = useCallback(
    async (sql: string): Promise<void> => {
      const cancelled = cancel();
      const generation = generationRef.current;
      await cancelled;
      if (generation !== generationRef.current) return;

      setIsLoading(true);
      setResult(null);

      try {
        const { triggerId } = await dataMartService.createSqlDryRunTrigger(dataMartId, sql);
        if (generation !== generationRef.current) {
          await dataMartService.abortSqlDryRunTrigger(dataMartId, triggerId).catch(() => undefined);
          return;
        }
        const abortController = new AbortController();

        validationStateRef.current = { triggerId, abortController };

        await pollTriggerStatus(triggerId, abortController.signal);
      } catch (error) {
        if (generation === generationRef.current) setErrorResult(error);
      }
    },
    [dataMartId, cancel, pollTriggerStatus, setErrorResult]
  );

  useEffect(() => {
    return () => {
      const { triggerId, abortController } = validationStateRef.current;

      abortController?.abort();

      if (triggerId) {
        dataMartService.abortSqlDryRunTrigger(dataMartId, triggerId).catch(() => undefined);
      }
    };
  }, [dataMartId]);

  return {
    validateSql,
    isLoading,
    result,
    cancel,
  };
}
