import { KeyRound, Settings } from 'lucide-react';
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
import { getProjectSettingsTabs } from '../../../features/project-settings/project-settings-tabs';
import { useProjectRoute } from '../../../shared/hooks';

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

  const tabs = getProjectSettingsTabs(flags);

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
          {tabs.map(({ name, path, icon: Icon }) => (
            <DropdownMenuItem asChild key={path}>
              <NavLink
                to={scope(path === '.' ? '/project-settings' : `/project-settings/${path}`)}
                className='flex items-center gap-2'
              >
                <Icon className='h-4 w-4' />
                {name}
              </NavLink>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <NavLink to={scope('/me/api-keys')} className='flex items-center gap-2'>
              <KeyRound className='h-4 w-4' />
              My API Keys
            </NavLink>
          </DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  );
}
