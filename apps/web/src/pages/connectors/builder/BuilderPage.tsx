import { useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import type { BuilderEntryPoint } from '../../../features/connector-builder/create/ConnectorBuilderPage';
import { testPrefillFrom } from '../../../features/connector-builder/shared/model/testLink';
import { manifestLinkFrom } from '../../../features/connector-builder/shared/model/manifestLink';
import { ConnectorBuilderRoute } from './ConnectorBuilderRoute';

/** The last path segment that opens the builder on a connector that does not exist yet. */
export const NEW_CONNECTOR_SEGMENT = 'new';
/** The last path segment of an install link: it opens a new connector from the manifest at `?url=`. */
export const INSTALL_CONNECTOR_SEGMENT = 'install';

const ENTRY_POINTS: readonly BuilderEntryPoint[] = ['connectors_list', 'data_mart_wizard'];

/** The entry point a link into the builder put in the navigation state, if it is a known one. */
function entryPointOf(state: unknown): BuilderEntryPoint | undefined {
  const value = (state as { builderEntryPoint?: unknown } | null)?.builderEntryPoint;
  return ENTRY_POINTS.find(entryPoint => entryPoint === value);
}

/**
 * /connectors/builder/new and /connectors/builder/:id, served by ONE route.
 *
 * The first Save draft of a new connector swaps /new for /:id. As two routes they were two
 * elements, so the swap unmounted the builder and dropped its test results, test inputs and
 * sample; one route keeps the same builder mounted through it.
 */
export default function ConnectorBuilderRoutePage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const testPrefill = useMemo(() => testPrefillFrom(searchParams), [searchParams]);
  // State, not a memo: the first save drops `?url=`, and the banner must stay after it.
  const [manifestLink] = useState(() =>
    id === INSTALL_CONNECTOR_SEGMENT ? manifestLinkFrom(searchParams) : undefined
  );
  // Path-relative so the project scope prefix is preserved; replace keeps Back working.
  const openConnector = (connectorId: string) =>
    void navigate(`../${connectorId}`, { replace: true, relative: 'path' });
  return (
    <ConnectorBuilderRoute
      id={id === NEW_CONNECTOR_SEGMENT || id === INSTALL_CONNECTOR_SEGMENT ? undefined : id}
      entryPoint={entryPointOf(location.state)}
      testPrefill={testPrefill}
      manifestLink={manifestLink}
      onBack={() => void navigate(-1)}
      onCreated={openConnector}
      onOpenConnector={openConnector}
    />
  );
}
