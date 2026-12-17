import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength, Min } from 'class-validator';

export class ConnectorFieldOptionsPreviewRequestApiDto {
  @ApiProperty({
    example: 'SheetName',
    maxLength: 128,
    description: 'Configuration field declared with the DYNAMIC_OPTIONS attribute.',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  field: string;

  @ApiProperty({
    type: Object,
    description:
      'Connector source configuration. Only the fields listed in optionsDependsOn of the requested field have to be filled.',
  })
  @IsObject()
  configuration: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      'Data Mart whose saved configuration is previewed; lets its editors preview with the Credential bound to that configuration.',
  })
  @IsOptional()
  @IsString()
  dataMartId?: string;

  @ApiPropertyOptional({
    example: 2,
    minimum: 1,
    description:
      'Version of a custom connector to read the list from. Without it, the list reads the version that dataMartId pins, else the active version.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  version?: number;
}
