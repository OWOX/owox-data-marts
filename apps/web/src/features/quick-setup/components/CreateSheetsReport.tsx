import { DataMartProvider } from '../../data-marts/edit/model/context';
import { ReportEditSheet } from '../../data-marts/reports/edit';
import { ReportFormMode } from '../../data-marts/reports/shared';
import { ReportsProvider } from '../../data-marts/reports/shared/model/context/ReportContext';
import type { QuickSetupApi } from '../model/api';
import { useDataMart } from '../model/reads';
import { SyncDataMart } from './SyncDataMart';

/** The Data Mart's own Google Sheets report sheet, opened over the wizard */
export function CreateSheetsReport({
  api,
  dataMartId,
  onClose,
  onCreated,
}: {
  api: QuickSetupApi;
  dataMartId: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { data: dataMart } = useDataMart(api, dataMartId);
  if (!dataMart) return null;
  return (
    <DataMartProvider>
      <SyncDataMart dataMart={dataMart} />
      <ReportsProvider>
        <ReportEditSheet
          isOpen
          mode={ReportFormMode.CREATE}
          onClose={onClose}
          onSubmitSuccess={onCreated}
        />
      </ReportsProvider>
    </DataMartProvider>
  );
}
