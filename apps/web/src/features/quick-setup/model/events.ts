import { trackEvent } from '../../../utils/data-layer';
import { getConnectorInfoByName } from '../../connectors/shared/utils';
import type { SetupHint } from './setup-hint';
import type { DestinationKind, QuickSetupState } from './types';

export interface QuickSetupEventParams {
  step?: string;
  sourceKind?: string;
  connector?: string;
  isCustom?: true;
  connectorId?: string;
  storageType?: string;
  destinationKinds?: DestinationKind[];
  dataMartId?: string;
  /** What the goal was chosen from before the user's own choices, to compare with them */
  hint?: SetupHint;
}

export function trackQuickSetup(
  action: 'started' | 'step_completed' | 'start_pressed' | 'handoff_clicked',
  params: QuickSetupEventParams
): void {
  trackEvent({
    event: 'quick_setup',
    category: 'quick_setup',
    action,
    label: params.step ?? null,
    context: params.dataMartId ?? null,
    details: JSON.stringify(params),
  });
}

export async function goalParams({ goal, ids }: QuickSetupState): Promise<QuickSetupEventParams> {
  const name = goal?.connectorName;
  const info = name ? await getConnectorInfoByName(name).catch(() => null) : null;
  return {
    sourceKind: goal?.sourceKind,
    ...(info?.isCustom ? { isCustom: true, connectorId: info.id } : { connector: info?.name }),
    destinationKinds: goal?.destinationKinds,
    dataMartId: ids.dataMartId,
  };
}
