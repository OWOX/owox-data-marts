import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { ScheduleItemsEditor, type ScheduleItem } from '../ScheduleItemsEditor/ScheduleItemsEditor';
import { fetchScheduleItems, persistScheduleItems } from '../ScheduleItemsEditor/schedule-items';
import { ScheduledTriggerType, TRIGGER_CONFIG_TYPES } from '../../enums';
import type { ScheduledTriggerResponseApiDto } from '../../model/api';
import type {
  ScheduledReportRunConfig,
  ScheduledTriggerConfig,
} from '../../model/trigger-config.types';

interface ReportSchedulesInlineListProps {
  dataMartId: string;
  reportId?: string | null;
  onDirtyChange?: (dirty: boolean) => void;
}

export interface ReportSchedulesInlineListHandle {
  persist: (reportId: string) => Promise<void>;
}

function isReportRunConfig(
  config: ScheduledTriggerResponseApiDto['triggerConfig']
): config is ScheduledReportRunConfig {
  return config?.type === TRIGGER_CONFIG_TYPES.SCHEDULED_REPORT_RUN;
}

function isEqualSchedules(a: ScheduleItem[], b: ScheduleItem[]) {
  if (a.length !== b.length) return false;
  const sortKey = (x: ScheduleItem) =>
    `${x.id ?? 'new'}|${x.cron}|${x.timezone}|${x.enabled ? '1' : '0'}`;
  const aa = [...a].sort((x, y) => sortKey(x).localeCompare(sortKey(y)));
  const bb = [...b].sort((x, y) => sortKey(x).localeCompare(sortKey(y)));
  for (let i = 0; i < aa.length; i++) {
    const x = aa[i];
    const y = bb[i];
    if (
      x.id !== y.id ||
      x.cron !== y.cron ||
      x.timezone !== y.timezone ||
      x.enabled !== y.enabled
    ) {
      return false;
    }
  }
  return true;
}

function fetchReportScheduleItems(dataMartId: string, reportId: string) {
  return fetchScheduleItems(
    dataMartId,
    t =>
      t.type === ScheduledTriggerType.REPORT_RUN &&
      isReportRunConfig(t.triggerConfig) &&
      t.triggerConfig.reportId === reportId
  );
}

export const ReportSchedulesInlineList = forwardRef<
  ReportSchedulesInlineListHandle,
  ReportSchedulesInlineListProps
>(({ dataMartId, reportId, onDirtyChange }, ref) => {
  const [items, setItems] = useState<ScheduleItem[]>([]);
  const [initialItems, setInitialItems] = useState<ScheduleItem[]>([]);
  const loadedRef = useRef(false);

  // Load existing triggers for this report (edit mode only)
  useEffect(() => {
    let cancelled = false;
    async function loadExisting() {
      if (!dataMartId || !reportId) {
        // create mode: no initial triggers
        setInitialItems([]);
        setItems([]);
        loadedRef.current = true;
        onDirtyChange?.(false);
        return;
      }
      try {
        const mapped = await fetchReportScheduleItems(dataMartId, reportId);
        if (!cancelled) {
          setInitialItems(mapped);
          setItems(mapped);
          loadedRef.current = true;
          onDirtyChange?.(false);
        }
      } catch {
        if (!cancelled) {
          setInitialItems([]);
          setItems([]);
          loadedRef.current = true;
          onDirtyChange?.(false);
        }
      }
    }
    void loadExisting();
    return () => {
      cancelled = true;
    };
  }, [dataMartId, reportId, onDirtyChange]);

  // Dirty tracking
  useEffect(() => {
    if (!loadedRef.current) return;
    onDirtyChange?.(!isEqualSchedules(items, initialItems));
  }, [items, initialItems, onDirtyChange]);

  useImperativeHandle(
    ref,
    () => ({
      persist: async (finalReportId: string) => {
        await persistScheduleItems(dataMartId, initialItems, items, {
          type: ScheduledTriggerType.REPORT_RUN,
          triggerConfig: {
            type: TRIGGER_CONFIG_TYPES.SCHEDULED_REPORT_RUN,
            reportId: finalReportId,
          } as ScheduledTriggerConfig,
        });

        // After persist, refresh initial snapshot to current state
        try {
          const mapped: ScheduleItem[] = await fetchReportScheduleItems(dataMartId, finalReportId);
          setInitialItems(mapped);
          setItems(mapped);
          onDirtyChange?.(false);
        } catch {
          setInitialItems(items.map(i => ({ ...i })));
          onDirtyChange?.(false);
        }
      },
    }),
    [dataMartId, items, initialItems, onDirtyChange]
  );

  return (
    <ScheduleItemsEditor
      items={items}
      onItemsChange={setItems}
      deleteDescription='This action will remove this schedule from the report.'
    />
  );
});

ReportSchedulesInlineList.displayName = 'ReportSchedulesInlineList';
