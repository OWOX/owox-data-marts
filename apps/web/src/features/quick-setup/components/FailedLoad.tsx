import { useState } from 'react';
import { Link } from 'react-router';
import { AlertTriangle, Loader2, Wrench } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@owox/ui/components/alert';
import { Button } from '@owox/ui/components/button';
import { apiErrorMessage } from '../../../app/api/extract-api-error.util';
import { useProjectRoute } from '../../../shared/hooks';
import { ConnectorEditSheet } from '../../connectors/edit';
import { RunType } from '../../connectors/shared/enums/run-type.enum';
import { ConnectorContextProvider } from '../../connectors/shared/model/context';
import { mergeConnectorConfiguration } from '../../connectors/shared/utils/merge-connector-configuration';
import { DataMartProvider } from '../../data-marts/edit/model/context';
import type {
  ConnectorConfig,
  ConnectorDefinitionConfig,
} from '../../data-marts/edit/model/types/connector-definition-config';
import { DataMartDefinitionType } from '../../data-marts/shared/enums';
import type {
  DataMartResponseDto,
  DataMartRunResponseDto,
} from '../../data-marts/shared/types/api';
import type { QuickSetupApi } from '../model/api';
import { trackQuickSetup } from '../model/events';
import { runErrorText } from '../model/run-error';
import { GuideStep } from './GuideStep';
import { SyncDataMart } from './SyncDataMart';

const REMOVED = 'This configuration was removed. Open the Data Mart to fix the load.';

const connectorOf = (dataMart: DataMartResponseDto) =>
  dataMart.definitionType === DataMartDefinitionType.CONNECTOR
    ? (dataMart.definition as ConnectorDefinitionConfig)
    : undefined;

export function FailedLoad({
  api,
  dataMartId,
  run,
  onRestarted,
}: {
  api: QuickSetupApi;
  dataMartId: string;
  run: DataMartRunResponseDto;
  onRestarted: () => void;
}) {
  const { scope } = useProjectRoute();
  const [editing, setEditing] = useState<{
    dataMart: DataMartResponseDto;
    existing: ConnectorConfig;
    configurationId: unknown;
  }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const work = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
    } catch (e) {
      setError(apiErrorMessage(e, 'Could not restart the load'));
    } finally {
      setBusy(false);
    }
  };

  const openEdit = () =>
    work(async () => {
      const dataMart = await api.getDataMart(dataMartId);
      const definition = connectorOf(dataMart);
      const first = definition?.connector.source.configuration[0];
      if (!definition || !first) {
        setError(REMOVED);
        return;
      }
      setEditing({
        dataMart,
        existing: {
          source: { ...definition.connector.source, configuration: [first] },
          storage: definition.connector.storage,
        },
        configurationId: first._id,
      });
    });

  const save = (config: ConnectorConfig, configurationId: unknown) =>
    work(async () => {
      const definition = connectorOf(await api.getDataMart(dataMartId));
      const index =
        definition?.connector.source.configuration.findIndex(c => c._id === configurationId) ?? -1;
      if (!definition || index === -1) {
        setError(REMOVED);
        return;
      }
      await api.updateDataMartDefinition(dataMartId, {
        definitionType: DataMartDefinitionType.CONNECTOR,
        definition: mergeConnectorConfiguration(definition, index, config),
      });
      await api.runDataMart(dataMartId, { runType: RunType.INCREMENTAL });
      onRestarted();
    });

  const storage = editing?.dataMart.storage;
  const errorText = runErrorText(run.errors);

  return (
    <GuideStep icon={Wrench} title='Fix the load' status='current'>
      <Alert variant='destructive'>
        <AlertTriangle className='h-4 w-4' />
        <AlertTitle>The load failed</AlertTitle>
        <AlertDescription>
          {errorText && <p>{errorText}</p>}
          {run.loaded && (
            <p>
              Part of the data loaded, so your reports were already sent once. They are sent again
              after the fixed load.
            </p>
          )}
        </AlertDescription>
      </Alert>
      <div className='flex flex-wrap gap-2'>
        <Button
          size='sm'
          variant='outline'
          disabled={busy}
          onClick={() => {
            void openEdit();
          }}
        >
          {busy && <Loader2 className='h-4 w-4 animate-spin' />}
          Edit source
        </Button>
        <Button size='sm' variant='outline' asChild>
          <Link
            to={scope(`/data-marts/${dataMartId}/data-setup`)}
            onClick={() => {
              trackQuickSetup('handoff_clicked', { step: 'data-mart', dataMartId });
            }}
          >
            Open Data Mart
          </Link>
        </Button>
      </div>
      {error && <p className='text-destructive text-sm'>{error}</p>}
      {editing && storage && (
        <DataMartProvider>
          <SyncDataMart dataMart={editing.dataMart} />
          <ConnectorContextProvider>
            <ConnectorEditSheet
              isOpen
              onClose={() => {
                setEditing(undefined);
              }}
              configurationOnly
              hideRunAfterSave
              dataStorageType={storage.type}
              fixedDatasetName={storage.owoxStorage?.datasetId}
              existingConnector={editing.existing}
              onSubmit={config => {
                setEditing(undefined);
                void save(config, editing.configurationId);
              }}
            />
          </ConnectorContextProvider>
        </DataMartProvider>
      )}
    </GuideStep>
  );
}
