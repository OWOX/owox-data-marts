import { NotFoundException } from '@nestjs/common';
import { Action, EntityType } from './access-decision';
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
    const accessDecisionService = { canAccess: jest.fn().mockResolvedValue(true) };
    const service = new (ServiceClass as any)(repository, accessDecisionService, {});

    const result = service.getTriggerResponse('trigger-1', {
      userId: 'user-2',
      projectId: 'project-1',
      roles: ['editor'],
    });

    if (hidden) {
      await expect(result).rejects.toBeInstanceOf(NotFoundException);
    } else {
      await expect(result).resolves.toEqual({ stored: true });
    }
  });

  it.each([
    [SqlDryRunTriggerService, EntityType.DATA_MART, 'dm-1'],
    [AiHelperTriggerService, EntityType.DATA_MART, 'dm-1'],
    [AiAssistantRunTriggerService, EntityType.DATA_MART, 'dm-1'],
    [InsightArtifactSqlPreviewTriggerService, EntityType.DATA_MART, 'dm-1'],
    [SchemaActualizeTriggerService, EntityType.DATA_MART, 'dm-1'],
    [InsightRunTriggerService, EntityType.DATA_MART, 'dm-1'],
    [InsightTemplateRunTriggerService, EntityType.DATA_MART, 'dm-1'],
    [PublishDraftsTriggerService, EntityType.STORAGE, 'ds-1'],
  ])(
    '%p: needs SEE on the parent entity to read, 404 otherwise',
    async (ServiceClass, type, id) => {
      const stored = {
        id: 'trigger-1',
        projectId: 'project-1',
        userId: 'user-1',
        dataMartId: 'dm-1',
        dataStorageId: 'ds-1',
        status: TriggerStatus.SUCCESS,
        uiResponse: { stored: true },
      };
      const repository = {
        findOne: jest.fn().mockResolvedValue(stored),
        remove: jest.fn().mockResolvedValue(undefined),
      };
      const accessDecisionService = { canAccess: jest.fn().mockResolvedValue(false) };
      const service = new (ServiceClass as any)(repository, accessDecisionService, {});
      const context = { userId: 'user-1', projectId: 'project-1', roles: ['editor'] };

      await expect(service.getTriggerStatus('trigger-1', context)).rejects.toBeInstanceOf(
        NotFoundException
      );
      expect(accessDecisionService.canAccess).toHaveBeenCalledWith(
        'user-1',
        ['editor'],
        type,
        id,
        Action.SEE,
        'project-1'
      );
    }
  );
});
