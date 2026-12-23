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
import type { ConnectorListItem } from '../../connectors/shared/model/types/connector';
import type { CustomConnectorListItemDto } from '../../connector-builder/shared/api/types';
import { CustomConnectorIcon } from '../../connectors/shared/components/CustomConnectorIcon';
import { loadCustomConnectors, toCustomConnectorItem } from '../../connectors/shared/utils';
import { isUnpublishedCustomConnector } from '../../connectors/shared/utils/custom-connector-publish.utils';
import { connectorSetupPath, type EntryPoint } from '../model/entry-link';
import { useQuickSetupEnabled } from '../model/feature-flag';
import { ConnectorLogo } from './pipeline';

interface Props {
  from: EntryPoint;
  /** The page's own list of custom connectors, loaded here when it has none */
  customs?: CustomConnectorListItemDto[];
}

/** Every connector a Data Mart can load from, each opening the setup with it picked */
export function ConnectorSetupCards(props: Props) {
  return (
    <ConnectorContextProvider>
      <Cards {...props} />
    </ConnectorContextProvider>
  );
}

function Cards({ from, customs: passed }: Props) {
  const { scope } = useProjectRoute();
  const quickSetup = useQuickSetupEnabled();
  const { connectors, error, fetchAvailableConnectors } = useConnector();
  const [loadedCustoms, setCustoms] = useState<ConnectorListItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const ownCustoms = !passed;

  useEffect(() => {
    let live = true;
    const loadCustoms = ownCustoms
      ? loadCustomConnectors({ skipErrorToast: true, skipLoadingIndicator: true })
          .then(list => {
            if (live) setCustoms(list);
          })
          .catch(() => undefined)
      : undefined;
    void Promise.all([fetchAvailableConnectors(), loadCustoms]).finally(() => {
      if (live) setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, [fetchAvailableConnectors, ownCustoms]);

  const customs = (passed?.map(toCustomConnectorItem) ?? loadedCustoms).filter(
    c => !isUnpublishedCustomConnector(c)
  );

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
      {/* The setup lists only bundled connectors; a Data Mart made by hand can use a custom one */}
      {customs.map(c => (
        <EmptyStateCardActionButton
          key={`custom:${c.id ?? c.name}`}
          href={scope(connectorSetupPath(c.name, from, false))}
          icon={
            c.logoBase64 ? (
              <ConnectorLogo logo={c.logoBase64} name={c.name} />
            ) : (
              <CustomConnectorIcon size={20} />
            )
          }
          title={c.displayName}
          variant='outline'
        />
      ))}
    </EmptyStateCardSectionContent>
  );
}
