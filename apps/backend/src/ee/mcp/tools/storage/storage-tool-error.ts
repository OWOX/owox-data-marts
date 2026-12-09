import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { BusinessViolationException } from '../../../../common/exceptions/business-violation.exception';
import { OWOX_STORAGE_SETTING_UP_CODE } from '../../../../data-marts/facades/mcp-storage-management.facade';
import { logMcpToolError } from '../../observability/log-mcp-tool-error';

const CREDENTIAL_UNAVAILABLE_CODE = 'STORAGE_CREDENTIAL_UNAVAILABLE';
const SAFE_BAD_REQUEST_MESSAGES = new Set([
  'Set the Storage configuration before selecting a Credential.',
  'Configure this Storage before listing resources.',
  'Google did not find this project.',
]);
const SAFE_FORBIDDEN_MESSAGES = new Set([
  'You do not have permission to edit this Storage.',
  'You cannot use this Credential.',
]);
const SAFE_BUSINESS_MESSAGES = new Set([
  "An OWOX Storage's connection and Credential are managed by OWOX and cannot be changed.",
]);

export async function storageToolCall<T>(
  execute: () => Promise<T>,
  operation:
    | 'list'
    | 'get'
    | 'create'
    | 'create_owox_storage'
    | 'update'
    | 'set_access'
    | 'validate'
    | 'list_resources'
    | 'preview_resources'
    | 'delete'
): Promise<T> {
  try {
    return await execute();
  } catch (error) {
    const status = error instanceof HttpException ? error.getStatus() : undefined;
    // A new OWOX Storage: the agent can retry the same call in a minute.
    if (
      error instanceof BusinessViolationException &&
      error.code === OWOX_STORAGE_SETTING_UP_CODE
    ) {
      throw new BadRequestException(error.message);
    }
    if (error instanceof BadRequestException && SAFE_BAD_REQUEST_MESSAGES.has(error.message)) {
      // Rebuild the exception to discard extra fields in its response.
      throw new BadRequestException(error.message);
    }
    if (
      (operation === 'list_resources' || operation === 'preview_resources') &&
      error instanceof BusinessViolationException &&
      error.code === CREDENTIAL_UNAVAILABLE_CODE
    ) {
      throw new BusinessViolationException(error.message);
    }
    if (operation === 'preview_resources') {
      if (
        error instanceof BusinessViolationException &&
        SAFE_BUSINESS_MESSAGES.has(error.message)
      ) {
        throw new BusinessViolationException(error.message);
      }
      if (status === 403 && SAFE_FORBIDDEN_MESSAGES.has((error as HttpException).message)) {
        throw new ForbiddenException((error as HttpException).message);
      }
      if (status === 400 && error instanceof BadRequestException) {
        throw new BadRequestException(error.message);
      }
    }
    if ((operation === 'list_resources' || operation === 'preview_resources') && status === 424) {
      throw new HttpException(
        'Google did not accept this Credential. Ask the user to reconnect the Google account or replace the Service Account key.',
        424
      );
    }
    if (operation === 'list_resources' || operation === 'preview_resources') {
      if (status === 403) {
        throw new ForbiddenException(
          operation === 'preview_resources'
            ? 'The Credential does not have permission to read this resource in the provider.'
            : 'Check your permission to use this Storage and the provider permissions of its Credential.'
        );
      }
      if (status === 404) {
        throw new NotFoundException(
          operation === 'preview_resources'
            ? 'The Storage or selected Credential was not found.'
            : 'The Storage was not found.'
        );
      }
      if (status === 400) {
        throw new BadRequestException(
          'Check the Storage type, namespace, and saved connection before listing resources.'
        );
      }
      logMcpToolError(error, 'Storage resource listing');
      throw new BadGatewayException(
        'Storage resources could not be listed. Check the saved connection and provider permissions.'
      );
    }

    // These use cases report only user-facing rules in a BusinessViolationException.
    if (
      error instanceof BusinessViolationException &&
      (operation === 'delete' ||
        operation === 'create_owox_storage' ||
        SAFE_BUSINESS_MESSAGES.has(error.message))
    ) {
      throw new BusinessViolationException(error.message);
    }
    if (status === 403) {
      throw new ForbiddenException(
        'You do not have permission for this Storage operation or to use its Credential.'
      );
    }
    if (status === 404) {
      throw new NotFoundException('The Storage or selected Credential was not found.');
    }
    if (status === 409) {
      throw new ConflictException('The Storage changed. Read it again before retrying.');
    }
    const message = {
      list: 'Storages could not be listed.',
      get: 'The Storage could not be read.',
      create: 'The Storage could not be created.',
      create_owox_storage: 'OWOX Storage could not be created. Try again later.',
      update: 'The Storage could not be updated. Check its configuration and Credential access.',
      set_access:
        'The Storage access settings could not be updated. Check the owners and Contexts.',
      validate: 'The Storage could not be validated. Check its configuration in OWOX.',
      delete: 'The Storage could not be deleted.',
    }[operation];
    if (status === 400 || error instanceof BusinessViolationException) {
      throw new BadRequestException(message);
    }
    logMcpToolError(error, `Storage ${operation}`);
    throw new InternalServerErrorException(message);
  }
}
