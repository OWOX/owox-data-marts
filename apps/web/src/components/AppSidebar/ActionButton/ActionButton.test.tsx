import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionButton } from './ActionButton';

const mocks = vi.hoisted(() => ({ quickSetup: false, hasDataMarts: vi.fn() }));

vi.mock('../../../shared/hooks', () => ({
  useProjectRoute: () => ({ scope: (path: string) => `/ui/p1${path}` }),
}));
vi.mock('../../../features/quick-setup', () => ({ useQuickSetupEnabled: () => mocks.quickSetup }));
vi.mock('../../../features/data-marts/shared', () => ({
  dataMartService: { hasDataMarts: mocks.hasDataMarts },
}));

function Where() {
  const { pathname, search } = useLocation();
  return <div data-testid='where'>{pathname + search}</div>;
}

function renderButton(click: Parameters<typeof fireEvent.click>[1] = {}) {
  render(
    <MemoryRouter initialEntries={['/ui/p1/data-marts']}>
      <ActionButton />
      <Link to='/ui/p1/storages'>Storages</Link>
      <Routes>
        <Route path='*' element={<Where />} />
      </Routes>
    </MemoryRouter>
  );
  fireEvent.click(screen.getByText('New Data Mart'), click);
}

describe('ActionButton', () => {
  beforeEach(() => {
    mocks.quickSetup = false;
    mocks.hasDataMarts.mockReset();
  });

  it('opens the usual form when the quick setup is off', () => {
    renderButton();
    expect(screen.getByTestId('where').textContent).toBe('/ui/p1/data-marts/create');
    expect(mocks.hasDataMarts).not.toHaveBeenCalled();
  });

  it('opens the quick setup in a project without Data Marts', async () => {
    mocks.quickSetup = true;
    mocks.hasDataMarts.mockResolvedValue(false);
    renderButton();
    await waitFor(() => {
      expect(screen.getByTestId('where').textContent).toBe('/ui/p1/quick-setup?new');
    });
  });

  it('opens the usual form when the project has Data Marts', async () => {
    mocks.quickSetup = true;
    mocks.hasDataMarts.mockResolvedValue(true);
    renderButton();
    await waitFor(() => {
      expect(screen.getByTestId('where').textContent).toBe('/ui/p1/data-marts/create');
    });
  });

  it('opens the usual form when the check fails', async () => {
    mocks.quickSetup = true;
    mocks.hasDataMarts.mockRejectedValue(new Error('offline'));
    renderButton();
    await waitFor(() => {
      expect(screen.getByTestId('where').textContent).toBe('/ui/p1/data-marts/create');
    });
  });

  it('leaves a modified click to the browser, so it can open a new tab', () => {
    mocks.quickSetup = true;
    renderButton({ metaKey: true });
    expect(mocks.hasDataMarts).not.toHaveBeenCalled();
  });

  it('checks once while a check is in flight', async () => {
    mocks.quickSetup = true;
    mocks.hasDataMarts.mockResolvedValue(false);
    renderButton();
    fireEvent.click(screen.getByText('New Data Mart'));
    await waitFor(() => {
      expect(screen.getByTestId('where').textContent).toBe('/ui/p1/quick-setup?new');
    });
    expect(mocks.hasDataMarts).toHaveBeenCalledTimes(1);
  });

  it('leaves the user where they went while the check ran', async () => {
    mocks.quickSetup = true;
    let answer: (has: boolean) => void = () => undefined;
    mocks.hasDataMarts.mockReturnValue(new Promise<boolean>(resolve => (answer = resolve)));
    renderButton();
    expect(screen.getByText('New Data Mart').closest('a')).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(screen.getByText('Storages'));
    answer(false);
    await waitFor(() => {
      expect(screen.getByText('New Data Mart').closest('a')).toHaveAttribute('aria-busy', 'false');
    });
    expect(screen.getByTestId('where').textContent).toBe('/ui/p1/storages');
  });
});
