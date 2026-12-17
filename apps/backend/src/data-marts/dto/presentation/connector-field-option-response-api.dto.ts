import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ConnectorFieldOptionResponseApiDto {
  @ApiProperty({ example: 'Sheet1', description: 'Value to store in the configuration' })
  value: string;

  @ApiProperty({ example: 'Sheet1', description: 'Human-readable label' })
  label: string;

  @ApiPropertyOptional({
    example: 'https://docs.google.com/spreadsheets/d/1AbC/edit#gid=0',
    description: 'Link that opens this value in the provider, when the source provides one',
  })
  url?: string;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'string' },
    example: { LoginCustomerId: '1234567890' },
    description:
      'Values for other fields of the same configuration. Each key is a field name. The form fills them in when the user picks this option.',
  })
  fills?: Record<string, string>;
}
