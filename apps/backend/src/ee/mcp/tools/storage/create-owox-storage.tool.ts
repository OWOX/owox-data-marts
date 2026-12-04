import { Inject, Injectable } from '@nestjs/common';
import type { McpScope, Role } from '@owox/idp-protocol';
import { z } from 'zod';
import { PublicOriginService } from '../../../../common/config/public-origin.service';
import {
  MCP_STORAGE_MANAGEMENT_FACADE,
  type McpStorageManagementFacade,
} from '../../../../data-marts/facades/mcp-storage-management.facade';
import type { McpAuthContext } from '../../auth/mcp-auth-context';
import { jsonToolResult, type McpToolDefinition, type McpToolResult } from '../mcp-tool.definition';
import { StorageToolMapper } from './storage-tool.mapper';
import { createOwoxStorageOutputSchema, createOwoxStorageSchema } from './storage.schemas';
import { storageToolCall } from './storage-tool-error';

type Input = z.infer<typeof createOwoxStorageSchema>;

// IAM applies the grants of a new storage in seconds to minutes after the create returns.
const NEXT_STEP =
  'OWOX sets up access to the new storage. This usually takes 1 to 5 minutes. Until then, calls that read the storage, such as query_data_mart or update_data_mart_definition for a SQL Data Mart, return a setting-up message: repeat them in a minute. A connector definition saves at once, and connector runs wait until access is ready. Call validate_storage_access to check. Next, to load data, offer a connector Data Mart on this storage (create_data_mart with this storage_id). Create it only when the user agrees.';

@Injectable()
export class CreateOwoxStorageTool implements McpToolDefinition<Input> {
  readonly name = 'create_owox_storage';
  readonly description =
    'Create an OWOX Storage and return its ID and UI URL. OWOX hosts it, so it needs no data warehouse, Credential or configuration. A project can have one OWOX Storage in each location. list_storages returns the free locations in owox_storage_offer. Ask the user which location to use, because it cannot change later. It returns in about 10 seconds. OWOX then sets up access to the storage, which usually takes 1 to 5 minutes; see next_step in the result. Before you create a Storage, call get_owox_guide({topic: "storages_destinations"}).';
  readonly zodSchema = createOwoxStorageSchema;
  readonly outputSchema = createOwoxStorageOutputSchema;
  readonly annotations = {
    title: 'Create OWOX Storage',
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  };
  readonly requiredScopes: McpScope[] = ['mcp:write'];
  readonly requiredRole: Role = 'editor';
  private readonly mapper = new StorageToolMapper();

  constructor(
    @Inject(MCP_STORAGE_MANAGEMENT_FACADE) private readonly storages: McpStorageManagementFacade,
    private readonly publicOriginService: PublicOriginService
  ) {}

  isAvailable(): boolean {
    return this.storages.isOwoxStorageEnabled();
  }

  async handler(input: Input, context: McpAuthContext): Promise<McpToolResult> {
    const parsed = createOwoxStorageSchema.parse(input);
    const storage = await storageToolCall(
      () =>
        this.storages.createOwoxStorage(this.mapper.toActor(context), {
          location: parsed.location,
          ...(parsed.title !== undefined ? { title: parsed.title } : {}),
        }),
      'create_owox_storage'
    );
    return jsonToolResult({
      ...this.mapper.toStorage(
        storage,
        context.projectId,
        this.publicOriginService.getPublicOrigin()
      ),
      access_status: 'setting_up',
      next_step: NEXT_STEP,
    });
  }
}
