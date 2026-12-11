import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class StorageNamespaceNodeDto {
  @ApiProperty({
    description: 'Namespace identifier (e.g. GCP project ID, Snowflake database name)',
    example: 'my-gcp-project',
  })
  id: string;

  @ApiPropertyOptional({
    description: 'Human-friendly name when different from id',
    example: 'My GCP Project',
  })
  label?: string;

  @ApiPropertyOptional({
    description: 'Name shown instead of the id. Fully qualified names keep the id.',
    example: 'OWOX Storage',
  })
  displayName?: string;

  @ApiPropertyOptional({
    description: 'Set when the id comes from the Service Account key, not from a project listing.',
    enum: ['service_account_key'],
  })
  source?: 'service_account_key';
}

export class StorageLocationCountDto {
  @ApiProperty({ description: 'Dataset location', example: 'EU' })
  location: string;

  @ApiProperty({ description: 'Number of datasets in this location', example: 12 })
  datasetCount: number;
}

export class StorageResourceLeafDto {
  @ApiProperty({ description: 'Resource identifier (table or view name)', example: 'orders' })
  id: string;

  @ApiProperty({
    description: 'Parent group identifier (dataset, schema, …)',
    example: 'analytics_prod',
  })
  groupId: string;

  @ApiProperty({ description: 'Resource type', enum: ['TABLE', 'VIEW'] })
  type: 'TABLE' | 'VIEW';

  @ApiProperty({
    description: 'Fully qualified name ready to use in a Data Mart definition',
    example: 'my-gcp-project.analytics_prod.orders',
  })
  fullyQualifiedName: string;

  @ApiPropertyOptional({
    description: "Where the resource's data lives, e.g. a BigQuery dataset location",
    example: 'EU',
  })
  location?: string;

  @ApiPropertyOptional({
    description:
      'True when the resource lives in a different location than the one the storage runs ' +
      'queries in, so a data mart on this storage cannot read it. Omitted when either ' +
      'location is unknown.',
  })
  locationMismatch?: boolean;
}

export class StorageWarehouseDto {
  @ApiProperty({ description: 'Warehouse ID', example: 'abc123def456' })
  id: string;

  @ApiProperty({ description: 'Warehouse name', example: 'Starter Warehouse' })
  name: string;

  @ApiProperty({
    description: 'HTTP path to connect with',
    example: '/sql/1.0/warehouses/abc123def456',
  })
  httpPath: string;
}

export class ListStorageResourcesResponseDto {
  @ApiPropertyOptional({ type: [StorageNamespaceNodeDto] })
  namespaces?: StorageNamespaceNodeDto[];

  @ApiPropertyOptional({ type: [StorageResourceLeafDto] })
  resources?: StorageResourceLeafDto[];

  @ApiPropertyOptional({
    type: [StorageLocationCountDto],
    description: 'Dataset counts per location, the most common first. Only for level=locations.',
  })
  locations?: StorageLocationCountDto[];

  @ApiPropertyOptional({
    description: 'The dominant location, when nearly all datasets with a location share it.',
    example: 'EU',
  })
  suggestedLocation?: string;

  @ApiPropertyOptional({
    type: [StorageWarehouseDto],
    description: 'SQL warehouses. Only for level=warehouses.',
  })
  warehouses?: StorageWarehouseDto[];
}
