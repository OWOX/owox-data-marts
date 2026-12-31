import { BadRequestException } from '@nestjs/common';
import { BusinessViolationException } from '../../../common/exceptions/business-violation.exception';
import { GoogleSheetsRequesterAccessService } from '../../data-destination-types/google-sheets/services/google-sheets-requester-access.service';
import { DataDestinationType } from '../../data-destination-types/enums/data-destination-type.enum';
import { AddGoogleSheetToSpreadsheetCommand } from '../../dto/domain/google-sheets/add-google-sheet-to-spreadsheet.command';
import { GoogleApiException } from '../../exceptions/google-oauth.exceptions';
import { Action, EntityType } from '../../services/access-decision';
import { AddGoogleSheetToSpreadsheetService } from './add-google-sheet-to-spreadsheet.service';

const SPREADSHEET_ID = 'spread-1';
const REQUESTER = 'ann@owox.com';

function build(opts: {
  sheets?: { sheetId: number; title: string }[];
  destinationType?: DataDestinationType;
  client?: null;
  driveCapable?: boolean;
  permissions?: Array<{ type: string; role: string; emailAddress?: string }>;
}) {
  const adapter = {
    getSpreadsheet: jest.fn().mockResolvedValue({
      properties: { title: 'Test Spreadsheet' },
      sheets: (opts.sheets ?? []).map(s => ({ properties: s })),
    }),
    findSheetByTitle: jest
      .fn()
      .mockImplementation(
        (spreadsheet: { sheets: { properties: { title: string } }[] }, title: string) =>
          spreadsheet.sheets.find(s => s.properties.title === title)
      ),
    listFilePermissions: jest
      .fn()
      .mockResolvedValue(
        opts.permissions ?? [{ type: 'user', role: 'writer', emailAddress: REQUESTER }]
      ),
    isFileCreatedFor: jest.fn().mockResolvedValue(false),
    addSheet: jest.fn().mockResolvedValue(4242),
  };
  const destination = {
    id: 'dest-1',
    type: opts.destinationType ?? DataDestinationType.GOOGLE_SHEETS,
  };
  const dataDestinationService = {
    getByIdAndProjectId: jest.fn().mockResolvedValue(destination),
  };
  const adapterFactory = {
    createWithDriveScope: jest
      .fn()
      .mockResolvedValue(
        opts.client === null ? undefined : { adapter, driveCapable: opts.driveCapable ?? true }
      ),
  };
  const accessDecisionService = { canAccess: jest.fn().mockResolvedValue(false) };
  const service = new AddGoogleSheetToSpreadsheetService(
    dataDestinationService as never,
    adapterFactory as never,
    new GoogleSheetsRequesterAccessService(
      {} as never,
      accessDecisionService as never,
      { boundCredentialIdOfDestination: jest.fn().mockResolvedValue('cred-1') } as never,
      {} as never,
      {} as never
    )
  );
  return { service, adapter, dataDestinationService, adapterFactory, accessDecisionService };
}

const command = (title = 'Paid channel ad spend') =>
  new AddGoogleSheetToSpreadsheetCommand(
    'dest-1',
    'proj-1',
    SPREADSHEET_ID,
    title,
    'user-1',
    REQUESTER,
    ['editor']
  );

describe('AddGoogleSheetToSpreadsheetService', () => {
  it('adds a sheet named after the report to a spreadsheet shared with the requester', async () => {
    const { service, adapter, dataDestinationService, adapterFactory } = build({
      sheets: [{ sheetId: 0, title: 'Paid channel profit and revenue' }],
    });

    const result = await service.run(command());

    expect(dataDestinationService.getByIdAndProjectId).toHaveBeenCalledWith('dest-1', 'proj-1');
    expect(adapterFactory.createWithDriveScope).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'dest-1' })
    );
    expect(adapter.getSpreadsheet).toHaveBeenCalledWith(SPREADSHEET_ID);
    expect(adapter.listFilePermissions).toHaveBeenCalledWith(SPREADSHEET_ID);
    expect(adapter.addSheet).toHaveBeenCalledWith(SPREADSHEET_ID, 'Paid channel ad spend');
    expect(result).toEqual({
      spreadsheetId: SPREADSHEET_ID,
      sheetId: 4242,
      sheetTitle: 'Paid channel ad spend',
      sharedWithRequester: true,
    });
  });

  it('sanitizes the sheet title the way the reconnect flow does', async () => {
    const { service, adapter } = build({});

    const result = await service.run(command('   '));

    expect(adapter.addSheet).toHaveBeenCalledWith(SPREADSHEET_ID, 'Report data');
    expect(result.sheetTitle).toBe('Report data');
  });

  // A same-named tab may hold hand-maintained data, and the next run would
  // overwrite it — so it is never reused, unlike the reconnect repair.
  it('refuses a title that already exists instead of reusing the sheet', async () => {
    const { service, adapter } = build({
      sheets: [{ sheetId: 3, title: 'Paid channel ad spend' }],
    });

    await expect(service.run(command())).rejects.toThrow(
      new BusinessViolationException(
        `Spreadsheet ${SPREADSHEET_ID} already has a sheet named "Paid channel ad spend". ` +
          'Use a different report name, or omit spreadsheet_id to create a new file.'
      )
    );
    expect(adapter.addSheet).not.toHaveBeenCalled();
  });

  describe('requester access (checked, never granted)', () => {
    // The id may come from another user's report; the destination account could
    // still add the tab and write into a file the requester cannot edit.
    it('refuses a spreadsheet not shared with the requester, before writing', async () => {
      const { service, adapter, accessDecisionService } = build({
        permissions: [{ type: 'user', role: 'owner', emailAddress: 'owner@example.com' }],
      });

      await expect(service.run(command())).rejects.toThrow(
        new BusinessViolationException(
          `Google spreadsheet ${SPREADSHEET_ID} is not shared with you (${REQUESTER}) as an editor. ` +
            'Ask its owner to share it with you as an editor, pick a spreadsheet that you can edit, ' +
            'or omit spreadsheet_id to create a new file.'
        )
      );
      expect(accessDecisionService.canAccess).toHaveBeenCalledWith(
        'user-1',
        ['editor'],
        EntityType.CREDENTIAL,
        'cred-1',
        Action.EDIT,
        'proj-1'
      );
      expect(adapter.addSheet).not.toHaveBeenCalled();
    });

    it('a member who may only view the spreadsheet is refused before the sheet is added', async () => {
      const { service, adapter } = build({
        permissions: [
          { type: 'user', role: 'owner', emailAddress: 'owner@example.com' },
          { type: 'user', role: 'reader', emailAddress: REQUESTER },
        ],
      });

      await expect(service.run(command())).rejects.toThrow('as an editor');
      expect(adapter.addSheet).not.toHaveBeenCalled();
    });

    it('a viewer of the spreadsheet who can edit the Credential gets a link that opens', async () => {
      const { service, accessDecisionService } = build({
        permissions: [{ type: 'user', role: 'reader', emailAddress: REQUESTER }],
      });
      accessDecisionService.canAccess.mockResolvedValue(true);

      await expect(service.run(command())).resolves.toEqual(
        expect.objectContaining({ sharedWithRequester: true })
      );
    });

    it('adds no sheet when the access cannot be checked for now', async () => {
      const { service, adapter } = build({});
      adapter.listFilePermissions.mockRejectedValue(
        Object.assign(new Error('Backend Error'), { code: 503 })
      );

      await expect(service.run(command())).rejects.toMatchObject({
        code: 'GOOGLE_DRIVE_UNAVAILABLE',
      });
      expect(adapter.addSheet).not.toHaveBeenCalled();
    });

    it('adds the sheet when the access cannot be confirmed', async () => {
      const { service, adapter } = build({ driveCapable: false });

      await expect(service.run(command())).resolves.toEqual(
        expect.objectContaining({ sharedWithRequester: false })
      );
      expect(adapter.addSheet).toHaveBeenCalled();
    });
  });

  it('explains an inaccessible spreadsheet with the remedy', async () => {
    const { service, adapter } = build({});
    adapter.getSpreadsheet.mockRejectedValue(
      Object.assign(new Error('The caller does not have permission'), { code: 403 })
    );

    await expect(service.run(command())).rejects.toThrow(BusinessViolationException);
    await expect(service.run(command())).rejects.toThrow(
      /Can't open Google spreadsheet spread-1 .* omit spreadsheet_id to create a new file\. Details: The caller does not have permission/
    );
    expect(adapter.addSheet).not.toHaveBeenCalled();
  });

  // Viewer access reads the metadata fine; only the write fails — the remedy must still show up.
  it('explains a write refused with Viewer access, after a successful read', async () => {
    const { service, adapter } = build({});
    adapter.addSheet.mockRejectedValue(
      Object.assign(new Error('The caller does not have permission'), { code: 403 })
    );

    const failure = await service.run(command()).catch(error => error);

    expect(failure).toBeInstanceOf(BusinessViolationException);
    expect(failure.message).toMatch(
      /Can't add a sheet to Google spreadsheet spread-1: .*Editor access.*omit spreadsheet_id.*Details: The caller does not have permission/
    );
    expect(adapter.getSpreadsheet).toHaveBeenCalledTimes(1);
  });

  it('reports a transient fault during the write as unavailable', async () => {
    const { service, adapter } = build({});
    adapter.addSheet.mockRejectedValue(Object.assign(new Error('Backend Error'), { code: 503 }));

    await expect(service.run(command())).rejects.toThrow(GoogleApiException);
  });

  it('reports a transient Google fault as unavailable, not as an access problem', async () => {
    const { service, adapter } = build({});
    adapter.getSpreadsheet.mockRejectedValue(
      Object.assign(new Error('Backend Error'), { code: 503 })
    );

    await expect(service.run(command())).rejects.toThrow(GoogleApiException);
  });

  it('rejects a destination that is not Google Sheets', async () => {
    const { service, adapter } = build({ destinationType: DataDestinationType.SLACK });

    await expect(service.run(command())).rejects.toThrow(
      new BadRequestException('Destination is not a Google Sheets destination')
    );
    expect(adapter.getSpreadsheet).not.toHaveBeenCalled();
  });

  it('rejects a destination without any usable credentials', async () => {
    const { service } = build({ client: null });

    await expect(service.run(command())).rejects.toThrow(BadRequestException);
  });
});
