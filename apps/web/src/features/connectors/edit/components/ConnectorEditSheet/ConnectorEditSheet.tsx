import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@owox/ui/components/sheet';
import type { DataStorageType } from '../../../../data-storage';
import { ConnectorEditForm } from '../ConnectorEditForm/ConnectorEditForm';
import type { ConnectorConfig, ConnectorRunSchedules } from '../../../../data-marts/edit';
import { UnsavedChangesConfirmationDialog } from '../../../../../shared/components/UnsavedChangesConfirmationDialog';
import { useUnsavedGuard } from '../../../../../hooks/useUnsavedGuard';
import { useIntercomLauncher } from '../../../../../shared/hooks/useIntercomLauncher';

interface ConnectorEditSheetProps {
  isOpen: boolean;
  onClose: () => void;
  dataStorageType: DataStorageType;
  fixedDatasetName?: string;
  onSubmit: (
    configuredConnector: ConnectorConfig,
    runAfterSave: boolean,
    schedules?: ConnectorRunSchedules
  ) => void;
  configurationOnly?: boolean;
  existingConnector?: ConnectorConfig | null;
  mode?: 'full' | 'configuration-only' | 'fields-only';
  initialStep?: number;
  preselectedConnector?: string | null;
  hideRunAfterSave?: boolean;
  lockConnector?: boolean;
  isEditingExisting?: boolean;
}

export function ConnectorEditSheet({
  isOpen,
  onClose,
  dataStorageType,
  fixedDatasetName,
  onSubmit,
  configurationOnly = false,
  existingConnector = null,
  mode = 'full',
  initialStep,
  preselectedConnector,
  hideRunAfterSave,
  lockConnector,
  isEditingExisting,
}: ConnectorEditSheetProps) {
  const {
    showUnsavedDialog,
    setShowUnsavedDialog,
    handleClose,
    confirmClose,
    handleFormDirtyChange,
    handleFormSubmitSuccess,
  } = useUnsavedGuard(onClose);

  useIntercomLauncher(isOpen);

  return (
    <Sheet
      open={isOpen}
      onOpenChange={open => {
        if (!open) {
          handleClose();
        }
      }}
    >
      <SheetContent>
        <SheetHeader>
          <SheetTitle>
            {mode === 'fields-only'
              ? 'Connector Fields'
              : existingConnector?.source.name
                ? `Edit Connector`
                : 'Set Up Connector'}
          </SheetTitle>
          <SheetDescription>
            {mode === 'fields-only'
              ? 'Select fields for your Data Mart'
              : existingConnector?.source.name
                ? 'Update configuration'
                : 'Follow these steps to set it up'}
          </SheetDescription>
        </SheetHeader>
        <ConnectorEditForm
          onSubmit={(configuredConnector, runAfterSave, schedules) => {
            // A second click while the sheet closes must not save, publish or run again.
            if (!isOpen) return;
            onSubmit(configuredConnector, runAfterSave, schedules);
            handleFormSubmitSuccess();
          }}
          dataStorageType={dataStorageType}
          fixedDatasetName={fixedDatasetName}
          configurationOnly={configurationOnly || mode === 'configuration-only'}
          existingConnector={existingConnector}
          mode={mode}
          initialStep={initialStep}
          preselectedConnector={preselectedConnector}
          onDirtyChange={handleFormDirtyChange}
          isOpen={isOpen}
          hideRunAfterSave={hideRunAfterSave}
          lockConnector={lockConnector}
          isEditingExisting={isEditingExisting}
        />
        <UnsavedChangesConfirmationDialog
          open={showUnsavedDialog}
          onOpenChange={setShowUnsavedDialog}
          onConfirm={confirmClose}
        />
      </SheetContent>
    </Sheet>
  );
}
