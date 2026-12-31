import { applyDecorators } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam } from '@nestjs/swagger';
import { RelationshipResponseApiDto } from '../../dto/presentation/relationship-response-api.dto';

export function ListRelationshipsByStorageSpec() {
  return applyDecorators(
    ApiOperation({
      summary: 'List the relationships of a data storage whose Data Marts the member can see',
    }),
    ApiParam({ name: 'storageId', description: 'Data storage ID' }),
    ApiOkResponse({
      description: 'List of relationships for the data storage',
      type: [RelationshipResponseApiDto],
    })
  );
}
