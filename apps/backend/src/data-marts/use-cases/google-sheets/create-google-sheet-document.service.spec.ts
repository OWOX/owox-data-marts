const mockCreateSpreadsheet = jest.fn();
const mockCreateSpreadsheetViaDrive = jest.fn();
const mockCreateSpreadsheetInFolder = jest.fn();
const mockCreateServiceAccountClient = jest.fn<Record<string, never>, unknown[]>(() => ({}));
const mockShareFileWithUser = jest.fn();
const mockMarkFileCreatedFor = jest.fn();
const mockRenameSheet = jest.fn();

jest.mock('../../data-destination-types/google-sheets/adapters/google-sheets-api.adapter', () => {
  const ctor = jest.fn().mockImplementation(() => ({
    createSpreadsheet: (...args: unknown[]) => mockCreateSpreadsheet(...args),
    createSpreadsheetViaDrive: (...args: unknown[]) => mockCreateSpreadsheetViaDrive(...args),
    createSpreadsheetInFolder: (...args: unknown[]) => mockCreateSpreadsheetInFolder(...args),
    shareFileWithUser: (...args: unknown[]) => mockShareFileWithUser(...args),
    markFileCreatedFor: (...args: unknown[]) => mockMarkFileCreatedFor(...args),
    renameSheet: (...args: unknown[]) => mockRenameSheet(...args),
  }));
  (ctor as unknown as Record<string, unknown>).createServiceAccountClient = (...args: unknown[]) =>
    mockCreateServiceAccountClient(...args);
  (ctor as unknown as Record<string, unknown>).SERVICE_ACCOUNT_DRIVE_CREATE_SCOPES = [
    'https://www.googleapis.com/auth/spreadsheets',
    'https://www.googleapis.com/auth/drive',
  ];
  // Mirror the real static helper so the service can classify folder-create errors.
  (ctor as unknown as Record<string, unknown>).httpStatusOf = (error: unknown) => {
    const e = error as { code?: unknown; status?: unknown; response?: { status?: unknown } };
    for (const c of [e?.response?.status, e?.status, e?.code]) {
      if (typeof c === 'number') return c;
      if (typeof c === 'string' && /^\d+$/.test(c)) return Number(c);
    }
    return undefined;
  };
  // Delegate to the real classifier rather than re-implementing it: the whole
  // point of these tests is that the service reacts to what Google actually sends.
  const actual = jest.requireActual(
    '../../data-destination-types/google-sheets/adapters/google-sheets-api.adapter'
  );
  (ctor as unknown as Record<string, unknown>).driveApiDisabled =
    actual.GoogleSheetsApiAdapter.driveApiDisabled.bind(actual.GoogleSheetsApiAdapter);
  return { GoogleSheetsApiAdapter: ctor };
});

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { CreateGoogleSheetDocumentService } from './create-google-sheet-document.service';
import { CreateGoogleSheetDocumentCommand } from '../../dto/domain/google-sheets/create-google-sheet-document.command';
import { DataDestinationType } from '../../data-destination-types/enums/data-destination-type.enum';
import { DestinationCredentialType } from '../../enums/destination-credential-type.enum';
import {
  CredentialsNotFoundException,
  GoogleApiException,
  OAuthNotConnectedException,
  ServiceAccountRequiresFolderException,
  SheetFolderCreateFailedException,
} from '../../exceptions/google-oauth.exceptions';
import { DestinationCredentialUnavailableException } from '../../exceptions/destination-credential-unavailable.exception';
import { Action, EntityType } from '../../services/access-decision';

const VALID_SA_KEY = {
  type: 'service_account',
  project_id: 'proj',
  private_key_id: 'kid',
  private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n',
  client_email: 'sa@proj.iam.gserviceaccount.com',
  client_id: '123',
  client_x509_cert_url: 'https://example.com/cert',
};

const OAUTH_SCOPE_WITH_DRIVE_FILE =
  'https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.file';
const OAUTH_SCOPE_NO_DRIVE = 'https://www.googleapis.com/auth/spreadsheets';

describe('CreateGoogleSheetDocumentService', () => {
  const buildDestination = (
    credentialType?: DestinationCredentialType,
    config?: { folderId?: string },
    oauthScope?: string
  ) => ({
    id: 'dest-1',
    type: DataDestinationType.GOOGLE_SHEETS,
    credential: credentialType
      ? {
          id: 'cred-1',
          type: credentialType,
          credentials: oauthScope !== undefined ? { scope: oauthScope } : {},
        }
      : null,
    config: config ?? null,
  });

  const createService = (destination: unknown, resolverValue?: unknown, idpUserEmail?: string) => {
    const dataDestinationService = {
      getByIdAndProjectId: jest.fn().mockResolvedValue(destination),
    };
    const googleOAuthClientService = {
      getDestinationOAuth2Client: jest.fn().mockResolvedValue({}),
    };
    const credentialsResolver = {
      resolveAuth: jest
        .fn()
        .mockResolvedValue({ kind: 'unbound', credentials: resolverValue ?? null }),
    };
    const idpProjectionsFacade = {
      getUserProjection: jest
        .fn()
        .mockResolvedValue(idpUserEmail ? { email: idpUserEmail } : undefined),
    };
    const accessDecisionService = { canAccess: jest.fn().mockResolvedValue(true) };
    const service = new CreateGoogleSheetDocumentService(
      dataDestinationService as never,
      googleOAuthClientService as never,
      credentialsResolver as never,
      idpProjectionsFacade as never,
      accessDecisionService as never
    );
    return {
      service,
      dataDestinationService,
      googleOAuthClientService,
      credentialsResolver,
      idpProjectionsFacade,
      accessDecisionService,
    };
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockCreateSpreadsheet.mockResolvedValue({ spreadsheetId: 'sheet-id', sheetId: 0 });
    mockCreateSpreadsheetViaDrive.mockResolvedValue({ spreadsheetId: 'sheet-id', sheetId: 0 });
    mockCreateSpreadsheetInFolder.mockResolvedValue({ spreadsheetId: 'sa-sheet-id', sheetId: 0 });
    mockCreateServiceAccountClient.mockReturnValue({});
    mockShareFileWithUser.mockResolvedValue(undefined);
    mockMarkFileCreatedFor.mockResolvedValue(undefined);
    mockRenameSheet.mockResolvedValue(undefined);
  });

  it('requires USE before resolving the requester, credentials, or creating a document', async () => {
    const {
      service,
      dataDestinationService,
      accessDecisionService,
      credentialsResolver,
      googleOAuthClientService,
      idpProjectionsFacade,
    } = createService(buildDestination(DestinationCredentialType.GOOGLE_OAUTH));
    accessDecisionService.canAccess.mockResolvedValue(false);

    await expect(
      service.run(
        new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'Revenue', 'user-2', undefined, [
          'viewer',
        ])
      )
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(dataDestinationService.getByIdAndProjectId).toHaveBeenCalledWith('dest-1', 'proj-1');
    expect(accessDecisionService.canAccess).toHaveBeenCalledWith(
      'user-2',
      ['viewer'],
      EntityType.DESTINATION,
      'dest-1',
      Action.USE,
      'proj-1'
    );
    expect(idpProjectionsFacade.getUserProjection).not.toHaveBeenCalled();
    expect(credentialsResolver.resolveAuth).not.toHaveBeenCalled();
    expect(googleOAuthClientService.getDestinationOAuth2Client).not.toHaveBeenCalled();
    expect(mockCreateServiceAccountClient).not.toHaveBeenCalled();
    expect(mockCreateSpreadsheet).not.toHaveBeenCalled();
    expect(mockCreateSpreadsheetViaDrive).not.toHaveBeenCalled();
    expect(mockCreateSpreadsheetInFolder).not.toHaveBeenCalled();
    expect(mockShareFileWithUser).not.toHaveBeenCalled();
  });

  it('creates a sheet via the OAuth client for an OAuth destination', async () => {
    const { service, googleOAuthClientService } = createService(
      buildDestination(DestinationCredentialType.GOOGLE_OAUTH)
    );

    const result = await service.run(
      new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'Revenue')
    );

    expect(googleOAuthClientService.getDestinationOAuth2Client).toHaveBeenCalledWith('dest-1');
    expect(mockCreateSpreadsheet).toHaveBeenCalledWith('Revenue', 'Revenue');
    expect(mockCreateSpreadsheetViaDrive).not.toHaveBeenCalled();
    expect(mockCreateSpreadsheetInFolder).not.toHaveBeenCalled();
    // The Sheets API names the sheet in the create request; nothing to rename.
    expect(mockRenameSheet).not.toHaveBeenCalled();
    expect(result).toEqual({
      spreadsheetId: 'sheet-id',
      sheetId: 0,
      placedInRoot: false,
      sharedWithRequester: false,
    });
  });

  it('falls back to a default title when none is provided', async () => {
    const { service } = createService(buildDestination(DestinationCredentialType.GOOGLE_OAUTH));

    await service.run(new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', '   '));

    expect(mockCreateSpreadsheet).toHaveBeenCalledWith('OWOX Report', 'OWOX Report');
  });

  it('names the sheet (tab) after the document, capped to what Google accepts', async () => {
    const { service } = createService(buildDestination(DestinationCredentialType.GOOGLE_OAUTH));
    const title = 'x'.repeat(120);

    await service.run(new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', title));

    // The Drive file name keeps the full title; only the sheet title is capped.
    expect(mockCreateSpreadsheet).toHaveBeenCalledWith(title, 'x'.repeat(100));
  });

  it('renames the default sheet of a Drive-created file to the document title', async () => {
    const { service } = createService(
      buildDestination(
        DestinationCredentialType.GOOGLE_OAUTH,
        undefined,
        OAUTH_SCOPE_WITH_DRIVE_FILE
      )
    );

    await service.run(new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'x'.repeat(120)));

    expect(mockCreateSpreadsheetViaDrive).toHaveBeenCalledWith('x'.repeat(120));
    expect(mockRenameSheet).toHaveBeenCalledWith('sheet-id', 0, 'x'.repeat(100));
  });

  it('keeps the created document when the best-effort rename fails', async () => {
    const { service } = createService(
      buildDestination(
        DestinationCredentialType.GOOGLE_OAUTH,
        { folderId: 'folder-1' },
        OAUTH_SCOPE_WITH_DRIVE_FILE
      )
    );
    mockRenameSheet.mockRejectedValue(
      Object.assign(new Error('The caller does not have permission'), { response: { status: 403 } })
    );

    // Neither a raw error nor the folder-error translation: the file exists and
    // is usable, it merely keeps Google's default sheet name.
    const result = await service.run(
      new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'R', 'user-2', 'bu@example.com')
    );

    expect(mockRenameSheet).toHaveBeenCalledWith('sa-sheet-id', 0, 'R');
    expect(mockShareFileWithUser).toHaveBeenCalledWith('sa-sheet-id', 'bu@example.com', 'writer');
    expect(result).toEqual({
      spreadsheetId: 'sa-sheet-id',
      sheetId: 0,
      placedInRoot: false,
      sharedWithRequester: true,
    });
  });

  it('creates a sheet in the configured folder via the Service Account', async () => {
    const { service, googleOAuthClientService } = createService(
      buildDestination(DestinationCredentialType.GOOGLE_SERVICE_ACCOUNT, { folderId: 'folder-1' }),
      { type: 'google-sheets-credentials', serviceAccountKey: VALID_SA_KEY }
    );

    const result = await service.run(
      new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'Report')
    );

    expect(googleOAuthClientService.getDestinationOAuth2Client).not.toHaveBeenCalled();
    expect(mockCreateServiceAccountClient).toHaveBeenCalled();
    expect(mockCreateSpreadsheetInFolder).toHaveBeenCalledWith('Report', 'folder-1');
    expect(mockRenameSheet).toHaveBeenCalledWith('sa-sheet-id', 0, 'Report');
    expect(result).toEqual({
      spreadsheetId: 'sa-sheet-id',
      sheetId: 0,
      placedInRoot: false,
      sharedWithRequester: false,
    });
  });

  it('shares the created sheet with the requester (OAuth with drive.file scope)', async () => {
    const { service } = createService(
      buildDestination(
        DestinationCredentialType.GOOGLE_OAUTH,
        undefined,
        OAUTH_SCOPE_WITH_DRIVE_FILE
      )
    );

    await service.run(
      new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'R', 'user-2', 'bu@example.com')
    );

    expect(mockCreateSpreadsheetViaDrive).toHaveBeenCalledWith('R');
    expect(mockRenameSheet).toHaveBeenCalledWith('sheet-id', 0, 'R');
    expect(mockShareFileWithUser).toHaveBeenCalledWith('sheet-id', 'bu@example.com', 'writer');
    expect(mockMarkFileCreatedFor).not.toHaveBeenCalled();
  });

  it('creates in the picked folder via OAuth (drive.file) and shares it', async () => {
    const { service } = createService(
      buildDestination(
        DestinationCredentialType.GOOGLE_OAUTH,
        { folderId: 'folder-1' },
        OAUTH_SCOPE_WITH_DRIVE_FILE
      )
    );

    const result = await service.run(
      new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'R', 'user-2', 'bu@example.com')
    );

    expect(mockCreateSpreadsheetInFolder).toHaveBeenCalledWith('R', 'folder-1');
    expect(mockRenameSheet).toHaveBeenCalledWith('sa-sheet-id', 0, 'R');
    expect(mockCreateSpreadsheetViaDrive).not.toHaveBeenCalled();
    expect(mockShareFileWithUser).toHaveBeenCalledWith('sa-sheet-id', 'bu@example.com', 'writer');
    expect(result).toEqual({
      spreadsheetId: 'sa-sheet-id',
      sheetId: 0,
      placedInRoot: false,
      sharedWithRequester: true,
    });
  });

  it('skips sharing (but still creates) when the OAuth token lacks a Drive scope', async () => {
    const { service } = createService(
      buildDestination(DestinationCredentialType.GOOGLE_OAUTH, undefined, OAUTH_SCOPE_NO_DRIVE)
    );

    const result = await service.run(
      new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'R', 'user-2', 'bu@example.com')
    );

    expect(result).toEqual({
      spreadsheetId: 'sheet-id',
      sheetId: 0,
      placedInRoot: false,
      sharedWithRequester: false,
    });
    expect(mockCreateSpreadsheet).toHaveBeenCalled();
    expect(mockCreateSpreadsheetViaDrive).not.toHaveBeenCalled();
    expect(mockShareFileWithUser).not.toHaveBeenCalled();
    expect(mockMarkFileCreatedFor).not.toHaveBeenCalled();
  });

  it('reports placedInRoot when a folder is configured but the token lacks a Drive scope', async () => {
    const { service } = createService(
      buildDestination(
        DestinationCredentialType.GOOGLE_OAUTH,
        { folderId: 'folder-1' },
        OAUTH_SCOPE_NO_DRIVE
      )
    );

    const result = await service.run(
      new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'R', 'user-2', 'bu@example.com')
    );

    // The folder choice is dropped (created in the Drive root via the Sheets API)
    // and sharing is skipped — the response flags this so the form can warn.
    expect(mockCreateSpreadsheet).toHaveBeenCalledWith('R', 'R');
    expect(mockCreateSpreadsheetInFolder).not.toHaveBeenCalled();
    expect(mockRenameSheet).not.toHaveBeenCalled();
    expect(result).toEqual({
      spreadsheetId: 'sheet-id',
      sheetId: 0,
      placedInRoot: true,
      sharedWithRequester: false,
    });
  });

  it('shares the SA-created sheet with the requester (SA always has Drive scope)', async () => {
    const { service } = createService(
      buildDestination(DestinationCredentialType.GOOGLE_SERVICE_ACCOUNT, { folderId: 'folder-1' }),
      { type: 'google-sheets-credentials', serviceAccountKey: VALID_SA_KEY }
    );

    await service.run(
      new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'R', 'user-2', 'bu@example.com')
    );

    expect(mockCreateSpreadsheetInFolder).toHaveBeenCalledWith('R', 'folder-1');
    expect(mockShareFileWithUser).toHaveBeenCalledWith('sa-sheet-id', 'bu@example.com', 'writer');
  });

  it('resolves the requester email via the IDP when the command has none', async () => {
    const { service, idpProjectionsFacade, accessDecisionService } = createService(
      buildDestination(
        DestinationCredentialType.GOOGLE_OAUTH,
        undefined,
        OAUTH_SCOPE_WITH_DRIVE_FILE
      ),
      undefined,
      'idp@example.com'
    );

    await service.run(
      new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'R', 'user-2', undefined, ['viewer'])
    );

    expect(accessDecisionService.canAccess).toHaveBeenCalledWith(
      'user-2',
      ['viewer'],
      EntityType.DESTINATION,
      'dest-1',
      Action.USE,
      'proj-1'
    );
    expect(idpProjectionsFacade.getUserProjection).toHaveBeenCalledWith('user-2');
    expect(mockShareFileWithUser).toHaveBeenCalledWith('sheet-id', 'idp@example.com', 'writer');
  });

  it.each([
    ['sharing fails', undefined],
    ['sharing and the mark fail', new Error('mark denied')],
  ])('does not fail creation when %s (best-effort)', async (_label, markError) => {
    const { service } = createService(
      buildDestination(
        DestinationCredentialType.GOOGLE_OAUTH,
        undefined,
        OAUTH_SCOPE_WITH_DRIVE_FILE
      )
    );
    mockShareFileWithUser.mockRejectedValue(new Error('permission denied'));
    if (markError) mockMarkFileCreatedFor.mockRejectedValue(markError);

    const result = await service.run(
      new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'R', 'user-2', 'bu@example.com')
    );

    expect(mockMarkFileCreatedFor).toHaveBeenCalledWith('sheet-id', 'user-2');
    expect(result).toEqual({
      spreadsheetId: 'sheet-id',
      sheetId: 0,
      placedInRoot: false,
      sharedWithRequester: false,
    });
  });

  it.each([
    ['marks the document when Google shares it with another address', 'primary@example.com', 1],
    ['sets no mark when the address differs only in case', 'BU@Example.com', 0],
  ])('%s', async (_label, grantedTo, marks) => {
    const { service } = createService(
      buildDestination(
        DestinationCredentialType.GOOGLE_OAUTH,
        undefined,
        OAUTH_SCOPE_WITH_DRIVE_FILE
      )
    );
    mockShareFileWithUser.mockResolvedValue(grantedTo);

    const result = await service.run(
      new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'R', 'user-2', 'bu@example.com')
    );

    expect(mockMarkFileCreatedFor.mock.calls).toEqual(Array(marks).fill(['sheet-id', 'user-2']));
    expect(result.sharedWithRequester).toBe(true);
  });

  it('marks the document for a requester whose email is unknown', async () => {
    const { service } = createService(
      buildDestination(DestinationCredentialType.GOOGLE_SERVICE_ACCOUNT, { folderId: 'folder-1' }),
      { type: 'google-sheets-credentials', serviceAccountKey: VALID_SA_KEY }
    );

    await service.run(new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'R', 'user-2'));

    expect(mockShareFileWithUser).not.toHaveBeenCalled();
    expect(mockMarkFileCreatedFor).toHaveBeenCalledWith('sa-sheet-id', 'user-2');
  });

  it('rejects a Service Account destination with no folder configured', async () => {
    const { service } = createService(
      buildDestination(DestinationCredentialType.GOOGLE_SERVICE_ACCOUNT)
    );

    await expect(
      service.run(new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'X'))
    ).rejects.toThrow(ServiceAccountRequiresFolderException);
    expect(mockCreateSpreadsheetInFolder).not.toHaveBeenCalled();
  });

  it('wraps Drive-create failures in SheetFolderCreateFailedException', async () => {
    const { service } = createService(
      buildDestination(DestinationCredentialType.GOOGLE_SERVICE_ACCOUNT, { folderId: 'folder-1' }),
      { type: 'google-sheets-credentials', serviceAccountKey: VALID_SA_KEY }
    );
    mockCreateSpreadsheetInFolder.mockRejectedValue(new Error('403 from Drive'));

    await expect(
      service.run(new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'X'))
    ).rejects.toThrow(SheetFolderCreateFailedException);
  });

  it('tells the user to enable the Drive API instead of blaming folder sharing', async () => {
    const { service } = createService(
      buildDestination(DestinationCredentialType.GOOGLE_SERVICE_ACCOUNT, { folderId: 'folder-1' }),
      { type: 'google-sheets-credentials', serviceAccountKey: VALID_SA_KEY }
    );
    // A disabled Drive API arrives as a 403 — same status as a real permission
    // problem, so the remediation must come from the error body, not the status.
    mockCreateSpreadsheetInFolder.mockRejectedValue(
      Object.assign(new Error('Google Drive API has not been used in project proj before'), {
        response: {
          status: 403,
          data: {
            error: {
              errors: [{ reason: 'accessNotConfigured' }],
              details: [
                {
                  reason: 'SERVICE_DISABLED',
                  metadata: { activationUrl: 'https://console.developers.google.com/enable-drive' },
                },
              ],
            },
          },
        },
      })
    );

    const error = await service
      .run(new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'X'))
      .then(
        () => undefined,
        (e: unknown) => e as Error
      );

    expect(error).toBeInstanceOf(SheetFolderCreateFailedException);
    expect(error?.message).toContain('Google Drive API is not enabled');
    expect(error?.message).toContain('https://console.developers.google.com/enable-drive');
    expect(error?.message).not.toContain('Content Manager');
  });

  it('surfaces a transient Drive error as GoogleApiException, not a folder error', async () => {
    const { service } = createService(
      buildDestination(DestinationCredentialType.GOOGLE_SERVICE_ACCOUNT, { folderId: 'folder-1' }),
      { type: 'google-sheets-credentials', serviceAccountKey: VALID_SA_KEY }
    );
    // Gaxios-shaped transient error (503) — must NOT be reported as a folder problem.
    mockCreateSpreadsheetInFolder.mockRejectedValue(
      Object.assign(new Error('backend error'), { response: { status: 503 } })
    );

    await expect(
      service.run(new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'X'))
    ).rejects.toThrow(GoogleApiException);
  });

  it('rejects a Service Account destination whose SA key is missing/invalid', async () => {
    const { service } = createService(
      buildDestination(DestinationCredentialType.GOOGLE_SERVICE_ACCOUNT, { folderId: 'folder-1' }),
      { type: 'google-sheets-credentials' } // no serviceAccountKey
    );

    await expect(
      service.run(new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'X'))
    ).rejects.toThrow(BadRequestException);
  });

  describe('with a bound Credential', () => {
    const boundClient = { bound: true };
    const googleAccount = (scope: string) => ({
      kind: 'google-account',
      client: boundClient,
      scopes: scope.split(' '),
    });

    it("creates via a bound Google account's client, Drive access from its granted scopes", async () => {
      // The old row would say no Drive scope; the Credential's grant has drive.file.
      const { service, googleOAuthClientService, credentialsResolver } = createService(
        buildDestination(
          DestinationCredentialType.GOOGLE_OAUTH,
          { folderId: 'folder-1' },
          OAUTH_SCOPE_NO_DRIVE
        )
      );
      credentialsResolver.resolveAuth.mockResolvedValue(googleAccount(OAUTH_SCOPE_WITH_DRIVE_FILE));
      const { GoogleSheetsApiAdapter } = jest.requireMock(
        '../../data-destination-types/google-sheets/adapters/google-sheets-api.adapter'
      );

      const result = await service.run(
        new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'R', 'user-2', 'bu@example.com')
      );

      expect(GoogleSheetsApiAdapter).toHaveBeenCalledWith(undefined, boundClient);
      expect(credentialsResolver.resolveAuth).toHaveBeenCalledTimes(1);
      expect(googleOAuthClientService.getDestinationOAuth2Client).not.toHaveBeenCalled();
      expect(mockCreateSpreadsheetInFolder).toHaveBeenCalledWith('R', 'folder-1');
      expect(result).toEqual({
        spreadsheetId: 'sa-sheet-id',
        sheetId: 0,
        placedInRoot: false,
        sharedWithRequester: true,
      });
    });

    it('counts a Create document as a use of the bound Credential', async () => {
      const destination = buildDestination(DestinationCredentialType.GOOGLE_OAUTH, {
        folderId: 'folder-1',
      });
      const { service, credentialsResolver } = createService(destination);
      credentialsResolver.resolveAuth.mockResolvedValue(googleAccount(OAUTH_SCOPE_WITH_DRIVE_FILE));

      await service.run(
        new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'R', 'user-2', 'bu@example.com')
      );

      // No `markUsed: false`: the resolver records the use, as it does for a run.
      expect(credentialsResolver.resolveAuth.mock.calls).toEqual([[destination]]);
    });

    it('creates in the Drive root without sharing when the bound grant lacks drive.file', async () => {
      const { service, credentialsResolver } = createService(
        buildDestination(
          DestinationCredentialType.GOOGLE_OAUTH,
          { folderId: 'folder-1' },
          OAUTH_SCOPE_WITH_DRIVE_FILE
        )
      );
      credentialsResolver.resolveAuth.mockResolvedValue(googleAccount(OAUTH_SCOPE_NO_DRIVE));

      const result = await service.run(
        new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'R', 'user-2', 'bu@example.com')
      );

      expect(mockCreateSpreadsheet).toHaveBeenCalledWith('R', 'R');
      expect(result).toEqual({
        spreadsheetId: 'sheet-id',
        sheetId: 0,
        placedInRoot: true,
        sharedWithRequester: false,
      });
    });

    it('creates via a bound service account Credential on a Destination without an old row', async () => {
      const { service, googleOAuthClientService, credentialsResolver } = createService(
        buildDestination(undefined, { folderId: 'folder-1' })
      );
      credentialsResolver.resolveAuth.mockResolvedValue({
        kind: 'service-account',
        credentials: { type: 'google-sheets-credentials', serviceAccountKey: VALID_SA_KEY },
      });

      await service.run(new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'Report'));

      expect(mockCreateSpreadsheetInFolder).toHaveBeenCalledWith('Report', 'folder-1');
      expect(googleOAuthClientService.getDestinationOAuth2Client).not.toHaveBeenCalled();
    });

    it.each([
      ['an unavailable', new DestinationCredentialUnavailableException('Reconnect it.', true)],
      [
        'a deleted',
        new DestinationCredentialUnavailableException(
          "This Destination's Credential was deleted. Select another Credential for this Destination.",
          false
        ),
      ],
    ])("hands %s bound Credential's error to the caller", async (_, error) => {
      const { service, googleOAuthClientService, credentialsResolver } = createService(
        buildDestination(DestinationCredentialType.GOOGLE_OAUTH)
      );
      credentialsResolver.resolveAuth.mockRejectedValue(error);

      await expect(
        service.run(new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'X'))
      ).rejects.toBe(error);
      expect(googleOAuthClientService.getDestinationOAuth2Client).not.toHaveBeenCalled();
    });
  });

  it('throws OAuthNotConnected when the destination has no credential', async () => {
    const { service } = createService(buildDestination(undefined));

    await expect(
      service.run(new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'X'))
    ).rejects.toThrow(OAuthNotConnectedException);
  });

  it('maps a missing OAuth credential to OAuthNotConnected', async () => {
    const { service, googleOAuthClientService } = createService(
      buildDestination(DestinationCredentialType.GOOGLE_OAUTH)
    );
    googleOAuthClientService.getDestinationOAuth2Client.mockRejectedValue(
      new CredentialsNotFoundException('dest-1', 'destination')
    );

    await expect(
      service.run(new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'X'))
    ).rejects.toThrow(OAuthNotConnectedException);
  });

  it('rejects a non-Google-Sheets destination', async () => {
    const { service } = createService({
      id: 'dest-1',
      type: DataDestinationType.LOOKER_STUDIO,
      credential: { id: 'cred-1', type: DestinationCredentialType.GOOGLE_OAUTH },
      config: null,
    });

    await expect(
      service.run(new CreateGoogleSheetDocumentCommand('dest-1', 'proj-1', 'X'))
    ).rejects.toThrow(BadRequestException);
  });
});
