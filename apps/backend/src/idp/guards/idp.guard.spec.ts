import { ExecutionContext } from '@nestjs/common';
import { ModuleRef, Reflector } from '@nestjs/core';
import {
  ACTION_NOT_ALLOWED_IN_VIEW_ONLY_MODE,
  AuthenticationError,
  AuthorizationError,
  IdpUnavailableError,
  type Payload,
  ViewOnlyModeError,
} from '@owox/idp-protocol';
import { ClsService } from 'nestjs-cls';
import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';
import { IdpProviderService } from '../services/idp-provider.service';
import { IdpProjectionsService } from '../services/idp-projections.service';
import { Role, Strategy, type RoleConfig } from '../types';
import { REJECT_API_KEY_AUTH_METADATA } from '../decorators/reject-api-key-auth.decorator';
import { REJECT_PLUGIN_AUTH_METADATA } from '../decorators/reject-plugin-auth.decorator';
import { REQUIRE_PLUGIN_AUTH_METADATA } from '../decorators/require-plugin-auth.decorator';
import { VIEW_ONLY_SAFE_METADATA } from '../decorators/view-only-safe.decorator';
import type { PluginRuntimeAuthorizerPort } from '../ports/plugin-runtime-authorizer.port';
import { AuthenticatedRequest, AUTH_CONTEXT, IdpGuard } from './idp.guard';

const SUSPENDED = new BusinessViolationException(
  'This plugin is temporarily unavailable',
  { pluginId: 'plugin-1' },
  'PLUGIN_SUSPENDED'
);

describe('IdpGuard', () => {
  let roleConfig: RoleConfig;
  let rejectApiKeyAuth: boolean;
  let rejectPluginAuth: boolean;
  let requirePluginAuth: boolean;
  let viewOnlySafe: boolean;
  let request: AuthenticatedRequest;
  let idpProvider: {
    parseToken: jest.Mock<Promise<Payload | null>, [string]>;
    introspectToken: jest.Mock<Promise<Payload | null>, [string]>;
  };
  let clsService: jest.Mocked<Pick<ClsService, 'set'>>;
  let idpProjectionsService: jest.Mocked<
    Pick<IdpProjectionsService, 'updateProjectionsFromIdpPayload'>
  >;
  let pluginRuntimeAuthorizer: jest.Mocked<PluginRuntimeAuthorizerPort>;
  let moduleRef: jest.Mocked<Pick<ModuleRef, 'get'>>;
  let guard: IdpGuard;

  beforeEach(() => {
    roleConfig = Role.authenticated(Strategy.PARSE);
    rejectApiKeyAuth = false;
    rejectPluginAuth = false;
    requirePluginAuth = false;
    viewOnlySafe = false;
    request = {
      headers: {
        'x-owox-authorization': 'Bearer access-token',
      },
      method: 'GET',
    } as unknown as AuthenticatedRequest;

    idpProvider = {
      parseToken: jest.fn(),
      introspectToken: jest.fn(),
    };

    clsService = {
      set: jest.fn(),
    };

    idpProjectionsService = {
      updateProjectionsFromIdpPayload: jest.fn(),
    };

    pluginRuntimeAuthorizer = {
      assertActiveInstallation: jest.fn(),
      resolveExecutionToken: jest.fn(),
    };
    moduleRef = {
      get: jest.fn(() => pluginRuntimeAuthorizer),
    } as unknown as jest.Mocked<Pick<ModuleRef, 'get'>>;

    guard = new IdpGuard(
      {
        getAllAndOverride: jest.fn((metadataKey: string) => {
          if (metadataKey === 'roleConfig') {
            return roleConfig;
          }
          if (metadataKey === REJECT_API_KEY_AUTH_METADATA) {
            return rejectApiKeyAuth;
          }
          if (metadataKey === REJECT_PLUGIN_AUTH_METADATA) {
            return rejectPluginAuth;
          }
          if (metadataKey === REQUIRE_PLUGIN_AUTH_METADATA) {
            return requirePluginAuth;
          }
          if (metadataKey === VIEW_ONLY_SAFE_METADATA) {
            return viewOnlySafe;
          }
          return undefined;
        }),
      } as unknown as Reflector,
      { getProvider: jest.fn(() => idpProvider) } as unknown as IdpProviderService,
      clsService as unknown as ClsService,
      idpProjectionsService as unknown as IdpProjectionsService,
      moduleRef as unknown as ModuleRef
    );
  });

  it('allows an authenticated user with empty roles when no project role is required', async () => {
    idpProvider.parseToken.mockResolvedValue(payload([]));

    await expect(guard.canActivate(context())).resolves.toBe(true);

    expect(request.idpContext.roles).toEqual([]);
    expect(clsService.set).toHaveBeenCalledWith(AUTH_CONTEXT, {
      userId: 'user-1',
      projectId: 'project-1',
      roles: [],
      authFlow: undefined,
      apiKeyId: undefined,
      pluginId: undefined,
      installationId: undefined,
      viewOnly: undefined,
    });
  });

  it('rejects viewer authorization when token has empty roles', async () => {
    roleConfig = Role.viewer(Strategy.PARSE);
    idpProvider.parseToken.mockResolvedValue(payload([]));

    await expect(guard.canActivate(context())).rejects.toThrow(AuthorizationError);
  });

  it('keeps Role.none optional and does not authenticate or apply view-only checks', async () => {
    // Optional routes skip IDP entirely — even if a user access token is present
    // and would be view-only. Real auth for those endpoints is external (service
    // account / connector JWT), so view-only is not applied here by design.
    roleConfig = Role.none();
    request.method = 'POST';
    request.headers = { 'x-owox-authorization': 'Bearer access-token' };
    idpProvider.parseToken.mockResolvedValue(payload(['admin'], { viewOnly: true }));
    idpProvider.introspectToken.mockResolvedValue(payload(['admin'], { viewOnly: true }));

    await expect(guard.canActivate(context())).resolves.toBe(true);

    expect(idpProvider.parseToken).not.toHaveBeenCalled();
    expect(idpProvider.introspectToken).not.toHaveBeenCalled();
  });

  it('requires X-OWOX-Api-Key-Id to match the apiKeyId claim for api_key tokens', async () => {
    roleConfig = Role.viewer(Strategy.PARSE);
    idpProvider.parseToken.mockResolvedValue(
      payload(['viewer'], {
        authFlow: 'api_key',
        apiKeyId: 'pmk_AbCdEfGhIjKlMnOpQrStUv',
      })
    );
    request.headers = {
      'x-owox-authorization': 'Bearer access-token',
      'x-owox-api-key-id': 'pmk_AbCdEfGhIjKlMnOpQrStUv',
    };

    await expect(guard.canActivate(context())).resolves.toBe(true);

    expect(request.idpContext).toEqual(
      expect.objectContaining({
        userId: 'user-1',
        projectId: 'project-1',
        authFlow: 'api_key',
        apiKeyId: 'pmk_AbCdEfGhIjKlMnOpQrStUv',
      })
    );
    expect(clsService.set).toHaveBeenCalledWith(
      AUTH_CONTEXT,
      expect.objectContaining({
        userId: 'user-1',
        projectId: 'project-1',
        roles: ['viewer'],
        authFlow: 'api_key',
        apiKeyId: 'pmk_AbCdEfGhIjKlMnOpQrStUv',
      })
    );
  });

  it('rejects api_key tokens when X-OWOX-Api-Key-Id is missing', async () => {
    roleConfig = Role.viewer(Strategy.PARSE);
    idpProvider.parseToken.mockResolvedValue(
      payload(['viewer'], {
        authFlow: 'api_key',
        apiKeyId: 'pmk_AbCdEfGhIjKlMnOpQrStUv',
      })
    );

    await expect(guard.canActivate(context())).rejects.toBeInstanceOf(AuthorizationError);
  });

  it('rejects api_key tokens on routes that disallow API key authentication', async () => {
    roleConfig = Role.viewer(Strategy.INTROSPECT);
    rejectApiKeyAuth = true;
    idpProvider.introspectToken.mockResolvedValue(
      payload(['viewer'], {
        authFlow: 'api_key',
        apiKeyId: 'pmk_AbCdEfGhIjKlMnOpQrStUv',
      })
    );
    request.headers = {
      'x-owox-authorization': 'Bearer access-token',
      'x-owox-api-key-id': 'pmk_AbCdEfGhIjKlMnOpQrStUv',
    };

    await expect(guard.canActivate(context())).rejects.toBeInstanceOf(AuthorizationError);
  });

  it('rejects api_key tokens on disallowed routes before checking API-key header binding', async () => {
    roleConfig = Role.viewer(Strategy.INTROSPECT);
    rejectApiKeyAuth = true;
    idpProvider.introspectToken.mockResolvedValue(
      payload(['viewer'], {
        authFlow: 'api_key',
        apiKeyId: 'pmk_AbCdEfGhIjKlMnOpQrStUv',
      })
    );

    await expect(guard.canActivate(context())).rejects.toThrow(
      'API key authentication is not allowed for this endpoint'
    );
  });

  it('answers 503 when the identity service is unavailable', async () => {
    roleConfig = Role.viewer(Strategy.INTROSPECT);
    idpProvider.introspectToken.mockRejectedValue(new IdpUnavailableError());

    const error = await guard.canActivate(context()).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(IdpUnavailableError);
    expect((error as IdpUnavailableError).getStatus()).toBe(503);
  });

  it('still answers 401 when the identity service rejects the token', async () => {
    roleConfig = Role.viewer(Strategy.INTROSPECT);
    idpProvider.introspectToken.mockRejectedValue(new Error('Invalid or expired credentials'));

    const error = await guard.canActivate(context()).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AuthenticationError);
    expect((error as AuthenticationError).getStatus()).toBe(401);
  });

  it('wraps failed authentication with the generic authentication error message', async () => {
    idpProvider.parseToken.mockResolvedValue(null);

    let error: unknown;
    try {
      await guard.canActivate(context());
    } catch (caughtError) {
      error = caughtError;
    }

    expect(error).toBeInstanceOf(AuthenticationError);
    expect((error as Error).message).toBe('Authentication failed');
  });

  it('allows normal user tokens on routes that disallow API key authentication', async () => {
    roleConfig = Role.viewer(Strategy.INTROSPECT);
    rejectApiKeyAuth = true;
    idpProvider.introspectToken.mockResolvedValue(
      payload(['viewer'], {
        authFlow: 'app_owox',
      })
    );

    await expect(guard.canActivate(context())).resolves.toBe(true);
  });

  it('allows api_key tokens on state-changing requests when the route allows API key authentication', async () => {
    roleConfig = Role.viewer(Strategy.PARSE);
    idpProvider.parseToken.mockResolvedValue(
      payload(['viewer'], {
        authFlow: 'api_key',
        apiKeyId: 'pmk_AbCdEfGhIjKlMnOpQrStUv',
      })
    );
    request.method = 'POST';
    request.headers = {
      'x-owox-authorization': 'Bearer access-token',
      'x-owox-api-key-id': 'pmk_AbCdEfGhIjKlMnOpQrStUv',
    };

    await expect(guard.canActivate(context())).resolves.toBe(true);
  });

  it('allows normal user tokens without X-OWOX-Api-Key-Id', async () => {
    roleConfig = Role.viewer(Strategy.PARSE);
    idpProvider.parseToken.mockResolvedValue(
      payload(['viewer'], {
        authFlow: 'app_owox',
      })
    );

    await expect(guard.canActivate(context())).resolves.toBe(true);
  });

  describe('plugin runtime authorization', () => {
    it('does not let optional auth bypass a plugin-only route', async () => {
      roleConfig = Role.none();
      requirePluginAuth = true;
      idpProvider.introspectToken.mockResolvedValue(
        payload(['viewer'], {
          authFlow: 'plugin',
          pluginId: 'plugin-1',
          installationId: 'installation-1',
        })
      );

      await expect(guard.canActivate(context())).resolves.toBe(true);
      expect(idpProvider.introspectToken).toHaveBeenCalled();
      expect(pluginRuntimeAuthorizer.assertActiveInstallation).toHaveBeenCalled();
    });

    it('authorizes an installation-bound token against live installation state', async () => {
      roleConfig = Role.viewer(Strategy.INTROSPECT);
      idpProvider.introspectToken.mockResolvedValue(
        payload(['viewer'], {
          authFlow: 'plugin',
          pluginId: 'plugin-1',
          installationId: 'installation-1',
        })
      );

      await expect(guard.canActivate(context())).resolves.toBe(true);

      expect(pluginRuntimeAuthorizer.assertActiveInstallation).toHaveBeenCalledWith({
        pluginId: 'plugin-1',
        installationId: 'installation-1',
        projectId: 'project-1',
        userId: 'user-1',
      });
      expect(request.idpContext).toEqual(
        expect.objectContaining({
          authFlow: 'plugin',
          pluginId: 'plugin-1',
          installationId: 'installation-1',
        })
      );
    });

    it('rejects a plugin token when installation authorization fails', async () => {
      roleConfig = Role.viewer(Strategy.INTROSPECT);
      idpProvider.introspectToken.mockResolvedValue(
        payload(['viewer'], {
          authFlow: 'plugin',
          pluginId: 'plugin-1',
          installationId: 'installation-1',
        })
      );
      pluginRuntimeAuthorizer.assertActiveInstallation.mockRejectedValue(
        new AuthorizationError('Plugin runtime access denied')
      );

      await expect(guard.canActivate(context())).rejects.toThrow('Plugin runtime access denied');
    });

    it('passes on a coded refusal of the installation, such as a suspension', async () => {
      roleConfig = Role.viewer(Strategy.INTROSPECT);
      idpProvider.introspectToken.mockResolvedValue(
        payload(['viewer'], {
          authFlow: 'plugin',
          pluginId: 'plugin-1',
          installationId: 'installation-1',
        })
      );
      pluginRuntimeAuthorizer.assertActiveInstallation.mockRejectedValue(SUSPENDED);

      await expect(guard.canActivate(context())).rejects.toBe(SUSPENDED);
    });

    it('answers another coded refusal of the authorizer as an authentication failure', async () => {
      roleConfig = Role.viewer(Strategy.INTROSPECT);
      idpProvider.introspectToken.mockResolvedValue(
        payload(['viewer'], {
          authFlow: 'plugin',
          pluginId: 'plugin-1',
          installationId: 'installation-1',
        })
      );
      pluginRuntimeAuthorizer.assertActiveInstallation.mockRejectedValue(
        new BusinessViolationException('Something else', {}, 'SOMETHING_ELSE')
      );

      await expect(guard.canActivate(context())).rejects.toBeInstanceOf(AuthenticationError);
    });

    it('fails closed when the runtime authorizer is unavailable', async () => {
      roleConfig = Role.viewer(Strategy.INTROSPECT);
      idpProvider.introspectToken.mockResolvedValue(
        payload(['viewer'], {
          authFlow: 'plugin',
          pluginId: 'plugin-1',
          installationId: 'installation-1',
        })
      );
      moduleRef.get.mockImplementation(() => {
        throw new Error('provider not found');
      });

      await expect(guard.canActivate(context())).rejects.toThrow(
        'Plugin runtime authorization is unavailable'
      );
    });

    it('rejects malformed plugin runtime claims before lookup', async () => {
      roleConfig = Role.viewer(Strategy.INTROSPECT);
      idpProvider.introspectToken.mockResolvedValue(
        payload(['viewer'], {
          authFlow: 'plugin',
          pluginId: 'plugin-1',
        })
      );

      await expect(guard.canActivate(context())).rejects.toThrow('Invalid plugin runtime identity');
      expect(pluginRuntimeAuthorizer.assertActiveInstallation).not.toHaveBeenCalled();
    });

    it('rejects plugin auth on credential-minting routes before lookup', async () => {
      roleConfig = Role.viewer(Strategy.INTROSPECT);
      rejectPluginAuth = true;
      idpProvider.introspectToken.mockResolvedValue(
        payload(['viewer'], {
          authFlow: 'plugin',
          pluginId: 'plugin-1',
          installationId: 'installation-1',
        })
      );

      await expect(guard.canActivate(context())).rejects.toThrow(
        'Plugin runtime authentication is not allowed for this endpoint'
      );
      expect(pluginRuntimeAuthorizer.assertActiveInstallation).not.toHaveBeenCalled();
    });

    it('requires plugin auth on plugin-only routes', async () => {
      roleConfig = Role.viewer(Strategy.PARSE);
      requirePluginAuth = true;
      idpProvider.parseToken.mockResolvedValue(payload(['viewer'], { authFlow: 'app_owox' }));

      await expect(guard.canActivate(context())).rejects.toThrow(
        'Plugin runtime authentication is required'
      );
      expect(pluginRuntimeAuthorizer.assertActiveInstallation).not.toHaveBeenCalled();
    });
  });

  describe('execution token', () => {
    const identity = {
      executionId: 'execution-1',
      pluginId: 'plugin-1',
      installationId: 'installation-1',
      projectId: 'project-1',
      userId: 'user-1',
      role: 'editor' as const,
    };

    beforeEach(() => {
      request.headers = { 'x-owox-execution-token': 'execution-token' };
      pluginRuntimeAuthorizer.resolveExecutionToken.mockResolvedValue(identity);
      // A guard that fell back to the IDP would let every request below through as admin.
      idpProvider.parseToken.mockResolvedValue(payload(['admin']));
      idpProvider.introspectToken.mockResolvedValue(payload(['admin']));
    });

    it.each([Strategy.PARSE, Strategy.INTROSPECT])(
      'authenticates a backend action without the IDP on %s routes',
      async strategy => {
        roleConfig = Role.viewer(strategy);

        await expect(guard.canActivate(context())).resolves.toBe(true);

        expect(pluginRuntimeAuthorizer.resolveExecutionToken).toHaveBeenCalledWith(
          'execution-token'
        );
        expect(idpProvider.parseToken).not.toHaveBeenCalled();
        expect(idpProvider.introspectToken).not.toHaveBeenCalled();
        expect(pluginRuntimeAuthorizer.assertActiveInstallation).toHaveBeenCalledWith({
          pluginId: 'plugin-1',
          installationId: 'installation-1',
          projectId: 'project-1',
          userId: 'user-1',
        });
        expect(request.idpContext).toEqual({
          userId: 'user-1',
          projectId: 'project-1',
          roles: ['editor'],
          authFlow: 'plugin',
          pluginId: 'plugin-1',
          installationId: 'installation-1',
          executionId: 'execution-1',
        });
        expect(clsService.set).toHaveBeenCalledWith(AUTH_CONTEXT, {
          userId: 'user-1',
          projectId: 'project-1',
          roles: ['editor'],
          authFlow: 'plugin',
          apiKeyId: undefined,
          pluginId: 'plugin-1',
          installationId: 'installation-1',
          viewOnly: undefined,
          executionId: 'execution-1',
        });
      }
    );

    it('keeps the role stored when the execution started', async () => {
      roleConfig = Role.editor(Strategy.INTROSPECT);
      await expect(guard.canActivate(context())).resolves.toBe(true);

      pluginRuntimeAuthorizer.resolveExecutionToken.mockResolvedValue({
        ...identity,
        role: 'viewer',
      });
      await expect(guard.canActivate(context())).rejects.toThrow(
        'Access denied. Required role: Data Owner'
      );
    });

    it.each([
      [
        'with a member token as well',
        {
          'x-owox-execution-token': 'execution-token',
          'x-owox-authorization': 'Bearer access-token',
        },
      ],
      ['twice', { 'x-owox-execution-token': ['execution-token', 'execution-token'] }],
    ])('refuses an execution header sent %s, before resolving it', async (_label, headers) => {
      request.headers = headers;

      await expect(guard.canActivate(context())).rejects.toBeInstanceOf(AuthenticationError);
      expect(pluginRuntimeAuthorizer.resolveExecutionToken).not.toHaveBeenCalled();
      expect(idpProvider.parseToken).not.toHaveBeenCalled();
    });

    it('refuses a token that matches no running execution', async () => {
      pluginRuntimeAuthorizer.resolveExecutionToken.mockResolvedValue(null);

      await expect(guard.canActivate(context())).rejects.toBeInstanceOf(AuthenticationError);
      expect(pluginRuntimeAuthorizer.assertActiveInstallation).not.toHaveBeenCalled();
    });

    it('refuses the token once the installation is no longer usable', async () => {
      pluginRuntimeAuthorizer.assertActiveInstallation.mockRejectedValue(
        new AuthorizationError('Plugin runtime access denied')
      );

      await expect(guard.canActivate(context())).rejects.toThrow('Plugin runtime access denied');
    });

    it('passes on a coded refusal of the installation, such as a suspension', async () => {
      pluginRuntimeAuthorizer.assertActiveInstallation.mockRejectedValue(SUSPENDED);

      await expect(guard.canActivate(context())).rejects.toBe(SUSPENDED);
    });

    it('refuses the token on routes that reject plugin auth', async () => {
      rejectPluginAuth = true;

      await expect(guard.canActivate(context())).rejects.toThrow(
        'Plugin runtime authentication is not allowed for this endpoint'
      );
      expect(pluginRuntimeAuthorizer.assertActiveInstallation).not.toHaveBeenCalled();
    });

    it('does not read the header on optional routes', async () => {
      roleConfig = Role.none();

      await expect(guard.canActivate(context())).resolves.toBe(true);
      expect(pluginRuntimeAuthorizer.resolveExecutionToken).not.toHaveBeenCalled();
    });
  });

  it('never takes an executionId from an IDP token', async () => {
    idpProvider.parseToken.mockResolvedValue(payload(['viewer'], { executionId: 'forged' }));

    await expect(guard.canActivate(context())).resolves.toBe(true);

    expect(request.idpContext.executionId).toBeUndefined();
    expect(clsService.set).toHaveBeenCalledWith(
      AUTH_CONTEXT,
      expect.objectContaining({ executionId: undefined })
    );
  });

  describe('view-only restrictions', () => {
    it.each(['GET', 'HEAD', 'OPTIONS'] as const)(
      'allows view-only sessions for safe method %s',
      async method => {
        roleConfig = Role.viewer(Strategy.PARSE);
        request.method = method;
        idpProvider.parseToken.mockResolvedValue(payload(['admin'], { viewOnly: true }));

        await expect(guard.canActivate(context())).resolves.toBe(true);

        expect(request.idpContext.viewOnly).toBe(true);
        expect(clsService.set).toHaveBeenCalledWith(
          AUTH_CONTEXT,
          expect.objectContaining({ viewOnly: true })
        );
      }
    );

    it.each(['POST', 'PUT', 'PATCH', 'DELETE'] as const)(
      'rejects view-only sessions for state-changing method %s with ACTION_NOT_ALLOWED_IN_VIEW_ONLY_MODE',
      async method => {
        roleConfig = Role.viewer(Strategy.PARSE);
        request.method = method;
        idpProvider.parseToken.mockResolvedValue(payload(['admin'], { viewOnly: true }));

        let error: unknown;
        try {
          await guard.canActivate(context());
        } catch (caughtError) {
          error = caughtError;
        }

        expect(error).toBeInstanceOf(ViewOnlyModeError);
        expect(error).toBeInstanceOf(AuthorizationError);
        expect((error as ViewOnlyModeError).code).toBe(ACTION_NOT_ALLOWED_IN_VIEW_ONLY_MODE);
        expect((error as ViewOnlyModeError).getStatus()).toBe(403);
        expect(idpProjectionsService.updateProjectionsFromIdpPayload).not.toHaveBeenCalled();
      }
    );

    it('does not treat roles or unrelated claims as view-only', async () => {
      roleConfig = Role.viewer(Strategy.PARSE);
      request.method = 'POST';
      // Unrelated claim noise — only Payload.viewOnly enables restrictions.
      idpProvider.parseToken.mockResolvedValue(
        payload(['viewer'], { readOnly: true } as Partial<Payload>)
      );

      await expect(guard.canActivate(context())).resolves.toBe(true);
    });

    it('allows state-changing methods when viewOnly is false or absent', async () => {
      roleConfig = Role.viewer(Strategy.PARSE);
      request.method = 'POST';
      idpProvider.parseToken.mockResolvedValue(payload(['editor'], { viewOnly: false }));

      await expect(guard.canActivate(context())).resolves.toBe(true);
    });

    it('allows a read-semantics POST explicitly marked as view-only safe', async () => {
      roleConfig = Role.viewer(Strategy.PARSE);
      viewOnlySafe = true;
      request.method = 'POST';
      idpProvider.parseToken.mockResolvedValue(payload(['viewer'], { viewOnly: true }));

      await expect(guard.canActivate(context())).resolves.toBe(true);

      expect(request.idpContext.viewOnly).toBe(true);
    });

    it.each(['PUT', 'PATCH', 'DELETE'] as const)(
      'does not apply the view-only safe escape hatch to %s',
      async method => {
        roleConfig = Role.viewer(Strategy.PARSE);
        viewOnlySafe = true;
        request.method = method;
        idpProvider.parseToken.mockResolvedValue(payload(['admin'], { viewOnly: true }));

        await expect(guard.canActivate(context())).rejects.toBeInstanceOf(ViewOnlyModeError);
      }
    );

    it('enforces view-only before updating IDP projections on mutations', async () => {
      roleConfig = Role.viewer(Strategy.PARSE);
      request.method = 'PUT';
      idpProvider.parseToken.mockResolvedValue(payload(['admin'], { viewOnly: true }));

      await expect(guard.canActivate(context())).rejects.toBeInstanceOf(ViewOnlyModeError);
      expect(idpProjectionsService.updateProjectionsFromIdpPayload).not.toHaveBeenCalled();
    });

    it('also enforces view-only when token is resolved via INTROSPECT strategy', async () => {
      roleConfig = Role.viewer(Strategy.INTROSPECT);
      request.method = 'PATCH';
      idpProvider.introspectToken.mockResolvedValue(payload(['admin'], { viewOnly: true }));

      await expect(guard.canActivate(context())).rejects.toBeInstanceOf(ViewOnlyModeError);
      expect(idpProvider.parseToken).not.toHaveBeenCalled();
    });
  });

  function context(): ExecutionContext {
    return {
      getHandler: jest.fn(),
      getClass: jest.fn(),
      switchToHttp: () => ({
        getRequest: () => request,
      }),
    } as unknown as ExecutionContext;
  }

  function payload(roles: Payload['roles'], overrides: Partial<Payload> = {}): Payload {
    return {
      userId: 'user-1',
      projectId: 'project-1',
      email: 'user@example.com',
      fullName: 'User Example',
      avatar: 'https://img.test/a.png',
      roles,
      projectTitle: 'Project 1',
      signinProvider: 'google',
      ...overrides,
    };
  }
});
