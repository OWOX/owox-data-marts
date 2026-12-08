import { FailedRunsAllDmNotification } from './failed-runs-all-dm.notification';
import { DataMartRun } from '../../data-marts/entities/data-mart-run.entity';
import { DataMartRunStatus } from '../../data-marts/enums/data-mart-run-status.enum';
import { NotificationPendingQueue } from '../entities/notification-pending-queue.entity';
import { ProjectNotificationSettings } from '../entities/project-notification-settings.entity';

const buildRun = (status: DataMartRunStatus) =>
  ({
    status,
    dataMart: { title: 'Sales' },
    type: 'CONNECTOR',
    runType: 'manual',
    errors: [],
    startedAt: null,
    finishedAt: new Date('2026-12-01T10:00:00Z'),
    createdById: 'u1',
  }) as unknown as DataMartRun;

const item = {
  projectId: 'project-1',
  dataMartId: 'dm-1',
  runId: 'run-1',
  payload: {
    dataMartTitle: 'Sales',
    projectTitle: 'Acme',
    runStatus: 'FAILED',
    restricted: true,
    finishedAt: '2026-12-01T10:00:00Z',
  },
} as unknown as NotificationPendingQueue;

const settings = { groupingDelayCron: '*/5 * * * *' } as ProjectNotificationSettings;

describe('FailedRunsAllDmNotification', () => {
  const notification = new FailedRunsAllDmNotification();

  it.each([
    [DataMartRunStatus.RESTRICTED, true],
    [DataMartRunStatus.FAILED, false],
  ])('marks %s as restricted=%s in the queue payload', (status, restricted) => {
    const payload = notification.buildQueuePayload(buildRun(status), 'Acme');
    expect(payload.restricted).toBe(restricted);
    expect(payload.runStatus).toBe('FAILED');
  });

  it('adds the credits block with the Credit consumption link', () => {
    const { bodyHtml } = notification.getEmailContent([item], settings, {
      appUrl: 'https://app.owox.com',
      creditsUsedUp: true,
    });
    expect(bodyHtml).toContain('This project used all its credits.');
    expect(bodyHtml).toContain('href="https://app.owox.com/ui/project-1/project-settings/credit"');
  });

  it.each([
    [{ appUrl: 'https://app.owox.com' }],
    [{ appUrl: 'https://app.owox.com', creditsUsedUp: false }],
  ])('has no credits block for %j', runtimeConfig => {
    const { bodyHtml } = notification.getEmailContent([item], settings, runtimeConfig);
    expect(bodyHtml).not.toContain('used all its credits');
  });
});
