import { useEffect, useState } from 'react';
import { DataStorageTypeDialog } from '../../data-storage/shared/components/DataStorageTypeDialog';
import { DataStorageConfigSheet } from '../../data-storage/edit';
import { DataStorageProvider } from '../../data-storage/shared/model/context';
import { useDataStorage } from '../../data-storage/shared/model/hooks/useDataStorage';
import type { DataStorage } from '../../data-storage/shared/model/types/data-storage';
import {
  fetchAndCacheDataStorageHealthStatus,
  invalidateDataStorageHealthStatus,
} from '../../data-storage/shared/services/data-storage-health-status.service';
import type { DataStorageType } from '../../data-storage/shared/model/types';
import { forgetStorageStatus, type StorageChoice } from '../model/project-storages';

/**
 * Adds a storage without leaving the setup: the type list and the settings sheet from
 * Storages, then the new storage is chosen.
 */
export function AddStorage({
  open,
  onClose,
  onAdded,
}: {
  open: boolean;
  onClose: () => void;
  onAdded: (storage: StorageChoice) => void;
}) {
  const add = useAddStorage(onAdded);
  return (
    <>
      <DataStorageTypeDialog
        isOpen={open}
        onClose={onClose}
        isCreatingDataStorage={add.creating}
        onSelect={async type => {
          await add.create(type);
          onClose();
        }}
        onSelectOwoxStorage={() => {
          onClose();
          add.createOwox();
        }}
      />
      {add.sheet}
    </>
  );
}

/** Creates a storage of a type and opens its settings sheet; the sheet must stay mounted */
function useAddStorage(onAdded: (storage: StorageChoice) => void) {
  const { createDataStorage } = useDataStorage();
  const [creating, setCreating] = useState(false);
  const [sheet, setSheet] = useState<{ storage: DataStorage | null; owox: boolean } | null>(null);
  const done = (storage: DataStorage) => {
    setSheet(null);
    forgetStorageStatus(storage.id);
    onAdded({
      id: storage.id,
      type: storage.type,
      title: storage.title,
      owox: Boolean(storage.owoxStorage),
      location: storage.owoxStorage?.location,
    });
  };
  const create = async (type: DataStorageType) => {
    setCreating(true);
    try {
      const storage = await createDataStorage(type);
      if (storage) setSheet({ storage, owox: false });
    } finally {
      setCreating(false);
    }
  };
  return {
    creating,
    create,
    createOwox: () => {
      setSheet({ storage: null, owox: true });
    },
    sheet: (
      <DataStorageConfigSheet
        isOpen={sheet !== null}
        onClose={() => {
          // ponytail: a storage closed unfinished stays in Storages as "Complete setup",
          // as with "Create new storage" in the Data Mart form
          setSheet(null);
        }}
        dataStorage={sheet?.storage ?? null}
        newOwoxStorage={sheet?.owox}
        onSaveSuccess={done}
      />
    ),
  };
}

/** The storage's settings sheet from Storages, to finish or change its access in place */
export function StorageSettings(props: { storageId: string; open: boolean; onClose: () => void }) {
  return (
    <DataStorageProvider>
      <Settings {...props} />
    </DataStorageProvider>
  );
}

function Settings({
  storageId,
  open,
  onClose,
}: {
  storageId: string;
  open: boolean;
  onClose: () => void;
}) {
  const { getDataStorageById, currentDataStorage } = useDataStorage();
  useEffect(() => {
    if (open) getDataStorageById(storageId).catch(onClose);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onClose is a new function on every render
  }, [open, storageId, getDataStorageById]);
  const storage = currentDataStorage?.id === storageId ? currentDataStorage : null;

  return (
    <DataStorageConfigSheet
      isOpen={open && storage !== null}
      onClose={onClose}
      dataStorage={storage}
      onSaveSuccess={() => {
        invalidateDataStorageHealthStatus(storageId);
        fetchAndCacheDataStorageHealthStatus(storageId);
        onClose();
      }}
    />
  );
}
