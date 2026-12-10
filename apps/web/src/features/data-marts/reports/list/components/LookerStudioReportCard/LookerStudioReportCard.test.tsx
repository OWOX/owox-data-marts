import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { trackCreditsLinkClick } from '../../../../../cloud-billing/cloud-billing';
import type { DataDestination } from '../../../../../data-destination/shared/model/types';
import { ReportStatusEnum } from '../../../shared/enums/report-status.enum';
import type { DataMartReport } from '../../../shared/model/types/data-mart-report';
import { LookerStudioReportCard } from './LookerStudioReportCard';

const CREDITS_ERROR =
  'You’ve reached the credit limit for this OWOX Data Marts project. Upgrade your plan to get more credits.';

const report = {
  id: 'report-1',
  lastRunDate: '2026-06-04T12:00:00.000Z',
  lastRunStatus: ReportStatusEnum.RESTRICTED,
  lastRunError: CREDITS_ERROR,
} as unknown as DataMartReport;

vi.mock('./hooks/useLookerStudioReport', () => ({
  useLookerStudioReport: () => ({
    existingReport: report,
    isLoading: false,
    isEnabled: true,
    isChecked: true,
    dynamicTitle: 'Looker Studio',
    handleSwitchChange: vi.fn(),
  }),
}));
vi.mock('../../../../../cloud-billing/cloud-billing', () => ({
  trackCreditsLinkClick: vi.fn(),
  useCreditsUsedUp: () => false,
  usePricingUrl: () => 'https://app.owox.com/ui/license-project/pricing',
}));

describe('LookerStudioReportCard', () => {
  it('links "Upgrade your plan" to Pricing without opening the report and tracks the card', () => {
    const onEditReport = vi.fn();
    render(
      <LookerStudioReportCard
        destination={{ id: 'destination-1' } as DataDestination}
        onEditReport={onEditReport}
      />
    );

    const link = screen.getByRole('link', { name: 'Upgrade your plan' });
    expect(link).toHaveAttribute('href', 'https://app.owox.com/ui/license-project/pricing');
    fireEvent.click(link);
    expect(trackCreditsLinkClick).toHaveBeenCalledWith('looker_studio_report');
    expect(onEditReport).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('Looker Studio'));
    expect(onEditReport).toHaveBeenCalledWith(report);
  });
});
