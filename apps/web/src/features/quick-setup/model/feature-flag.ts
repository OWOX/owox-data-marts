import { useFlags } from '../../../app/store/hooks';
import { useProjectRoute } from '../../../shared/hooks';

/**
 * The quick setup is on with QUICK_SETUP_ENABLED=true. QUICK_SETUP_ENABLED_PROJECT_IDS, a comma-separated
 * list, limits it to those projects; left empty, every project has it
 */
export function quickSetupEnabled(
  flags: Record<string, unknown> | null,
  projectId: string | null | undefined
): boolean {
  if (String(flags?.QUICK_SETUP_ENABLED).trim().toLowerCase() !== 'true') return false;
  const listed = flags?.QUICK_SETUP_ENABLED_PROJECT_IDS;
  const ids =
    typeof listed === 'string'
      ? listed
          .split(',')
          .map(id => id.trim())
          .filter(Boolean)
      : [];
  return !ids.length || (!!projectId && ids.includes(projectId));
}

export function useQuickSetupEnabled(): boolean {
  const { flags } = useFlags();
  const { projectId } = useProjectRoute();
  return quickSetupEnabled(flags, projectId);
}
