import { ProjectBlockedReason } from '../enums/project-blocked-reason.enum';
import { InternalProjectBillingService } from '../services/project-billing/internal-project-billing.service';
import { ProjectCreditsFacadeImpl } from './project-credits.facade.impl';

describe('ProjectCreditsFacadeImpl', () => {
  const canPerformOperations = jest.fn();
  const facade = new ProjectCreditsFacadeImpl({
    canPerformOperations,
  } as unknown as InternalProjectBillingService);

  beforeEach(() => canPerformOperations.mockReset());

  it('returns true when the project is blocked for credits', async () => {
    canPerformOperations.mockResolvedValue({
      allowed: false,
      blockedReasons: [
        ProjectBlockedReason.OVERDRAFT_LIMIT_EXCEEDED,
        ProjectBlockedReason.BI_PROJECT_NOT_ACTIVE,
      ],
    });
    await expect(facade.creditsUsedUp('project-1')).resolves.toBe(true);
    expect(canPerformOperations).toHaveBeenCalledWith('project-1');
  });

  it.each([
    [{ allowed: true, blockedReasons: [] }],
    [{ allowed: false, blockedReasons: [ProjectBlockedReason.BI_PROJECT_NOT_ACTIVE] }],
    [{ allowed: true, blockedReasons: [ProjectBlockedReason.OVERDRAFT_LIMIT_EXCEEDED] }],
  ])('returns false for %j', async response => {
    canPerformOperations.mockResolvedValue(response);
    await expect(facade.creditsUsedUp('project-1')).resolves.toBe(false);
  });

  it('returns false when the Balance API fails', async () => {
    canPerformOperations.mockRejectedValue(new Error('503'));
    await expect(facade.creditsUsedUp('project-1')).resolves.toBe(false);
  });
});
