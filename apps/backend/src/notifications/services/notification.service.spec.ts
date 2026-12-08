import { NotificationService } from './notification.service';
import { NotificationType } from '../enums/notification-type.enum';
import { NotificationPendingQueue } from '../entities/notification-pending-queue.entity';

const makeItem = (restricted?: boolean) =>
  ({
    projectId: 'project-1',
    payload: { runStatus: 'FAILED', ...(restricted === undefined ? {} : { restricted }) },
  }) as unknown as NotificationPendingQueue;

function setup(
  items: NotificationPendingQueue[],
  env: Record<string, string>,
  creditsUsedUp = true,
  webhookUrl: string | null = null
) {
  const settings = {
    enabled: true,
    receivers: ['u1', 'u2'],
    notificationType: NotificationType.FAILED_RUNS_ALL_DM,
    webhookUrl,
  };
  const settingsService = {
    findByProjectIdAndType: jest.fn().mockResolvedValue(settings),
    syncReceivers: jest.fn().mockResolvedValue(undefined),
  };
  const queueService = {
    getGroupedByProjectAndType: jest
      .fn()
      .mockResolvedValue(
        new Map([['project-1', new Map([[NotificationType.FAILED_RUNS_ALL_DM, items]])]])
      ),
    lockItems: jest.fn().mockResolvedValue(undefined),
    deleteProcessed: jest.fn().mockResolvedValue(undefined),
  };
  const emailService = { sendBatchedEmail: jest.fn().mockResolvedValue(undefined) };
  const webhookService = { sendWebhooksForQueueItems: jest.fn().mockResolvedValue(undefined) };
  const configService = { get: jest.fn((key: string) => env[key]) };
  const projectCredits = { creditsUsedUp: jest.fn().mockResolvedValue(creditsUsedUp) };
  const service = new NotificationService(
    settingsService as never,
    queueService as never,
    emailService as never,
    webhookService as never,
    configService as never,
    projectCredits as never
  );
  const members = (webhookUrl ? [] : ['u1', 'u2']).map(userId => ({
    userId,
    email: `${userId}@x.com`,
    hasNotificationsEnabled: true,
    role: 'admin',
  }));
  const run = () => service.processQueue(async () => members);
  return { run, queueService, emailService, webhookService, projectCredits };
}

describe('NotificationService credits check', () => {
  it('checks credits once per group, before locking, and passes the answer to each email', async () => {
    const t = setup([makeItem(true)], { CLOUD_BILLING_ENABLED: 'true' });
    await t.run();
    expect(t.projectCredits.creditsUsedUp).toHaveBeenCalledTimes(1);
    expect(t.projectCredits.creditsUsedUp).toHaveBeenCalledWith('project-1');
    expect(t.projectCredits.creditsUsedUp.mock.invocationCallOrder[0]).toBeLessThan(
      t.queueService.lockItems.mock.invocationCallOrder[0]
    );
    expect(t.emailService.sendBatchedEmail).toHaveBeenCalledTimes(2);
    for (const call of t.emailService.sendBatchedEmail.mock.calls) expect(call[3]).toBe(true);
  });

  it('does not check credits when no run in the group is restricted', async () => {
    const t = setup([makeItem()], { CLOUD_BILLING_ENABLED: 'true' });
    await t.run();
    expect(t.projectCredits.creditsUsedUp).not.toHaveBeenCalled();
    expect(t.emailService.sendBatchedEmail.mock.calls[0][3]).toBe(false);
  });

  it('does not check credits without native billing', async () => {
    const t = setup([makeItem(true)], {});
    await t.run();
    expect(t.projectCredits.creditsUsedUp).not.toHaveBeenCalled();
    expect(t.emailService.sendBatchedEmail.mock.calls[0][3]).toBe(false);
  });

  it('sends the email without the block when the facade says false', async () => {
    const t = setup([makeItem(true)], { CLOUD_BILLING_ENABLED: 'true' }, false);
    await t.run();
    expect(t.emailService.sendBatchedEmail.mock.calls[0][3]).toBe(false);
  });

  it('does not check credits for a webhook-only group and still sends the webhook', async () => {
    const t = setup([makeItem(true)], { CLOUD_BILLING_ENABLED: 'true' }, true, 'https://hook.test');
    await t.run();
    expect(t.projectCredits.creditsUsedUp).not.toHaveBeenCalled();
    expect(t.emailService.sendBatchedEmail).not.toHaveBeenCalled();
    expect(t.webhookService.sendWebhooksForQueueItems).toHaveBeenCalledTimes(1);
  });
});
