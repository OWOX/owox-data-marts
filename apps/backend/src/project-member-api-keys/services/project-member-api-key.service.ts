import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Role } from '@owox/idp-protocol';
import { castError } from '@owox/internal-helpers';
import { IsNull, Repository } from 'typeorm';
import type { ProjectMemberApiKeyIssuingParameters } from '../dto/domain/project-member-api-key-issuing-parameters.dto';
import type { ProjectMemberApiKeyMetadata } from '../dto/domain/project-member-api-key-metadata.dto';
import { ProjectMemberApiKey } from '../entities/project-member-api-key.entity';
import { ProjectMemberApiKeyMapper } from '../mappers/project-member-api-key.mapper';
import {
  ProjectMemberApiKeyCryptoService,
  type ProjectMemberApiKeyStoredHash,
} from './project-member-api-key-crypto.service';

export type GeneratedProjectMemberApiKey = {
  metadata: ProjectMemberApiKeyMetadata;
  secret: string;
};

@Injectable()
export class ProjectMemberApiKeyService {
  private readonly logger = new Logger(ProjectMemberApiKeyService.name);

  constructor(
    @InjectRepository(ProjectMemberApiKey)
    private readonly projectMemberApiKeyRepository: Repository<ProjectMemberApiKey>,
    private readonly cryptoService: ProjectMemberApiKeyCryptoService,
    private readonly mapper: ProjectMemberApiKeyMapper
  ) {}

  async createForMember(
    projectId: string,
    userId: string,
    name: string,
    role: Role | null,
    readOnly: boolean,
    expiresAt?: Date | null
  ): Promise<GeneratedProjectMemberApiKey> {
    const apiKeyId = this.cryptoService.generateApiKeyId();
    const secret = this.cryptoService.generateApiKeySecret();
    const storedHash = await this.cryptoService.hashSecret(apiKeyId, secret);
    const apiKey = this.projectMemberApiKeyRepository.create({
      apiKeyId,
      projectId,
      userId,
      name,
      role,
      readOnly,
      expiresAt: expiresAt ?? null,
      revokedAt: null,
      lastAuthenticatedAt: null,
      ...storedHash,
    });

    return {
      metadata: this.mapper.toMetadata(await this.projectMemberApiKeyRepository.save(apiKey)),
      secret,
    };
  }

  async listForMember(
    projectId: string,
    userId: string,
    includeRevoked = false
  ): Promise<ProjectMemberApiKeyMetadata[]> {
    const apiKeys = await this.projectMemberApiKeyRepository.find({
      where: includeRevoked ? { projectId, userId } : { projectId, userId, revokedAt: IsNull() },
      order: { createdAt: 'DESC' },
    });

    return this.mapper.toMetadataList(apiKeys);
  }

  async updateName(
    projectId: string,
    userId: string,
    apiKeyId: string,
    name: string
  ): Promise<ProjectMemberApiKeyMetadata | null> {
    return this.updateOwned({ projectId, userId, apiKeyId }, { name });
  }

  async revoke(
    projectId: string,
    userId: string,
    apiKeyId: string,
    revokedAt = new Date()
  ): Promise<ProjectMemberApiKeyMetadata | null> {
    return this.updateOwned({ projectId, userId, apiKeyId }, { revokedAt });
  }

  async verifyCredential(
    apiKeyId: string | undefined,
    apiKeySecret: string
  ): Promise<ProjectMemberApiKeyIssuingParameters | null> {
    if (
      !apiKeyId ||
      !this.cryptoService.isValidApiKeyId(apiKeyId) ||
      !this.cryptoService.isValidApiKeySecret(apiKeySecret)
    ) {
      return null;
    }

    const apiKey = await this.findByApiKeyId(apiKeyId);
    if (!apiKey || this.isRevoked(apiKey) || this.isExpired(apiKey)) {
      return null;
    }

    const isSecretValid = await this.cryptoService.verifySecret(
      apiKeyId,
      apiKeySecret,
      this.toStoredHash(apiKey)
    );
    if (!isSecretValid) {
      return null;
    }
    if (!apiKey.keyHashParams.secretSha256) {
      const secretSha256 = this.cryptoService.sha256(apiKeyId, apiKeySecret);
      try {
        await this.projectMemberApiKeyRepository.update(
          { apiKeyId },
          { keyHashParams: { ...apiKey.keyHashParams, secretSha256 } }
        );
      } catch (error) {
        // The secret is correct, and the next exchange tries again. Only the message goes to the
        // log, because a TypeORM error also has the query parameters.
        this.logger.warn(
          `Could not save the fast hash of API key ${apiKeyId}: ${castError(error).message}`
        );
      }
    }

    return this.mapper.toIssuingParameters(apiKey);
  }

  /**
   * Returns false when the key was revoked after its secret was checked. `affected` counts matched
   * rows, because mysql2 sets FOUND_ROWS, so two exchanges in one second both return true.
   */
  async markAuthenticated(apiKeyId: string, authenticatedAt: Date): Promise<boolean> {
    const { affected } = await this.projectMemberApiKeyRepository.update(
      { apiKeyId, revokedAt: IsNull() },
      { lastAuthenticatedAt: authenticatedAt }
    );
    return !!affected;
  }

  /** Writes only the changed columns: a save of the full row can undo a revocation made meanwhile. */
  private async updateOwned(
    key: Pick<ProjectMemberApiKey, 'projectId' | 'userId' | 'apiKeyId'>,
    changes: Partial<Pick<ProjectMemberApiKey, 'name' | 'revokedAt'>>
  ): Promise<ProjectMemberApiKeyMetadata | null> {
    await this.projectMemberApiKeyRepository.update(key, changes);
    const apiKey = await this.projectMemberApiKeyRepository.findOne({ where: key });
    return apiKey && this.mapper.toMetadata(apiKey);
  }

  private async findByApiKeyId(apiKeyId: string): Promise<ProjectMemberApiKey | null> {
    return this.projectMemberApiKeyRepository.findOne({ where: { apiKeyId } });
  }

  private isRevoked(apiKey: ProjectMemberApiKey): boolean {
    return apiKey.revokedAt !== null;
  }

  private isExpired(apiKey: ProjectMemberApiKey): boolean {
    return apiKey.expiresAt !== null && apiKey.expiresAt.getTime() <= Date.now();
  }

  private toStoredHash(apiKey: ProjectMemberApiKey): ProjectMemberApiKeyStoredHash {
    return {
      keyHash: apiKey.keyHash,
      keyHashSalt: apiKey.keyHashSalt,
      keyHashParams: apiKey.keyHashParams as ProjectMemberApiKeyStoredHash['keyHashParams'],
    };
  }
}
