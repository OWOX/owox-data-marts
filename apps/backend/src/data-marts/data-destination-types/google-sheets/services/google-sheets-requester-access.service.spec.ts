import { Logger } from '@nestjs/common';
import { BusinessViolationException } from '../../../../common/exceptions/business-violation.exception';
import { DestinationCredentialUnavailableException } from '../../../exceptions/destination-credential-unavailable.exception';
import { Action, EntityType } from '../../../services/access-decision';
import {
  GoogleSheetsRequesterAccessService,
  SpreadsheetAccess,
  SpreadsheetRequester,
} from './google-sheets-requester-access.service';

const EMAIL = 'ann@owox.com';
const OTHER = { type: 'user', role: 'owner', emailAddress: 'owner@example.com' };
const user = (role: string, emailAddress = EMAIL) => ({ type: 'user', role, emailAddress });
const group = (role: string) => ({ type: 'group', role, emailAddress: 'analysts@owox.com' });
const otherDomain = (role: string) => ({ type: 'domain', role, domain: 'example.com' });
const googleError = (status: number, reason?: string) =>
  Object.assign(new Error(`Google answered ${status}`), {
    response: { status, data: { error: { errors: reason ? [{ reason }] : [] } } },
  });
const TEMPORARY_FAILURES: [string, Error][] = [
  ['a 429', googleError(429)],
  ['a 503', googleError(503)],
  ['a timeout', Object.assign(new Error('The operation timed out'), { code: 'ETIMEDOUT' })],
  ...[
    'rateLimitExceeded',
    'userRateLimitExceeded',
    'dailyLimitExceeded',
    'quotaExceeded',
    'RATE_LIMIT_EXCEEDED',
  ].map((reason): [string, Error] => [`a 403 with ${reason}`, googleError(403, reason)]),
  [
    'a quota 403 without a reason',
    Object.assign(googleError(403), { message: "Quota exceeded for quota metric 'Queries'" }),
  ],
];

function build(permissions: object[] = [OTHER]) {
  const adapter = {
    listFilePermissions: jest.fn().mockResolvedValue(permissions),
    isFileCreatedFor: jest.fn().mockResolvedValue(false),
  };
  const idpProjectionsFacade = {
    getUserProjection: jest.fn().mockResolvedValue({ email: EMAIL }),
  };
  const accessDecisionService = { canAccess: jest.fn().mockResolvedValue(false) };
  const destinationCredentials = {
    boundCredentialIdOfDestination: jest.fn().mockResolvedValue('cred-1'),
  };
  const reportService = { findIdsByGoogleSheet: jest.fn().mockResolvedValue([]) };
  const reportAccessService = { canMutate: jest.fn().mockResolvedValue(true) };
  const service = new GoogleSheetsRequesterAccessService(
    idpProjectionsFacade as never,
    accessDecisionService as never,
    destinationCredentials as never,
    reportService as never,
    reportAccessService as never
  );
  const member = { projectId: 'proj-1', userId: 'user-1', roles: ['editor'], email: EMAIL };
  const check = (requester: Partial<SpreadsheetRequester> = {}, driveCapable = true) =>
    service.check({ adapter: adapter as never, driveCapable }, 'dest-1', 'spread-1', {
      ...member,
      ...requester,
    });
  const accessInGoogle = () =>
    service.accessInGoogle({ adapter: adapter as never, driveCapable: true }, 'spread-1', member);
  const refusal = (access: Partial<SpreadsheetAccess>, reportId?: string) =>
    service.refusal(
      { verdict: 'unconfirmed', canOpen: false, driveCapable: true, email: EMAIL, ...access },
      { spreadsheetId: 'spread-1', sheetId: 7 },
      { ...member, reportId }
    );
  return {
    check,
    accessInGoogle,
    refusal,
    adapter,
    idpProjectionsFacade,
    accessDecisionService,
    destinationCredentials,
    reportService,
    reportAccessService,
  };
}

describe('GoogleSheetsRequesterAccessService', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['a writer grant', [user('writer')]],
    ['a case-insensitive user match', [user('writer', 'Ann@OWOX.com')]],
    ['an owner grant', [user('owner')]],
    ['an organizer grant', [user('organizer')]],
    ['a fileOrganizer grant', [user('fileOrganizer')]],
    ['a domain grant', [{ type: 'domain', role: 'writer', domain: 'owox.com' }]],
    ['an anyone grant', [{ type: 'anyone', role: 'writer' }]],
    ['a user writer after anyone reader', [{ type: 'anyone', role: 'reader' }, user('writer')]],
    ['a user writer before anyone reader', [user('writer'), { type: 'anyone', role: 'reader' }]],
  ])('allows through %s, without a look at the mark', async (_label, permissions) => {
    const { check, adapter } = build(permissions);

    await expect(check()).resolves.toEqual({
      verdict: 'allowed',
      canOpen: true,
      driveCapable: true,
      email: EMAIL,
    });
    expect(adapter.isFileCreatedFor).not.toHaveBeenCalled();
  });

  it.each([
    ['a user reader', [OTHER, user('reader')]],
    ['a user commenter', [OTHER, user('commenter')]],
    ['anyone reader', [OTHER, { type: 'anyone', role: 'reader' }]],
  ])('refuses %s, who can open the file', async (_label, permissions) => {
    const { check } = build(permissions);

    await expect(check()).resolves.toEqual({
      verdict: 'refused',
      canOpen: true,
      driveCapable: true,
      email: EMAIL,
    });
  });

  it('refuses a member without a grant', async () => {
    const { check, adapter } = build();

    await expect(check()).resolves.toEqual({
      verdict: 'refused',
      canOpen: false,
      driveCapable: true,
      email: EMAIL,
    });
    expect(adapter.listFilePermissions).toHaveBeenCalledWith('spread-1');
    expect(adapter.isFileCreatedFor).toHaveBeenCalledWith('spread-1', 'user-1');
  });

  it.each([
    ['nobody else', [OTHER]],
    ['a writer group', [OTHER, group('writer')]],
  ])('allows the member OWOX created the file for, shared with %s', async (_label, permissions) => {
    const { check, adapter } = build(permissions);
    adapter.isFileCreatedFor.mockResolvedValue(true);

    await expect(check()).resolves.toEqual({
      verdict: 'allowed',
      canOpen: false,
      driveCapable: true,
      email: EMAIL,
    });
  });

  it.each([
    ['the bound Credential', 'cred-1', EntityType.CREDENTIAL, 'cred-1'],
    ['a Destination without a bound Credential', null, EntityType.DESTINATION, 'dest-1'],
  ])('allows a member who can EDIT %s', async (_label, boundId, entityType, entityId) => {
    const { check, accessDecisionService, destinationCredentials } = build();
    destinationCredentials.boundCredentialIdOfDestination.mockResolvedValue(boundId);
    accessDecisionService.canAccess.mockResolvedValue(true);

    await expect(check()).resolves.toEqual({
      verdict: 'allowed',
      canOpen: false,
      driveCapable: true,
      email: EMAIL,
    });
    expect(destinationCredentials.boundCredentialIdOfDestination).toHaveBeenCalledWith(
      'proj-1',
      'dest-1'
    );
    expect(accessDecisionService.canAccess.mock.calls).toEqual([
      ['user-1', ['editor'], entityType, entityId, Action.EDIT, 'proj-1'],
    ]);
  });

  it('refuses a member who can EDIT the Destination but not its bound Credential', async () => {
    const { check, accessDecisionService } = build();
    accessDecisionService.canAccess.mockImplementation(
      async (_userId: string, _roles: string[], entityType: EntityType) =>
        entityType === EntityType.DESTINATION
    );

    await expect(check()).resolves.toEqual({
      verdict: 'refused',
      canOpen: false,
      driveCapable: true,
      email: EMAIL,
    });
  });

  it.each([
    ['a writer group', [group('writer')], false],
    ['a writer group and a user reader', [group('writer'), user('reader')], true],
    ['a writer grant to another domain', [otherDomain('writer')], false],
  ])('is unconfirmed for %s', async (_label, permissions, canOpen) => {
    const { check } = build(permissions);

    await expect(check()).resolves.toEqual({
      verdict: 'unconfirmed',
      canOpen,
      driveCapable: true,
      email: EMAIL,
    });
  });

  it.each([
    ['an empty list', [], false],
    ['only the grant of a reader', [user('reader')], true],
    ['content managers without a manager', [user('fileOrganizer', 'bob@owox.com')], false],
  ])(
    'is unconfirmed for %s: each file has an owner, each Shared Drive a manager',
    async (_label, permissions, canOpen) => {
      const { check } = build(permissions);

      await expect(check()).resolves.toMatchObject({ verdict: 'unconfirmed', canOpen });
    }
  );

  it('refuses a member who is not among the members of the Shared Drive', async () => {
    const { check } = build([
      user('organizer', 'carl@owox.com'),
      user('fileOrganizer', 'bob@owox.com'),
    ]);

    await expect(check()).resolves.toMatchObject({ verdict: 'refused', canOpen: false });
  });

  it.each([
    ['group', group('reader')],
    ['other domain', otherDomain('reader')],
  ])('refuses a member when only a reader %s has access', async (_label, permission) => {
    const { check } = build([OTHER, permission]);

    await expect(check()).resolves.toEqual({
      verdict: 'refused',
      canOpen: false,
      driveCapable: true,
      email: EMAIL,
    });
  });

  it.each([
    ['a 403', googleError(403, 'insufficientFilePermissions'), 'spread-1: Google answered 403'],
    ['a 404', googleError(404, 'notFound'), 'spread-1: Google answered 404'],
    ['a disabled Drive API', googleError(403, 'accessNotConfigured'), 'drive_api_disabled'],
  ])('is unconfirmed, with the reason in the log, for %s', async (_label, error, reason) => {
    const { check, adapter } = build();
    adapter.listFilePermissions.mockRejectedValue(error);

    await expect(check()).resolves.toEqual({
      verdict: 'unconfirmed',
      canOpen: false,
      driveCapable: true,
      email: EMAIL,
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(reason));
  });

  it.each([403, 404])('refuses when Google answers %i about the mark', async status => {
    const { check, adapter } = build();
    adapter.isFileCreatedFor.mockRejectedValue(googleError(status));

    await expect(check()).resolves.toMatchObject({ verdict: 'refused', canOpen: false });
  });

  it.each([
    ['a deleted key', Object.assign(new Error('invalid_grant'), { status: 400 })],
    ['a 401', googleError(401)],
  ])('does not ask to try again after %s', async (_label, error) => {
    const { check, adapter } = build();
    adapter.listFilePermissions.mockRejectedValue(error);

    const failure = await check().catch((thrown: unknown) => thrown);

    expect(failure).toBeInstanceOf(DestinationCredentialUnavailableException);
    expect(failure).toMatchObject({
      message:
        'Google does not accept this Credential, so your access to the spreadsheet cannot be ' +
        'checked. Update the Credential or select another one.',
    });
  });

  describe.each(['listFilePermissions', 'isFileCreatedFor'] as const)(
    'when %s fails for now',
    method => {
      it.each(TEMPORARY_FAILURES)('stops the check after %s', async (_label, error) => {
        const { check, adapter } = build();
        adapter[method].mockRejectedValue(error);

        const failure = await check().catch((thrown: unknown) => thrown);

        expect(failure).toBeInstanceOf(BusinessViolationException);
        expect(failure).toMatchObject({
          message:
            'Google Drive is temporarily unavailable, so your access to the spreadsheet cannot be ' +
            'checked. Please try again in a few minutes.',
          code: 'GOOGLE_DRIVE_UNAVAILABLE',
        });
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(`spread-1: ${error.message}`));
      });

      it('allows a member who controls the Google account', async () => {
        const { check, adapter, accessDecisionService } = build();
        adapter[method].mockRejectedValue(googleError(503));
        accessDecisionService.canAccess.mockResolvedValue(true);

        await expect(check()).resolves.toEqual({
          verdict: 'allowed',
          canOpen: false,
          driveCapable: true,
        });
      });
    }
  );

  it('is unconfirmed without a Drive scope', async () => {
    const { check, adapter } = build();

    await expect(check({}, false)).resolves.toEqual(
      expect.objectContaining({ verdict: 'unconfirmed', canOpen: false })
    );
    expect(adapter.listFilePermissions).not.toHaveBeenCalled();
  });

  it('matches the email of the identity provider when the requester carries none', async () => {
    const { check, idpProjectionsFacade } = build([user('writer')]);

    await expect(check({ email: undefined })).resolves.toEqual({
      verdict: 'allowed',
      canOpen: true,
      driveCapable: true,
      email: EMAIL,
    });
    expect(idpProjectionsFacade.getUserProjection).toHaveBeenCalledWith('user-1');
  });

  it('refuses by the email of the requester when no projection is stored', async () => {
    const { check, idpProjectionsFacade } = build();
    idpProjectionsFacade.getUserProjection.mockResolvedValue(undefined);

    await expect(check({ email: EMAIL })).resolves.toEqual(
      expect.objectContaining({ verdict: 'refused', email: EMAIL })
    );
  });

  it('is unconfirmed when no email can be resolved', async () => {
    const { check, adapter, idpProjectionsFacade } = build();
    idpProjectionsFacade.getUserProjection.mockResolvedValue(undefined);

    await expect(check({ email: undefined })).resolves.toEqual(
      expect.objectContaining({ verdict: 'unconfirmed', canOpen: false })
    );
    expect(adapter.listFilePermissions).not.toHaveBeenCalled();
  });

  it('propagates a failed lookup of the bound Credential', async () => {
    const { check, destinationCredentials } = build();
    destinationCredentials.boundCredentialIdOfDestination.mockRejectedValue(new Error('db down'));

    await expect(check()).rejects.toThrow('db down');
  });

  it('propagates a failed permission check', async () => {
    const { check, accessDecisionService } = build();
    accessDecisionService.canAccess.mockRejectedValue(new Error('db down'));

    await expect(check()).rejects.toThrow('db down');
  });

  it('propagates a failed user projection lookup, whoever controls the account', async () => {
    const { check, idpProjectionsFacade, accessDecisionService } = build();
    accessDecisionService.canAccess.mockResolvedValue(true);
    idpProjectionsFacade.getUserProjection.mockRejectedValue(new Error('db down'));

    await expect(check({ email: undefined })).rejects.toThrow('db down');
  });

  it('leaves control of the bound Google account out of the answer about Google', async () => {
    const { accessInGoogle, accessDecisionService, destinationCredentials } = build();
    accessDecisionService.canAccess.mockResolvedValue(true);

    await expect(accessInGoogle()).resolves.toMatchObject({ verdict: 'refused', email: EMAIL });
    expect(destinationCredentials.boundCredentialIdOfDestination).not.toHaveBeenCalled();
    expect(accessDecisionService.canAccess).not.toHaveBeenCalled();
  });

  describe('refusal', () => {
    let log: jest.SpyInstance;
    beforeEach(() => {
      log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    });

    it('is none for a member with access, whoever else reports into the sheet', async () => {
      const { refusal, reportService } = build();

      await expect(refusal({ verdict: 'allowed' })).resolves.toBeUndefined();
      expect(reportService.findIdsByGoogleSheet).not.toHaveBeenCalled();
    });

    it('names the email of a member who cannot edit the spreadsheet', async () => {
      const { refusal } = build();

      await expect(refusal({ verdict: 'refused', canOpen: true })).resolves.toBe(
        'This Google spreadsheet is not shared with you (ann@owox.com) as an editor. ' +
          'Ask its owner to share it with you as an editor, or pick a spreadsheet that you can edit.'
      );
    });

    it('is none, with the reason in the log, for a sheet without another report', async () => {
      const { refusal, reportAccessService } = build();

      await expect(refusal({ driveCapable: false })).resolves.toBeUndefined();
      expect(reportAccessService.canMutate).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(expect.stringContaining('Drive scope: false'));
    });

    it('is none for the sheet of a report that the member can change', async () => {
      const { refusal, reportService, reportAccessService } = build();
      reportService.findIdsByGoogleSheet.mockResolvedValue(['report-2']);

      await expect(refusal({})).resolves.toBeUndefined();
      expect(reportAccessService.canMutate).toHaveBeenCalledWith(
        'user-1',
        ['editor'],
        'report-2',
        'proj-1'
      );
    });

    it('protects the sheet of a report that the member cannot change', async () => {
      const { refusal, reportService, reportAccessService } = build();
      reportService.findIdsByGoogleSheet.mockResolvedValue(['report-2', 'report-3']);
      reportAccessService.canMutate.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

      await expect(refusal({})).resolves.toBe(
        'This sheet already has a report that you cannot change, and OWOX Data Marts cannot ' +
          'confirm that you can edit the spreadsheet. Pick another sheet.'
      );
    });

    it('leaves the report itself out of the search', async () => {
      const { refusal, reportService } = build();

      await refusal({}, 'report-1');

      expect(reportService.findIdsByGoogleSheet).toHaveBeenCalledWith(
        'proj-1',
        'spread-1',
        7,
        'report-1'
      );
    });

    it('propagates a failed report lookup', async () => {
      const { refusal, reportService } = build();
      reportService.findIdsByGoogleSheet.mockRejectedValue(new Error('db down'));

      await expect(refusal({})).rejects.toThrow('db down');
    });
  });
});
