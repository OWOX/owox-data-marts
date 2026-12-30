import { applyDecorators } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiOkResponse,
  ApiOperation,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  OwoxStorageAccessRequestApiDto,
  OwoxStorageAccessResponseApiDto,
} from '../../../dto/presentation/owox-storage-access-api.dto';

export function GetOwoxStorageAccessSpec() {
  return applyDecorators(
    ApiOperation({
      summary: 'Get the users who can manage every OWOX Storage of a project',
      description: 'An unknown project id gets the same answer as a project with no OWOX Storage.',
    }),
    ApiBody({ type: OwoxStorageAccessRequestApiDto }),
    ApiOkResponse({ type: OwoxStorageAccessResponseApiDto }),
    ApiBadRequestResponse({ description: 'Request failed validation' }),
    ApiUnauthorizedResponse({ description: 'Internal service account token is missing or invalid' })
  );
}
