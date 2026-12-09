import { useState, useCallback } from 'react';
import {
  CollapsibleCard,
  CollapsibleCardHeader,
  CollapsibleCardHeaderTitle,
  CollapsibleCardHeaderActions,
  CollapsibleCardContent,
  CollapsibleCardFooter,
} from '../../../shared/components/CollapsibleCard';
import { Button } from '@owox/ui/components/button';
import { CalendarClock, Plus } from 'lucide-react';
import { ScheduledTriggerFormSheet } from '../../../features/data-marts/scheduled-triggers';
import {
  ScheduledTriggerList,
  ScheduledTriggerProvider,
} from '../../../features/data-marts/scheduled-triggers';
import { useDataMartContext } from '../../../features/data-marts/edit/model';
import { ConnectorContextProvider } from '../../../features/connectors/shared/model/context';
import { DataMartDefinitionType } from '../../../features/data-marts/shared';
import { DataMartStatus } from '../../../features/data-marts/shared/enums';
import { ScheduledTriggerType } from '../../../features/data-marts/scheduled-triggers/enums';

export default function DataMartTriggersContent() {
  const { dataMart } = useDataMartContext();
  const [isFormSheetOpen, setIsFormSheetOpen] = useState(false);
  const hasConnector = dataMart?.definitionType === DataMartDefinitionType.CONNECTOR;

  const handleOpenFormSheet = useCallback(() => {
    setIsFormSheetOpen(true);
  }, []);

  const handleCloseFormSheet = useCallback(() => {
    setIsFormSheetOpen(false);
  }, []);

  return (
    <div data-testid='triggerTab'>
      <CollapsibleCard>
        <CollapsibleCardHeader>
          <CollapsibleCardHeaderTitle
            icon={CalendarClock}
            tooltip='Time triggers allow you to schedule Data Mart runs at specific times'
          >
            Time triggers
          </CollapsibleCardHeaderTitle>
          <CollapsibleCardHeaderActions>
            <Button
              variant='outline'
              onClick={handleOpenFormSheet}
              aria-label='Add new trigger'
              data-testid='triggerCreateButton'
            >
              <Plus className='h-4 w-4' aria-hidden='true' />
              New Trigger
            </Button>
          </CollapsibleCardHeaderActions>
        </CollapsibleCardHeader>
        <CollapsibleCardContent>
          <ConnectorContextProvider>
            <ScheduledTriggerProvider>
              {dataMart && (
                <>
                  <ScheduledTriggerList
                    dataMartId={dataMart.id}
                    onRequestCreate={handleOpenFormSheet}
                    waitsForPublish={dataMart.status.code === DataMartStatus.DRAFT}
                  />
                  <ScheduledTriggerFormSheet
                    isOpen={isFormSheetOpen}
                    onClose={handleCloseFormSheet}
                    dataMartId={dataMart.id}
                    preSelectedType={hasConnector ? ScheduledTriggerType.CONNECTOR_RUN : undefined}
                  />
                </>
              )}
            </ScheduledTriggerProvider>
          </ConnectorContextProvider>
        </CollapsibleCardContent>
        <CollapsibleCardFooter></CollapsibleCardFooter>
      </CollapsibleCard>
    </div>
  );
}
