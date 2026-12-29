import { lazy, Suspense } from 'react';
import { SkeletonList } from '@owox/ui/components/common/skeleton-list';
import { Navigate, useLocation } from 'react-router';
import { useProjectRoute } from '../../shared/hooks';
import { CanEdit } from '../idp';
import { useQuickSetupEnabled } from './model/feature-flag';

const QuickSetupPage = lazy(() => import('./QuickSetupPage'));

export function QuickSetupRoute() {
  const enabled = useQuickSetupEnabled();
  const { scope } = useProjectRoute();
  const location = useLocation();
  // Each link with ?new starts the setup over, also while the page is open
  const startOver = new URLSearchParams(location.search).has('new');
  if (!enabled) return <Navigate to={scope('/data-marts')} replace />;
  return (
    <CanEdit>
      <Suspense fallback={<SkeletonList />}>
        <QuickSetupPage key={startOver ? location.key : 'page'} />
      </Suspense>
    </CanEdit>
  );
}
