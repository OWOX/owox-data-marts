import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import type { CustomConnectorVersionStateDto } from '../domain/custom-connector.dto';
import { CustomConnectorFieldApiDto } from '../../credentials/dto/credential-api.dto';
import { ConnectorDefinitionVersionStatus } from '../../entities/connector-definition-version.entity';
import { ConnectorFieldOptionResponseApiDto } from './connector-field-option-response-api.dto';

/**
 * Response payloads of ConnectorDefinitionController.
 *
 * These classes exist to give the custom-connector wire shape a name the compiler can
 * check: every handler used to return an anonymous object literal, so a renamed or
 * dropped field changed the payload without failing a single build. The builder UI
 * (apps/web/src/features/connector-builder) mirrors these shapes by hand, and its copy
 * has no compile-time link back here — the schema assertions in
 * connector-definition.controller.openapi.spec.ts are what turns a drift into a failure.
 *
 * They document what the handlers already return; nothing here reshapes a response.
 */

export class CustomConnectorListItemResponseApiDto {
  @ApiProperty({ example: '9cabc24e-1234-4a5a-8b12-abcdef123456' })
  id: string;

  @ApiProperty({ example: 'MyCustomApi' })
  name: string;

  @ApiProperty({ example: 'My Custom API' })
  title: string;

  @ApiProperty({ type: String, example: 'Reads orders from our internal API', nullable: true })
  description: string | null;

  @ApiProperty({ type: String, example: 'base64-encoded-logo', nullable: true })
  logo: string | null;

  @ApiProperty({ type: String, example: 'https://docs.example.com/my-api', nullable: true })
  docUrl: string | null;

  @ApiProperty({
    type: String,
    example: '0f1e2d3c-4b5a-4c6d-8e9f-0a1b2c3d4e5f',
    nullable: true,
    description: 'Id of the version currently served to runs. Null until something is published.',
  })
  activeVersionId: string | null;

  @ApiProperty({
    type: 'integer',
    example: 1,
    minimum: 1,
    nullable: true,
    description: 'Version number behind activeVersionId, resolved for display.',
  })
  activeVersion: number | null;
}

export class CustomConnectorVersionStateResponseApiDto {
  @ApiProperty({ type: 'integer', example: 1, minimum: 1 })
  version: number;

  @ApiProperty({
    enum: ConnectorDefinitionVersionStatus,
    example: ConnectorDefinitionVersionStatus.DRAFT,
  })
  status: CustomConnectorVersionStateDto['status'];
}

export class CustomConnectorVersionSummaryResponseApiDto extends CustomConnectorVersionStateResponseApiDto {
  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2024-01-02T15:30:00.000Z',
    nullable: true,
    description: 'Null while the version is still a draft.',
  })
  publishedAt: Date | null;
}

export class CustomConnectorDetailResponseApiDto extends CustomConnectorListItemResponseApiDto {
  @ApiProperty({
    type: [CustomConnectorVersionSummaryResponseApiDto],
    description: 'Every version of this connector, oldest first.',
  })
  versions: CustomConnectorVersionSummaryResponseApiDto[];
}

export class CreateCustomConnectorResponseApiDto {
  @ApiProperty({ example: '9cabc24e-1234-4a5a-8b12-abcdef123456' })
  id: string;

  @ApiProperty({ example: 'MyCustomApi' })
  name: string;

  @ApiProperty({ example: 'My Custom API' })
  title: string;
}

export class CustomConnectorVersionResponseApiDto extends CustomConnectorVersionStateResponseApiDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'The manifest stored for this version.',
  })
  manifest: Record<string, unknown>;
}

export class StoppingDataMartApiDto {
  @ApiProperty({ type: String, example: '0f1e2d3c-4b5a-4c6d-8e9f-0a1b2c3d4e5f' })
  id: string;

  @ApiProperty({ type: String, example: 'Sales' })
  title: string;
}

export class PublishCustomConnectorResponseApiDto extends CustomConnectorVersionStateResponseApiDto {
  /**
   * Optional because the handler forwards the stored column verbatim rather than
   * defaulting it, so the key is absent when the column carries no value.
   */
  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2024-01-02T15:30:00.000Z',
    required: false,
    nullable: true,
  })
  publishedAt?: Date | null;

  /**
   * What publishing found wrong with the manifest but did not refuse it for — chiefly
   * parameters that will hold a credential in plain text because nothing could mark them
   * SECRET.
   *
   * These used to reach the backend log only, which is not a surface the author has: on
   * managed cloud they cannot read it, and since nothing here refuses a risky manifest, the
   * warning IS the mitigation. Required and possibly empty rather than optional, so a client
   * can tell "this publish had nothing to report" from "this response has no warnings field".
   */
  @ApiProperty({
    type: [String],
    example: [
      'Connector \'MyCustomApi\' v3: "authentication" references undeclared parameter(s) Token.',
    ],
  })
  warnings: string[];

  @ApiProperty({ type: [StoppingDataMartApiDto] })
  stoppingDataMarts: StoppingDataMartApiDto[];

  @ApiProperty({ type: 'integer', example: 0, minimum: 0 })
  hiddenStoppingCount: number;
}

export class ActivateCustomConnectorVersionResponseApiDto {
  @ApiProperty({ type: String, example: '0f1e2d3c-4b5a-4c6d-8e9f-0a1b2c3d4e5f', nullable: true })
  activeVersionId: string | null;

  @ApiProperty({ type: 'integer', example: 2, minimum: 1 })
  activeVersion: number;

  @ApiProperty({ type: [StoppingDataMartApiDto] })
  stoppingDataMarts: StoppingDataMartApiDto[];

  @ApiProperty({ type: 'integer', example: 0, minimum: 0 })
  hiddenStoppingCount: number;
}

export class DeleteCustomConnectorResponseApiDto {
  @ApiProperty({ example: true })
  success: boolean;
}

export class ConnectorTestResultResponseApiDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    description: 'Records the node produced, capped by the request maxRows.',
  })
  rows: Record<string, unknown>[];

  @ApiProperty({ type: [String] })
  logs: string[];

  @ApiProperty({ type: String, example: null, nullable: true })
  error: string | null;

  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    description: 'Raw upstream records captured for field discovery, before record selection.',
  })
  sample: Record<string, unknown>[];
}

export class ConnectorTestOptionsResponseApiDto {
  @ApiProperty({ type: [ConnectorFieldOptionResponseApiDto] })
  options: ConnectorFieldOptionResponseApiDto[];

  @ApiProperty({
    description: 'True when the list stopped at its cap and holds only the first values.',
  })
  truncated: boolean;

  @ApiProperty({
    type: 'integer',
    description:
      'The number of values the list left out: empty, longer than 200 characters, or holding a comma or a Credential value. Copies are not counted.',
  })
  dropped: number;
}

export class FittingCustomConnectorCredentialRefusalApiDto {
  @ApiProperty({ enum: ['unfit', 'misuse', 'secret'] })
  reason: 'unfit' | 'misuse' | 'secret';

  @ApiProperty({ description: 'Copy the UI can show.' })
  message: string;
}

export class FittingCustomConnectorCredentialResponseApiDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ type: [String] })
  hosts: string[];

  @ApiProperty({ type: [String], description: 'Parameter names the Credential holds values for.' })
  fieldKeys: string[];

  @ApiProperty({
    type: FittingCustomConnectorCredentialRefusalApiDto,
    nullable: true,
    description: 'Why the Credential cannot be chosen for the manifest; null when it fits.',
  })
  refusal: FittingCustomConnectorCredentialRefusalApiDto | null;
}

export class CustomConnectorRequirementFieldResponseApiDto extends OmitType(
  CustomConnectorFieldApiDto,
  ['required'] as const
) {
  @ApiProperty({ description: 'False for an optional key parameter, which may be left out.' })
  required: boolean;
}

export class CustomConnectorCredentialRequirementResponseApiDto {
  @ApiProperty({ type: [String], description: 'Bare hostnames a fitting Credential must allow.' })
  hosts: string[];

  @ApiProperty({
    type: [String],
    description: 'The hosts that the connector calls over plain HTTP, without encryption.',
  })
  plainHttpHosts: string[];

  @ApiProperty({
    type: [CustomConnectorRequirementFieldResponseApiDto],
    description:
      'The key parameters of the selection, generated ones aside; empty until a selective branch is picked.',
  })
  fieldList: CustomConnectorRequirementFieldResponseApiDto[];

  @ApiProperty({
    type: [String],
    description:
      'Every key parameter of every branch; a configuration never holds a value for one.',
  })
  keyParameters: string[];

  @ApiPropertyOptional({ description: 'The parameter that picks a selective branch.' })
  selectionParameter?: string;

  @ApiProperty({
    type: [String],
    description:
      'The run error for each key parameter the manifest uses where no request is built; no Credential fits while any is listed.',
  })
  misuse: string[];
}

export class CustomConnectorSummaryResponseApiDto {
  @ApiProperty({ example: '9cabc24e-1234-4a5a-8b12-abcdef123456' })
  id: string;

  @ApiProperty({ example: 'MyCustomApi' })
  name: string;

  @ApiProperty({ example: 'My Custom API' })
  title: string;

  @ApiProperty({ type: String, example: 'base64-encoded-logo', nullable: true })
  logo: string | null;

  @ApiProperty({ type: [String], example: ['api.example.com'] })
  hosts: string[];
}
