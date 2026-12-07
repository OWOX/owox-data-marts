// @vitest-environment happy-dom
import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DataMartHealthStatusCell } from './DataMartHealthStatusCell';
import { DataMartDefinitionType } from '../../../../shared';
import { DataMartRunStatus } from '../../../../shared/enums/data-mart-run-status.enum';
import { DataMartStatus } from '../../../../shared/enums/data-mart-status.enum';
import { DataMartHealthStatus } from '../../../../shared/types';
import type { DataMartListItem } from '../../../model/types';

const health = vi.hoisted(() => ({ runs: {} as Record<string, unknown> }));

vi.mock('@owox/ui/components/tooltip', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: ReactNode }) => children,
  TooltipProvider: ({ children }: { children: ReactNode }) => children,
  TooltipContent: ({ children }: { children: ReactNode }) => <div role='tooltip'>{children}</div>,
}));

vi.mock('../../../../../../shared/hooks/useProjectId', () => ({
  useProjectId: () => 'project-1',
}));

vi.mock('../../../model/hooks', () => ({
  useDataMartHealthStatus: () => ({
    healthStatus: DataMartHealthStatus.MIXED_RUNS,
    isLoading: false,
    isFetched: true,
    latestRunsByType: health.runs,
    prefetch: vi.fn(),
  }),
}));

vi.mock('../../../../../cloud-billing/CreditConsumptionLink', () => ({
  UPGRADE_PLAN_WORDS: 'Upgrade your plan',
  CreditConsumptionText: ({ text, words, source }: Record<string, string>) => (
    <span data-testid='creditLink' data-words={words} data-source={source}>
      {text}
    </span>
  ),
}));

const CREDITS_ERROR =
  'You’ve reached the credit limit for this OWOX Data Marts project. Upgrade your plan to get more credits.';

const run = (status: DataMartRunStatus) => ({
  id: 'r',
  status,
  createdAt: new Date('2026-06-04T12:00:00.000Z'),
  triggerType: 'MANUAL',
  errors:
    status === DataMartRunStatus.RESTRICTED
      ? [JSON.stringify({ type: 'error', at: '2026-06-04T12:00:01.000Z', error: CREDITS_ERROR })]
      : [],
});

const dataMart = (definitionType: DataMartDefinitionType) =>
  ({
    id: 'dm-1',
    title: 'Mart',
    status: { code: DataMartStatus.PUBLISHED },
    definitionType,
  }) as unknown as DataMartListItem;

async function openCard(definitionType = DataMartDefinitionType.SQL) {
  const { container } = render(
    <MemoryRouter>
      <DataMartHealthStatusCell row={{ original: dataMart(definitionType) }} />
    </MemoryRouter>
  );
  const trigger = container.querySelector('.group')!;
  fireEvent.pointerEnter(trigger);
  fireEvent.mouseEnter(trigger);
  await screen.findByText('Recent run history for last 30 days');
}

describe('DataMartHealthStatusCell', () => {
  beforeEach(() => {
    health.runs = { connector: null, report: run(DataMartRunStatus.SUCCESS), insight: null };
  });

  it('shows the error of a restricted run with the credits link', async () => {
    health.runs = { connector: null, report: run(DataMartRunStatus.RESTRICTED), insight: null };
    await openCard();

    const message = screen.getByTestId('creditLink');
    expect(message).toHaveTextContent(CREDITS_ERROR);
    expect(message).toHaveAttribute('data-words', 'Upgrade your plan');
    expect(message).toHaveAttribute('data-source', 'data_marts_list');
  });

  it('shows the error when the shown connector run is restricted', async () => {
    health.runs = {
      connector: run(DataMartRunStatus.RESTRICTED),
      report: null,
      insight: null,
    };
    await openCard(DataMartDefinitionType.CONNECTOR);

    expect(screen.getByTestId('creditLink')).toHaveTextContent(CREDITS_ERROR);
  });

  it('has no credits link when no shown run is restricted', async () => {
    health.runs = {
      connector: null,
      report: run(DataMartRunStatus.SUCCESS),
      insight: run(DataMartRunStatus.FAILED),
    };
    await openCard();

    expect(screen.queryByTestId('creditLink')).toBeNull();
  });

  it('ignores a restricted connector run that the card does not show', async () => {
    health.runs = {
      connector: run(DataMartRunStatus.RESTRICTED),
      report: run(DataMartRunStatus.SUCCESS),
      insight: run(DataMartRunStatus.SUCCESS),
    };
    await openCard(DataMartDefinitionType.SQL);

    expect(screen.queryByTestId('creditLink')).toBeNull();
  });
});
