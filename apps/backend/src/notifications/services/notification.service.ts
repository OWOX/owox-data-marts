import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PROJECT_CREDITS_FACADE,
  type ProjectCreditsFacade,
} from '../../data-marts/facades/project-credits.facade';
import { NotificationType } from '../enums/notification-type.enum';
import { ProjectNotificationSettingsService } from './project-notification-settings.service';
import { NotificationQueueService } from './notification-queue.service';
import { NotificationEmailService, UserInfo } from './notification-email.service';
import { NotificationWebhookService } from './notification-webhook.service';
import { NotificationPendingQueue } from '../entities/notification-pending-queue.entity';
import { ProjectNotificationSettings } from '../entities/project-notification-settings.entity';

@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);

  constructor(
    private readonly settingsService: ProjectNotificationSettingsService,
    private readonly queueService: NotificationQueueService,
    private readonly emailService: NotificationEmailService,
    private readonly webhookService: NotificationWebhookService,
    private readonly configService: ConfigService,
    @Inject(PROJECT_CREDITS_FACADE) private readonly projectCredits: ProjectCreditsFacade
  ) {}

  async processQueue(getProjectMembers: (projectId: string) => Promise<UserInfo[]>): Promise<void> {
    this.logger.debug('Processing pending notifications');
    const grouped = await this.queueService.getGroupedByProjectAndType();
    this.logger.debug(`Grouped notifications: ${grouped.size}`);
    if (grouped.size === 0) {
      this.logger.debug('No pending notifications to process');
      return;
    }
    this.logger.log(`Processing notifications for ${grouped.size} projects`);
    for (const [projectId, typeMap] of grouped) {
      for (const [notificationType, queueItems] of typeMap) {
        await this.processNotificationGroup(
          projectId,
          notificationType,
          queueItems,
          getProjectMembers
        );
      }
    }
  }

  private async processNotificationGroup(
    projectId: string,
    notificationType: NotificationType,
    queueItems: NotificationPendingQueue[],
    getProjectMembers: (projectId: string) => Promise<UserInfo[]>
  ): Promise<void> {
    const settings = await this.settingsService.findByProjectIdAndType(projectId, notificationType);

    if (!settings || !settings.enabled) {
      this.logger.log(
        `Skipping ${notificationType} for project ${projectId}: notifications disabled`
      );
      await this.queueService.deleteProcessed(queueItems);
      return;
    }

    try {
      const projectMembers = await getProjectMembers(projectId);

      // Sync receivers: remove departed/downgraded members, auto-subscribe new admins/editors.
      if (projectMembers.length > 0) {
        await this.settingsService.syncReceivers(settings, projectMembers);
      }

      const validReceivers = this.getValidReceivers(settings, projectMembers);

      if (validReceivers.length === 0 && !settings.webhookUrl) {
        this.logger.log(
          `Skipping ${notificationType} for project ${projectId}: no valid receivers`
        );
        await this.queueService.deleteProcessed(queueItems);
        return;
      }

      // The Balance API can take over a minute; do not hold the lock during it.
      // Webhooks never carry the note, so skip the check without email receivers.
      const creditsUsedUp =
        validReceivers.length > 0 && (await this.isBlockedForCredits(projectId, queueItems));

      await this.queueService.lockItems(queueItems);

      const groupedByStatus = this.groupByRunStatus(queueItems);

      for (const [_status, items] of groupedByStatus) {
        for (const receiver of validReceivers) {
          this.logger.log(`Sending ${notificationType} notification to ${receiver.email}`);
          try {
            await this.emailService.sendBatchedEmail(items, settings, receiver, creditsUsedUp);
          } catch (error) {
            this.logger.error(
              `Email delivery failed for ${receiver.email} after retries: ${error instanceof Error ? error.message : String(error)}`
            );
          }
        }

        await this.webhookService.sendWebhooksForQueueItems(items, settings);
      }

      await this.queueService.deleteProcessed(queueItems);

      this.logger.log(
        `Processed ${queueItems.length} ${notificationType} notifications for project ${projectId}`
      );
    } catch (error) {
      this.logger.error(
        `Failed to process ${notificationType} for project ${projectId}: ${error instanceof Error ? error.message : String(error)}`
      );
      this.logger.error(error);
    }
  }

  private async isBlockedForCredits(
    projectId: string,
    queueItems: NotificationPendingQueue[]
  ): Promise<boolean> {
    // The email links to a native billing page; only Cloud with native billing has one.
    if (this.configService.get<string>('CLOUD_BILLING_ENABLED') !== 'true') return false;
    if (!queueItems.some(item => item.payload.restricted)) return false;
    return this.projectCredits.creditsUsedUp(projectId);
  }

  private getValidReceivers(
    settings: ProjectNotificationSettings,
    projectMembers: UserInfo[]
  ): UserInfo[] {
    const memberMap = new Map(projectMembers.map(m => [m.userId, m]));

    const validReceivers: UserInfo[] = [];
    for (const receiverId of settings.receivers) {
      const user = memberMap.get(receiverId);
      if (!user) {
        this.logger.log(`Receiver ${receiverId} not found in project members`);
        continue;
      }
      if (!user.hasNotificationsEnabled) {
        this.logger.log(`Skipping ${user.email}: notifications disabled in user preferences`);
        continue;
      }
      validReceivers.push(user);
    }

    return validReceivers;
  }

  private groupByRunStatus(
    queueItems: NotificationPendingQueue[]
  ): Map<string, NotificationPendingQueue[]> {
    const grouped = new Map<string, NotificationPendingQueue[]>();

    for (const item of queueItems) {
      const status = item.payload.runStatus ?? 'UNKNOWN';
      if (!grouped.has(status)) {
        grouped.set(status, []);
      }
      grouped.get(status)!.push(item);
    }

    return grouped;
  }
}
