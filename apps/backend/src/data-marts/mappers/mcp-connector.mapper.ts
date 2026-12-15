import { Injectable } from '@nestjs/common';
import type { ConnectorDefinition } from '../connector-types/connector-definition';
import type { ConnectorSpecification } from '../connector-types/connector-specification';
import type { ConnectorSpecificationItemDto } from '../dto/domain/connector-specification.dto';
import type { ConnectorFieldsSchema } from '../connector-types/connector-fields-schema';
import type { ConnectorFieldOptions } from '../connector-types/connector-field-options';
import { ConnectorMapper } from './connector.mapper';

const MAX_MCP_OPTIONS = 300;

@Injectable()
export class McpConnectorMapper {
  constructor(private readonly mapper: ConnectorMapper) {}

  toConnectors(connectors: ConnectorDefinition[]) {
    return connectors.map(connector => ({
      name: connector.name,
      title: connector.title,
      description: connector.description,
      docUrl: connector.docUrl,
    }));
  }

  toSpecification(specification: ConnectorSpecification) {
    return this.mapper.toSpecificationDto(specification).map(field => ({
      ...this.withoutSecretValues(field),
      oneOf: field.oneOf?.map(variant => ({
        label: variant.label,
        value: variant.value,
        requiredType: variant.requiredType,
        attributes: variant.attributes,
        items: Object.fromEntries(
          Object.entries(variant.items).map(([key, item]) => [
            key,
            this.withoutSecretValues(item, variant.attributes?.includes('SECRET')),
          ])
        ),
      })),
    }));
  }

  toFields(fields: ConnectorFieldsSchema) {
    return this.mapper.toFieldsDto(fields);
  }

  /**
   * The search runs before the cap, so a member can reach an option past the first 300.
   * After a search, truncated says only that more than 300 options matched.
   */
  toFieldOptions(options: ConnectorFieldOptions, truncated: boolean, search?: string) {
    const text = search?.toLowerCase();
    const found = text
      ? options.filter(
          option =>
            option.label.toLowerCase().includes(text) || option.value.toLowerCase().includes(text)
        )
      : options;
    return {
      options: found.slice(0, MAX_MCP_OPTIONS).map(({ value, label, fills }) => ({
        value,
        label,
        ...(fills ? { fills } : {}),
      })),
      truncated: (!text && truncated) || found.length > MAX_MCP_OPTIONS,
    };
  }

  private withoutSecretValues(
    field: ConnectorSpecificationItemDto,
    inheritedSecret = false
  ): ConnectorSpecificationItemDto {
    if (!inheritedSecret && !field.attributes?.includes('SECRET')) return field;
    const { default: _default, options: _options, placeholder: _placeholder, ...metadata } = field;
    return metadata;
  }
}
