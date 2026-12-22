import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QuickSetupState } from '../model/types';
import { QuickSetupCard } from './QuickSetupCard';

vi.mock('../../../shared/hooks', () => ({
  useProjectRoute: () => ({ scope: (path: string) => `/ui/p1${path}` }),
}));

const save = (patch: Partial<QuickSetupState>) => {
  localStorage.setItem(
    'owox.quick-setup.v1:p1:u1',
    JSON.stringify({
      goal: { sourceKind: 'connector', destinationKinds: [] },
      ids: {
        dataMartId: 'dm1',
        credentialIds: {},
        destinationIds: {},
        reportIds: {},
        triggerIds: [],
      },
      handoffs: {},
      ...patch,
    })
  );
};

const renderCard = (runs: { status: string; type: string }[] = [], dataMartId = 'dm1') =>
  render(
    <MemoryRouter>
      <QuickSetupCard projectId='p1' userId='u1' dataMartId={dataMartId} runs={runs} />
    </MemoryRouter>
  );

const action = (name: string) => screen.getByRole('link', { name });

describe('QuickSetupCard', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('shows nothing without a quick setup or on another Data Mart', () => {
    const { container, unmount } = renderCard();
    expect(container).toBeEmptyDOMElement();
    unmount();
    save({});
    expect(renderCard([], 'dm2').container).toBeEmptyDOMElement();
  });

  it('leads back to an unfinished setup', () => {
    save({});
    renderCard();
    expect(action('Continue setup')).toHaveAttribute('href', '/ui/p1/quick-setup');
  });

  it('follows the first load and offers the results once it ends', () => {
    save({ startPressedAtMs: 1, startCompletedAtMs: 2 });
    const { unmount } = renderCard([{ status: 'RUNNING', type: 'CONNECTOR' }]);
    expect(action('See progress')).toBeInTheDocument();
    unmount();
    renderCard([
      { status: 'SUCCESS', type: 'REPORT' },
      { status: 'FAILED', type: 'CONNECTOR' },
    ]);
    expect(action('See results')).toBeInTheDocument();
  });

  it('goes away once the outcome was seen in quick setup', () => {
    save({ startPressedAtMs: 1, startCompletedAtMs: 2, terminalSeenAtMs: { r1: 3 } });
    expect(renderCard().container).toBeEmptyDOMElement();
  });

  it('goes away once a setup that loads nothing has started', () => {
    save({
      goal: { sourceKind: 'table', destinationKinds: [] } as unknown as QuickSetupState['goal'],
      startPressedAtMs: 1,
      startCompletedAtMs: 2,
    });
    expect(renderCard().container).toBeEmptyDOMElement();
  });
});
