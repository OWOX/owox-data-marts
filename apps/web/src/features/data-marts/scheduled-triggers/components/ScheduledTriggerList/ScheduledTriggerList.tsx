import { useCallback } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@owox/ui/components/alert';
import { CirclePause } from 'lucide-react';
import { useRecordSheet } from '../../../../../shared/hooks';
import { useScheduledTrigger } from '../../model';
import { ScheduledTriggerTable } from '../ScheduledTriggerTable';
import { ScheduledTriggerFormSheet } from '../ScheduledTriggerFormSheet/ScheduledTriggerFormSheet';
interface ScheduledTriggerListProps {
  dataMartId: string;
  onRequestCreate?: () => void;
  /** A draft Data Mart keeps its triggers but runs none of them until it is published */
  waitsForPublish?: boolean;
}

export function ScheduledTriggerList({
  dataMartId,
  onRequestCreate,
  waitsForPublish = false,
}: ScheduledTriggerListProps) {
  const { triggers, hasLoaded, deleteScheduledTrigger } = useScheduledTrigger(dataMartId);

  const {
    record: editingTrigger,
    open: handleEditTrigger,
    close: handleCloseFormSheet,
    link,
  } = useRecordSheet({
    param: 'trigger',
    records: hasLoaded ? triggers : undefined,
    getId: trigger => trigger.id,
    notFoundMessage: () => 'This trigger was deleted or is not available.',
  });

  const handleDeleteTrigger = useCallback(
    async (triggerId: string) => {
      try {
        await deleteScheduledTrigger(dataMartId, triggerId);
      } catch (error) {
        console.error('Error deleting trigger:', error);
      }
    },
    [deleteScheduledTrigger, dataMartId]
  );

  return (
    <>
      {waitsForPublish && triggers.length > 0 && (
        <Alert className='mb-4' data-testid='triggerDraftNotice'>
          <CirclePause />
          <AlertTitle>Triggers don't run until this Data Mart is published</AlertTitle>
          <AlertDescription>
            This Data Mart is a draft, so no scheduled run starts yet. Publish it, and the triggers
            below start on their schedules.
          </AlertDescription>
        </Alert>
      )}
      <ScheduledTriggerTable
        triggers={triggers}
        dataMartId={dataMartId}
        onEditTrigger={handleEditTrigger}
        onDeleteTrigger={id => void handleDeleteTrigger(id)}
        onRequestCreate={onRequestCreate}
        waitsForPublish={waitsForPublish}
      />
      <ScheduledTriggerFormSheet
        isOpen={editingTrigger !== null}
        onClose={handleCloseFormSheet}
        dataMartId={dataMartId}
        trigger={editingTrigger}
        link={link}
      />
    </>
  );
}
