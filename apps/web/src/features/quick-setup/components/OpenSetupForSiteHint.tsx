import { useEffect } from 'react';
import { useProjectRoute } from '../../../shared/hooks';
import { useRole } from '../../idp';
import { owoxComCookies } from '../model/setup-hint';

/**
 * A newcomer who already named a source on owox.com goes straight to the quick setup,
 * once per project, so coming back to the empty page does not send them there again
 */
export function OpenSetupForSiteHint() {
  const { navigate, projectId } = useProjectRoute();
  const { canEdit } = useRole();
  useEffect(() => {
    if (!canEdit || !projectId || !owoxComCookies(document.cookie).connector) return;
    const key = `quick-setup-site-hint-opened:${projectId}`;
    try {
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, '1');
    } catch {
      return;
    }
    navigate('/quick-setup?new', { replace: true });
  }, [canEdit, navigate, projectId]);
  return null;
}
