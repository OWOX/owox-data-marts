const mockGetFolderAccess = jest.fn();

jest.mock('../adapters/google-sheets-api.adapter', () => {
  const ctor = jest.fn().mockImplementation(() => ({
    getFolderAccess: (...args: unknown[]) => mockGetFolderAccess(...args),
  }));
  (ctor as unknown as Record<string, unknown>).createServiceAccountClient = jest.fn(() => ({}));
  (ctor as unknown as Record<string, unknown>).SERVICE_ACCOUNT_DRIVE_CREATE_SCOPES = ['a', 'b'];
  return { GoogleSheetsApiAdapter: ctor };
});

import { GoogleSheetsFolderValidator } from './google-sheets-folder-validator.service';
import { DestinationCredentialType } from '../../../enums/destination-credential-type.enum';
import { DestinationFolderAccessException } from '../../../exceptions/google-oauth.exceptions';
import { DestinationCredentialUnavailableException } from '../../../exceptions/destination-credential-unavailable.exception';

const VALID_SA_KEY = {
  type: 'service_account',
  project_id: 'proj',
  private_key_id: 'kid',
  private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n',
  client_email: 'sa@proj.iam.gserviceaccount.com',
  client_id: '123',
  client_x509_cert_url: 'https://example.com/cert',
};

const SA_CREDENTIAL = {
  id: 'cred-1',
  type: DestinationCredentialType.GOOGLE_SERVICE_ACCOUNT,
  credentials: { type: 'google-sheets-credentials', serviceAccountKey: VALID_SA_KEY },
};

describe('GoogleSheetsFolderValidator', () => {
  const createValidator = (credential: unknown, boundDefinitionId: string | null = null) => {
    const credentialService = { getById: jest.fn().mockResolvedValue(credential) };
    const credentialsResolver = {
      boundDefinitionId: jest.fn().mockResolvedValue(boundDefinitionId),
      resolve: jest.fn().mockResolvedValue({
        type: 'google-sheets-credentials',
        serviceAccountKey: { ...VALID_SA_KEY, client_email: 'bound@proj.iam.gserviceaccount.com' },
      }),
      candidateCredentials: jest.fn().mockReturnValue({
        type: 'google-sheets-credentials',
        serviceAccountKey: { ...VALID_SA_KEY, client_email: 'next@proj.iam.gserviceaccount.com' },
      }),
    };
    const validator = new GoogleSheetsFolderValidator(
      credentialService as never,
      credentialsResolver as never
    );
    return { validator, credentialService, credentialsResolver };
  };

  const destination = (
    config: { folderId?: string } | null,
    credentialId: string | null = 'cred-1'
  ) => ({ id: 'dest-1', credentialId, config }) as never;

  /** Runs the validator and hands back the error it threw, so its message can be asserted on. */
  const captureFailure = async (validator: GoogleSheetsFolderValidator): Promise<Error> => {
    try {
      await validator.validateConfiguredFolder(destination({ folderId: 'f1' }));
    } catch (error) {
      return error as Error;
    }
    throw new Error('expected validateConfiguredFolder to reject, but it resolved');
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetFolderAccess.mockResolvedValue({
      accessible: true,
      isFolder: true,
      isSharedDrive: true,
      canAddChildren: true,
    });
  });

  it('passes for an accessible shared-drive folder the SA can write to', async () => {
    const { validator } = createValidator(SA_CREDENTIAL);
    await expect(
      validator.validateConfiguredFolder(destination({ folderId: 'f1' }))
    ).resolves.toBeUndefined();
    expect(mockGetFolderAccess).toHaveBeenCalledWith('f1');
  });

  it('is a no-op when no folder is configured', async () => {
    const { validator, credentialService } = createValidator(SA_CREDENTIAL);
    await validator.validateConfiguredFolder(destination(null));
    expect(credentialService.getById).not.toHaveBeenCalled();
    expect(mockGetFolderAccess).not.toHaveBeenCalled();
  });

  it('is a no-op for non-service-account (OAuth) credentials', async () => {
    const { validator } = createValidator({
      id: 'cred-1',
      type: DestinationCredentialType.GOOGLE_OAUTH,
      credentials: {},
    });
    await validator.validateConfiguredFolder(destination({ folderId: 'f1' }));
    expect(mockGetFolderAccess).not.toHaveBeenCalled();
  });

  it("validates with a bound service account Credential's key, not the old row", async () => {
    const { validator, credentialService } = createValidator(
      SA_CREDENTIAL,
      'google-service-account'
    );
    mockGetFolderAccess.mockResolvedValue({
      accessible: true,
      isFolder: true,
      isSharedDrive: true,
      canAddChildren: false,
    });

    await expect(
      validator.validateConfiguredFolder(destination({ folderId: 'f1' }, null))
    ).rejects.toThrow(/bound@proj\.iam\.gserviceaccount\.com/);
    expect(credentialService.getById).not.toHaveBeenCalled();
  });

  it('reads the bound key without recording a use of the Credential', async () => {
    const { validator, credentialsResolver } = createValidator(
      SA_CREDENTIAL,
      'google-service-account'
    );
    const saved = destination({ folderId: 'f1' }, null);

    await validator.validateConfiguredFolder(saved);

    expect(credentialsResolver.resolve).toHaveBeenCalledWith(saved, { markUsed: false });
  });

  it("hands a deleted bound Credential's error to the caller, never the old row", async () => {
    const { validator, credentialService, credentialsResolver } = createValidator(SA_CREDENTIAL);
    const deleted = new DestinationCredentialUnavailableException(
      "This Destination's Credential was deleted. Select another Credential for this Destination.",
      false
    );
    credentialsResolver.boundDefinitionId.mockRejectedValue(deleted);

    await expect(validator.validateConfiguredFolder(destination({ folderId: 'f1' }))).rejects.toBe(
      deleted
    );
    expect(credentialService.getById).not.toHaveBeenCalled();
    expect(mockGetFolderAccess).not.toHaveBeenCalled();
  });

  it('checks with the Credential about to be bound, not the bound one or the old row', async () => {
    const { validator, credentialService, credentialsResolver } = createValidator(
      SA_CREDENTIAL,
      'google-service-account'
    );
    const candidate = { credentialId: 'credential-2', definitionId: 'google-service-account' };
    mockGetFolderAccess.mockResolvedValue({
      accessible: true,
      isFolder: true,
      isSharedDrive: true,
      canAddChildren: false,
    });

    await expect(
      validator.validateConfiguredFolder(destination({ folderId: 'f1' }), candidate as never)
    ).rejects.toThrow(/next@proj\.iam\.gserviceaccount\.com/);
    expect(credentialsResolver.candidateCredentials).toHaveBeenCalledWith(candidate);
    expect(credentialsResolver.boundDefinitionId).not.toHaveBeenCalled();
    expect(credentialService.getById).not.toHaveBeenCalled();
  });

  it('is a no-op for a Google account Credential about to be bound', async () => {
    const { validator, credentialsResolver } = createValidator(SA_CREDENTIAL);
    credentialsResolver.candidateCredentials.mockReturnValue(null);

    await validator.validateConfiguredFolder(destination({ folderId: 'f1' }), {} as never);

    expect(mockGetFolderAccess).not.toHaveBeenCalled();
  });

  it('is a no-op for a bound Google account Credential', async () => {
    const { validator, credentialService, credentialsResolver } = createValidator(
      SA_CREDENTIAL,
      'google-sheets-oauth'
    );

    await validator.validateConfiguredFolder(destination({ folderId: 'f1' }));

    expect(credentialsResolver.resolve).not.toHaveBeenCalled();
    expect(credentialService.getById).not.toHaveBeenCalled();
    expect(mockGetFolderAccess).not.toHaveBeenCalled();
  });

  it('throws when the folder is not accessible', async () => {
    const { validator } = createValidator(SA_CREDENTIAL);
    mockGetFolderAccess.mockResolvedValue({
      accessible: false,
      isFolder: false,
      isSharedDrive: false,
      canAddChildren: false,
      failure: { reason: 'not_found' },
    });
    await expect(
      validator.validateConfiguredFolder(destination({ folderId: 'f1' }))
    ).rejects.toThrow(/was not found, or the service account .* is not a member/);
  });

  it('blames the disabled Drive API — not folder sharing — and links the activation page', async () => {
    const { validator } = createValidator(SA_CREDENTIAL);
    mockGetFolderAccess.mockResolvedValue({
      accessible: false,
      isFolder: false,
      isSharedDrive: false,
      canAddChildren: false,
      failure: {
        reason: 'drive_api_disabled',
        activationUrl: 'https://console.developers.google.com/apis/api/drive.googleapis.com/x',
      },
    });
    const error = await captureFailure(validator);
    expect(error).toBeInstanceOf(DestinationFolderAccessException);
    expect(error.message).toContain('Google Drive API is not enabled');
    expect(error.message).toContain('(proj)');
    expect(error.message).toContain(
      'https://console.developers.google.com/apis/api/drive.googleapis.com/x'
    );
    expect(error.message).not.toContain('Content Manager');
  });

  it('falls back to a console link built from the key project when Google sends no activation URL', async () => {
    const { validator } = createValidator(SA_CREDENTIAL);
    mockGetFolderAccess.mockResolvedValue({
      accessible: false,
      isFolder: false,
      isSharedDrive: false,
      canAddChildren: false,
      failure: { reason: 'drive_api_disabled' },
    });
    const error = await captureFailure(validator);
    expect(error.message).toContain(
      'https://console.cloud.google.com/apis/library/drive.googleapis.com?project=proj'
    );
  });

  it('reports a 403 as a denial rather than a missing folder', async () => {
    const { validator } = createValidator(SA_CREDENTIAL);
    mockGetFolderAccess.mockResolvedValue({
      accessible: false,
      isFolder: false,
      isSharedDrive: false,
      canAddChildren: false,
      failure: { reason: 'forbidden' },
    });
    const error = await captureFailure(validator);
    expect(error.message).toContain('denied the service account');
    expect(error.message).toContain('sa@proj.iam.gserviceaccount.com');
  });

  it('throws when the folder is not in a Shared Drive', async () => {
    const { validator } = createValidator(SA_CREDENTIAL);
    mockGetFolderAccess.mockResolvedValue({
      accessible: true,
      isFolder: true,
      isSharedDrive: false,
      canAddChildren: true,
    });
    await expect(
      validator.validateConfiguredFolder(destination({ folderId: 'f1' }))
    ).rejects.toThrow(DestinationFolderAccessException);
  });

  it('throws when the service account cannot add files to the folder', async () => {
    const { validator } = createValidator(SA_CREDENTIAL);
    mockGetFolderAccess.mockResolvedValue({
      accessible: true,
      isFolder: true,
      isSharedDrive: true,
      canAddChildren: false,
    });
    await expect(
      validator.validateConfiguredFolder(destination({ folderId: 'f1' }))
    ).rejects.toThrow(DestinationFolderAccessException);
  });

  it.each([
    [{ accessible: false, failure: { reason: 'drive_api_disabled' } }, 'drive_api_disabled'],
    [{ accessible: false, failure: { reason: 'forbidden' } }, 'forbidden'],
    [{ accessible: false, failure: { reason: 'not_found' } }, 'not_found'],
    [{ accessible: false }, 'not_found'],
    [{ accessible: true, isFolder: false }, 'not_folder'],
    [{ accessible: true, isFolder: true, isSharedDrive: false }, 'not_shared_drive'],
    [
      { accessible: true, isFolder: true, isSharedDrive: true, canAddChildren: false },
      'cannot_add_files',
    ],
  ])('names the failure %j as %s', async (access, reason) => {
    const { validator } = createValidator(SA_CREDENTIAL);
    mockGetFolderAccess.mockResolvedValue({
      isFolder: false,
      isSharedDrive: false,
      canAddChildren: false,
      ...access,
    });

    const error = await captureFailure(validator);

    expect(error).toBeInstanceOf(DestinationFolderAccessException);
    expect((error as DestinationFolderAccessException).reason).toBe(reason);
  });
});
