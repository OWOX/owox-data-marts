import { NotificationType } from '../enums/notification-type.enum';
import { NotificationEmailService } from './notification-email.service';
import { NOTIFICATION_DEFINITIONS } from '../definitions';

jest.mock('../definitions', () => ({
  NOTIFICATION_DEFINITIONS: {
    FAILED_RUNS_ALL_DM: {
      getEmailContent: jest.fn().mockReturnValue({ subject: 'subject', bodyHtml: '<p>body</p>' }),
    },
  },
}));

describe('NotificationEmailService', () => {
  it('passes creditsUsedUp into the email content config', async () => {
    const emailProvider = { sendEmail: jest.fn().mockResolvedValue(undefined) };
    const configService = { get: jest.fn().mockReturnValue('https://app.test') };
    const service = new NotificationEmailService(emailProvider as never, configService as never);
    const items = [{ payload: { runStatus: 'FAILED' } }] as never[];
    const settings = { notificationType: NotificationType.FAILED_RUNS_ALL_DM } as never;
    const receiver = { userId: 'u1', email: 'u1@x.com' } as never;

    await service.sendBatchedEmail(items, settings, receiver, true);

    const definition = NOTIFICATION_DEFINITIONS[NotificationType.FAILED_RUNS_ALL_DM];
    expect(jest.mocked(definition.getEmailContent)).toHaveBeenCalledWith(items, settings, {
      appUrl: 'https://app.test',
      creditsUsedUp: true,
    });
    expect(emailProvider.sendEmail).toHaveBeenCalledWith('u1@x.com', 'subject', '<p>body</p>');
  });
});
