import { Injectable } from '@nestjs/common';
import { IdpProjectionsFacade } from '../../idp/facades/idp-projections.facade';
import { TenantGuardService } from '../../idp/services/tenant-guard.service';
import { ProjectNotificationSettingsService } from '../services/project-notification-settings.service';
import { NotificationSettingsMapper } from '../mappers/notification-settings.mapper';
import { UpsertNotificationSettingCommand } from '../dto/domain/upsert-notification-setting.command';
import { NotificationSettingsItemResponseApiDto } from '../dto/presentation/notification-settings-item-response-api.dto';

@Injectable()
export class UpsertNotificationSettingService {
  constructor(
    private readonly settingsService: ProjectNotificationSettingsService,
    private readonly idpProjectionsFacade: IdpProjectionsFacade,
    private readonly mapper: NotificationSettingsMapper,
    private readonly tenantGuard: TenantGuardService
  ) {}

  async run(
    command: UpsertNotificationSettingCommand
  ): Promise<NotificationSettingsItemResponseApiDto> {
    this.tenantGuard.assertProject(command.projectId);
    const members = command.receivers
      ? await this.idpProjectionsFacade.getProjectMembersOrThrow(command.projectId)
      : await this.idpProjectionsFacade.getProjectMembers(command.projectId);
    const membersMap = new Map(members.filter(m => !m.isOutbound).map(m => [m.userId, m]));
    // Only a member can be added. A saved receiver who left stays for syncReceivers to remove: a
    // removal here counts as an opt-out, and a returning member would not be subscribed again.
    const saved = await this.settingsService.findByProjectIdAndType(
      command.projectId,
      command.notificationType
    );
    const receivers =
      command.receivers &&
      [...new Set(command.receivers)].filter(
        id => membersMap.has(id) || saved?.receivers.includes(id)
      );

    const settings = await this.settingsService.upsert(
      command.projectId,
      command.notificationType,
      {
        enabled: command.enabled,
        receivers,
        webhookUrl: command.webhookUrl,
        groupingDelayCron: command.groupingDelayCron,
      }
    );

    // Same as the GET path: an empty member list means a failed lookup, so it hides nobody.
    const visibleReceivers =
      membersMap.size > 0
        ? settings.receivers.filter(id => membersMap.has(id))
        : settings.receivers;
    const { projections } = await this.idpProjectionsFacade.getUserProjectionList(visibleReceivers);
    // Same as the GET path: the member list is the source of the notification preference.
    const userMap = new Map(
      projections.map(u => [
        u.userId,
        { ...u, hasNotificationsEnabled: membersMap.get(u.userId)?.hasNotificationsEnabled },
      ])
    );

    return this.mapper.toResponseItem(settings, userMap, true);
  }
}
