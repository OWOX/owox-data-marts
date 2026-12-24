import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { BusinessViolationException } from '../../../common/exceptions/business-violation.exception';
import { AuthorizationContext } from '../../../idp';
import { Action, AccessDecisionService, EntityType } from '../access-decision';
import {
  assertCredentialSuppliesKeys,
  customConnectorKeyModel,
} from '../../connector-types/custom-connector-key-model';
import { SourceCredentialBindingService } from '../../connector-types/source-credential-binding.service';
import {
  selectsOtherVariant,
  sourceBindingsFor,
} from '../../connector-types/source-credential-definitions';
import { grantValues } from '../../credentials/services/credential-fields';
import { ConnectorCredentialBoundaryError } from '../../errors/connector-credential-boundary.error';
import { DATA_MART_ERROR_MESSAGES } from '../../errors/data-mart-error-messages';
import { SourceCredentialBusyException } from '../../exceptions/source-credential-busy.exception';
import { ConnectorCredentialInjectorService } from './connector-credential-injector.service';
import type { ConnectorPreviewRotatedHandler } from './connector-preview-support';
import { ConnectorSourceCredentialsService } from './connector-source-credentials.service';
import type { ConnectorTestCredential } from './connector-test.service';
import {
  SourceCredentialInjectorService,
  withoutOldKeyReferences,
} from './source-credential-injector.service';
import {
  bundledRotatesRefreshToken,
  customRotatesRefreshToken,
  SourceCredentialRotationLeaseService,
} from './source-credential-rotation-lease.service';

const SECRET_MASK = '**********';

type CredentialReference = { id: string; type: 'oauth' | 'secrets' };

export interface PreviewCredentialRequest {
  readonly connectorName: string;
  /** The configuration as the form holds it, with `_credential_id` when a Credential is selected. */
  readonly config: Record<string, unknown>;
  readonly context: AuthorizationContext;
  readonly dataMartId?: string;
  /** A custom connector's manifest, of the version the preview runs; absent for a bundled connector. */
  readonly manifest?: Record<string, unknown>;
}

/** What a preview runs on. */
export interface PreviewCredentialConfig {
  /** The configuration on the Credential's values, without `_credential_id`. */
  readonly config: Record<string, unknown>;
  /** Stores a rotated token on the Credential; does nothing without one. It never logs the token. */
  readonly onRotated: ConnectorPreviewRotatedHandler;
  /** Set for a custom connector on a Credential: what its test process needs. */
  readonly credential?: ConnectorTestCredential;
}

const ignoreRotated: ConnectorPreviewRotatedHandler = () => undefined;

@Injectable()
export class ConnectorPreviewCredentialsService {
  private readonly logger = new Logger(ConnectorPreviewCredentialsService.name);

  constructor(
    private readonly credentialInjector: ConnectorCredentialInjectorService,
    private readonly connectorSourceCredentialsService: ConnectorSourceCredentialsService,
    private readonly accessDecisionService: AccessDecisionService,
    private readonly sourceCredentials: SourceCredentialBindingService,
    private readonly sourceCredentialInjector: SourceCredentialInjectorService,
    private readonly lease: SourceCredentialRotationLeaseService
  ) {}

  /**
   * Runs `call` on the configuration with its Credential's values.
   * A Credential whose refresh token may rotate stays leased until `call` ends.
   */
  async inject<T>(
    request: PreviewCredentialRequest,
    call: (preview: PreviewCredentialConfig) => Promise<T>
  ): Promise<T> {
    const { connectorName, config, context, dataMartId, manifest } = request;
    if (manifest) return this.injectCustom(request, manifest, call);
    const { _credential_id: credentialId, ...rest } = config;
    if (credentialId !== undefined) {
      return this.injectCredential(connectorName, rest, credentialId, context, dataMartId, call);
    }
    // An old key has no Credential row to store a rotated token in.
    if (rotatesOnVariant(connectorName, config)) {
      throw new BusinessViolationException(DATA_MART_ERROR_MESSAGES.CREDENTIAL_REQUIRED_FOR_LIST);
    }
    const previewConfig = this.withoutStoredSecretReferenceForInlineKey(config);
    await this.validateReferences(connectorName, previewConfig, context);
    const configWithSecrets = await this.credentialInjector.injectSecrets(
      previewConfig,
      context.projectId,
      connectorName
    );
    const injected = await this.credentialInjector.injectOAuthCredentials(
      configWithSecrets,
      connectorName,
      context.projectId
    );
    return call({ config: injected, onRotated: ignoreRotated });
  }

  private async injectCredential<T>(
    connectorName: string,
    config: Record<string, unknown>,
    credentialId: unknown,
    context: AuthorizationContext,
    dataMartId: string | undefined,
    call: (preview: PreviewCredentialConfig) => Promise<T>
  ): Promise<T> {
    const id = await this.checkCredentialAccess(config, credentialId, context, dataMartId);
    return this.lease.run(
      {
        ...this.leaseOptions(context.projectId, id),
        rotates: credential => bundledRotatesRefreshToken(connectorName, credential),
        values: credential => ({
          config: this.ofThisConnector(() =>
            this.sourceCredentialInjector.previewBoundConfig(config, connectorName, credential)
          ),
          expected: grantValues(credential),
        }),
      },
      (values, onRotated) => call({ config: values.config, onRotated })
    );
  }

  /** A custom connector needs a Credential only when its manifest has key parameters. */
  private async injectCustom<T>(
    { connectorName, config, context, dataMartId }: PreviewCredentialRequest,
    manifest: Record<string, unknown>,
    call: (preview: PreviewCredentialConfig) => Promise<T>
  ): Promise<T> {
    // The list child reads no node, so misuse counts only outside the nodes.
    const model = customConnectorKeyModel({ ...manifest, nodes: {} });
    const { _credential_id: credentialId, ...rest } = config;
    const configuration = withoutOldKeyReferences(rest);
    if (credentialId === undefined) {
      // The test process redacts only a Credential's values, so a key never reaches it any other way.
      if (model.keyParameters.length > 0) {
        throw new BusinessViolationException(DATA_MART_ERROR_MESSAGES.CREDENTIAL_REQUIRED_FOR_LIST);
      }
      return call({ config: configuration, onRotated: ignoreRotated });
    }
    assertCredentialSuppliesKeys(model, rest);
    const id = await this.checkCredentialAccess(rest, credentialId, context, dataMartId);
    return this.lease.run(
      {
        ...this.leaseOptions(context.projectId, id),
        rotates: () => customRotatesRefreshToken(model),
        values: credential =>
          this.ofThisConnector(() =>
            this.sourceCredentialInjector.testValues(
              connectorName,
              configuration,
              manifest,
              credential
            )
          ),
      },
      ({ parameters, keyParameters, values }, onRotated, leased) =>
        call({
          config: { ...configuration, ...parameters },
          onRotated,
          credential: { keyParameters, values, onRotated, leased },
        })
    );
  }

  private leaseOptions(projectId: string, credentialId: string) {
    return {
      projectId,
      credentialId,
      busy: () => new SourceCredentialBusyException(),
      notStored: () =>
        this.logger.warn(`A preview did not store a rotated token on Credential ${credentialId}.`),
    };
  }

  /** USE the Credential, or EDIT the Data Mart it is bound to for exactly this configuration; returns its id. */
  private async checkCredentialAccess(
    config: Record<string, unknown>,
    credentialId: unknown,
    context: AuthorizationContext,
    dataMartId?: string
  ): Promise<string> {
    if (typeof credentialId !== 'string' || !credentialId) throw this.invalidCredentials();
    const { projectId, userId, roles = [] } = context;
    const ids =
      dataMartId !== undefined && typeof config._id === 'string'
        ? await this.sourceCredentials.boundCredentialIds(projectId, dataMartId)
        : undefined;
    // Undefined when the configuration is unbound, null once its Credential was deleted.
    const bound = ids?.get(config._id as string);
    const canEditDataMart =
      bound !== undefined &&
      (bound === null || bound === credentialId) &&
      (await this.accessDecisionService.canAccess(
        userId,
        roles,
        EntityType.DATA_MART,
        dataMartId!,
        Action.EDIT,
        projectId
      ));
    if (!(canEditDataMart && bound === credentialId)) {
      // An id that is not a Credential of this project is refused as a member is, whatever the role.
      const deletedKnown = canEditDataMart && bound === null;
      if (!deletedKnown && !(await this.sourceCredentials.hasCredential(projectId, credentialId))) {
        throw this.invalidCredentials();
      }
      try {
        await this.sourceCredentials.assertCanUseCredential({
          projectId,
          userId,
          roles,
          credentialId,
        });
      } catch (error) {
        if (canEditDataMart && bound === null) throw this.sourceCredentials.boundCredentialGone();
        throw error;
      }
    }
    return credentialId;
  }

  /** A Credential of another connector's definition is refused as an unusable one. */
  private ofThisConnector<V>(build: () => V): V {
    try {
      return build();
    } catch (error) {
      if (error instanceof ConnectorCredentialBoundaryError) throw this.invalidCredentials();
      throw error;
    }
  }

  private withoutStoredSecretReferenceForInlineKey(
    config: Record<string, unknown>
  ): Record<string, unknown> {
    const authType = config.AuthType as Record<string, unknown> | undefined;
    const serviceAccount = authType?.service_account as Record<string, unknown> | undefined;
    const key = serviceAccount?.ServiceAccountKey;
    if (typeof key !== 'string' || !key.trim() || key === SECRET_MASK) {
      return config;
    }

    const previewConfig = { ...config };
    delete previewConfig._secrets_id;
    return previewConfig;
  }

  private async validateReferences(
    connectorName: string,
    config: Record<string, unknown>,
    context: AuthorizationContext
  ): Promise<void> {
    const configId = typeof config._id === 'string' ? config._id : undefined;

    for (const reference of this.collectReferences(config)) {
      const credential = await this.connectorSourceCredentialsService.getCredentialsById(
        reference.id
      );

      if (
        !credential ||
        credential.projectId !== context.projectId ||
        credential.connectorName !== connectorName
      ) {
        throw this.invalidCredentials();
      }

      if (reference.type === 'oauth') {
        // Managed OAuth credentials are project-scoped and intentionally match
        // the access boundary used by connector runs. Data-Mart-scoped secret
        // records must not be accepted as OAuth credentials for a preview.
        if (credential.dataMartId || credential.configId) {
          throw this.invalidCredentials();
        }
        continue;
      }

      const isCurrentConfig = Boolean(configId) && credential.configId === configId;
      if (!isCurrentConfig) {
        throw this.invalidCredentials();
      }

      if (!credential.dataMartId) {
        throw this.invalidCredentials();
      }

      const canUseCredentials = await this.accessDecisionService.canAccess(
        context.userId,
        context.roles ?? [],
        EntityType.DATA_MART,
        credential.dataMartId,
        Action.EDIT,
        context.projectId
      );
      if (!canUseCredentials) {
        throw this.invalidCredentials();
      }
    }
  }

  private collectReferences(
    value: unknown,
    references = new Map<string, CredentialReference>()
  ): CredentialReference[] {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return Array.from(references.values());
    }

    const object = value as Record<string, unknown>;
    if (typeof object._source_credential_id === 'string') {
      references.set(`oauth:${object._source_credential_id}`, {
        id: object._source_credential_id,
        type: 'oauth',
      });
    }
    if (typeof object._secrets_id === 'string') {
      references.set(`secrets:${object._secrets_id}`, {
        id: object._secrets_id,
        type: 'secrets',
      });
    }

    for (const child of Object.values(object)) {
      this.collectReferences(child, references);
    }

    return Array.from(references.values());
  }

  private invalidCredentials(): ForbiddenException {
    return new ForbiddenException('The selected credentials cannot be used for this preview');
  }
}

/** The configuration selects a variant whose refresh token rotates, or the connector has only such a variant. */
function rotatesOnVariant(connectorName: string, config: Record<string, unknown>): boolean {
  return sourceBindingsFor(connectorName).some(
    binding => binding.rotatesRefreshToken && !selectsOtherVariant(binding, config)
  );
}
