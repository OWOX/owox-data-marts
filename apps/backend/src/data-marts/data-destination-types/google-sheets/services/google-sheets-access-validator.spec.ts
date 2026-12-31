import { Logger } from '@nestjs/common';
import { DestinationCredentialUnavailableException } from '../../../exceptions/destination-credential-unavailable.exception';
import { ReportTargetRequester } from '../../interfaces/data-destination-access-validator.interface';
import { GoogleSheetsAccessValidator } from './google-sheets-access-validator';

const config = { type: 'google-sheets-config' as const, spreadsheetId: 'ss-1', sheetId: 7 };
const destination = { id: 'dest-1' };
const requester: ReportTargetRequester = {
  projectId: 'proj-1',
  userId: 'user-1',
  roles: ['viewer'],
};

function build() {
  const sheet = { properties: { sheetId: 7, title: 'Data' } };
  const adapter = {
    getSpreadsheet: jest
      .fn()
      .mockResolvedValue({ properties: { title: 'Budget' }, sheets: [sheet] }),
    findSheetById: jest.fn().mockReturnValue(sheet),
  };
  const client = { adapter, driveCapable: true };
  const adapterFactory = { createWithDriveScope: jest.fn().mockResolvedValue(client) };
  const access = { verdict: 'refused', canOpen: true, driveCapable: true };
  const requesterAccess = {
    controlsGoogleAccount: jest.fn().mockResolvedValue(false),
    accessInGoogle: jest.fn().mockResolvedValue(access),
    refusal: jest.fn().mockResolvedValue(undefined),
  };
  const validator = new GoogleSheetsAccessValidator(
    adapterFactory as never,
    requesterAccess as never
  );
  const validate = (by?: ReportTargetRequester) =>
    validator.validate(config, destination as never, by);
  return { validate, adapter, client, access, adapterFactory, requesterAccess };
}

describe('GoogleSheetsAccessValidator', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it("hands a bound Credential's typed error to the caller, keeping its code", async () => {
    const { validate, adapterFactory } = build();
    const unavailable = new DestinationCredentialUnavailableException('Reconnect it.', true);
    adapterFactory.createWithDriveScope.mockRejectedValue(unavailable);

    await expect(validate()).rejects.toBe(unavailable);
  });

  it('still reports a Google refusal as a failed check', async () => {
    const { validate, adapter, requesterAccess } = build();
    adapter.getSpreadsheet.mockRejectedValue(new Error('The caller does not have permission'));

    const result = await validate(requester);

    expect(result.valid).toBe(false);
    expect(result.errorMessage).toContain("doesn't have access to this Google Sheet");
    expect(warn).toHaveBeenCalled();
    expect(requesterAccess.controlsGoogleAccount).not.toHaveBeenCalled();
    expect(requesterAccess.accessInGoogle).not.toHaveBeenCalled();
  });

  it('checks access without recording a use of the Credential', async () => {
    const { validate, adapterFactory } = build();
    adapterFactory.createWithDriveScope.mockResolvedValue(undefined);

    await validate();

    expect(adapterFactory.createWithDriveScope).toHaveBeenCalledWith(destination, {
      markUsed: false,
    });
  });

  describe('the member who points the report at the sheet', () => {
    it('is not checked when the caller names none', async () => {
      const { validate, requesterAccess } = build();

      await expect(validate()).resolves.toMatchObject({ valid: true });
      expect(requesterAccess.controlsGoogleAccount).not.toHaveBeenCalled();
      expect(requesterAccess.accessInGoogle).not.toHaveBeenCalled();
    });

    it('passes without a question to Google Drive when they control the account', async () => {
      const { validate, requesterAccess } = build();
      requesterAccess.controlsGoogleAccount.mockResolvedValue(true);

      await expect(validate(requester)).resolves.toMatchObject({ valid: true });
      expect(requesterAccess.controlsGoogleAccount).toHaveBeenCalledWith('dest-1', requester);
      expect(requesterAccess.accessInGoogle).not.toHaveBeenCalled();
      expect(requesterAccess.refusal).not.toHaveBeenCalled();
    });

    it('passes when nothing refuses them', async () => {
      const { validate, client, access, adapterFactory, requesterAccess } = build();

      await expect(validate(requester)).resolves.toMatchObject({ valid: true });
      expect(requesterAccess.accessInGoogle).toHaveBeenCalledWith(client, 'ss-1', requester);
      expect(requesterAccess.refusal).toHaveBeenCalledWith(access, config, requester);
      expect(adapterFactory.createWithDriveScope).toHaveBeenCalledTimes(1);
    });

    it('fails the check with the message of the refusal', async () => {
      const { validate, requesterAccess } = build();
      requesterAccess.refusal.mockResolvedValue('Pick another sheet.');

      await expect(validate(requester)).resolves.toMatchObject({
        valid: false,
        errorMessage: 'Pick another sheet.',
      });
    });

    it.each(['controlsGoogleAccount', 'accessInGoogle', 'refusal'] as const)(
      'propagates a failure of %s',
      async method => {
        const { validate, requesterAccess } = build();
        requesterAccess[method].mockRejectedValue(new Error('db down'));

        await expect(validate(requester)).rejects.toThrow('db down');
      }
    );
  });
});
