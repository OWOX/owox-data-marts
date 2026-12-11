import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsIn, IsNotEmpty, IsOptional, IsString, ValidateIf } from 'class-validator';
import { StorageResourceLevel } from '../../domain/list-storage-resources.command';

export class ListStorageResourcesQueryDto {
  @ApiProperty({
    enum: StorageResourceLevel,
    description: 'Tree level to load: namespaces | resources | locations | warehouses',
  })
  @IsEnum(StorageResourceLevel)
  level: StorageResourceLevel;

  @ApiPropertyOptional({
    description:
      'Top-level container ID (GCP project, Snowflake database, …). Required for level=resources and level=locations. For AWS Athena with level=locations, it is the Output Bucket.',
    example: 'my-gcp-project',
  })
  @ValidateIf(
    o => o.level === StorageResourceLevel.RESOURCES || o.level === StorageResourceLevel.LOCATIONS
  )
  @IsString()
  @IsNotEmpty()
  namespaceId?: string;

  @ApiPropertyOptional({
    enum: ['TABLE', 'VIEW', 'TABLE_PATTERN'],
    description:
      'Filter leaf resources by type. Only applies to level=resources. ' +
      'TABLE_PATTERN returns wildcard rollups for sharded tables (e.g. `events_*`).',
  })
  @IsOptional()
  @IsIn(['TABLE', 'VIEW', 'TABLE_PATTERN'])
  resourceType?: 'TABLE' | 'VIEW' | 'TABLE_PATTERN';

  @ApiPropertyOptional({
    description:
      'Reusable Credential to list with, before the Storage has a saved config. Only for Google BigQuery, AWS Athena and Databricks.',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  credentialId?: string;

  @ApiPropertyOptional({
    description: 'Only for Databricks with level=warehouses and credentialId: the workspace host.',
    example: 'adb-1234567890123456.7.azuredatabricks.net',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  host?: string;
}
