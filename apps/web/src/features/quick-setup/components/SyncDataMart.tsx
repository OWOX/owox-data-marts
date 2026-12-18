import { useEffect } from 'react';
import { useDataMartContext } from '../../data-marts/edit/model/context';
import type { DataMartResponseDto } from '../../data-marts/shared/types/api';

export function SyncDataMart({ dataMart }: { dataMart: DataMartResponseDto }) {
  const { syncDataMartFromResponse } = useDataMartContext();
  useEffect(() => {
    void syncDataMartFromResponse(dataMart);
  }, [dataMart, syncDataMartFromResponse]);
  return null;
}
