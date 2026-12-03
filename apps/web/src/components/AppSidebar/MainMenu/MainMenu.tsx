import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import { ChevronDown, ChevronRight } from 'lucide-react';
import {
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from '@owox/ui/components/sidebar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@owox/ui/components/tooltip';
import { storageService } from '../../../services';
import { useProjectRoute } from '../../../shared/hooks';
import { getActiveMenuItemClassName, isSameOrNestedPath } from '../menu-item-active';
import { MainMenuItems } from './items';
import type { MainMenuItem } from './types';

const DATA_MARTS_SECTION_OPEN_KEY = 'sidebar_data_marts_section_open';

const PROJECT_WIDE_DATA_MART_PATHS = [
  '/data-marts/models',
  '/data-marts/runs',
  '/data-marts/schedules',
  '/data-marts/reports',
  '/data-marts/insights',
];

export function MainMenu() {
  const { scope } = useProjectRoute();
  const location = useLocation();

  return (
    <SidebarMenu>
      {MainMenuItems.map(item =>
        item.children?.length ? (
          <MainMenuBranch key={item.title} item={item} pathname={location.pathname} scope={scope} />
        ) : (
          <MainMenuLeaf key={item.title} item={item} pathname={location.pathname} scope={scope} />
        )
      )}
    </SidebarMenu>
  );
}

interface MainMenuItemProps {
  item: MainMenuItem;
  pathname: string;
  scope: (path: string) => string;
}

function MainMenuLeaf({ item, pathname, scope }: MainMenuItemProps) {
  const Icon = item.icon;
  const href = scope(item.url);
  const isActive = isMenuItemActive(item.url, pathname, scope);

  return (
    <SidebarMenuItem key={item.title}>
      <Tooltip delayDuration={500}>
        <TooltipTrigger asChild>
          <SidebarMenuButton asChild className={getActiveMenuItemClassName(isActive)}>
            <Link to={href} aria-current={isActive ? 'page' : undefined}>
              <Icon className='size-4 shrink-0 transition-all' />
              <span>{item.title}</span>
              {item.badge && (
                <span className='bg-primary/20 text-primary ml-auto rounded-full px-2 py-0.5 text-xs'>
                  {item.badge}
                </span>
              )}
            </Link>
          </SidebarMenuButton>
        </TooltipTrigger>
        <TooltipContent side='right'>{item.title}</TooltipContent>
      </Tooltip>
    </SidebarMenuItem>
  );
}

function MainMenuBranch({ item, pathname, scope }: MainMenuItemProps) {
  const [isOpen, setIsOpen] = useState(
    () => storageService.get(DATA_MARTS_SECTION_OPEN_KEY, 'boolean') ?? false
  );
  const { state, isMobile } = useSidebar();
  const Icon = item.icon;
  const href = scope(item.url);
  const isActive = isMenuItemActive(item.url, pathname, scope);
  // A closed section still shows the user where they are. The icon-only sidebar keeps its old look.
  const isOnHiddenChild =
    !isOpen &&
    (state === 'expanded' || isMobile) &&
    (item.children ?? []).some(child => isMenuItemActive(child.url, pathname, scope));
  const toggleLabel = `Toggle ${item.title} section`;

  const toggle = () => {
    storageService.set(DATA_MARTS_SECTION_OPEN_KEY, !isOpen);
    setIsOpen(!isOpen);
  };

  return (
    <SidebarMenuItem key={item.title}>
      <Tooltip delayDuration={500}>
        <TooltipTrigger asChild>
          <SidebarMenuButton
            asChild
            className={getActiveMenuItemClassName(isActive || isOnHiddenChild)}
          >
            <Link to={href} aria-current={isActive ? 'page' : isOnHiddenChild ? 'true' : undefined}>
              <Icon className='size-4 shrink-0 transition-all' />
              <span>{item.title}</span>
              {item.badge && (
                <span className='bg-primary/20 text-primary ml-auto rounded-full px-2 py-0.5 text-xs'>
                  {item.badge}
                </span>
              )}
            </Link>
          </SidebarMenuButton>
        </TooltipTrigger>
        <TooltipContent side='right'>{item.title}</TooltipContent>
      </Tooltip>

      <Tooltip delayDuration={500}>
        <TooltipTrigger asChild>
          <SidebarMenuAction aria-label={toggleLabel} aria-expanded={isOpen} onClick={toggle}>
            {isOpen ? <ChevronDown /> : <ChevronRight />}
          </SidebarMenuAction>
        </TooltipTrigger>
        <TooltipContent side='right'>{toggleLabel}</TooltipContent>
      </Tooltip>

      {isOpen && (
        <SidebarMenuSub>
          {item.children?.map(child => {
            const ChildIcon = child.icon;
            const childHref = scope(child.url);
            const isChildActive = isMenuItemActive(child.url, pathname, scope);

            return (
              <SidebarMenuSubItem key={child.title}>
                <SidebarMenuSubButton asChild className={getActiveMenuItemClassName(isChildActive)}>
                  <Link to={childHref} aria-current={isChildActive ? 'page' : undefined}>
                    <ChildIcon className='size-4 shrink-0 transition-all' />
                    <span>{child.title}</span>
                  </Link>
                </SidebarMenuSubButton>
              </SidebarMenuSubItem>
            );
          })}
        </SidebarMenuSub>
      )}
    </SidebarMenuItem>
  );
}

function isMenuItemActive(
  itemUrl: string,
  pathname: string,
  scope: (path: string) => string
): boolean {
  if (itemUrl === '/data-marts') {
    const isProjectWideDataMartPage = PROJECT_WIDE_DATA_MART_PATHS.some(path =>
      isSameOrNestedPath(pathname, scope(path))
    );

    if (isProjectWideDataMartPage) {
      return false;
    }
  }

  return isSameOrNestedPath(pathname, scope(itemUrl));
}
