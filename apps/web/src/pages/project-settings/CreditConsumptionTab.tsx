import { CreditConsumption } from '../../features/cloud-billing/CreditConsumption';
import { CloudBillingTab } from './CloudBillingTab';

export function CreditConsumptionTab() {
  return <CloudBillingTab>{origin => <CreditConsumption origin={origin} />}</CloudBillingTab>;
}
