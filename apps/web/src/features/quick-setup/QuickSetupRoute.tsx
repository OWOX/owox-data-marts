import { lazy, Suspense } from 'react';
import { SkeletonList } from '@owox/ui/components/common/skeleton-list';
import { Navigate } from 'react-router';
import { useProjectRoute } from '../../shared/hooks';
import { CanEdit } from '../idp';
import { useQuickSetupEnabled } from './model/feature-flag';

const QuickSetupPage = lazy(() => import('./QuickSetupPage'));

export function QuickSetupRoute() {
  const enabled = useQuickSetupEnabled();
  const { scope } = useProjectRoute();
  if (!enabled) return <Navigate to={scope('/data-marts')} replace />;
  return (
    <CanEdit>
      <Suspense fallback={<SkeletonList />}>
        <QuickSetupPage />
      </Suspense>
    </CanEdit>
  );
}
