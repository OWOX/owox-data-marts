import { useState, useCallback, useMemo } from 'react';
import { getScheduledTriggerColumns } from './columns';
import type { ScheduledTrigger } from '../../model/scheduled-trigger.model';
import { ScheduledTriggerFormSheet } from '../ScheduledTriggerFormSheet/ScheduledTriggerFormSheet';
import { useBaseTable } from '../../../../../shared/hooks';
import { BaseTable } from '../../../../../shared/components/Table';
import { Button } from '@owox/ui/components/button';
import { Plus } from 'lucide-react';

interface ScheduledTriggerTableProps {
  triggers: ScheduledTrigger[];
  dataMartId: string;
  onEditTrigger: (id: string) => void;
  onDeleteTrigger: (id: string) => void;
  onRequestCreate?: () => void;
  waitsForPublish?: boolean;
}

export function ScheduledTriggerTable({
  triggers,
  dataMartId,
  onEditTrigger,
  onDeleteTrigger,
  onRequestCreate,
  waitsForPublish = false,
}: ScheduledTriggerTableProps) {
  const [isFormSheetOpen, setIsFormSheetOpen] = useState(false);

  const handleCloseFormSheet = useCallback(() => {
    setIsFormSheetOpen(false);
  }, []);

  const handleDeleteClick = useCallback(
    (id: string) => {
      onDeleteTrigger(id);
    },
    [onDeleteTrigger]
  );

  const columns = useMemo(
    () =>
      getScheduledTriggerColumns({
        onEditTrigger,
        onDeleteTrigger: handleDeleteClick,
        waitsForPublish,
      }),
    [onEditTrigger, handleDeleteClick, waitsForPublish]
  );

  const { table } = useBaseTable<ScheduledTrigger>({
    data: triggers,
    columns,
    storageKeyPrefix: 'data-mart-scheduled-triggers',
    defaultSortingColumn: 'type',
    enableRowSelection: false,
  });

  // Generate unique IDs for accessibility
  const tableId = 'scheduled-triggers-table';

  return (
    <>
      <div data-testid='triggerTable'>
        <BaseTable
          tableId={tableId}
          table={table}
          ariaLabel='Scheduled Triggers'
          showPagination={true}
          paginationProps={{
            displaySelected: false,
          }}
          renderEmptyState={() => (
            <div
              className='flex flex-col items-center justify-center gap-4 py-8 text-center'
              role='status'
              aria-live='polite'
              data-testid='triggerEmptyState'
            >
              <p className='text-muted-foreground text-sm font-medium'>
                Create your first scheduled trigger
              </p>
              {onRequestCreate && (
                <Button
                  variant='outline'
                  size='sm'
                  onClick={onRequestCreate}
                  className='text-foreground'
                >
                  <Plus className='text-foreground h-4 w-4' />
                  New Trigger
                </Button>
              )}
            </div>
          )}
          onRowClick={row => {
            onEditTrigger(row.original.id);
          }}
        />
      </div>
      <ScheduledTriggerFormSheet
        isOpen={isFormSheetOpen}
        onClose={handleCloseFormSheet}
        dataMartId={dataMartId}
      />
    </>
  );
}
