import { Link } from 'react-router';
import { Button } from '@owox/ui/components/button';
import { buildProjectPath } from '../../utils/path';
import { useUser } from '../idp/hooks/useAuthState';
import type { CreditBalance } from './cloud-billing';

export function PricingAction({
  planType,
  primary,
  onClick,
}: {
  planType?: CreditBalance['subscriptionPlanType'];
  primary: boolean;
  onClick?: () => void;
}) {
  const user = useUser();
  if (!user?.projectId) return null;

  return (
    <Button
      asChild
      variant={primary ? 'default' : 'link'}
      size='sm'
      className={primary ? undefined : 'h-auto p-0'}
    >
      <Link to={buildProjectPath(user.projectId, '/pricing')} onClick={onClick}>
        {primary ? 'Upgrade' : planType === 'PAID' ? 'Manage' : 'View plans'}
      </Link>
    </Button>
  );
}
