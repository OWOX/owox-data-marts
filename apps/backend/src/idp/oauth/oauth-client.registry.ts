import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { castError } from '@owox/internal-helpers';
import type { McpScope } from '@owox/idp-protocol';
import { IsNull, LessThan, Repository } from 'typeorm';
import {
  OAuthDynamicClient,
  type OAuthDynamicClientStatus,
} from './entities/oauth-dynamic-client.entity';

export interface OAuthRegisteredClient {
  clientId: string;
  clientName?: string;
  userId?: string;
  resource?: string;
  status?: OAuthDynamicClientStatus;
  redirectUris: string[];
  scopes: McpScope[];
  createdAt: Date;
  lastUsedAt?: Date;
}

const UNUSED_CLIENT_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

@Injectable()
export class OAuthClientRegistry {
  private readonly logger = new Logger(OAuthClientRegistry.name);

  constructor(
    @InjectRepository(OAuthDynamicClient)
    private readonly repository: Repository<OAuthDynamicClient>
  ) {}

  async register(client: OAuthRegisteredClient): Promise<OAuthRegisteredClient> {
    await this.repository.save({
      clientId: client.clientId,
      clientName: client.clientName ?? null,
      userId: client.userId ?? null,
      resource: client.resource ?? null,
      status: client.status ?? 'pending',
      redirectUris: client.redirectUris,
      scopes: client.scopes,
      createdAt: client.createdAt,
      lastUsedAt: client.lastUsedAt ?? null,
    });
    return client;
  }

  async get(clientId: string): Promise<OAuthRegisteredClient | undefined> {
    const client = await this.repository.findOne({ where: { clientId } });
    return client ? this.toRegisteredClient(client) : undefined;
  }

  async hasRedirectUri(clientId: string, redirectUri: string): Promise<boolean> {
    return (await this.get(clientId))?.redirectUris.includes(redirectUri) ?? false;
  }

  async attachUserIfMissing(clientId: string, userId: string): Promise<void> {
    await this.repository.update({ clientId, userId: IsNull() }, { userId });
  }

  async markSuccessfulTokenExchange(clientId: string, usedAt: Date = new Date()): Promise<void> {
    await this.repository.update({ clientId }, { status: 'success', lastUsedAt: usedAt });
  }

  /** Anyone can register a client, so one that no member signs in with does not stay forever. */
  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async deleteUnusedClients(): Promise<void> {
    try {
      const { affected } = await this.repository.delete({
        status: 'pending',
        userId: IsNull(),
        createdAt: LessThan(new Date(Date.now() - UNUSED_CLIENT_LIFETIME_MS)),
      });
      if (affected) this.logger.log(`Deleted ${affected} unused MCP clients`);
    } catch (error) {
      this.logger.error(`Failed to delete unused MCP clients: ${castError(error).message}`);
    }
  }

  private toRegisteredClient(client: OAuthDynamicClient): OAuthRegisteredClient {
    return {
      clientId: client.clientId,
      clientName: client.clientName ?? undefined,
      userId: client.userId ?? undefined,
      resource: client.resource ?? undefined,
      status: client.status,
      redirectUris: client.redirectUris,
      scopes: client.scopes,
      createdAt: client.createdAt,
      lastUsedAt: client.lastUsedAt ?? undefined,
    };
  }
}
