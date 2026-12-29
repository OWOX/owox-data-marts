import { inspect } from 'node:util';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { assertPublicHttpUrl, fetchPublicUrl } from '../../common/helpers/safe-url.helper';
import { NotificationPendingQueue } from '../entities/notification-pending-queue.entity';
import { ProjectNotificationSettings } from '../entities/project-notification-settings.entity';
import { NotificationType } from '../enums/notification-type.enum';
import { NotificationWebhookService } from './notification-webhook.service';

jest.mock('../../common/helpers/safe-url.helper', () => ({
  assertPublicHttpUrl: jest.fn(),
  fetchPublicUrl: jest.fn(),
}));

const KEY = 'key-1';
const webhookUrl = `https://hooks.example.com/services/${KEY}`;

describe('NotificationWebhookService log', () => {
  const service = new NotificationWebhookService(new ConfigService());
  const settings = {
    projectId: 'project-1',
    notificationType: NotificationType.FAILED_RUNS_ALL_DM,
    webhookUrl,
  } as ProjectNotificationSettings;
  const queueItem = {
    id: 'item-1',
    projectId: 'project-1',
    notificationType: NotificationType.FAILED_RUNS_ALL_DM,
    payload: {},
    createdAt: new Date(),
  } as unknown as NotificationPendingQueue;
  const unsafe = new Error(`Unsafe URL (dns-unresolvable): ${webhookUrl}`);

  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['a sent webhook', undefined, undefined],
    ['a blocked URL', unsafe, undefined],
    ['a failed request', undefined, unsafe],
  ])('names the project and not the URL for %s', async (_, checkError, fetchError) => {
    const spies = (['log', 'warn', 'error'] as const).map(level =>
      jest.spyOn(Logger.prototype, level).mockImplementation()
    );
    const check = jest.mocked(assertPublicHttpUrl);
    const fetch = jest.mocked(fetchPublicUrl);
    if (checkError) check.mockRejectedValue(checkError);
    else check.mockResolvedValue(new URL(webhookUrl));
    if (fetchError) fetch.mockRejectedValue(fetchError);
    else fetch.mockResolvedValue(new Response(null, { status: 200 }));

    await service.sendWebhook(queueItem, settings);
    await service
      .sendTestWebhook(webhookUrl, settings.notificationType, settings.projectId)
      .catch(() => undefined);

    const lines = spies.flatMap(spy => spy.mock.calls.map(call => inspect(call)));
    expect(lines.some(line => line.includes('project-1'))).toBe(true);
    expect(lines.filter(line => line.includes(KEY))).toEqual([]);
  });
});
