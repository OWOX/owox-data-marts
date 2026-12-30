import { useState } from 'react';
import { Outlet, useParams } from 'react-router';
import {
  SidebarInset,
  SidebarProvider,
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from '@owox/ui/components/sidebar';
import { AppSidebar } from '../components/AppSidebar';
import { storageService } from '../services';
import { GlobalLoader, LoadingProvider, useLoading } from '../shared/components/GlobalLoader';
import { Toaster as SonnerToaster } from '@owox/ui/components/sonner';
import { Toaster as HotToaster } from '../shared/components/Toaster';
import { useUser } from '../features/idp/hooks';
import { AccountAuthGuards, ProjectAuthGuards } from './ProjectAuthGuards';
import { Separator } from '@owox/ui/components/separator';
import { ArchiveRestore, Box, DatabaseIcon, LockKeyhole } from 'lucide-react';
import { HelpMenu } from '../components/AppSidebar/HelpMenu';
import { UserMenu } from '../components/AppSidebar/UserMenu';
import { SidebarProjectMenu } from '../components/AppSidebar/ProjectMenu';
import { CloudProjectListRefresh } from '../features/project-settings/management/CloudProjectCreationProvider';
import { WhatsNewAnnouncer } from '../features/whats-new';
import { LayoutTriggerContext } from './LayoutTriggerContext';
import NotFound from '../pages/NotFound';

// Constants
const SIDEBAR_STATE_KEY = 'sidebar_state';
const RESTRICTED_NAV_ITEMS = [
  { title: 'Data Marts', icon: Box },
  { title: 'Storages', icon: DatabaseIcon },
  { title: 'Destinations', icon: ArchiveRestore },
];
const ignoreSetupChecklist = () => undefined;

function RestrictedProjectSidebar() {
  return (
    <Sidebar variant='inset' collapsible='icon' data-testid='restricted-project-sidebar'>
      <SidebarHeader>
        <SidebarProjectMenu restricted />
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  aria-disabled='true'
                  className='text-muted-foreground hover:text-muted-foreground cursor-default hover:bg-transparent'
                  tooltip='Waiting for project access'
                >
                  <LockKeyhole className='size-4 shrink-0' />
                  <span>Access required</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              {RESTRICTED_NAV_ITEMS.map(item => {
                const Icon = item.icon;
                return (
                  <SidebarMenuItem key={item.title}>
                    <SidebarMenuButton
                      aria-disabled='true'
                      className='text-muted-foreground/70 hover:text-muted-foreground/70 cursor-not-allowed hover:bg-transparent'
                      tooltip='Request access to use this section'
                    >
                      <Icon className='size-4 shrink-0' />
                      <span>{item.title}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter>
        <HelpMenu openSetupChecklist={ignoreSetupChecklist} />
        <Separator />
        <UserMenu />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

function MainLayoutContent({
  accountOnly,
  triggerSuppressed,
}: {
  accountOnly: boolean;
  triggerSuppressed: boolean;
}) {
  const { state, isMobile } = useSidebar();
  const user = useUser();
  const isCollapsed = state === 'collapsed';
  const showTrigger = (isMobile || isCollapsed) && !triggerSuppressed;
  const { isLoading, progress } = useLoading();
  const hasEmptyProjectRoles = Array.isArray(user?.roles) && user.roles.length === 0;
  const Guards = accountOnly ? AccountAuthGuards : ProjectAuthGuards;
  // The router decodes an ID, and the pages put it into a request path, so it must be one segment.
  const hasValidIds = Object.entries(useParams()).every(
    ([name, value = '']) => name === '*' || !/[/\\?#]/.test(value)
  );

  return (
    <>
      {/* New Sonner toaster for shared UI toasts */}
      <SonnerToaster position='bottom-right' closeButton />
      {/* Legacy react-hot-toast Toaster to keep previously configured toasts working */}
      <HotToaster />
      <GlobalLoader isLoading={isLoading} progress={progress} />
      <Guards>
        <CloudProjectListRefresh />
        {user && hasEmptyProjectRoles ? (
          <>
            <RestrictedProjectSidebar />
            <SidebarInset className='min-w-0'>
              {showTrigger && <SidebarTrigger />}
              <Outlet />
            </SidebarInset>
          </>
        ) : (
          <>
            <AppSidebar variant='inset' collapsible='icon' />
            <WhatsNewAnnouncer />
            <SidebarInset className='min-w-0'>
              {showTrigger && <SidebarTrigger />}
              {hasValidIds ? <Outlet /> : <NotFound />}
            </SidebarInset>
          </>
        )}
      </Guards>
    </>
  );
}

function MainLayout({ accountOnly = false }: { accountOnly?: boolean }) {
  // Read the initial state from localStorage using our service
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => {
    // Get value as boolean, default to true if not found
    return storageService.get(SIDEBAR_STATE_KEY, 'boolean') ?? true;
  });
  const [triggerSuppressed, setTriggerSuppressed] = useState(false);

  // Save state to localStorage using our service
  const handleSidebarChange = (open: boolean) => {
    setSidebarOpen(open);
    storageService.set(SIDEBAR_STATE_KEY, open);
  };

  return (
    <LoadingProvider>
      <SidebarProvider open={sidebarOpen} onOpenChange={handleSidebarChange}>
        <LayoutTriggerContext.Provider value={setTriggerSuppressed}>
          <MainLayoutContent accountOnly={accountOnly} triggerSuppressed={triggerSuppressed} />
        </LayoutTriggerContext.Provider>
      </SidebarProvider>
    </LoadingProvider>
  );
}

export default MainLayout;
