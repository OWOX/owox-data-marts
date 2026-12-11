import { NotFoundException } from '@nestjs/common';
import { TriggerStatus } from '../../common/scheduler/shared/entities/trigger-status';
import { AiAssistantRunTriggerService } from './ai-assistant-run-trigger.service';
import { AiHelperTriggerService } from './ai-helper-trigger.service';
import { InsightArtifactSqlPreviewTriggerService } from './insight-artifact-sql-preview-trigger.service';
import { InsightRunTriggerService } from './insight-run-trigger.service';
import { InsightTemplateRunTriggerService } from './insight-template-run-trigger.service';
import { PublishDraftsTriggerService } from './publish-drafts-trigger.service';
import { SchemaActualizeTriggerService } from './schema-actualize-trigger.service';
import { SqlDryRunTriggerService } from './sql-dry-run-trigger.service';

describe('UI trigger owner-only setting', () => {
  it.each([
    [SqlDryRunTriggerService, true],
    [AiHelperTriggerService, true],
    [AiAssistantRunTriggerService, true],
    [InsightArtifactSqlPreviewTriggerService, true],
    [SchemaActualizeTriggerService, true],
    [PublishDraftsTriggerService, true],
    [InsightRunTriggerService, false],
    [InsightTemplateRunTriggerService, false],
  ])('%p: hides the response from another user = %p', async (ServiceClass, hidden) => {
    const stored = {
      id: 'trigger-1',
      projectId: 'project-1',
      userId: 'user-1',
      status: TriggerStatus.SUCCESS,
      uiResponse: { stored: true },
    };
    const repository = {
      findOne: jest.fn().mockResolvedValue(stored),
      remove: jest.fn().mockResolvedValue(undefined),
    };
    const service = new (ServiceClass as any)(repository, {});

    const result = service.getTriggerResponse('trigger-1', 'project-1', 'user-2');

    if (hidden) {
      await expect(result).rejects.toBeInstanceOf(NotFoundException);
    } else {
      await expect(result).resolves.toEqual({ stored: true });
    }
  });
});
