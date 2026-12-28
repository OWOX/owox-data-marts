import { Injectable } from '@nestjs/common';
import {
  assertCredentialSuppliesKeys,
  customConnectorKeyModel,
} from '../../connector-types/custom-connector-key-model';
import { SourceCredentialBindingService } from '../../connector-types/source-credential-binding.service';
import type { CustomConnectorTestResultDto } from '../../dto/domain/custom-connector.dto';
import type { TestCustomConnectorCommand } from '../../dto/domain/test-custom-connector.command';
import { SourceCredentialUnavailableException } from '../../exceptions/source-credential-unavailable.exception';
import { SourceCredentialInjectorService } from '../../services/connector/source-credential-injector.service';
import {
  customRotatesRefreshToken,
  SourceCredentialRotationLeaseService,
} from '../../services/connector/source-credential-rotation-lease.service';
import { ConnectorTestService } from '../../services/connector/connector-test.service';

const ROTATED_TOKEN_NOT_STORED =
  'The test finished, but the token the provider rotated could not be saved to the Credential. ' +
  'If the next run fails to authenticate, reconnect the Credential.';
const ROTATION_LEASE_BUSY_IN_TEST =
  "Another run is refreshing this Credential's token. Try again in a minute.";

/** A builder test on typed values, or on a Credential's values merged server-side. */
@Injectable()
export class TestCustomConnectorService {
  constructor(
    private readonly tests: ConnectorTestService,
    private readonly sourceCredentials: SourceCredentialBindingService,
    private readonly injector: SourceCredentialInjectorService,
    private readonly lease: SourceCredentialRotationLeaseService
  ) {}

  async run({
    projectId,
    input,
    credential: caller,
  }: TestCustomConnectorCommand): Promise<CustomConnectorTestResultDto> {
    if (!caller) return this.tests.runTest({ ...input, projectId });

    const { manifest, node, configuration } = input;
    // The runner gets only this node, so fit and misuse are judged on it, not its siblings.
    const runs = this.tests.pruneToNode(manifest, node);
    const model = customConnectorKeyModel(runs);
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
      model,
    });
    let notStored = false;
    const result = await this.lease.run(
      {
        projectId,
        credentialId,
        rotates: () => customRotatesRefreshToken(model),
        values: credential =>
          this.injector.testValues(connectorName, configuration, runs, credential),
        // The author can retry now; the run's copy talks about the next scheduled run.
        busy: () => new SourceCredentialUnavailableException(ROTATION_LEASE_BUSY_IN_TEST),
        notStored: () => {
          notStored = true;
        },
      },
      (values, onRotated) =>
        this.tests.runTest({
          ...input,
          projectId,
          configuration: { ...configuration, ...values.parameters },
          credential: { keyParameters: values.keyParameters, values: values.values, onRotated },
        })
    );
    if (notStored) result.logs.push(ROTATED_TOKEN_NOT_STORED);
    return result;
  }
}
