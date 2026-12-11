import { z } from 'zod';
import { MCP_CONNECTORS_FACADE } from '../../../data-marts/facades/mcp-connectors.facade';
import { MCP_DATA_MART_MANAGEMENT_FACADE } from '../../../data-marts/facades/mcp-data-mart-management.facade';
import { MCP_DATA_MART_EXECUTION_FACADE } from '../../../data-marts/facades/mcp-data-mart-execution.facade';
import { MCP_DATA_MART_MODEL_FACADE } from '../../../data-marts/facades/mcp-data-mart-model.facade';
import { MCP_CONTEXTS_FACADE } from '../../../data-marts/facades/mcp-contexts.facade';
import { MCP_CREDENTIALS_FACADE } from '../../../data-marts/credentials/facades/mcp-credentials.facade';
import { MCP_CUSTOM_CONNECTORS_FACADE } from '../../../data-marts/facades/mcp-custom-connectors.facade';
import { MCP_PROJECT_MEMBERS_FACADE } from '../../../data-marts/facades/mcp-project-members.facade';
import { MCP_STORAGE_MANAGEMENT_FACADE } from '../../../data-marts/facades/mcp-storage-management.facade';
jest.mock(
  '../../../common/producer/producer.module.js',
  () => ({
    ProducerModule: function ProducerModule() {
      return undefined;
    },
  }),
  { virtual: true }
);
jest.mock(
  '../../../idp/guards/idp.guard.js',
  () => ({
    IdpGuard: function IdpGuard() {
      return undefined;
    },
  }),
  { virtual: true }
);

import { Test } from '@nestjs/testing';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { McpSdkServerFactory } from '../sdk/mcp-sdk-server.factory';
import { McpConfigService } from '../config/mcp.config';
import { McpToolRegistry } from './mcp-tool.registry';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { AppEditionConfig } from '../../../common/config/app-edition-config.service';
import { PublicOriginService } from '../../../common/config/public-origin.service';
import { DashboardDefinitionService } from '../dashboard/dashboard-definition.service';
import { CommonModule } from '../../../common/common.module';
import { ClsContextService } from '../../../common/logger/cls-context.service';
import { SystemTimeService } from '../../../common/scheduler/services/system-time.service';
import { SEARCH_FACADE } from '../../../common/search/search.facade';
import { MCP_DATA_DESTINATIONS_FACADE } from '../../../data-marts/facades/mcp-data-destinations.facade';
import { MCP_DATA_MARTS_FACADE } from '../../../data-marts/facades/mcp-data-marts.facade';
import { MCP_REPORTS_FACADE } from '../../../data-marts/facades/mcp-reports.facade';
import { MCP_SCHEDULED_TRIGGERS_FACADE } from '../../../data-marts/facades/mcp-scheduled-triggers.facade';
import { DataMartsModule } from '../../../data-marts/data-marts.module';
import { MCP_PROJECT_CONTEXT_FACADE } from '../../../idp/facades/mcp-project-context.facade';
import { IdpModule } from '../../../idp/idp.module';
import { ProjectSettingsModule } from '../../../project-settings/project-settings.module';
import { PROJECT_SETTINGS_FACADE } from '../../../project-settings/facades/project-settings.facade';
import { EeModule } from '../../ee.module';
import { MCP_TOOL_DEFINITIONS, type McpToolDefinition } from './mcp-tool.definition';
import { MCP_TOOL_DEFINITIONS_PROVIDER, MCP_TOOL_PROVIDER_CLASSES } from './mcp-tool.providers';
import { MCP_GUIDE_TOPICS } from '../instructions/mcp-guides';
import { mcpPrompts } from '../instructions/mcp-prompts-and-resources';

const MAX_TOOL_DESCRIPTION_LENGTH = 4000;

describe('MCP tool providers', () => {
  function moduleMetadata<T>(key: string, module: object): T[] {
    return (Reflect.getMetadata(key, module) ?? []) as T[];
  }

  it('keeps the real EeModule import/export boundary wired for MCP tools', () => {
    expect(moduleMetadata(MODULE_METADATA.IMPORTS, EeModule)).toEqual(
      expect.arrayContaining([IdpModule, DataMartsModule, CommonModule, ProjectSettingsModule])
    );
    expect(moduleMetadata(MODULE_METADATA.EXPORTS, DataMartsModule)).toEqual(
      expect.arrayContaining([
        MCP_CONNECTORS_FACADE,
        MCP_DATA_MART_MANAGEMENT_FACADE,
        MCP_DATA_MART_EXECUTION_FACADE,
        MCP_DATA_MART_MODEL_FACADE,
        MCP_CONTEXTS_FACADE,
        MCP_CREDENTIALS_FACADE,
        MCP_CUSTOM_CONNECTORS_FACADE,
        MCP_PROJECT_MEMBERS_FACADE,
        MCP_DATA_MARTS_FACADE,
        MCP_DATA_DESTINATIONS_FACADE,
        MCP_STORAGE_MANAGEMENT_FACADE,
        MCP_REPORTS_FACADE,
        MCP_SCHEDULED_TRIGGERS_FACADE,
      ])
    );
    expect(moduleMetadata(MODULE_METADATA.EXPORTS, IdpModule)).toContain(
      MCP_PROJECT_CONTEXT_FACADE
    );
    expect(moduleMetadata(MODULE_METADATA.EXPORTS, CommonModule)).toEqual(
      expect.arrayContaining([PublicOriginService, AppEditionConfig])
    );
    expect(moduleMetadata(MODULE_METADATA.EXPORTS, ProjectSettingsModule)).toContain(
      PROJECT_SETTINGS_FACADE
    );
  });

  function compileToolsModule(membersFacade: object = {}) {
    return Test.createTestingModule({
      providers: [
        ...MCP_TOOL_PROVIDER_CLASSES,
        MCP_TOOL_DEFINITIONS_PROVIDER,
        { provide: MCP_CONNECTORS_FACADE, useValue: {} },
        { provide: MCP_DATA_MART_MANAGEMENT_FACADE, useValue: {} },
        { provide: MCP_DATA_MART_EXECUTION_FACADE, useValue: {} },
        { provide: MCP_DATA_MART_MODEL_FACADE, useValue: {} },
        { provide: MCP_CONTEXTS_FACADE, useValue: {} },
        { provide: MCP_CREDENTIALS_FACADE, useValue: {} },
        { provide: MCP_CUSTOM_CONNECTORS_FACADE, useValue: {} },
        { provide: MCP_PROJECT_MEMBERS_FACADE, useValue: membersFacade },
        { provide: MCP_DATA_MARTS_FACADE, useValue: {} },
        { provide: MCP_DATA_DESTINATIONS_FACADE, useValue: {} },
        { provide: MCP_STORAGE_MANAGEMENT_FACADE, useValue: { isOwoxStorageEnabled: () => true } },
        { provide: MCP_REPORTS_FACADE, useValue: {} },
        { provide: MCP_SCHEDULED_TRIGGERS_FACADE, useValue: {} },
        { provide: MCP_PROJECT_CONTEXT_FACADE, useValue: {} },
        { provide: PROJECT_SETTINGS_FACADE, useValue: {} },
        { provide: SEARCH_FACADE, useValue: {} },
        { provide: DashboardDefinitionService, useValue: {} },
        {
          provide: PublicOriginService,
          useValue: { getPublicOrigin: () => 'https://app.example.test' },
        },
        { provide: AppEditionConfig, useValue: { getPricingUrl: () => null } },
        {
          provide: SystemTimeService,
          useValue: { now: () => new Date('2026-07-01T10:00:00.000Z') },
        },
        {
          provide: ClsContextService,
          useValue: { get: () => undefined, set: () => {}, update: () => {} },
        },
      ],
    }).compile();
  }

  // Claude Code keeps the first 4,096 characters of a tool description; claude.ai cut one
  // between 4,027 and 4,117, so the limit stays below the longest description it kept.
  it('keeps every tool description within 4,000 characters', async () => {
    const moduleRef = await compileToolsModule();
    try {
      const tooLong = moduleRef
        .get<McpToolDefinition[]>(MCP_TOOL_DEFINITIONS)
        .filter(tool => tool.description.length > MAX_TOOL_DESCRIPTION_LENGTH)
        .map(tool => `${tool.name}: ${tool.description.length}`);

      expect(tooLong).toEqual([]);
    } finally {
      await moduleRef.close();
    }
  });

  // The ChatGPT directory flags a description that compares the plugin with other apps or tells the
  // model to prefer it. Rules about the AI app's own features belong in get_owox_guide, not here.
  it('keeps every tool description free of comparisons with other apps', async () => {
    const moduleRef = await compileToolsModule();
    try {
      const comparing = moduleRef
        .get<McpToolDefinition[]>(MCP_TOOL_DEFINITIONS)
        .filter(tool => /\b(own|other|another) apps?\b/i.test(tool.description))
        .map(tool => tool.name);

      expect(comparing).toEqual([]);
    } finally {
      await moduleRef.close();
    }
  });

  it('gives ChatGPT tool definitions that do not name Claude', async () => {
    const moduleRef = await compileToolsModule();
    try {
      const naming = moduleRef
        .get<McpToolDefinition[]>(MCP_TOOL_DEFINITIONS)
        .filter(tool => tool.chatgpt !== 'hidden')
        .filter(tool => {
          const { description, zodSchema } = tool.chatgptDefinition ?? tool;
          const schema = zodSchema instanceof z.ZodType ? zodSchema : z.object(zodSchema);
          const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });
          return /claude/i.test(description + JSON.stringify(json));
        })
        .map(tool => tool.name);

      expect(naming).toEqual([]);
    } finally {
      await moduleRef.close();
    }
  });

  it('resolves tools through Nest and exposes Context/project setup through the MCP SDK', async () => {
    const membersFacade = {
      listProjectMembers: jest.fn().mockResolvedValue([
        {
          userId: 'member-1',
          email: 'analyst@example.test',
          displayName: 'Analyst',
          role: 'viewer',
          roleScope: 'selected_contexts',
          contextIds: ['context-1'],
        },
      ]),
    };
    const moduleRef = await compileToolsModule(membersFacade);

    try {
      const tools = moduleRef.get<McpToolDefinition[]>(MCP_TOOL_DEFINITIONS);
      const toolNames = tools.map(tool => tool.name);

      expect(toolNames).toEqual(expect.arrayContaining(['run_report', 'get_report_run_status']));

      // A pointer to a guide that does not exist sends the model to a call that fails.
      const pointedTopics = tools.flatMap(tool =>
        [...tool.description.matchAll(/get_owox_guide\(\{topic: "(\w+)"\}\)/g)].map(
          match => match[1]
        )
      );
      expect([...MCP_GUIDE_TOPICS]).toEqual(expect.arrayContaining(pointedTopics));
      expect(pointedTopics).toEqual(expect.arrayContaining([...MCP_GUIDE_TOPICS]));
      // A prompt that names a missing tool sends the model to a call that fails.
      const promptTools = mcpPrompts().flatMap(prompt =>
        [...prompt.text.matchAll(/\b[Cc]all ([a-z]+(?:_[a-z]+)+)/g)].map(match => match[1])
      );
      expect(promptTools).toContain('summarize_data_catalog');
      expect(toolNames).toEqual(expect.arrayContaining(promptTools));
      // claude.ai drops the server instructions, so each deletion and destructive change asks
      // for approval itself. The list fails when a tool is added or renamed without the rule.
      const approvalTools = tools.filter(
        tool => tool.name.startsWith('delete_') || tool.name === 'rotate_destination_secret_key'
      );
      expect(approvalTools.map(tool => tool.name).sort()).toEqual([
        'delete_context',
        'delete_credential',
        'delete_custom_connector',
        'delete_data_mart',
        'delete_data_mart_relationship',
        'delete_data_mart_run_schedule',
        'delete_destination',
        'delete_report',
        'delete_report_run_schedule',
        'delete_storage',
        'rotate_destination_secret_key',
      ]);
      for (const tool of approvalTools) {
        expect(`${tool.name}: ${tool.description}`).toMatch(
          /Get the user's approval before the call\.|Obtain user authorization before deletion\./
        );
      }
      expect(toolNames).toEqual(
        expect.arrayContaining([
          'get_connector_fields',
          'get_connector_specification',
          'list_connectors',
          'preview_connector_field_options',
          'preview_connector_fields',
          'actualize_data_mart_schema',
          'create_data_mart',
          'delete_data_mart',
          'get_data_mart_change_impact',
          'get_data_mart_setup',
          'list_setup_data_marts',
          'publish_data_mart',
          'set_data_mart_contexts',
          'set_data_mart_owners',
          'set_data_mart_sharing',
          'update_data_mart_definition',
          'update_data_mart_description',
          'update_data_mart_icon',
          'update_data_mart_schema',
          'update_data_mart_title',
          'validate_data_mart',
          'cancel_data_mart_run',
          'create_data_mart_run_schedule',
          'delete_data_mart_run_schedule',
          'get_data_mart_run',
          'list_data_mart_run_schedules',
          'list_data_mart_runs',
          'run_data_mart',
          'update_data_mart_run_schedule',
          'create_data_mart_relationship',
          'delete_data_mart_relationship',
          'list_data_mart_relationships',
          'search_joined_fields',
          'preview_data_mart',
          'update_data_mart_blended_fields_config',
          'update_data_mart_relationship',
          'create_context',
          'list_storages',
          'get_storage',
          'create_storage',
          'create_owox_storage',
          'update_storage',
          'set_storage_access',
          'validate_storage_access',
          'list_storage_resources',
          'delete_storage',
          'get_destination',
          'update_destination',
          'set_destination_access',
          'get_destination_impact',
          'delete_destination',
          'rotate_destination_secret_key',
          'list_credential_definitions',
          'list_credentials',
          'get_credential',
          'update_credential',
          'validate_credential',
          'consent_credential_definition',
          'delete_credential',
          'start_credential_setup',
          'get_credential_setup_status',
          'update_context_metadata',
          'get_context_impact',
          'set_context_members',
          'delete_context',
          'list_project_members',
          'get_project_settings',
          'get_owox_guide',
          'update_project_description',
          'list_custom_connectors',
          'get_custom_connector',
          'create_custom_connector',
          'update_custom_connector',
          'get_custom_connector_version',
          'save_custom_connector_draft',
          'test_custom_connector',
          'publish_custom_connector',
          'activate_custom_connector_version',
          'delete_custom_connector',
          'get_custom_connector_specification',
          'get_custom_connector_fields',
        ])
      );
      expect(new Set(toolNames).size).toBe(toolNames.length);
      expect(
        Object.fromEntries(
          tools.filter(tool => tool.requiredRole).map(tool => [tool.name, tool.requiredRole])
        )
      ).toMatchObject({
        create_context: 'admin',
        create_storage: 'editor',
        create_owox_storage: 'editor',
        list_credential_definitions: 'viewer',
        list_credentials: 'viewer',
        get_credential: 'viewer',
        update_credential: 'viewer',
        validate_credential: 'viewer',
        consent_credential_definition: 'viewer',
        delete_credential: 'viewer',
        start_credential_setup: 'viewer',
        get_credential_setup_status: 'viewer',
        update_context_metadata: 'admin',
        get_context_impact: 'admin',
        set_context_members: 'admin',
        delete_context: 'admin',
        list_project_members: 'viewer',
        get_project_settings: 'viewer',
        update_project_description: 'admin',
        search_joined_fields: 'viewer',
      });

      const factory = new McpSdkServerFactory(
        new McpConfigService({ get: () => undefined } as never),
        new McpToolRegistry(tools),
        { wrap: (_name: string, handler: unknown) => handler } as never
      );
      const server = factory.create({
        clientId: 'client-1',
        projectId: 'project-1',
        userId: 'user-1',
        roles: ['admin'],
        scopes: ['mcp:read', 'mcp:write'],
        resource: 'https://mcp.example/mcp',
        authFlow: 'mcp',
      });
      const client = new Client({ name: 'context-project-setup-test', version: '1.0.0' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      try {
        await server.connect(serverTransport);
        await client.connect(clientTransport);
        const catalog = await client.listTools();
        // A ChatGPT-only tool is the one this client does not list.
        expect(new Set(catalog.tools.map(tool => tool.name))).toEqual(
          new Set(tools.filter(tool => tool.chatgpt !== 'only').map(tool => tool.name))
        );
        for (const name of ['update_storage', 'update_credential']) {
          expect(catalog.tools.find(tool => tool.name === name)).toMatchObject({
            annotations: { readOnlyHint: false, destructiveHint: true },
          });
        }
        const result = await client.callTool({ name: 'list_project_members', arguments: {} });
        expect(result.isError).not.toBe(true);
        expect(result.structuredContent).toEqual({
          members: [
            {
              user_id: 'member-1',
              email: 'analyst@example.test',
              display_name: 'Analyst',
              avatar_url: null,
              role: 'viewer',
              role_scope: 'selected_contexts',
              context_ids: ['context-1'],
            },
          ],
        });
        expect(membersFacade.listProjectMembers).toHaveBeenCalledWith('project-1');
      } finally {
        await client.close();
        await server.close();
      }
    } finally {
      await moduleRef.close();
    }
  });
});
