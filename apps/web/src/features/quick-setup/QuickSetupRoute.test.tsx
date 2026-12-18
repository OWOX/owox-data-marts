import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';
import { useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QuickSetupRoute } from './QuickSetupRoute';

const user = vi.hoisted(() => ({ roles: [] as string[] }));
const pageLoaded = vi.hoisted(() => vi.fn());
const pageMounted = vi.hoisted(() => vi.fn());
const flag = vi.hoisted(() => ({ enabled: true }));

vi.mock('../../shared/hooks', () => ({
  useProjectRoute: () => ({ scope: (path: string) => path }),
}));
vi.mock('./model/feature-flag', () => ({ useQuickSetupEnabled: () => flag.enabled }));

vi.mock('../idp/hooks/useAuthState', () => ({
  useUser: () => ({ roles: user.roles }),
}));

vi.mock('./QuickSetupPage', () => {
  pageLoaded();
  return {
    default: function Page() {
      useEffect(() => {
        pageMounted();
      }, []);
      return <div>quick setup page</div>;
    },
  };
});

function renderRoute() {
  return render(
    <MemoryRouter>
      <QuickSetupRoute />
    </MemoryRouter>
  );
}

describe('QuickSetupRoute', () => {
  beforeEach(() => {
    pageLoaded.mockClear();
    pageMounted.mockClear();
    flag.enabled = true;
  });

  it('sends the user to Data Marts while the quick setup is off', () => {
    flag.enabled = false;
    user.roles = ['admin'];
    render(
      <MemoryRouter initialEntries={['/quick-setup']}>
        <Routes>
          <Route path='/quick-setup' element={<QuickSetupRoute />} />
          <Route path='/data-marts' element={<div>data marts</div>} />
        </Routes>
      </MemoryRouter>
    );

    expect(screen.getByText('data marts')).toBeInTheDocument();
    expect(pageLoaded).not.toHaveBeenCalled();
  });

  it('denies viewers without loading the page module', () => {
    user.roles = ['viewer'];
    renderRoute();

    expect(screen.getByText('Access Denied')).toBeInTheDocument();
    expect(pageLoaded).not.toHaveBeenCalled();
  });

  it.each(['admin', 'editor'])('renders the page for %s', async role => {
    user.roles = [role];
    renderRoute();

    expect(await screen.findByText('quick setup page')).toBeInTheDocument();
  });

  it('opens the page afresh for each link with ?new, also while it is open', async () => {
    user.roles = ['admin'];
    function Nav() {
      const navigate = useNavigate();
      return <button onClick={() => void navigate('/quick-setup?new')}>new</button>;
    }
    render(
      <MemoryRouter initialEntries={['/quick-setup']}>
        <Nav />
        <Routes>
          <Route path='/quick-setup' element={<QuickSetupRoute />} />
        </Routes>
      </MemoryRouter>
    );
    await screen.findByText('quick setup page');
    expect(pageMounted).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'new' }));
    fireEvent.click(screen.getByRole('button', { name: 'new' }));
    await screen.findByText('quick setup page');

    expect(pageMounted).toHaveBeenCalledTimes(3);
  });
});
