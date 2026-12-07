import { Inject, Injectable } from '@nestjs/common';
import {
  PROJECT_CREDITS_FACADE,
  type ProjectCreditsFacade,
} from '../../data-marts/facades/project-credits.facade';
import type { GetProjectSettingsCommand } from '../dto/domain/get-project-settings.command';

@Injectable()
export class GetProjectCreditsStatusService {
  constructor(
    @Inject(PROJECT_CREDITS_FACADE) private readonly projectCredits: ProjectCreditsFacade
  ) {}

  run(command: GetProjectSettingsCommand): Promise<boolean> {
    return this.projectCredits.creditsUsedUp(command.projectId);
  }
}
