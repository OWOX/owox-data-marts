import {
  BriefcaseBusiness,
  Bell,
  Gem,
  KeyRound,
  Settings,
  ShieldCheck,
  Tags,
  Users,
  type LucideIcon,
} from 'lucide-react';
import {
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSeparator,
} from '@owox/ui/components/dropdown-menu';
import type { MouseEvent } from 'react';
import { NavLink, useNavigate } from 'react-router';
import { useFlags } from '../../../app/store/hooks';
import { getCloudBillingOrigin } from '../../../features/cloud-billing/cloud-billing';
import { checkVisible } from '../../../utils';
import { useProjectRoute } from '../../../shared/hooks';

type SettingsSubItem =
  | {
      kind: 'internal';
      title: string;
      /** Path relative to /project-settings, '' = index. For absolute paths starting with '/' — used as-is. */
      path: string;
      icon: LucideIcon;
      isVisible?: (flags: Record<string, unknown> | null) => boolean;
    }
  | {
      kind: 'separator';
    };

const settingsItems: SettingsSubItem[] = [
  { kind: 'internal', title: 'Overview', path: '', icon: Settings },
  { kind: 'internal', title: 'Members', path: 'members', icon: Users },
  { kind: 'internal', title: 'Contexts', path: 'contexts', icon: Tags },
  {
    kind: 'internal',
    title: 'Credit consumption',
    path: 'credit',
    icon: Gem,
    isVisible: flags => getCloudBillingOrigin(flags) !== null,
  },
  {
    kind: 'internal',
    title: 'Subscription',
    path: 'subscription',
    icon: BriefcaseBusiness,
    isVisible: flags => getCloudBillingOrigin(flags) !== null,
  },
  {
    kind: 'internal',
    title: 'License keys',
    path: 'license-keys',
    icon: ShieldCheck,
    isVisible: flags => checkVisible('LICENSE_ISSUANCE_ENABLED', 'true', flags),
  },
  { kind: 'internal', title: 'Notifications', path: 'notifications', icon: Bell },
  { kind: 'separator' },
  {
    kind: 'internal',
    title: 'My API Keys',
    path: '/me/api-keys',
    icon: KeyRound,
  },
];

/**
 * Sub-dropdown that mirrors `SwitchProjectMenu`: the parent dropdown shows
 * a single "Project settings" trigger which expands into the full list of
 * project-settings tabs. Keeps the parent menu compact while exposing every
 * sub-page in one hover.
 */
interface ProjectSettingsSubmenuProps {
  onClose: () => void;
}

export function ProjectSettingsSubmenu({ onClose }: ProjectSettingsSubmenuProps) {
  const { flags } = useFlags();
  const { scope } = useProjectRoute();
  const navigate = useNavigate();

  const visible = settingsItems.filter(item => {
    if (item.kind === 'separator') return true;
    return item.isVisible?.(flags) ?? true;
  });

  const handleTriggerClick = (event: MouseEvent) => {
    event.preventDefault();
    void navigate(scope('/project-settings'));
    onClose();
  };

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger
        className='flex cursor-pointer items-center gap-2'
        onClick={handleTriggerClick}
      >
        <Settings className='h-4 w-4' />
        Project settings
      </DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent>
          {visible.map((item, index) => {
            if (item.kind === 'separator') {
              return <DropdownMenuSeparator key={`sep-${String(index)}`} />;
            }
            const Icon = item.icon;
            const { path } = item;
            const to = path.startsWith('/')
              ? scope(path)
              : scope(`/project-settings${path ? `/${path}` : ''}`);
            return (
              <DropdownMenuItem asChild key={path || 'overview'}>
                <NavLink to={to} className='flex items-center gap-2'>
                  <Icon className='h-4 w-4' />
                  {item.title}
                </NavLink>
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  );
}
