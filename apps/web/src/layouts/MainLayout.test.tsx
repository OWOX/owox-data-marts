import type { ReactNode } from 'react';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setPluginLoading } from '../app/api/api-loading';
import type { User } from '../features/idp/types';
import MainLayout from './MainLayout';
import { useSuppressLayoutTrigger } from './LayoutTriggerContext';
import { CloudProjectCreationProvider } from '../features/project-settings/management/CloudProjectCreationProvider';

const currentUser = vi.hoisted(() => ({
  value: null as User | null,
}));

vi.mock('../features/idp', () => ({
  AuthGuard: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock('../features/idp/components/ProjectIdGuard', () => ({
  ProjectIdGuard: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock('../features/idp/components/ProjectRoleGuard', () => ({
  ProjectRoleGuard: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock('../features/idp/hooks', () => ({
  useUser: () => currentUser.value,
}));

vi.mock('../features/idp/hooks/useAuthState', () => ({
  useUser: () => currentUser.value,
}));

vi.mock('../app/store/hooks', () => ({
  useFlags: () => ({ flags: null }),
}));

vi.mock('../features/whats-new', () => ({ WhatsNewAnnouncer: () => null }));

vi.mock('../components/AppSidebar', () => ({
  AppSidebar: () => <div data-testid='full-app-sidebar'>Full app sidebar</div>,
}));

vi.mock('../components/AppSidebar/ProjectMenu', () => ({
  SidebarProjectMenu: ({ restricted }: { restricted?: boolean }) => (
    <div data-restricted={String(Boolean(restricted))} data-testid='sidebar-project-menu'>
      Switch project
    </div>
  ),
}));

vi.mock('../components/AppSidebar/HelpMenu', () => ({
  HelpMenu: () => <div>Help</div>,
}));

vi.mock('../components/AppSidebar/UserMenu', () => ({
  UserMenu: () => <div>User menu</div>,
}));

vi.mock('../components/Logo', () => ({
  Logo: () => <span>Logo</span>,
}));

describe('MainLayout', () => {
  beforeEach(() => {
    currentUser.value = user([]);
  });

  afterEach(() => {
    act(() => {
      setPluginLoading({ active: false });
    });
  });

  it('shows the plugin progress in the top loading bar', () => {
    const { container } = renderLayout();

    act(() => {
      setPluginLoading({ active: true, progress: 0.4 });
    });

    expect(container.querySelector('[style*="width: 40%"]')).not.toBeNull();
  });

  it('renders the restricted project shell for users with empty project roles', () => {
    renderLayout();

    expect(screen.getByTestId('restricted-project-sidebar')).toBeInTheDocument();
    expect(screen.queryByTestId('full-app-sidebar')).not.toBeInTheDocument();
    expect(screen.getByTestId('sidebar-project-menu')).toHaveAttribute('data-restricted', 'true');
    expect(screen.getByText('Switch project')).toBeInTheDocument();
    expect(screen.getByText('Access required')).toBeInTheDocument();
    expect(screen.getByText('Data Marts').closest('button')).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    expect(screen.getByText('Request access page')).toBeInTheDocument();
  });

  it('renders the regular app sidebar for users with project roles', () => {
    currentUser.value = user(['viewer']);

    renderLayout();

    expect(screen.getByTestId('full-app-sidebar')).toBeInTheDocument();
    expect(screen.queryByTestId('restricted-project-sidebar')).not.toBeInTheDocument();
    expect(screen.getByText('Request access page')).toBeInTheDocument();
  });

  it.each([
    ['a%2Fb', false],
    ['a%3Fb', false],
    ['a%23b', false],
    ['a%5Cb', false],
    ['a-1_b.c', true],
    ['a%20b', true],
  ])('opens a page only for an ID of one path segment: %s', (id, opens) => {
    currentUser.value = user(['viewer']);

    renderLayout(<div>Data Mart page</div>, `data-marts/${id}/insights/files/x/y`);

    expect(screen.queryByText('Data Mart page') !== null).toBe(opens);
    expect(screen.queryByText('Guide Me Home') !== null).toBe(!opens);
  });

  describe('on a phone', () => {
    const desktopWidth = window.innerWidth;
    beforeEach(() => {
      window.innerWidth = 402;
    });
    afterEach(() => {
      window.innerWidth = desktopWidth;
    });

    it.each<{ roles: User['roles'] }>([{ roles: [] }, { roles: ['viewer'] }])(
      'shows the floating menu button on a page without its own (roles $roles)',
      ({ roles }) => {
        currentUser.value = user(roles);

        renderLayout();

        expect(screen.getByRole('button', { name: 'Toggle Sidebar' })).toBeInTheDocument();
      }
    );

    it.each<{ roles: User['roles'] }>([{ roles: [] }, { roles: ['viewer'] }])(
      'leaves the menu button to a page that draws its own (roles $roles)',
      ({ roles }) => {
        currentUser.value = user(roles);

        renderLayout(<PageWithOwnMenuButton />);

        expect(screen.getByText('Plugin page')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Toggle Sidebar' })).not.toBeInTheDocument();
      }
    );
  });
});

function PageWithOwnMenuButton() {
  useSuppressLayoutTrigger();
  return <div>Plugin page</div>;
}

function renderLayout(page: ReactNode = <div>Request access page</div>, path = 'request-access') {
  return render(
    <CloudProjectCreationProvider>
      <MemoryRouter initialEntries={[`/ui/project-1/${path}`]}>
        <Routes>
          <Route path='/ui/:projectId' element={<MainLayout />}>
            <Route path='request-access' element={page} />
            <Route path='data-marts/:id/insights/files/*' element={page} />
          </Route>
        </Routes>
      </MemoryRouter>
    </CloudProjectCreationProvider>
  );
}

function user(roles: User['roles']): User {
  return {
    id: 'user-1',
    email: 'user@example.com',
    roles,
    projectId: 'project-1',
    projectTitle: 'Project 1',
  };
}
