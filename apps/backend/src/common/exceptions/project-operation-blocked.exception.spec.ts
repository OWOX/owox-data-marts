import { ProjectBlockedReason } from '../../data-marts/enums/project-blocked-reason.enum';
import { ProjectOperationBlockedException } from './project-operation-blocked.exception';

describe('ProjectOperationBlockedException', () => {
  it('keeps "Upgrade your plan" in the credits message', () => {
    // The web links these words to Credit consumption (UPGRADE_PLAN_WORDS in
    // apps/web/src/features/cloud-billing/CreditConsumptionLink.tsx). Change both together.
    const { message } = new ProjectOperationBlockedException([
      ProjectBlockedReason.OVERDRAFT_LIMIT_EXCEEDED,
    ]);

    expect(message).toContain('Upgrade your plan');
  });
});
