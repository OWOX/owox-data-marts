import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { SidebarProvider } from '@owox/ui/components/sidebar';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MainMenu } from './MainMenu';

vi.mock('../../../features/idp', () => ({
  useAuth: () => ({
    status: 'authenticated',
    user: {
      id: 'user-1',
      projectId: 'project-1',
      roles: ['viewer'],
    },
  }),
}));

const SECTION_OPEN_KEY = 'sidebar_data_marts_section_open';

const toggleButton = () => screen.getByRole('button', { name: 'Toggle Data Marts section' });
const linkLabels = () => screen.getAllByRole('link').map(link => link.textContent);

describe('MainMenu', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('hides the Data Mart sub-items by default', () => {
    renderMenu('/ui/project-1/data-marts');

    expect(toggleButton()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: 'Reports' })).not.toBeInTheDocument();
    expect(linkLabels()).toEqual([
      'Data Marts',
      'Storages',
      'Connectors',
      'Destinations',
      'Credentials',
    ]);
  });

  it('shows and hides the sub-items with the toggle and saves the state', () => {
    renderMenu('/ui/project-1/data-marts');

    fireEvent.click(toggleButton());

    expect(toggleButton()).toHaveAttribute('aria-expanded', 'true');
    expect(
      screen.getByRole('link', { name: 'Reports' }).closest('[data-sidebar="menu-sub"]')
    ).not.toBeNull();
    expect(localStorage.getItem(SECTION_OPEN_KEY)).toBe('true');

    fireEvent.click(toggleButton());

    expect(toggleButton()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: 'Reports' })).not.toBeInTheDocument();
    expect(localStorage.getItem(SECTION_OPEN_KEY)).toBe('false');
  });

  it('opens the section on load when the saved state says so', () => {
    localStorage.setItem(SECTION_OPEN_KEY, 'true');
    renderMenu('/ui/project-1/data-marts');

    expect(toggleButton()).toHaveAttribute('aria-expanded', 'true');
    expect(linkLabels()).toEqual([
      'Data Marts',
      'Models',
      'Reports',
      'Triggers',
      'Run History',
      'Storages',
      'Connectors',
      'Destinations',
      'Credentials',
    ]);
  });

  it('marks Data Marts active on a sub-page while the section is closed', () => {
    renderMenu('/ui/project-1/data-marts/reports');

    expect(screen.getByRole('link', { name: 'Data Marts' })).toHaveClass('bg-sidebar-active');

    fireEvent.click(toggleButton());

    expect(screen.getByRole('link', { name: 'Reports' })).toHaveClass('bg-sidebar-active');
    expect(screen.getByRole('link', { name: 'Data Marts' })).not.toHaveClass('bg-sidebar-active');
  });

  it('marks Data Marts as the current item on a sub-page only while the section is closed', () => {
    renderMenu('/ui/project-1/data-marts/reports');

    expect(screen.getByRole('link', { name: 'Data Marts' })).toHaveAttribute(
      'aria-current',
      'true'
    );

    fireEvent.click(toggleButton());

    expect(screen.getByRole('link', { name: 'Data Marts' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('link', { name: 'Reports' })).toHaveAttribute('aria-current', 'page');
  });

  it('keeps the Data Marts page itself as the current page', () => {
    renderMenu('/ui/project-1/data-marts');

    expect(screen.getByRole('link', { name: 'Data Marts' })).toHaveAttribute(
      'aria-current',
      'page'
    );
  });

  it('keeps the icon-only sidebar without an active Data Marts icon on a sub-page', () => {
    renderMenu('/ui/project-1/data-marts/reports', { sidebarOpen: false });

    const dataMarts = screen.getByRole('link', { name: 'Data Marts' });
    expect(dataMarts).not.toHaveClass('bg-sidebar-active');
    expect(dataMarts).not.toHaveAttribute('aria-current');
  });

  describe('with the section open', () => {
    beforeEach(() => {
      localStorage.setItem(SECTION_OPEN_KEY, 'true');
    });

    it.each([
      ['Models', '/ui/project-1/data-marts/models'],
      ['Reports', '/ui/project-1/data-marts/reports'],
      ['Triggers', '/ui/project-1/data-marts/schedules'],
      ['Run History', '/ui/project-1/data-marts/runs'],
    ])(
      'marks the project-wide %s item active without also activating Data Marts',
      (label, path) => {
        renderMenu(path);

        expect(screen.getByRole('link', { name: label })).toHaveClass('bg-sidebar-active');
        expect(screen.getByRole('link', { name: 'Data Marts' })).not.toHaveClass(
          'bg-sidebar-active'
        );
      }
    );

    it('keeps the production active background instead of SidebarMenu data-active accent', () => {
      renderMenu('/ui/project-1/data-marts/reports');

      const activeProjectItem = screen.getByRole('link', { name: 'Reports' });
      const inactiveParentItem = screen.getByRole('link', { name: 'Data Marts' });

      expect(activeProjectItem).toHaveClass(
        'bg-sidebar-active',
        'text-sidebar-active-foreground',
        'shadow-sm'
      );
      expect(activeProjectItem).not.toHaveAttribute('data-active', 'true');
      expect(inactiveParentItem).not.toHaveAttribute('data-active', 'true');
    });
  });

  it('keeps the Insights page out of Data Marts without a menu link', () => {
    localStorage.setItem(SECTION_OPEN_KEY, 'true');
    renderMenu('/ui/project-1/data-marts/insights');

    expect(screen.queryByRole('link', { name: 'Insights' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Data Marts' })).not.toHaveClass('bg-sidebar-active');
  });
});

function renderMenu(pathname: string, { sidebarOpen = true } = {}) {
  return render(
    <MemoryRouter initialEntries={[pathname]}>
      <SidebarProvider defaultOpen={sidebarOpen}>
        <MainMenu />
      </SidebarProvider>
    </MemoryRouter>
  );
}
