import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AppSidebar } from './AppSidebar';

vi.mock('@owox/ui/components/sidebar', () => {
  const Passthrough = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    Sidebar: Passthrough,
    SidebarContent: Passthrough,
    SidebarFooter: Passthrough,
    SidebarGroup: Passthrough,
    SidebarHeader: Passthrough,
    SidebarGroupContent: Passthrough,
    SidebarRail: () => null,
  };
});
vi.mock('@owox/ui/components/separator', () => ({ Separator: () => null }));
vi.mock('./ProjectMenu', () => ({ SidebarProjectMenu: () => null }));
vi.mock('./UserMenu', () => ({ UserMenu: () => null }));
vi.mock('./ActionButton', () => ({ ActionButton: () => null }));
vi.mock('./SearchButton', () => ({ SearchButton: () => null }));
vi.mock('./PluginsMenu/PluginsMenu', () => ({ PluginsMenu: () => null }));
vi.mock('./MainMenu', () => ({ MainMenu: () => null }));
vi.mock('./HelpMenu', () => ({ HelpMenu: () => null }));
vi.mock('./SetupChecklist', () => ({ SetupChecklistBlock: () => <div>setup checklist</div> }));
vi.mock('./SetupChecklist/useSetupChecklistVisibility', () => ({
  useSetupChecklistVisibility: () => ({ isVisible: true, show: vi.fn(), hide: vi.fn() }),
}));

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppSidebar />
    </MemoryRouter>
  );
}

describe('AppSidebar setup checklist', () => {
  it('shows the checklist on regular pages', () => {
    renderAt('/ui/p1/data-marts');

    expect(screen.getByText('setup checklist')).toBeInTheDocument();
  });

  it('hides the checklist on the quick setup route', () => {
    renderAt('/ui/p1/quick-setup');

    expect(screen.queryByText('setup checklist')).not.toBeInTheDocument();
  });
});
