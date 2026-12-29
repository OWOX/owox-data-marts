import { Injectable, Logger } from '@nestjs/common';
import { Core } from '@owox/connectors';
import { castError } from '@owox/internal-helpers';
import type { CustomConnectorKeyModel } from '../../connector-types/custom-connector-credential-fit';
import {
  SourceCredentialBindingService,
  type ResolvedSourceCredential,
} from '../../connector-types/source-credential-binding.service';
import { sourceBindingFor } from '../../connector-types/source-credential-definitions';
import { CredentialService } from '../../credentials/services/credential.service';
import { SourceCredentialUnavailableException } from '../../exceptions/source-credential-unavailable.exception';
import { allowedCredentialUpdates } from './connector-credential-injector.service';
import {
  BUILDER_TEST_ROTATION_LEASE_WAIT_MS,
  ROTATION_LEASE_BUSY,
  SourceCredentialInjectorService,
} from './source-credential-injector.service';

/** A custom connector call may rotate a refresh token: the parser declares the token for every oauth2 authentication. */
export function customRotatesRefreshToken(model: Pick<CustomConnectorKeyModel, 'parameters'>) {
  return Object.hasOwn(model.parameters, Core.GENERATED_REFRESH_TOKEN_CONFIG_FIELD);
}

/** A bundled connector call on this Credential may rotate its refresh token, as Microsoft Ads declares. */
export function bundledRotatesRefreshToken(
  connectorName: string,
  { definitionId }: Pick<ResolvedSourceCredential, 'definitionId'>
) {
  return sourceBindingFor(connectorName, definitionId)?.rotatesRefreshToken === true;
}

/** Values built from a Credential: `expected` is the grant they redeem, for the compare-and-set of a rotated token. */
export interface LeasedCredentialValues {
  readonly expected: Readonly<Record<string, string | undefined>>;
}

export interface RotationLeaseOptions<V extends LeasedCredentialValues> {
  readonly projectId: string;
  readonly credentialId: string;
  /** True when a call on this Credential may rotate its refresh token. */
  readonly rotates: (credential: ResolvedSourceCredential) => boolean;
  /** Builds the call's values from the Credential read under the lease. */
  readonly values: (credential: ResolvedSourceCredential) => V;
  /** The error to throw when another request keeps the lease past the wait. */
  readonly busy: () => Error;
  /** Called for each rotated token that was not stored; it never gets the token. */
  readonly notStored: () => void;
}

/** The rotation lease for a short call on a Credential, such as a builder test or a list of values. */
@Injectable()
export class SourceCredentialRotationLeaseService {
  private readonly logger = new Logger(SourceCredentialRotationLeaseService.name);

  constructor(
    private readonly sourceCredentials: SourceCredentialBindingService,
    private readonly injector: SourceCredentialInjectorService,
    private readonly credentials: CredentialService
  ) {}

  /**
   * Takes the lease when needed, reads the Credential again and runs `call` on values built from that read.
   * Stores each rotated token when `call` reports it, then releases the lease.
   * `leased` is true when `call` holds the lease: it may then rotate the token and must run to its end.
   */
  async run<V extends LeasedCredentialValues, T>(
    options: RotationLeaseOptions<V>,
    call: (
      values: V,
      onRotated: (credentials: Record<string, unknown>) => void,
      leased: boolean
    ) => Promise<T>
  ): Promise<T> {
    const { projectId, credentialId, rotates, busy, notStored } = options;
    const resolve = () => this.sourceCredentials.resolveCredential(projectId, credentialId);
    const { credential, leaseId } = await this.injector
      .leaseRotation(await resolve(), resolve, BUILDER_TEST_ROTATION_LEASE_WAIT_MS, rotates)
      .catch((error: unknown) => {
        throw error instanceof SourceCredentialUnavailableException &&
          error.message === ROTATION_LEASE_BUSY
          ? busy()
          : error;
      });
    let stores = Promise.resolve();
    try {
      const values = options.values(credential);
      let expected = values.expected;
      const onRotated = (rotated: Record<string, unknown>) => {
        const updates = allowedCredentialUpdates(rotated);
        if (Object.keys(updates).length === 0) return;
        // In turn, so each store compares with the token the store before it saved.
        stores = stores.then(async () => {
          if (await this.store(credentialId, projectId, updates, expected)) {
            expected = { ...expected, ...updates };
            return;
          }
          try {
            notStored();
          } catch (error) {
            // A broken report must not stop the later stores or the release.
            this.logger.error(
              `Failed to report a rotated token not stored on Credential ${credentialId}: ${castError(error).message}`
            );
          }
        });
      };
      return await call(values, onRotated, leaseId !== undefined);
    } finally {
      try {
        await stores;
      } finally {
        // After the rotated tokens are stored, so a request that waited redeems the newest one.
        if (leaseId) await this.credentials.releaseRotation(credentialId, leaseId);
      }
    }
  }

  /** A system write, whoever made the call; true when it stored. */
  private async store(
    credentialId: string,
    projectId: string,
    updates: Record<string, string>,
    expected: Readonly<Record<string, string | undefined>>
  ): Promise<boolean> {
    try {
      const { updated } = await this.credentials.updateSecretFields(
        credentialId,
        projectId,
        updates,
        expected
      );
      return updated;
    } catch (error) {
      this.logger.error(
        `Failed to store a rotated token on Credential ${credentialId}: ${castError(error).message}`
      );
      return false;
    }
  }
}
