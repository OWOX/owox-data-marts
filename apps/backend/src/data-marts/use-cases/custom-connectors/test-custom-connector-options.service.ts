import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import {
  assertCredentialSuppliesKeys,
  customConnectorKeyModel,
} from '../../connector-types/custom-connector-key-model';
import { SourceCredentialBindingService } from '../../connector-types/source-credential-binding.service';
import type { TestCustomConnectorOptionsCommand } from '../../dto/domain/test-custom-connector-options.command';
import { SourceCredentialBusyException } from '../../exceptions/source-credential-busy.exception';
import {
  ConnectorTestService,
  type ConnectorFieldOptionsResult,
} from '../../services/connector/connector-test.service';
import { SourceCredentialInjectorService } from '../../services/connector/source-credential-injector.service';
import {
  customRotatesRefreshToken,
  SourceCredentialRotationLeaseService,
} from '../../services/connector/source-credential-rotation-lease.service';

/** The builder's Load options: a draft parameter's values, on typed values or on a Credential's values. */
@Injectable()
export class TestCustomConnectorOptionsService {
  private readonly logger = new Logger(TestCustomConnectorOptionsService.name);

  constructor(
    private readonly tests: ConnectorTestService,
    private readonly sourceCredentials: SourceCredentialBindingService,
    private readonly injector: SourceCredentialInjectorService,
    private readonly lease: SourceCredentialRotationLeaseService
  ) {}

  async run(
    { projectId, input, credential: caller }: TestCustomConnectorOptionsCommand,
    signal?: AbortSignal
  ): Promise<ConnectorFieldOptionsResult> {
    const { manifest, field, selection } = input;
    // The child reads no node, so misuse and parse errors count only outside the nodes.
    const listed = { ...manifest, nodes: {} };
    const model = customConnectorKeyModel(listed);
    // Before a slot or the lease: the child would only refuse it.
    if (model.parameters[field]?.optionsFrom === undefined) {
      throw new BadRequestException(
        `Parameter "${field}" does not list its values with optionsFrom`
      );
    }
    const selectionParameter = model.authentication?.selectionParameter;
    const configuration =
      selectionParameter && selection !== undefined
        ? { [selectionParameter]: selection, ...input.configuration }
        : input.configuration;
    if (!caller) {
      return this.tests.runFieldOptions({ projectId, manifest, field, configuration, signal });
    }

    assertCredentialSuppliesKeys(model, configuration);
    const { credentialId, userId, roles } = caller;
    const connectorName = String(manifest.name ?? 'Custom');
    await this.sourceCredentials.checkConfigCredential({
      projectId,
      userId,
      roles,
      credentialId,
      connectorName,
      config: configuration,
      // Hosts and key parameters never come from a node, so this fits as the whole draft does.
      model,
    });
    return this.lease.run(
      {
        projectId,
        credentialId,
        rotates: () => customRotatesRefreshToken(model),
        values: credential =>
          this.injector.testValues(connectorName, configuration, listed, credential),
        busy: () => new SourceCredentialBusyException(),
        notStored: () =>
          this.logger.warn(
            `Load options did not store a rotated token on Credential ${credentialId}.`
          ),
      },
      (values, onRotated, leased) =>
        this.tests.runFieldOptions({
          projectId,
          manifest,
          field,
          configuration: { ...configuration, ...values.parameters },
          credential: {
            keyParameters: values.keyParameters,
            values: values.values,
            onRotated,
            leased,
          },
          signal,
        })
    );
  }
}
