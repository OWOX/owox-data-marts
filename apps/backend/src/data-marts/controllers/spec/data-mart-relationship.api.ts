import { applyDecorators } from '@nestjs/common';
import {
  ApiBody,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
} from '@nestjs/swagger';
import { RelationshipResponseApiDto } from '../../dto/presentation/relationship-response-api.dto';
import { RelationshipGraphResponseApiDto } from '../../dto/presentation/relationship-graph-response-api.dto';
import { CreateRelationshipRequestApiDto } from '../../dto/presentation/create-relationship-request-api.dto';
import { UpdateRelationshipRequestApiDto } from '../../dto/presentation/update-relationship-request-api.dto';

export function CreateRelationshipSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Create a new relationship for a data mart' }),
    ApiParam({ name: 'dataMartId', description: 'Source data mart ID' }),
    ApiBody({ type: CreateRelationshipRequestApiDto }),
    ApiCreatedResponse({
      description: 'The relationship has been successfully created.',
      type: RelationshipResponseApiDto,
    })
  );
}

export function GetRelationshipGraphSpec() {
  return applyDecorators(
    ApiOperation({
      summary:
        'Get the relationship graph rooted at this data mart, or one level of it in lazy mode',
    }),
    ApiParam({ name: 'dataMartId', description: 'Root data mart ID' }),
    ApiQuery({
      name: 'lazy',
      required: false,
      schema: { type: 'boolean', default: false },
      description:
        'Opt in to lazy mode. On a large relationship graph the response holds only the nodes one level below path and sets joinPathMode to lazy; without it such a graph is rejected with TOO_MANY_JOIN_PATHS.',
    }),
    ApiQuery({
      name: 'path',
      required: false,
      description:
        'Alias path of the parent node: the response holds only the nodes one level below it, in both modes. Empty for the root level when joinPathMode is lazy, otherwise for the whole graph. An unknown path gives 404.',
    }),
    ApiOkResponse({
      description: 'Flat list of relationship nodes with aliasPath, depth, cycle and blocked flags',
      type: RelationshipGraphResponseApiDto,
    })
  );
}

export function UpdateRelationshipSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Update an existing relationship' }),
    ApiParam({ name: 'dataMartId', description: 'Source data mart ID' }),
    ApiParam({ name: 'id', description: 'Relationship ID' }),
    ApiBody({ type: UpdateRelationshipRequestApiDto }),
    ApiOkResponse({
      description: 'The relationship has been successfully updated.',
      type: RelationshipResponseApiDto,
    })
  );
}

export function DeleteRelationshipSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Delete a relationship' }),
    ApiParam({ name: 'dataMartId', description: 'Source data mart ID' }),
    ApiParam({ name: 'id', description: 'Relationship ID' }),
    ApiNoContentResponse({
      description: 'The relationship has been successfully deleted.',
    })
  );
}
