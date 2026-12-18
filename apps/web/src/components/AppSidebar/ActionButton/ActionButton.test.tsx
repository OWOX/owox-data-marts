import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionButton } from './ActionButton';

const mocks = vi.hoisted(() => ({ quickSetup: false, getDataMarts: vi.fn() }));

vi.mock('../../../shared/hooks', () => ({
  useProjectRoute: () => ({ scope: (path: string) => `/ui/p1${path}` }),
}));
vi.mock('../../../features/quick-setup', () => ({ useQuickSetupEnabled: () => mocks.quickSetup }));
vi.mock('../../../features/data-marts/shared', () => ({
  dataMartService: { getDataMarts: mocks.getDataMarts },
}));

function Where() {
  const { pathname, search } = useLocation();
  return <div data-testid='where'>{pathname + search}</div>;
}

function renderButton() {
  render(
    <MemoryRouter initialEntries={['/ui/p1/data-marts']}>
      <ActionButton />
      <Routes>
        <Route path='*' element={<Where />} />
      </Routes>
    </MemoryRouter>
  );
  fireEvent.click(screen.getByText('New Data Mart'));
}

describe('ActionButton', () => {
  beforeEach(() => {
    mocks.quickSetup = false;
    mocks.getDataMarts.mockReset();
  });

  it('opens the usual form when the quick setup is off', () => {
    renderButton();
    expect(screen.getByTestId('where').textContent).toBe('/ui/p1/data-marts/create');
    expect(mocks.getDataMarts).not.toHaveBeenCalled();
  });

  it('opens the quick setup in a project without Data Marts', async () => {
    mocks.quickSetup = true;
    mocks.getDataMarts.mockResolvedValue([]);
    renderButton();
    await waitFor(() => {
      expect(screen.getByTestId('where').textContent).toBe('/ui/p1/quick-setup?new');
    });
  });

  it('opens the usual form when the project has Data Marts', async () => {
    mocks.quickSetup = true;
    mocks.getDataMarts.mockResolvedValue([{ id: 'dm1' }]);
    renderButton();
    await waitFor(() => {
      expect(screen.getByTestId('where').textContent).toBe('/ui/p1/data-marts/create');
    });
  });

  it('opens the usual form when the check fails', async () => {
    mocks.quickSetup = true;
    mocks.getDataMarts.mockRejectedValue(new Error('offline'));
    renderButton();
    await waitFor(() => {
      expect(screen.getByTestId('where').textContent).toBe('/ui/p1/data-marts/create');
    });
  });
});
