import type { ConfigService } from '@nestjs/config';
import { PublicOriginService } from '../common/config/public-origin.service';

/** MCP host: `MCP_PUBLIC_BASE_URL`, else the app's public origin (a self-managed deployment serves MCP itself). */
export function getMcpPublicBaseUrl(config: ConfigService): string {
  return (config.get<string>('MCP_PUBLIC_BASE_URL')?.trim() || getPublicOrigin(config)).replace(
    /\/$/,
    ''
  );
}

function getPublicOrigin(config: ConfigService): string {
  return new URL(new PublicOriginService(config).getPublicOrigin()).origin;
}
