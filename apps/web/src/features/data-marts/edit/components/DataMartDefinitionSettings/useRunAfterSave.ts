import { useContext } from 'react';
import { DataMartContext } from '../../model/context/context';
import { isDataStorageConfigValid } from '../../../../data-storage';
import { RunType } from '../../../../connectors/shared/enums/run-type.enum';
import { DataMartStatus } from '../../../shared/enums';
import { persistScheduleItems, type ScheduleItem } from '../../../scheduled-triggers/components';
import { ScheduledTriggerType } from '../../../scheduled-triggers/enums';
import type { ScheduledTriggerConfig } from '../../../scheduled-triggers/model/trigger-config.types';
import { trackEvent } from '../../../../../utils/data-layer';

/** The connector run schedules as loaded into the setup sheet, and as the user left them. */
export interface ConnectorRunSchedules {
  initial: ScheduleItem[];
  items: ScheduleItem[];
}

/**
 * Save & Run of the connector setup sheet: whether it is offered, and the run after the save.
 * Outside a Data Mart provider it is never offered.
 */
export function useRunAfterSave() {
  const context = useContext(DataMartContext);
  const dataMart = context?.dataMart;
  // A run needs a configured Storage and no active run; otherwise the sheet only saves.
  const canRunAfterSave =
    !!dataMart?.storage && isDataStorageConfigValid(dataMart.storage) && !context?.hasActiveRuns;

  // A draft runs on the main button; a published Data Mart already runs on its schedule.
  const isDraft = dataMart?.status.code === DataMartStatus.DRAFT;

  // A draft keeps its schedules too; they start firing once the Data Mart is published.
  const canScheduleAfterSave = !!dataMart;

  // Publishing a draft starts its first run on the backend, so only a published one runs here.
  const runSavedDataMart = async () => {
    if (!context || !dataMart) return;
    if (isDraft) {
      try {
        await context.publishDataMart(dataMart.id);
        // The context keeps the refresh error; the run itself has started.
        void context.getDataMartRuns(dataMart.id).catch(() => undefined);
      } catch {
        // The API client shows the error; the saved definition stays.
      }
      return;
    }
    await context.runDataMart({ id: dataMart.id, payload: { runType: RunType.INCREMENTAL } });
  };

  const saveSchedules = async ({ initial, items }: ConnectorRunSchedules) => {
    if (!dataMart) return;
    try {
      await persistScheduleItems(dataMart.id, initial, items, {
        type: ScheduledTriggerType.CONNECTOR_RUN,
        // A connector run takes no trigger config.
        triggerConfig: undefined as unknown as ScheduledTriggerConfig,
      });
      items
        .filter(i => !i.id)
        .forEach(() => {
          trackEvent({
            event: 'scheduled_trigger_created',
            category: 'ScheduledTrigger',
            action: 'Create',
            label: ScheduledTriggerType.CONNECTOR_RUN,
            context: 'connector-setup',
          });
        });
    } catch {
      // The API client shows the error; the schedules can be fixed in the Triggers tab.
    }
  };

  /** Runs after a saved connector setup: its schedules, then Save & Run. */
  const finishSave = async (runAfterSave: boolean, schedules?: ConnectorRunSchedules) => {
    // The schedules go first: they need the saved connector, and a failed publish keeps them.
    if (schedules) await saveSchedules(schedules);
    if (runAfterSave) await runSavedDataMart();
  };

  return { canRunAfterSave, canScheduleAfterSave, isDraft, runSavedDataMart, finishSave };
}
