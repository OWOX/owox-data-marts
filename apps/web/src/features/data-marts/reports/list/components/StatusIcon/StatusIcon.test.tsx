// @vitest-environment happy-dom
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { StatusIcon } from './StatusIcon';
import { ReportStatusEnum } from '../../../shared/enums/report-status.enum';

vi.mock('@owox/ui/components/tooltip', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: ReactNode }) => children,
  TooltipProvider: ({ children }: { children: ReactNode }) => children,
  TooltipContent: ({ children }: { children: ReactNode }) => <div role='tooltip'>{children}</div>,
}));

describe('StatusIcon', () => {
  it('shows the stored reason for a restricted report', () => {
    render(<StatusIcon status={ReportStatusEnum.RESTRICTED} error='stored text' />);

    expect(screen.getByRole('tooltip')).toHaveTextContent('stored text');
    expect(screen.getByRole('img')).toHaveAttribute('aria-label', 'Restricted: stored text');
  });

  it('keeps the bare word for a restricted report without a reason', () => {
    render(<StatusIcon status={ReportStatusEnum.RESTRICTED} error={null} />);

    expect(screen.getByRole('tooltip')).toHaveTextContent('Restricted');
  });

  it('keeps the error text for a failed run', () => {
    render(<StatusIcon status={ReportStatusEnum.ERROR} error='Boom' />);

    expect(screen.getByRole('tooltip')).toHaveTextContent('Boom');
  });
});
