import { Subscription } from '../../features/cloud-billing/Subscription';
import { CloudBillingTab } from './CloudBillingTab';

export function SubscriptionTab() {
  return <CloudBillingTab>{origin => <Subscription origin={origin} />}</CloudBillingTab>;
}
