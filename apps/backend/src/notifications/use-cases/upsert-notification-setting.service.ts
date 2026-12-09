import { Injectable } from '@nestjs/common';
import { IdpProjectionsService } from '../../idp/services/idp-projections.service';
import { TenantGuardService } from '../../idp/services/tenant-guard.service';
import { ProjectNotificationSettingsService } from '../services/project-notification-settings.service';
import { NotificationSettingsMapper } from '../mappers/notification-settings.mapper';
import { UpsertNotificationSettingCommand } from '../dto/domain/upsert-notification-setting.command';
import { NotificationSettingsItemResponseApiDto } from '../dto/presentation/notification-settings-item-response-api.dto';

@Injectable()
export class UpsertNotificationSettingService {
  constructor(
    private readonly settingsService: ProjectNotificationSettingsService,
    private readonly idpProjectionsService: IdpProjectionsService,
    private readonly mapper: NotificationSettingsMapper,
    private readonly tenantGuard: TenantGuardService
  ) {}

  async run(
    command: UpsertNotificationSettingCommand
  ): Promise<NotificationSettingsItemResponseApiDto> {
    this.tenantGuard.assertProject(command.projectId);
    const settings = await this.settingsService.upsert(
      command.projectId,
      command.notificationType,
      {
        enabled: command.enabled,
        receivers: command.receivers,
        webhookUrl: command.webhookUrl,
        groupingDelayCron: command.groupingDelayCron,
      }
    );

    const [userProjections, members] = await Promise.all([
      this.idpProjectionsService.getUserProjectionList(settings.receivers),
      this.idpProjectionsService.getProjectMembers(command.projectId),
    ]);
    const membersMap = new Map(members.filter(m => !m.isOutbound).map(m => [m.userId, m]));
    // Same as the GET path: the member list is the source of the notification preference.
    const userMap = new Map(
      userProjections.map(u => [
        u.userId,
        { ...u, hasNotificationsEnabled: membersMap.get(u.userId)?.hasNotificationsEnabled },
      ])
    );

    return this.mapper.toResponseItem(settings, userMap);
  }
}
