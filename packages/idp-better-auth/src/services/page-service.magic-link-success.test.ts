import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { AuthenticationService } from './authentication-service.js';
import { PageService } from './page-service.js';
import type { UserManagementService } from './user-management-service.js';

describe('PageService magicLinkSuccess', () => {
  let authenticationService: jest.Mocked<Pick<AuthenticationService, 'getSession'>>;
  let userManagementService: jest.Mocked<Pick<UserManagementService, 'updateUserName'>>;
  let redirect: jest.Mock;

  beforeEach(() => {
    authenticationService = {
      getSession: jest.fn().mockResolvedValue({
        user: { id: 'user-1', email: 'new-admin@example.com', name: null },
      }),
    };
    userManagementService = {
      updateUserName: jest.fn().mockResolvedValue(undefined),
    };
    redirect = jest.fn();
  });

  it('fills an empty name and opens the password page', async () => {
    const service = new PageService(
      authenticationService as unknown as AuthenticationService,
      userManagementService as unknown as UserManagementService,
      { baseURL: 'http://127.0.0.1:3130', secret: 'secret', magicLinkTtl: 3600 }
    );
    const req = { query: {} } as never;
    const res = { redirect } as never;

    await service.magicLinkSuccess(req, res);

    expect(userManagementService.updateUserName).toHaveBeenCalledWith('user-1', 'New-admin');
    expect(redirect).toHaveBeenCalledWith('/auth/setup-password');
  });
});
