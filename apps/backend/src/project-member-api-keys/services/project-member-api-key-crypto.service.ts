import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { Semaphore } from '@owox/internal-helpers';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const ProjectMemberApiKeyHashParamsSchema = z.object({
  algorithm: z.literal('scrypt'),
  version: z.literal(1),
  keyLength: z.number().int().positive(),
  cost: z.number().int().positive(),
  blockSize: z.number().int().positive(),
  parallelization: z.number().int().positive(),
  /**
   * A fast hash is enough for a secret of 256 random bits, and a wrong secret then costs nothing.
   * Keys made before this field get it at their next exchange. The scrypt hash stays for them and
   * for older versions of the app, which ignore the field.
   */
  secretSha256: z.string().optional(),
});

export type ProjectMemberApiKeyHashParams = z.infer<typeof ProjectMemberApiKeyHashParamsSchema>;

export type ProjectMemberApiKeyStoredHash = {
  keyHash: string;
  keyHashSalt: string;
  keyHashParams: ProjectMemberApiKeyHashParams;
};

const API_KEY_ID_REGEX = /^pmk_[A-Za-z0-9_-]{22}$/;
const API_KEY_SECRET_REGEX = /^[A-Za-z0-9_-]{43}$/;

const CURRENT_HASH_PARAMS: ProjectMemberApiKeyHashParams = {
  algorithm: 'scrypt',
  version: 1,
  keyLength: 64,
  cost: 16384,
  blockSize: 8,
  parallelization: 1,
};

/**
 * scrypt runs in the thread pool of Node, which has 4 threads by default and also serves files, DNS
 * and other crypto. Two hashes at a time keep the other threads free for them.
 */
const MAX_CONCURRENT_HASHES = 2;

/** Slow checks of one key that run or wait. More get 429, so other keys do not wait for them. */
const MAX_PENDING_CHECKS_PER_KEY = 10;

@Injectable()
export class ProjectMemberApiKeyCryptoService {
  private readonly hashSlots = new Semaphore(MAX_CONCURRENT_HASHES);
  private readonly pendingChecks = new Map<string, number>();

  generateApiKeyId(): string {
    return `pmk_${randomBytes(16).toString('base64url')}`;
  }

  generateApiKeySecret(): string {
    return randomBytes(32).toString('base64url');
  }

  isValidApiKeyId(apiKeyId: string): boolean {
    return API_KEY_ID_REGEX.test(apiKeyId);
  }

  isValidApiKeySecret(apiKeySecret: string): boolean {
    return API_KEY_SECRET_REGEX.test(apiKeySecret);
  }

  async hashSecret(apiKeyId: string, apiKeySecret: string): Promise<ProjectMemberApiKeyStoredHash> {
    if (!this.isValidApiKeyId(apiKeyId)) {
      throw new Error('Invalid API key id format');
    }
    if (!this.isValidApiKeySecret(apiKeySecret)) {
      throw new Error('Invalid API key secret format');
    }

    const keyHashSalt = randomBytes(16).toString('base64url');
    const keyHashParams = {
      ...CURRENT_HASH_PARAMS,
      secretSha256: this.sha256(apiKeyId, apiKeySecret),
    };
    const keyHash = (
      await this.deriveHash(apiKeyId, apiKeySecret, keyHashSalt, keyHashParams)
    ).toString('base64url');

    return { keyHash, keyHashSalt, keyHashParams };
  }

  async verifySecret(
    apiKeyId: string,
    apiKeySecret: string,
    storedHash: ProjectMemberApiKeyStoredHash
  ): Promise<boolean> {
    if (!this.isValidApiKeyId(apiKeyId) || !this.isValidApiKeySecret(apiKeySecret)) {
      return false;
    }

    const keyHashParams = this.parseHashParams(storedHash.keyHashParams);
    if (!keyHashParams) {
      return false;
    }

    if (keyHashParams.secretSha256) {
      return this.isSameHash(keyHashParams.secretSha256, this.sha256(apiKeyId, apiKeySecret));
    }

    const pending = this.pendingChecks.get(apiKeyId) ?? 0;
    if (pending >= MAX_PENDING_CHECKS_PER_KEY) {
      throw new HttpException(
        'Too many requests with this API key at the same time. Try again later.',
        HttpStatus.TOO_MANY_REQUESTS
      );
    }
    this.pendingChecks.set(apiKeyId, pending + 1);
    try {
      const actualHash = await this.deriveHash(
        apiKeyId,
        apiKeySecret,
        storedHash.keyHashSalt,
        keyHashParams
      );
      return this.isSameHash(storedHash.keyHash, actualHash.toString('base64url'));
    } finally {
      const left = (this.pendingChecks.get(apiKeyId) ?? 1) - 1;
      if (left) this.pendingChecks.set(apiKeyId, left);
      else this.pendingChecks.delete(apiKeyId);
    }
  }

  sha256(apiKeyId: string, apiKeySecret: string): string {
    return createHash('sha256')
      .update(this.canonicalMaterial(apiKeyId, apiKeySecret))
      .digest('base64url');
  }

  private isSameHash(expected: string, actual: string): boolean {
    const expectedHash = Buffer.from(expected, 'base64url');
    const actualHash = Buffer.from(actual, 'base64url');
    return expectedHash.length === actualHash.length && timingSafeEqual(expectedHash, actualHash);
  }

  private canonicalMaterial(apiKeyId: string, apiKeySecret: string): string {
    return `owox_pmkey:${apiKeyId}:${apiKeySecret}`;
  }

  private deriveHash(
    apiKeyId: string,
    apiKeySecret: string,
    keyHashSalt: string,
    params: ProjectMemberApiKeyHashParams
  ): Promise<Buffer> {
    return this.hashSlots.run(
      () =>
        new Promise((resolve, reject) => {
          scrypt(
            this.canonicalMaterial(apiKeyId, apiKeySecret),
            keyHashSalt,
            params.keyLength,
            {
              N: params.cost,
              r: params.blockSize,
              p: params.parallelization,
            },
            (error, derivedKey) => {
              if (error) {
                reject(error);
                return;
              }
              resolve(derivedKey);
            }
          );
        })
    );
  }

  private parseHashParams(
    params: ProjectMemberApiKeyHashParams | Record<string, unknown>
  ): ProjectMemberApiKeyHashParams | null {
    const result = ProjectMemberApiKeyHashParamsSchema.safeParse(params);
    return result.success ? result.data : null;
  }
}
