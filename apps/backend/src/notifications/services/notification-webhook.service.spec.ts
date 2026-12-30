import { inspect } from 'node:util';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NotificationPendingQueue } from '../entities/notification-pending-queue.entity';
import { ProjectNotificationSettings } from '../entities/project-notification-settings.entity';
import { NotificationType } from '../enums/notification-type.enum';
import { NotificationWebhookService } from './notification-webhook.service';

const KEY = 'key-1';

describe('NotificationWebhookService log', () => {
  const service = new NotificationWebhookService(new ConfigService());
  const queueItem = {
    id: 'item-1',
    projectId: 'project-1',
    notificationType: NotificationType.FAILED_RUNS_ALL_DM,
    payload: {},
    createdAt: new Date(),
  } as unknown as NotificationPendingQueue;

  afterEach(() => jest.restoreAllMocks());

  // Each URL is an IP address or fails before a DNS lookup, so no case uses the network.
  it.each([
    ['a sent webhook', `https://8.8.8.8/services/${KEY}`],
    ['a URL without a protocol', `hooks.example.com/services/${KEY}`],
    ['a URL with another protocol', `ftp://hooks.example.com/services/${KEY}`],
    ['an internal host', `https://localhost/services/${KEY}`],
    ['a URL that fetch refuses', `https://user:password@8.8.8.8/services/${KEY}`],
    ['a redirect to an internal host', `https://8.8.8.8/redirect/${KEY}`],
  ])('names the project and the type, not the URL, for %s', async (_, webhookUrl) => {
    const spies = (['log', 'warn', 'error'] as const).map(level =>
      jest.spyOn(Logger.prototype, level).mockImplementation()
    );
    const lines = (): string[] =>
      spies.flatMap(spy => spy.mock.calls.splice(0).map(call => inspect(call)));
    const realFetch = globalThis.fetch;
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('user:')) return realFetch(input, init);
      return url.includes('/redirect/')
        ? new Response(null, { status: 302, headers: { location: `ftp://localhost/${KEY}` } })
        : new Response(null, { status: 200 });
    });
    const settings = {
      projectId: 'project-1',
      notificationType: NotificationType.FAILED_RUNS_ALL_DM,
      webhookUrl,
    } as ProjectNotificationSettings;

    await service.sendWebhook(queueItem, settings);
    const sent = lines();
    const testError = await service
      .sendTestWebhook(webhookUrl, settings.notificationType, settings.projectId)
      .then(
        () => undefined,
        (error: unknown) => inspect(error)
      );
    const tested = lines();

    for (const written of [sent, tested]) {
      expect(written.length).toBeGreaterThan(0);
      for (const line of written) {
        expect(line).not.toContain(KEY);
        expect(line).toContain('project-1');
        expect(line).toContain(NotificationType.FAILED_RUNS_ALL_DM);
      }
    }
    expect(testError ?? '').not.toContain(KEY);
  });

  it.each([
    [200, /^Sent /],
    [400, /^Failed to send /],
  ])('logs one result for a webhook that answers %i', async (status, expected) => {
    const spies = (['log', 'error'] as const).map(level =>
      jest.spyOn(Logger.prototype, level).mockImplementation()
    );
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status }));

    await service.sendWebhook(queueItem, {
      projectId: 'project-1',
      notificationType: NotificationType.FAILED_RUNS_ALL_DM,
      webhookUrl: 'https://8.8.8.8/hook',
    } as ProjectNotificationSettings);

    expect(spies.flatMap(spy => spy.mock.calls.map(([line]) => line))).toEqual([
      expect.stringMatching(expected),
    ]);
  });
});
