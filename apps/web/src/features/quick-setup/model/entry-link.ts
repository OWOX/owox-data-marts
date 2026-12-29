/** A page outside the quick setup that starts it with a connector picked */
export type EntryPoint = 'empty_state' | 'connectors_page';

/** Where a connector picked on that page leads, before the project scope */
export function connectorSetupPath(
  connector: { name: string; displayName: string },
  from: EntryPoint,
  quickSetup: boolean
) {
  const name = encodeURIComponent(connector.name);
  return quickSetup
    ? `/quick-setup?new&connector=${name}&from=${from}`
    : `/data-marts/create?connectorName=${name}&connectorTitle=${encodeURIComponent(connector.displayName)}`;
}
