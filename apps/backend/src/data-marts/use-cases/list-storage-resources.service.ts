import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ListStorageResourcesCommand,
  StorageResourceLevel,
} from '../dto/domain/list-storage-resources.command';
import type { ListStorageResourcesDto } from '../dto/domain/list-storage-resources.dto';
import { DataStorage } from '../entities/data-storage.entity';
import { DataStorageService } from '../services/data-storage.service';
import { AccessDecisionService, Action, EntityType } from '../services/access-decision';
import { DataStorageType } from '../data-storage-types/enums/data-storage-type.enum';
import { DataStorageCredentials } from '../data-storage-types/data-storage-credentials.type';
import { DataStorageCredentialsResolver } from '../data-storage-types/data-storage-credentials-resolver.service';
import { StorageCredentialBindingService } from '../data-storage-types/storage-credential-binding.service';
import { ManagedStorageService } from '../owox-storage/managed-storage.service';
import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';
import { isInvalidGoogleAuthError } from '../data-storage-types/bigquery/services/bigquery-access.validator';
import {
  DATABRICKS_WORKSPACE_HOST_MESSAGE,
  isDatabricksWorkspaceHost,
} from '../data-storage-types/databricks/schemas/databricks-config.schema';
import { StorageResourceBrowserFacade } from '../data-storage-types/facades/storage-resource-browser.facade';

/**
 * Extracts an HTTP status code from GCP SDK / googleapis errors.
 * Both `@google-cloud/*` packages and the googleapis REST client attach a `.code`
 * or `.status` numeric property to the thrown error object.
 */
function extractGcpHttpStatus(error: unknown): number | undefined {
  if (error == null || typeof error !== 'object') return undefined;
  const e = error as Record<string, unknown>;
  // @google-cloud/* packages surface the HTTP status as `code`; googleapis uses `status`.
  const raw = e['code'] ?? e['status'];
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'string') {
    const n = parseInt(raw, 10);
    return isNaN(n) ? undefined : n;
  }
  return undefined;
}

@Injectable()
export class ListStorageResourcesService {
  private readonly logger = new Logger(ListStorageResourcesService.name);

  constructor(
    private readonly dataStorageService: DataStorageService,
    private readonly accessDecisionService: AccessDecisionService,
    private readonly browserFacade: StorageResourceBrowserFacade,
    private readonly storageCredentials: StorageCredentialBindingService,
    private readonly credentialsResolver: DataStorageCredentialsResolver,
    private readonly managedStorages: ManagedStorageService
  ) {}

  async run(command: ListStorageResourcesCommand): Promise<ListStorageResourcesDto> {
    if (command.credentialId && command.isPluginAuth) {
      throw new ForbiddenException('Plugins cannot use a Credential to list Storage resources.');
    }
    if (command.credentialId && command.level === StorageResourceLevel.RESOURCES) {
      throw new BadRequestException(
        'credentialId works only with level=namespaces, level=locations or level=warehouses.'
      );
    }
    if (command.level === StorageResourceLevel.WAREHOUSES) {
      if (command.host && !command.credentialId) {
        throw new BadRequestException('host works only with credentialId.');
      }
      if (command.credentialId && !command.host) {
        throw new BadRequestException('host is required for level=warehouses with credentialId.');
      }
      if (command.host && !isDatabricksWorkspaceHost(command.host)) {
        throw new BadRequestException(DATABRICKS_WORKSPACE_HOST_MESSAGE);
      }
    }
    const storage = await this.dataStorageService.getByProjectIdAndId(
      command.projectIdContext,
      command.storageId
    );

    let credentials: DataStorageCredentials | undefined;
    if (command.credentialId) {
      credentials = await this.resolveSelectedCredential(command, storage);
    } else {
      if (command.userId) {
        const allowed = await this.accessDecisionService.canAccess(
          command.userId,
          command.roles,
          EntityType.STORAGE,
          command.storageId,
          Action.USE,
          command.projectIdContext
        );
        if (!allowed) {
          throw new ForbiddenException('You do not have access to this Storage');
        }
      }

      if (!storage.config) {
        throw new BadRequestException('Configure this Storage before listing resources.');
      }
    }

    try {
      switch (command.level) {
        case StorageResourceLevel.NAMESPACES: {
          const namespaces = await (credentials
            ? this.browserFacade.listNamespaces(storage, credentials)
            : this.browserFacade.listNamespaces(storage));
          return { namespaces };
        }
        case StorageResourceLevel.LOCATIONS: {
          if (!command.namespaceId) {
            throw new BadRequestException('namespaceId is required for level=locations');
          }
          return credentials
            ? await this.browserFacade.listLocations(storage, command.namespaceId, credentials)
            : await this.browserFacade.listLocations(storage, command.namespaceId);
        }
        case StorageResourceLevel.WAREHOUSES: {
          const warehouses = await (credentials
            ? this.browserFacade.listWarehouses(storage, command.host, credentials)
            : this.browserFacade.listWarehouses(storage));
          return { warehouses };
        }
        case StorageResourceLevel.RESOURCES: {
          if (!command.namespaceId) {
            throw new BadRequestException('namespaceId is required for level=resources');
          }
          const resources = await this.browserFacade.listLeafResources(
            storage,
            command.namespaceId,
            command.resourceType
          );
          return { resources };
        }
      }
    } catch (error) {
      if (
        error instanceof BadRequestException ||
        error instanceof ForbiddenException ||
        error instanceof UnauthorizedException ||
        // A Storage that is setting up, or a Credential that needs reconnecting.
        error instanceof BusinessViolationException
      ) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Storage resource listing failed for storage ${command.storageId}: ${message}`
      );

      if (error instanceof Error && error.message.startsWith('Timed out after')) {
        throw new ServiceUnavailableException('Storage API timed out. Please try again later.');
      }

      // GCP returns HTTP 401 / 403 as structured errors; surface them correctly so the client
      // gets a meaningful status code instead of 502 Bad Gateway.
      const gcpStatus = extractGcpHttpStatus(error);
      // A deleted key or a revoked grant arrives as 400 invalid_grant, not as 401.
      if (gcpStatus === 401 || isInvalidGoogleAuthError(error)) {
        throw new HttpException(
          {
            code: 'STORAGE_CREDENTIAL_REJECTED',
            message:
              'Google did not accept this Credential. Reconnect the Google account or replace the Service Account key.',
          },
          HttpStatus.FAILED_DEPENDENCY
        );
      }
      // A typed Project ID that does not exist is an input error, not a provider failure.
      if (gcpStatus === 404 && command.level === StorageResourceLevel.LOCATIONS) {
        throw new BadRequestException('Google did not find this project.');
      }
      if (gcpStatus === 403) {
        throw new ForbiddenException(
          'The storage credentials do not have permission to list resources.'
        );
      }

      throw new BadGatewayException(`Failed to list storage resources: ${message}`);
    }
  }

  private async resolveSelectedCredential(
    command: ListStorageResourcesCommand,
    storage: DataStorage
  ): Promise<DataStorageCredentials> {
    const allowed = await this.accessDecisionService.canAccess(
      command.userId,
      command.roles,
      EntityType.STORAGE,
      command.storageId,
      Action.EDIT,
      command.projectIdContext
    );
    if (!allowed) throw new ForbiddenException('You do not have permission to edit this Storage.');
    if (
      storage.type !== DataStorageType.GOOGLE_BIGQUERY &&
      storage.type !== DataStorageType.AWS_ATHENA &&
      storage.type !== DataStorageType.DATABRICKS
    ) {
      throw new BadRequestException(
        'Only a Google BigQuery, AWS Athena or Databricks Storage can list resources with credentialId.'
      );
    }
    if (await this.managedStorages.findByStorageId(storage.id)) {
      throw new BusinessViolationException(
        "An OWOX Storage's connection and Credential are managed by OWOX and cannot be changed."
      );
    }
    const candidate = await this.storageCredentials.checkStorageBinding({
      projectId: command.projectIdContext,
      userId: command.userId,
      roles: command.roles,
      credentialId: command.credentialId!,
      type: storage.type,
    });
    return this.credentialsResolver.resolveCredential(storage, candidate);
  }
}
