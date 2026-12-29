import { ConfigService } from '@nestjs/config';
import { OAuthConfigService } from './oauth-config.service';

describe('OAuthConfigService', () => {
  it('falls back to PUBLIC_ORIGIN for the issuer and the MCP host', () => {
    const values = new Map([['PUBLIC_ORIGIN', 'https://data-marts.example.com/']]);
    const config = new OAuthConfigService({
      get: jest.fn((key: string) => values.get(key)),
    } as unknown as ConfigService);

    expect(config.issuer).toBe('https://data-marts.example.com');
    expect(config.mcpPublicBaseUrl).toBe('https://data-marts.example.com');
    expect(config.resource).toBe('https://data-marts.example.com/mcp');
  });

  it('falls back to the local origin when PUBLIC_ORIGIN is not set', () => {
    const values = new Map([['PORT', '3030']]);
    const config = new OAuthConfigService({
      get: jest.fn((key: string) => values.get(key)),
    } as unknown as ConfigService);

    expect(config.issuer).toBe('http://localhost:3030');
    expect(config.resource).toBe('http://localhost:3030/mcp');
  });

  it('uses explicit MCP OAuth config values from environment', () => {
    const values = new Map([
      ['OWOX_AUTH_PUBLIC_BASE_URL', 'https://app.dev.owox.com'],
      ['MCP_PUBLIC_BASE_URL', 'https://mcp.dev.owox.com'],
      ['MCP_OAUTH_RESOURCE', 'https://custom.example/mcp'],
    ]);
    const config = new OAuthConfigService({
      get: jest.fn((key: string) => values.get(key)),
    } as unknown as ConfigService);

    expect(config.issuer).toBe('https://app.dev.owox.com');
    expect(config.mcpPublicBaseUrl).toBe('https://mcp.dev.owox.com');
    expect(config.resource).toBe('https://custom.example/mcp');
  });

  it.each([
    [
      'allows Claude, ChatGPT and Grok callbacks by default',
      undefined,
      ['https://claude.ai', 'https://chatgpt.com', 'https://grok.com', 'https://x.ai'],
    ],
    ['replaces the default with the configured list', 'https://claude.ai', ['https://claude.ai']],
    ['allows only loopback callbacks when set to an empty value', '', []],
  ])('%s', (_case, configured, expected) => {
    const config = new OAuthConfigService({
      get: jest.fn((key: string) =>
        key === 'MCP_DYNAMIC_CLIENT_ALLOWED_REDIRECT_ORIGINS' ? configured : undefined
      ),
    } as unknown as ConfigService);

    expect(config.allowedRedirectOrigins).toEqual(expected);
  });
});
