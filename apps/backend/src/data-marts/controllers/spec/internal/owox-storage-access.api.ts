import { applyDecorators } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import {
  OwoxStorageAccessRequestApiDto,
  OwoxStorageAccessResponseApiDto,
} from '../../../dto/presentation/owox-storage-access-api.dto';

export function GetOwoxStorageAccessSpec() {
  return applyDecorators(
    ApiOperation({ summary: 'Get the users who can manage every OWOX Storage of a project' }),
    ApiBody({ type: OwoxStorageAccessRequestApiDto }),
    ApiOkResponse({ type: OwoxStorageAccessResponseApiDto })
  );
}
