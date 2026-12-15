import { BadRequestException } from '@nestjs/common';
import { Core } from '@owox/connectors';
import { castError } from '@owox/internal-helpers';
import {
  describeKeyParameterMisuse,
  type CustomConnectorKeyModel,
} from './custom-connector-credential-fit';

/** What the parser reports about a manifest's keys; a manifest it refuses is a 400. */
export function customConnectorKeyModel(
  manifest: Record<string, unknown>
): CustomConnectorKeyModel {
  try {
    return new Core.ManifestParser().parse(JSON.stringify(manifest)) as CustomConnectorKeyModel;
  } catch (error) {
    throw new BadRequestException(`Invalid manifest: ${castError(error).message}`);
  }
}

/** Refuses a manifest that misuses a key parameter and keys typed beside the selected Credential. */
export function assertCredentialSuppliesKeys(
  model: CustomConnectorKeyModel,
  configuration: Record<string, unknown>
): void {
  const misuse = model.keyParameterMisuse;
  if (misuse.length > 0) {
    throw new BadRequestException(misuse.map(describeKeyParameterMisuse).join('; '));
  }
  const typed = Object.keys(configuration).filter(name => model.keyParameters.includes(name));
  if (typed.length > 0) {
    throw new BadRequestException(
      `Remove ${typed.join(', ')} from the configuration. The selected Credential supplies these keys.`
    );
  }
}
