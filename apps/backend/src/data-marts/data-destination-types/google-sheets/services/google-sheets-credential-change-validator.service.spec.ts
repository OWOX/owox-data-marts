import { Logger } from '@nestjs/common';
import { BusinessViolationException } from '../../../../common/exceptions/business-violation.exception';
import { DestinationCredentialUnavailableException } from '../../../exceptions/destination-credential-unavailable.exception';
import { Action, EntityType } from '../../../services/access-decision';
import { GoogleSheetsCredentialChangeValidator } from './google-sheets-credential-change-validator.service';
import { GoogleSheetsRequesterAccessService } from './google-sheets-requester-access.service';

const EMAIL = 'ann@owox.com';
const requester = { projectId: 'proj-1', userId: 'user-1', roles: ['viewer'], email: EMAIL };
const destination = { id: 'dest-1' };
const candidate = { credentialId: 'cred-new' };
const NOT_SHARED =
  'This Google spreadsheet is not shared with you (ann@owox.com) as an editor. ' +
  'Ask its owner to share it with you as an editor, or pick a spreadsheet that you can edit.';
const OCCUPIED =
  'This sheet already has a report that you cannot change, and OWOX Data Marts cannot ' +
  'confirm that you can edit the spreadsheet. Pick another sheet.';

const OTHER_MEMBER =
  'This Credential cannot be used for a report of another member: Google does not show that ' +
  'they can edit its spreadsheet. Ask a person who can edit the Credential to select it.';
const OWNER = { type: 'user', role: 'owner', emailAddress: 'owner@example.com' };
const writer = (emailAddress: string) => ({ type: 'user', role: 'writer', emailAddress });

/** A report that the member created. */
const report = (id: string, spreadsheetId: string, sheetId = 0) => ({
  id,
  title: `Report ${id}`,
  createdById: 'user-1',
  ownerIds: [] as string[],
  dataMart: { id: 'dm-1' },
  destinationConfig: { type: 'google-sheets-config', spreadsheetId, sheetId },
});
/** A report that `bob` created. */
const reportOfBob = (id: string, spreadsheetId: string, ownerIds = ['bob']) => ({
  ...report(id, spreadsheetId),
  createdById: 'bob',
  ownerIds,
});

const GRANTS: Record<string, string[]> = {
  mine: [EMAIL],
  bobs: ['bob@owox.com'],
  team: ['bob@owox.com', 'eve@owox.com'],
};

/** In Google the member can edit the spreadsheet `mine`, Bob `bobs` and `team`, Eve only `team`. */
function build(reports: object[]) {
  const adapter = {
    listFilePermissions: jest.fn(async (id: string) => [OWNER, ...(GRANTS[id] ?? []).map(writer)]),
    isFileCreatedFor: jest.fn().mockResolvedValue(false),
  };
  const client = { adapter, driveCapable: true };
  const accessDecisionService = {
    canAccess: jest.fn().mockResolvedValue(false),
    canAccessMany: jest.fn().mockResolvedValue(new Map([['dm-1', false]])),
  };
  const idpProjectionsFacade = {
    getProjectMembers: jest.fn().mockResolvedValue([
      { userId: 'bob', email: 'bob@owox.com', role: 'viewer', isOutbound: false },
      { userId: 'eve', email: 'eve@owox.com', role: 'viewer', isOutbound: false },
      { userId: 'gone', email: 'gone@owox.com', role: 'viewer', isOutbound: true },
    ]),
    getUserProjection: jest.fn(async (userId: string) => ({ email: `${userId}@owox.com` })),
  };
  const reportService = {
    getAllByDestinationIdAndProjectId: jest.fn().mockResolvedValue(reports),
    findIdsByGoogleSheet: jest.fn().mockResolvedValue([]),
  };
  const reportAccessService = { canMutate: jest.fn().mockResolvedValue(false) };
  const adapterFactory = { createForCandidate: jest.fn().mockResolvedValue(client) };
  const validator = new GoogleSheetsCredentialChangeValidator(
    accessDecisionService as never,
    reportService as never,
    idpProjectionsFacade as never,
    adapterFactory as never,
    new GoogleSheetsRequesterAccessService(
      idpProjectionsFacade as never,
      accessDecisionService as never,
      {} as never,
      reportService as never,
      reportAccessService as never
    )
  );
  const validate = () =>
    validator.validateReports(destination as never, candidate as never, requester);
  return {
    validate,
    adapter,
    client,
    accessDecisionService,
    idpProjectionsFacade,
    reportService,
    reportAccessService,
    adapterFactory,
  };
}

describe('GoogleSheetsCredentialChangeValidator', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it('reads no report for a member who can EDIT the new Credential', async () => {
    const { validate, accessDecisionService, reportService, adapterFactory } = build([
      report('1', 'foreign'),
    ]);
    accessDecisionService.canAccess.mockResolvedValue(true);

    await expect(validate()).resolves.toBeUndefined();
    expect(accessDecisionService.canAccess.mock.calls).toEqual([
      ['user-1', ['viewer'], EntityType.CREDENTIAL, 'cred-new', Action.EDIT, 'proj-1'],
    ]);
    expect(reportService.getAllByDestinationIdAndProjectId).not.toHaveBeenCalled();
    expect(adapterFactory.createForCandidate).not.toHaveBeenCalled();
  });

  it.each([
    ['created, though they left its owners', { createdById: 'user-1', ownerIds: ['bob'] }, false],
    ['own', { createdById: 'bob', ownerIds: ['user-1'] }, false],
    ['can change through its Data Mart', { createdById: 'bob', ownerIds: ['bob'] }, true],
  ])('checks the member for a report that they %s', async (_label, people, canEditDataMart) => {
    // Bob can edit the spreadsheet, and that is not enough.
    const { validate, accessDecisionService } = build([{ ...report('1', 'bobs'), ...people }]);
    accessDecisionService.canAccessMany.mockResolvedValue(new Map([['dm-1', canEditDataMart]]));

    await expect(validate()).rejects.toThrow(
      `This Credential cannot be used for the report "Report 1". ${NOT_SHARED}`
    );
    expect(accessDecisionService.canAccessMany.mock.calls).toEqual([
      ['user-1', ['viewer'], EntityType.DATA_MART, ['dm-1'], Action.EDIT, 'proj-1'],
    ]);
  });

  describe('a report of another member', () => {
    beforeEach(() => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    });

    it('is refused when they cannot edit its spreadsheet, without its title', async () => {
      const { validate } = build([reportOfBob('1', 'foreign')]);

      await expect(validate()).rejects.toMatchObject({
        message: OTHER_MEMBER,
        code: 'REPORT_SPREADSHEET_NOT_EDITABLE',
      });
    });

    it('is accepted when they can edit its spreadsheet and the member cannot', async () => {
      const { validate } = build([reportOfBob('1', 'bobs')]);

      await expect(validate()).resolves.toBeUndefined();
    });

    it.each([
      ['its creator cannot edit the spreadsheet', { createdById: 'eve', ownerIds: ['bob'] }],
      ['one of its owners cannot edit the spreadsheet', { createdById: 'bob', ownerIds: ['eve'] }],
    ])('is refused when %s', async (_label, people) => {
      const { validate } = build([{ ...report('1', 'bobs'), ...people }]);

      await expect(validate()).rejects.toThrow(OTHER_MEMBER);
    });

    it('is accepted when all of them can edit the spreadsheet', async () => {
      const { validate } = build([reportOfBob('1', 'team', ['bob', 'eve'])]);

      await expect(validate()).resolves.toBeUndefined();
    });

    it('is accepted when they can edit the new Credential, whatever Google shows', async () => {
      const { validate, accessDecisionService, adapter } = build([reportOfBob('1', 'foreign')]);
      accessDecisionService.canAccess.mockImplementation(
        async (userId: string) => userId === 'bob'
      );

      await expect(validate()).resolves.toBeUndefined();
      expect(accessDecisionService.canAccess).toHaveBeenLastCalledWith(
        'bob',
        ['viewer'],
        EntityType.CREDENTIAL,
        'cred-new',
        Action.EDIT,
        'proj-1'
      );
      expect(adapter.listFilePermissions).not.toHaveBeenCalled();
    });

    it.each(['gone', 'removed'])('leaves out a person who left the project: %s', async userId => {
      const { validate } = build([{ ...reportOfBob('1', 'bobs'), createdById: userId }]);

      await expect(validate()).resolves.toBeUndefined();
    });

    it('is refused when all of them left the project', async () => {
      const { validate } = build([{ ...reportOfBob('1', 'bobs', []), createdById: 'gone' }]);

      await expect(validate()).rejects.toThrow(OTHER_MEMBER);
    });

    it('is refused in the sheet of a report that they cannot change, when Google does not show the sharing', async () => {
      const { validate, client, reportService, reportAccessService } = build([
        reportOfBob('1', 'foreign'),
      ]);
      client.driveCapable = false;
      reportService.findIdsByGoogleSheet.mockResolvedValue(['report-9']);

      await expect(validate()).rejects.toThrow(OTHER_MEMBER);
      expect(reportAccessService.canMutate).toHaveBeenCalledWith(
        'bob',
        ['viewer'],
        'report-9',
        'proj-1'
      );
    });
  });

  it('names a report of the member before the report of another member', async () => {
    const { validate } = build([reportOfBob('1', 'foreign'), report('2', 'foreign')]);

    await expect(validate()).rejects.toThrow('for the report "Report 2"');
  });

  it('skips a report without a Google Sheets config', async () => {
    const { validate, adapterFactory } = build([
      {
        ...report('1', 'foreign'),
        destinationConfig: { type: 'looker-studio-config', cacheLifetime: 300 },
      },
    ]);

    await expect(validate()).resolves.toBeUndefined();
    expect(adapterFactory.createForCandidate).not.toHaveBeenCalled();
  });

  it('accepts a report in a spreadsheet that the member can edit', async () => {
    const { validate, adapter, adapterFactory } = build([report('1', 'mine')]);

    await expect(validate()).resolves.toBeUndefined();
    expect(adapterFactory.createForCandidate).toHaveBeenCalledWith('proj-1', candidate);
    expect(adapter.listFilePermissions).toHaveBeenCalledWith('mine');
  });

  it('names the first refused report', async () => {
    const { validate } = build([report('1', 'mine'), report('2', 'foreign'), report('3', 'other')]);

    const error = await validate().catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(BusinessViolationException);
    expect(error).toMatchObject({
      message: `This Credential cannot be used for the report "Report 2". ${NOT_SHARED}`,
      code: 'REPORT_SPREADSHEET_NOT_EDITABLE',
    });
  });

  it('stops when Google Drive is temporarily unavailable', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const { validate, adapter } = build([report('1', 'foreign')]);
    adapter.listFilePermissions.mockRejectedValue(
      Object.assign(new Error('Backend Error'), { code: 503 })
    );

    await expect(validate()).rejects.toMatchObject({ code: 'GOOGLE_DRIVE_UNAVAILABLE' });
  });

  it('asks Google about several spreadsheets at the same time', async () => {
    const { validate, adapter } = build(
      Array.from({ length: 25 }, (_, index) => report(`${index}`, `mine-${index}`))
    );
    let running = 0;
    let most = 0;
    adapter.listFilePermissions.mockImplementation(async () => {
      most = Math.max(most, ++running);
      await new Promise(resolve => setImmediate(resolve));
      running--;
      return [OWNER, writer(EMAIL)];
    });

    await expect(validate()).resolves.toBeUndefined();
    expect(adapter.listFilePermissions).toHaveBeenCalledTimes(25);
    expect(most).toBe(10);
  });

  describe('after 20 seconds, to release the Destination', () => {
    const TOO_LONG = {
      message:
        'OWOX could not check all reports of this Destination in time. ' +
        'Ask a person who can edit the Credential to select it.',
      code: 'GOOGLE_DRIVE_UNAVAILABLE',
    };
    let now: number;
    beforeEach(() => {
      now = 0;
      jest.spyOn(Date, 'now').mockImplementation(() => now);
    });

    it('asks Google about no other spreadsheet', async () => {
      const { validate, adapter } = build(
        Array.from({ length: 11 }, (_, index) => report(`${index}`, `mine-${index}`))
      );
      adapter.listFilePermissions.mockImplementation(async () => {
        await new Promise(resolve => setImmediate(resolve));
        now = 20_001;
        return [OWNER, writer(EMAIL)];
      });

      await expect(validate()).rejects.toMatchObject(TOO_LONG);
      expect(adapter.listFilePermissions).toHaveBeenCalledTimes(10);
    });

    it('looks for no other report of a sheet', async () => {
      const { validate, client, reportService } = build([
        report('1', 'foreign', 0),
        report('2', 'foreign', 1),
      ]);
      client.driveCapable = false;
      reportService.findIdsByGoogleSheet.mockImplementation(async () => {
        now = 20_001;
        return [];
      });

      await expect(validate()).rejects.toMatchObject(TOO_LONG);
      expect(reportService.findIdsByGoogleSheet).toHaveBeenCalledTimes(1);
    });
  });

  it('names the selected Credential when it must be reconnected', async () => {
    const { validate, adapterFactory } = build([report('1', 'mine')]);
    adapterFactory.createForCandidate.mockRejectedValue(
      new DestinationCredentialUnavailableException(
        "This Destination's Credential lost Google authorization.",
        true
      )
    );

    const error = await validate().catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(DestinationCredentialUnavailableException);
    expect(error).toMatchObject({
      message: 'The selected Credential must be reconnected before this Destination can use it.',
      reauthRequired: true,
    });
  });

  it('keeps the error of a Credential that a reconnect does not fix', async () => {
    const { validate, adapterFactory } = build([report('1', 'mine')]);
    const notConfigured = new DestinationCredentialUnavailableException('Not configured.', false);
    adapterFactory.createForCandidate.mockRejectedValue(notConfigured);

    await expect(validate()).rejects.toBe(notConfigured);
  });

  describe('when Google does not show the sharing', () => {
    it('refuses the sheet of a report that the member cannot change', async () => {
      const { validate, client, reportService } = build([report('1', 'foreign', 7)]);
      client.driveCapable = false;
      reportService.findIdsByGoogleSheet.mockResolvedValue(['foreign-report']);

      await expect(validate()).rejects.toThrow(
        `This Credential cannot be used for the report "Report 1". ${OCCUPIED}`
      );
      expect(reportService.findIdsByGoogleSheet).toHaveBeenCalledWith('proj-1', 'foreign', 7, '1');
    });

    it('accepts a sheet without another report', async () => {
      const { validate, client } = build([report('1', 'foreign')]);
      client.driveCapable = false;

      await expect(validate()).resolves.toBeUndefined();
    });
  });

  it('refuses a member who can EDIT only the Destination and its old Credential', async () => {
    const { validate, accessDecisionService } = build([report('1', 'foreign')]);
    accessDecisionService.canAccess.mockImplementation(
      async (_userId: string, _roles: string[], _type: EntityType, id: string) => id !== 'cred-new'
    );

    await expect(validate()).rejects.toThrow(NOT_SHARED);
  });

  it('asks Google once about a spreadsheet with two reports', async () => {
    const { validate, adapter, adapterFactory } = build([
      report('1', 'mine', 0),
      report('2', 'mine', 1),
    ]);

    await validate();

    expect(adapterFactory.createForCandidate).toHaveBeenCalledTimes(1);
    expect(adapter.listFilePermissions).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Credential access', (b: ReturnType<typeof build>) => b.accessDecisionService.canAccess],
    ['reports', (b: ReturnType<typeof build>) => b.reportService.getAllByDestinationIdAndProjectId],
    ['Data Mart access', (b: ReturnType<typeof build>) => b.accessDecisionService.canAccessMany],
    ['members', (b: ReturnType<typeof build>) => b.idpProjectionsFacade.getProjectMembers],
  ])('propagates a failed lookup of the %s', async (_label, lookup) => {
    const built = build([reportOfBob('1', 'bobs')]);
    (lookup(built) as jest.Mock).mockRejectedValue(new Error('db down'));

    await expect(built.validate()).rejects.toThrow('db down');
  });
});
