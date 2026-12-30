import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type IdpProvider, NullIdpProvider } from '@owox/idp-protocol';
import type { Request } from 'express';
import { McpResourceResolverService } from '../../../mcp-resource/mcp-resource-resolver.service';
import { IdpProviderService } from '../../services/idp-provider.service';
import { OAuthClientRegistry } from '../oauth-client.registry';
import { OAuthConfigService } from '../oauth-config.service';
import { OAuthDynamicClientService } from '../oauth-dynamic-client.service';
import { OAuthRegistrationController } from './oauth-registration.controller';

function makeConfig(overrides: Partial<OAuthConfigService> = {}): OAuthConfigService {
  return {
    issuer: 'https://app.owox.com',
    resource: 'https://mcp.owox.com/mcp',
    isDynamicClientRegistrationEnabled: true,
    scopes: ['mcp:read', 'mcp:write'],
    allowedRedirectOrigins: [],
    maxRedirectUris: 10,
    ...overrides,
  } as OAuthConfigService;
}

function makeClientRegistry(): OAuthClientRegistry {
  return new OAuthClientRegistry({
    findOne: jest.fn(),
    save: jest.fn(async client => client),
  } as never);
}

function makeRequest(host = 'mcp.owox.com'): Request {
  return {
    protocol: 'https',
    host,
    headers: { host },
  } as unknown as Request;
}

function makeController(
  config = makeConfig(),
  registry = makeClientRegistry(),
  provider = {} as IdpProvider
) {
  const resolver = new McpResourceResolverService(
    new ConfigService({
      MCP_PUBLIC_BASE_URL: 'https://mcp.owox.com',
      MCP_OAUTH_RESOURCE: 'https://mcp.owox.com/mcp',
    })
  );
  return {
    controller: new OAuthRegistrationController(
      new OAuthDynamicClientService(config, registry),
      resolver,
      config,
      { getProvider: () => provider } as unknown as IdpProviderService
    ),
    registry,
  };
}

describe('OAuthRegistrationController', () => {
  it('registers a dynamic public client', async () => {
    const { controller, registry } = makeController();
    const registerSpy = jest.spyOn(registry, 'register');

    const result = await controller.register(
      {
        redirect_uris: ['http://127.0.0.1:5555/callback'],
        client_name: 'Codex',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        scope: 'mcp:read',
      },
      makeRequest()
    );

    expect(result).toEqual(
      expect.objectContaining({
        client_name: 'Codex',
        redirect_uris: ['http://127.0.0.1:5555/callback'],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        scope: 'mcp:read',
      })
    );
    expect(result.client_id).toMatch(/^mcp_dyn_/);
    expect(registerSpy).toHaveBeenCalledWith(
      expect.objectContaining({ resource: 'https://mcp.owox.com/mcp' })
    );
  });

  it('binds a project resource to a client registered on a project MCP host', async () => {
    const projectId = '8c90f0b0f314bf5f5d6f69d24fd7ee3b';
    const { controller, registry } = makeController();
    const registerSpy = jest.spyOn(registry, 'register');

    await controller.register(
      {
        redirect_uris: ['http://127.0.0.1:5555/callback'],
        token_endpoint_auth_method: 'none',
      },
      makeRequest(`${projectId}.mcp.owox.com`)
    );

    expect(registerSpy).toHaveBeenCalledWith(
      expect.objectContaining({ resource: `https://${projectId}.mcp.owox.com/mcp` })
    );
  });

  it('binds shared MCP resource when registration follows canonical authorization-server metadata', async () => {
    const { controller, registry } = makeController();
    const registerSpy = jest.spyOn(registry, 'register');

    await controller.register(
      {
        redirect_uris: ['http://127.0.0.1:5555/callback'],
        token_endpoint_auth_method: 'none',
      },
      makeRequest('app.owox.com')
    );

    expect(registerSpy).toHaveBeenCalledWith(
      expect.objectContaining({ resource: 'https://mcp.owox.com/mcp' })
    );
  });

  it('rejects dynamic registration when the deployment has no identity provider', () => {
    const { controller, registry } = makeController(undefined, undefined, new NullIdpProvider());
    const registerSpy = jest.spyOn(registry, 'register');

    expect(() =>
      controller.register(
        { redirect_uris: ['http://127.0.0.1:8976/callback'] },
        makeRequest('app.owox.com')
      )
    ).toThrow(BadRequestException);
    expect(registerSpy).not.toHaveBeenCalled();
  });

  it('rejects dynamic registration outside MCP and canonical authorization-server hosts', async () => {
    const { controller } = makeController();

    expect(() =>
      controller.register(
        {
          redirect_uris: ['http://127.0.0.1:5555/callback'],
          token_endpoint_auth_method: 'none',
        },
        makeRequest('example.com')
      )
    ).toThrow('dynamic client registration requires an MCP resource host');
  });

  it('grants all supported scopes by default when registration scope is omitted', async () => {
    const { controller } = makeController(
      makeConfig({ allowedRedirectOrigins: ['https://chatgpt.com'] })
    );

    const result = await controller.register(
      {
        redirect_uris: ['https://chatgpt.com/connector/oauth/callback'],
        client_name: 'ChatGPT',
        token_endpoint_auth_method: 'none',
      },
      makeRequest()
    );

    expect(result.scope).toBe('mcp:read mcp:write');
  });

  it('accepts the longest redirect URI and client name, and refuses longer ones', async () => {
    const { controller, registry } = makeController();
    const registerSpy = jest.spyOn(registry, 'register');
    const redirectUri = (length: number) => 'http://127.0.0.1:1/'.padEnd(length, 'a');
    const register = (uriLength: number, nameLength: number) =>
      controller.register(
        { redirect_uris: [redirectUri(uriLength)], client_name: 'n'.repeat(nameLength) },
        makeRequest()
      );

    await expect(register(2048, 255)).resolves.toMatchObject({ client_name: 'n'.repeat(255) });
    await expect(register(2049, 255)).rejects.toThrow(
      'redirect_uri must be at most 2048 characters'
    );
    await expect(register(2048, 256)).rejects.toThrow('client_name must be at most 255 characters');
    expect(registerSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['redirect_uris', { redirect_uris: 5 }],
    ['redirect_uris', { redirect_uris: {} }],
    ['redirect_uris.0', { redirect_uris: [null] }],
    ['client_name', { client_name: ['name'] }],
    ['grant_types', { grant_types: 'authorization_code' }],
    ['response_types', { response_types: {} }],
    ['token_endpoint_auth_method', { token_endpoint_auth_method: 1 }],
    ['scope', { scope: ['mcp:read'] }],
  ])('refuses a wrong type of %s: %j', async (field, fields) => {
    const { controller, registry } = makeController();
    const registerSpy = jest.spyOn(registry, 'register');
    const body = { redirect_uris: ['http://127.0.0.1:1/'], ...fields };

    const result = controller.register(
      body as unknown as Parameters<typeof controller.register>[0],
      makeRequest()
    );

    await expect(result).rejects.toThrow(BadRequestException);
    await expect(result).rejects.toThrow(`${field}: `);
    expect(registerSpy).not.toHaveBeenCalled();
  });

  it('refuses a request without a body', async () => {
    const { controller } = makeController();

    await expect(controller.register(undefined as never, makeRequest())).rejects.toThrow(
      BadRequestException
    );
  });

  it('reads an optional field with null as a missing one', async () => {
    const { controller } = makeController();

    await expect(
      controller.register(
        {
          redirect_uris: ['http://127.0.0.1:1/'],
          client_name: null,
          grant_types: null,
          response_types: null,
          token_endpoint_auth_method: null,
          scope: null,
        },
        makeRequest()
      )
    ).resolves.toMatchObject({ grant_types: ['authorization_code'], scope: 'mcp:read mcp:write' });
  });

  it('saves a repeated scope once', async () => {
    const { controller, registry } = makeController();
    const registerSpy = jest.spyOn(registry, 'register');

    const result = await controller.register(
      { redirect_uris: ['http://127.0.0.1:1/'], scope: 'mcp:read '.repeat(1000) + 'mcp:write' },
      makeRequest()
    );

    expect(result.scope).toBe('mcp:read mcp:write');
    expect(registerSpy).toHaveBeenCalledWith(
      expect.objectContaining({ scopes: ['mcp:read', 'mcp:write'] })
    );
  });

  it('rejects non-loopback http redirect URIs', async () => {
    const { controller } = makeController();

    await expect(
      controller.register(
        {
          redirect_uris: ['http://example.com/callback'],
          client_name: 'Bad Client',
          token_endpoint_auth_method: 'none',
        },
        makeRequest()
      )
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects external https redirect URIs that are not allowlisted', async () => {
    const { controller } = makeController();

    await expect(
      controller.register(
        {
          redirect_uris: ['https://attacker.test/callback'],
          client_name: 'Bad Client',
          token_endpoint_auth_method: 'none',
        },
        makeRequest()
      )
    ).rejects.toThrow(
      'redirect_uri origin is not allowlisted. Add to MCP_DYNAMIC_CLIENT_ALLOWED_REDIRECT_ORIGINS: https://attacker.test'
    );
  });

  it('accepts external https redirect URIs from allowlisted origins', async () => {
    const { controller } = makeController(
      makeConfig({ allowedRedirectOrigins: ['https://claude.ai'] })
    );

    const result = await controller.register(
      {
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
        client_name: 'Claude',
        token_endpoint_auth_method: 'none',
      },
      makeRequest()
    );

    expect(result.redirect_uris).toEqual(['https://claude.ai/api/mcp/auth_callback']);
  });
});
