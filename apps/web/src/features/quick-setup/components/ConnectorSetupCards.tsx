import { useEffect, useState } from 'react';
import { Plug } from 'lucide-react';
import { Skeleton } from '@owox/ui/components/skeleton';
import { useProjectRoute } from '../../../shared/hooks';
import {
  EmptyStateCardActionButton,
  EmptyStateCardSectionContent,
} from '../../../shared/components/EmptyStateCard';
import { ConnectorContextProvider } from '../../connectors/shared/model/context';
import { useConnector } from '../../connectors/shared/model/hooks/useConnector';
import { connectorSetupPath, type EntryPoint } from '../model/entry-link';
import { useQuickSetupEnabled } from '../model/feature-flag';
import { ConnectorLogo } from './pipeline';

/** Every connector a Data Mart can load from, each opening the setup with it picked */
export function ConnectorSetupCards({ from }: { from: EntryPoint }) {
  return (
    <ConnectorContextProvider>
      <Cards from={from} />
    </ConnectorContextProvider>
  );
}

function Cards({ from }: { from: EntryPoint }) {
  const { scope } = useProjectRoute();
  const quickSetup = useQuickSetupEnabled();
  const { connectors, error, fetchAvailableConnectors } = useConnector();
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    void fetchAvailableConnectors().finally(() => {
      setLoaded(true);
    });
  }, [fetchAvailableConnectors]);

  if (!loaded) {
    return (
      <div data-testid='connectorSetupCards' aria-busy='true' className='flex flex-wrap gap-2'>
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className='h-9 w-32' />
        ))}
      </div>
    );
  }

  // Without the list the setup's own picker still offers the connectors
  if (error || connectors.length === 0) {
    return (
      <EmptyStateCardSectionContent>
        <EmptyStateCardActionButton
          href={scope(
            quickSetup ? '/quick-setup?new&preset=connector' : '/data-marts/create?preset=connector'
          )}
          icon={<Plug className='h-4 w-4' />}
          title='Choose a connector'
          variant='outline'
        />
      </EmptyStateCardSectionContent>
    );
  }

  return (
    <EmptyStateCardSectionContent>
      {connectors.map(c => (
        <EmptyStateCardActionButton
          key={c.name}
          href={scope(connectorSetupPath(c.name, from, quickSetup))}
          icon={<ConnectorLogo logo={c.logoBase64} name={c.name} />}
          title={c.displayName}
          variant='outline'
        />
      ))}
    </EmptyStateCardSectionContent>
  );
}
