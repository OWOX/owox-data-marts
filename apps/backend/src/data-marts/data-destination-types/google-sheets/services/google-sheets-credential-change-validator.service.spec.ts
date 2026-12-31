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

const report = (id: string, spreadsheetId: string, sheetId = 0, createdById = 'user-2') => ({
  id,
  title: `Report ${id}`,
  createdById,
  destinationConfig: { type: 'google-sheets-config', spreadsheetId, sheetId },
});

/** The member can edit the spreadsheet `mine` in Google, and no other. */
function build(reports: object[]) {
  const adapter = {
    listFilePermissions: jest.fn(async (id: string) =>
      id === 'mine' ? [{ type: 'user', role: 'writer', emailAddress: EMAIL }] : []
    ),
    isFileCreatedFor: jest.fn().mockResolvedValue(false),
  };
  const client = { adapter, driveCapable: true };
  const accessDecisionService = { canAccess: jest.fn().mockResolvedValue(false) };
  const reportService = {
    getAllByDestinationIdAndProjectId: jest.fn().mockResolvedValue(reports),
    findIdsByGoogleSheet: jest.fn().mockResolvedValue([]),
  };
  const reportAccessService = {
    canMutate: jest.fn(
      async (_userId: string, _roles: string[], reportId: string) => reportId !== 'foreign-report'
    ),
  };
  const adapterFactory = { createForCandidate: jest.fn().mockResolvedValue(client) };
  const validator = new GoogleSheetsCredentialChangeValidator(
    accessDecisionService as never,
    reportService as never,
    reportAccessService as never,
    adapterFactory as never,
    new GoogleSheetsRequesterAccessService(
      {} as never,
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

  it('refuses a report that the member created, though they can no longer change it', async () => {
    const { validate, reportAccessService } = build([
      report('foreign-report', 'foreign', 0, 'user-1'),
    ]);

    await expect(validate()).rejects.toThrow(
      `This Credential cannot be used for the report "Report foreign-report". ${NOT_SHARED}`
    );
    expect(reportAccessService.canMutate).not.toHaveBeenCalled();
  });

  it("asks Google nothing about somebody else's report that the member cannot change", async () => {
    const { validate, reportService, adapterFactory } = build([
      report('foreign-report', 'foreign'),
    ]);

    await expect(validate()).resolves.toBeUndefined();
    expect(reportService.getAllByDestinationIdAndProjectId).toHaveBeenCalledWith(
      'dest-1',
      'proj-1'
    );
    expect(adapterFactory.createForCandidate).not.toHaveBeenCalled();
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

  it('names the first refused report and checks no further', async () => {
    const { validate, adapter } = build([
      report('1', 'mine'),
      report('2', 'foreign'),
      report('3', 'other'),
    ]);

    const error = await validate().catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(BusinessViolationException);
    expect(error).toMatchObject({
      message: `This Credential cannot be used for the report "Report 2". ${NOT_SHARED}`,
      code: 'REPORT_SPREADSHEET_NOT_EDITABLE',
    });
    expect(adapter.listFilePermissions.mock.calls).toEqual([['mine'], ['foreign']]);
  });

  it('stops when Google Drive is temporarily unavailable', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const { validate, adapter } = build([report('1', 'foreign')]);
    adapter.listFilePermissions.mockRejectedValue(
      Object.assign(new Error('Backend Error'), { code: 503 })
    );

    await expect(validate()).rejects.toMatchObject({ code: 'GOOGLE_DRIVE_UNAVAILABLE' });
  });

  it('stops asking Google after 30 seconds, to release the Destination', async () => {
    const { validate, adapter } = build([report('1', 'mine'), report('2', 'other')]);
    let now = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    adapter.listFilePermissions.mockImplementationOnce(async () => {
      now = 30_001;
      return [{ type: 'user', role: 'writer', emailAddress: EMAIL }];
    });

    await expect(validate()).rejects.toMatchObject({
      message:
        'Google did not answer in time about all spreadsheets of your reports. Please try again, ' +
        'or ask a person who can edit the Credential to select it.',
      code: 'GOOGLE_DRIVE_UNAVAILABLE',
    });
    expect(adapter.listFilePermissions.mock.calls).toEqual([['mine']]);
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
    ['report access', (b: ReturnType<typeof build>) => b.reportAccessService.canMutate],
  ])('propagates a failed lookup of the %s', async (_label, lookup) => {
    const built = build([report('1', 'mine')]);
    (lookup(built) as jest.Mock).mockRejectedValue(new Error('db down'));

    await expect(built.validate()).rejects.toThrow('db down');
  });
});
