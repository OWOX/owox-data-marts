import { useProjectRoute } from '../../shared/hooks/useProjectRoute';
import { useConnectorsList } from '../../features/connectors/list/model/useConnectorsList';
import { ConnectorsTable } from '../../features/connectors/list/components/ConnectorsTable/ConnectorsTable';
import { ConnectorSetupCards } from '../../features/quick-setup';
import { usePermissions } from '../../app/permissions';

/** Tells the builder, for analytics, that it was opened from this list. */
const BUILDER_STATE = { builderEntryPoint: 'connectors_list' };

export const ConnectorsListPage = () => {
  // Project-scoped navigate: the builder routes live under /ui/:projectId, so a
  // raw useNavigate('/connectors/builder/...') would drop the project prefix and 404.
  const { navigate } = useProjectRoute();
  const { connectors, loading, error, deleteConnector } = useConnectorsList();
  const { canCreate } = usePermissions();

  return (
    <div className='dm-page' data-testid='connectorsListPage'>
      <header className='dm-page-header'>
        <h1 className='dm-page-header-title'>Connectors</h1>
      </header>

      <div className='dm-page-content flex flex-col gap-6'>
        {canCreate && (
          <section className='dm-card flex flex-col gap-4 p-6'>
            <div className='flex flex-col gap-1'>
              <h2 className='text-base font-semibold'>Set up a connector</h2>
              <p className='text-muted-foreground text-sm'>
                Pick a source to load its data into a Data Mart.
              </p>
            </div>
            <ConnectorSetupCards from='connectors_page' customs={connectors} />
          </section>
        )}

        <section className='flex flex-col gap-4'>
          <h2 className='text-base font-semibold'>Custom connectors</h2>
          {error ? (
            <div className='dm-card text-destructive p-6'>{error}</div>
          ) : loading ? (
            <div className='dm-card text-muted-foreground p-6'>Loading…</div>
          ) : (
            <ConnectorsTable
              data={connectors}
              onOpen={id => {
                navigate(`/connectors/builder/${id}`, { state: BUILDER_STATE });
              }}
              onCreate={() => {
                navigate('/connectors/builder/new', { state: BUILDER_STATE });
              }}
              onDelete={id => void deleteConnector(id)}
            />
          )}
        </section>
      </div>
    </div>
  );
};
