import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { McpScope } from '@owox/idp-protocol';
import { PublicOriginService } from '../../common/config/public-origin.service';
import { getMcpPublicBaseUrl } from '../../mcp-resource/mcp-public-urls';

/** Web and desktop callbacks of Claude, ChatGPT and Grok. */
const DEFAULT_ALLOWED_REDIRECT_ORIGINS =
  'https://claude.ai,https://chatgpt.com,https://grok.com,https://x.ai';

/** Issuer of the OAuth server for MCP clients: `OWOX_AUTH_PUBLIC_BASE_URL`, else the app's public origin. */
export function getOAuthIssuer(config: ConfigService): string {
  return (
    config.get<string>('OWOX_AUTH_PUBLIC_BASE_URL')?.trim() ||
    new URL(new PublicOriginService(config).getPublicOrigin()).origin
  );
}

@Injectable()
export class OAuthConfigService {
  constructor(private readonly config: ConfigService) {}

  get issuer(): string {
    return getOAuthIssuer(this.config);
  }

  get mcpPublicBaseUrl(): string {
    return getMcpPublicBaseUrl(this.config);
  }

  get authorizationEndpoint(): string {
    return `${this.issuer}/oauth/authorize`;
  }

  get tokenEndpoint(): string {
    return `${this.issuer}/oauth/token`;
  }

  get registrationEndpoint(): string {
    return `${this.issuer}/oauth/register`;
  }

  get jwksEndpoint(): string {
    return `${this.issuer}/oauth/jwks`;
  }

  get resource(): string {
    return this.config.get<string>('MCP_OAUTH_RESOURCE') ?? `${this.mcpPublicBaseUrl}/mcp`;
  }

  get scopes(): McpScope[] {
    return ['mcp:read', 'mcp:write'];
  }

  get isDynamicClientRegistrationEnabled(): boolean {
    return this.config.get<string>('MCP_DYNAMIC_CLIENT_REGISTRATION_ENABLED') !== 'false';
  }

  get allowedRedirectOrigins(): string[] {
    const value =
      this.config.get<string>('MCP_DYNAMIC_CLIENT_ALLOWED_REDIRECT_ORIGINS') ??
      DEFAULT_ALLOWED_REDIRECT_ORIGINS;
    return value
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
      .map(value => this.toHttpsOrigin(value))
      .filter((value): value is string => Boolean(value));
  }

  get maxRedirectUris(): number {
    return Number(this.config.get<string>('MCP_DYNAMIC_CLIENT_MAX_REDIRECT_URIS') ?? 10);
  }

  private toHttpsOrigin(value: string): string | null {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' ? url.origin : null;
    } catch {
      return null;
    }
  }
}
