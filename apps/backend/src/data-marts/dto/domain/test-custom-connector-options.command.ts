import type { TestCustomConnectorCredential } from './test-custom-connector.command';

export interface CustomConnectorTestOptionsInput {
  manifest: Record<string, unknown>;
  /** The parameter whose `optionsFrom` list loads. */
  field: string;
  configuration: Record<string, unknown>;
  /** The selective authentication branch, when the configuration names none. */
  selection?: string;
}

/** A builder list of a draft parameter's values; the Credential access check needs the caller. */
export class TestCustomConnectorOptionsCommand {
  constructor(
    public readonly projectId: string,
    public readonly input: CustomConnectorTestOptionsInput,
    public readonly credential?: TestCustomConnectorCredential
  ) {}
}
