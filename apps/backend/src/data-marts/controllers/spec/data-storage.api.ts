import { applyDecorators } from '@nestjs/common';
import {
  ApiBody,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
} from '@nestjs/swagger';
import { CreateDataStorageApiDto } from '../../dto/presentation/create-data-storage-api.dto';
import { CreateOwoxStorageApiDto } from '../../dto/presentation/create-owox-storage-api.dto';
import { DataStorageAccessValidationResponseApiDto } from '../../dto/presentation/data-storage-access-validation-response-api.dto';
import { DataStorageListResponseApiDto } from '../../dto/presentation/data-storage-list-response-api.dto';
import { DataStorageResponseApiDto } from '../../dto/presentation/data-storage-response-api.dto';
import { DataStorageByTypeResponseApiDto } from '../../dto/presentation/data-storage-by-type-response-api.dto';
import { UpdateDataStorageApiDto } from '../../dto/presentation/update-data-storage-api.dto';
import { UpdateStorageAvailabilityApiDto } from '../../dto/presentation/update-availability-api.dto';
import { DataStorageType } from '../../data-storage-types/enums/data-storage-type.enum';
import { OwnerFilter } from '../../enums/owner-filter.enum';
import { ListStorageResourcesResponseDto } from '../../dto/presentation/storage-resources/list-storage-resources-response.dto';
import { OwoxStorageUsageResponseApiDto } from '../../dto/presentation/owox-storage-usage-response-api.dto';
import { StorageResourceLevel } from '../../dto/domain/list-storage-resources.command';

export function ListDataStoragesByTypeSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'List Data Storages by type (for credential copy)' }),
    ApiParam({ name: 'type', description: 'Data Storage type', enum: DataStorageType }),
    ApiOkResponse({ type: [DataStorageByTypeResponseApiDto] })
  );
}

export function CreateDataStorageSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Create a new Data Storage' }),
    ApiBody({ type: CreateDataStorageApiDto }),
    ApiResponse({ status: 201, type: DataStorageResponseApiDto })
  );
}

export function CreateOwoxStorageSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Create an OWOX Storage' }),
    ApiBody({ type: CreateOwoxStorageApiDto }),
    ApiResponse({ status: 201, type: DataStorageResponseApiDto }),
    ApiResponse({
      status: 400,
      description: 'OWOX Storage is not available, or the project already has one in this location',
    }),
    ApiResponse({ status: 403, description: 'A plugin-authenticated request' })
  );
}

export function UpdateDataStorageSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Update Data Storage by ID' }),
    ApiParam({ name: 'id', description: 'Data Storage ID' }),
    ApiBody({ type: UpdateDataStorageApiDto }),
    ApiOkResponse({ type: DataStorageResponseApiDto }),
    ApiResponse({
      status: 400,
      description:
        'Invalid config or failed access check; reusableCredentialId is null, sent with credentials, credentialId or sourceStorageId, or names a Credential that does not fit the Storage type or is disabled; or the request sends only those old fields',
    }),
    ApiResponse({
      status: 403,
      description:
        'No EDIT on the Storage, no USE on the Credential, or a plugin-authenticated request that sends reusableCredentialId or changes the connection target',
    }),
    ApiResponse({ status: 404, description: 'Storage or Credential not found' })
  );
}

export function GetDataStorageSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Get a Data Storage by ID' }),
    ApiParam({ name: 'id', description: 'Data Storage ID' }),
    ApiOkResponse({ type: DataStorageResponseApiDto })
  );
}

export function ListDataStoragesSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Get all Data Storages' }),
    ApiQuery({
      name: 'ownerFilter',
      required: false,
      enum: OwnerFilter,
      example: OwnerFilter.HAS_OWNERS,
      description: 'Filter Data Storages by whether they have owners',
    }),
    ApiOkResponse({ type: [DataStorageListResponseApiDto] })
  );
}

export function DeleteDataStorageSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Delete Data Storage by ID' }),
    ApiParam({ name: 'id', description: 'Data Storage ID' }),
    ApiOkResponse({ description: 'Data Storage successfully deleted' })
  );
}

export function GetOwoxStorageUsageSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Get OWOX Storage usage and its tables' }),
    ApiParam({ name: 'id', description: 'Data Storage ID' }),
    ApiQuery({
      name: 'fresh',
      required: false,
      schema: { type: 'boolean', default: false },
      description: 'Read the table list again instead of the list cached for up to 60 seconds.',
    }),
    ApiOkResponse({ type: OwoxStorageUsageResponseApiDto })
  );
}

export function DeleteOwoxStorageTableSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Delete a table of an OWOX Storage' }),
    ApiParam({ name: 'id', description: 'Data Storage ID' }),
    ApiParam({ name: 'tableName', description: 'Table name as listed in the OWOX Storage' }),
    ApiNoContentResponse({ description: 'Table successfully deleted' })
  );
}

export function RestoreOwoxStorageSpec() {
  return applyDecorators(
    ApiOperation({
      summary: 'Restore a deleted OWOX Storage under its old names, without its data',
    }),
    ApiParam({ name: 'id', description: 'Data Storage ID' }),
    ApiNoContentResponse({ description: 'OWOX Storage restored, or it was not deleted' })
  );
}

export function ValidateDataStorageAccessSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Validate Data Storage access' }),
    ApiParam({ name: 'id', type: String }),
    ApiOkResponse({ type: DataStorageAccessValidationResponseApiDto })
  );
}

export function ListStorageResourcesSpec() {
  return applyDecorators(
    ApiOperation({
      summary:
        'List storage resources (namespaces, locations / leaf resources, warehouses) for a storage',
    }),
    ApiParam({ name: 'id', description: 'Data Storage ID' }),
    ApiQuery({
      name: 'level',
      enum: StorageResourceLevel,
      description: 'Tree level to load: namespaces | locations | resources | warehouses',
    }),
    ApiQuery({
      name: 'namespaceId',
      required: false,
      description:
        'Top-level container ID (GCP project, Snowflake database, …). Required for level=locations and level=resources. For AWS Athena with level=locations, it is the Output Bucket.',
    }),
    ApiQuery({
      name: 'resourceType',
      required: false,
      enum: ['TABLE', 'VIEW'],
      description: 'Filter leaf resources by type. Only applies to level=resources.',
    }),
    ApiOkResponse({ type: ListStorageResourcesResponseDto }),
    ApiResponse({
      status: 400,
      description:
        'Resource browsing not supported for this storage type, or required params missing',
    }),
    ApiResponse({ status: 403, description: 'No access to this Storage' }),
    ApiResponse({ status: 424, description: 'Google did not accept the Credential' })
  );
}

export function UpdateStorageAvailabilitySpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Update Data Storage availability' }),
    ApiParam({ name: 'id', description: 'Data Storage ID' }),
    ApiBody({ type: UpdateStorageAvailabilityApiDto }),
    ApiNoContentResponse({ description: 'Data Storage availability updated' })
  );
}
