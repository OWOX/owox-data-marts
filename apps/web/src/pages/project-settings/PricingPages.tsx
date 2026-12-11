import { useParams } from 'react-router';
import { AppPricing } from '../../features/cloud-billing/AppPricing';
import { AppCheckoutResult } from '../../features/cloud-billing/AppCheckoutResult';
import { CloudBillingTab } from './CloudBillingTab';

export function PricingPage() {
  const { projectId } = useParams();
  return (
    <CloudBillingTab>{origin => <AppPricing key={projectId} origin={origin} />}</CloudBillingTab>
  );
}

export function CheckoutResultPage() {
  return <CloudBillingTab>{origin => <AppCheckoutResult origin={origin} />}</CloudBillingTab>;
}
