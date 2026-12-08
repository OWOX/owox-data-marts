import { Injectable } from '@nestjs/common';
import { ProjectBlockedReason } from '../enums/project-blocked-reason.enum';
import { InternalProjectBillingService } from '../services/project-billing/internal-project-billing.service';
import type { ProjectCreditsFacade } from './project-credits.facade';

@Injectable()
export class ProjectCreditsFacadeImpl implements ProjectCreditsFacade {
  constructor(private readonly billing: InternalProjectBillingService) {}

  async creditsUsedUp(projectId: string): Promise<boolean> {
    try {
      const { allowed, blockedReasons } = await this.billing.canPerformOperations(projectId);
      return !allowed && blockedReasons.includes(ProjectBlockedReason.OVERDRAFT_LIMIT_EXCEEDED);
    } catch {
      // The billing service already logs the failure; callers show nothing.
      return false;
    }
  }
}
