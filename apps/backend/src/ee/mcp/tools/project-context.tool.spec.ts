import { z } from 'zod';
import type { McpAuthContext } from '../auth/mcp-auth-context';
import type { McpProjectContextFacade } from '../../../idp/facades/mcp-project-context.facade';
import type { ProjectSettingsFacade } from '../../../project-settings/facades/project-settings.facade';
import type { McpDataMartsFacade } from '../../../data-marts/facades/mcp-data-marts.facade';
import type { PublicOriginService } from '../../../common/config/public-origin.service';
import { GetProjectContextTool } from './project-context.tool';

describe('GetProjectContextTool', () => {
  const context: McpAuthContext = {
    clientId: 'mcp-client-1',
    userId: 'user-1',
    projectId: 'project-1',
    roles: ['viewer'],
    resource: 'https://mcp.owox.com/mcp',
    scopes: ['mcp:read'],
    authFlow: 'mcp',
  };
  // A project with a published Data Mart, so that these tests get no getting_started.
  const dataMarts = {
    listDataMarts: jest.fn().mockResolvedValue({ dataMarts: [{ id: 'dm-1', title: 'Orders' }] }),
  } as unknown as jest.Mocked<McpDataMartsFacade>;
  const publicOrigin = {
    getPublicOrigin: () => 'https://app.owox.com',
  } as unknown as jest.Mocked<PublicOriginService>;

  it('returns current MCP project context and switching guidance', async () => {
    const projectContext = {
      getProjectContext: jest.fn().mockResolvedValue({
        project: {
          id: 'project-1',
          title: 'Main Project',
          status: 'active',
          roles: ['admin'],
          createdAt: '2026-06-01 12:30:45',
        },
      }),
    } as unknown as jest.Mocked<McpProjectContextFacade>;
    const projectSettings = {
      getDescription: jest.fn().mockResolvedValue('Revenue means net revenue after refunds.'),
    } as unknown as jest.Mocked<ProjectSettingsFacade>;
    const tool = new GetProjectContextTool(
      projectContext,
      projectSettings,
      dataMarts,
      publicOrigin
    );

    await expect(tool.handler({}, context)).resolves.toEqual({
      structuredContent: {
        current_project: {
          id: 'project-1',
          title: 'Main Project',
          description: 'Revenue means net revenue after refunds.',
          status: 'active',
          roles: ['admin'],
          created_at: '2026-06-01 12:30:45',
        },
        project_switching:
          'To use another OWOX project, disconnect and reconnect this MCP server, then sign in again and choose the desired project during OWOX authorization.',
      },
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              current_project: {
                id: 'project-1',
                title: 'Main Project',
                description: 'Revenue means net revenue after refunds.',
                status: 'active',
                roles: ['admin'],
                created_at: '2026-06-01 12:30:45',
              },
              project_switching:
                'To use another OWOX project, disconnect and reconnect this MCP server, then sign in again and choose the desired project during OWOX authorization.',
            },
            null,
            2
          ),
        },
      ],
    });
    expect(projectContext.getProjectContext).toHaveBeenCalledWith({
      userId: 'user-1',
      projectId: 'project-1',
      roles: ['viewer'],
    });
    expect(projectSettings.getDescription).toHaveBeenCalledWith(context.projectId);
  });

  it('returns a 10,000-character project description without truncation', async () => {
    const description = `START:${'x'.repeat(9_990)}:END`;
    const projectContext = {
      getProjectContext: jest.fn().mockResolvedValue({
        project: {
          id: 'project-1',
          title: 'Main Project',
          status: 'active',
          roles: ['admin'],
          createdAt: '2026-06-01 12:30:45',
        },
      }),
    } as unknown as jest.Mocked<McpProjectContextFacade>;
    const projectSettings = {
      getDescription: jest.fn().mockResolvedValue(description),
    } as unknown as jest.Mocked<ProjectSettingsFacade>;
    const tool = new GetProjectContextTool(
      projectContext,
      projectSettings,
      dataMarts,
      publicOrigin
    );

    const result = await tool.handler({}, context);
    const structuredContent = result.structuredContent as {
      current_project: { description: string | null };
    };
    const textContent = result.content[0];

    expect(description).toHaveLength(10_000);
    expect(structuredContent.current_project.description).toBe(description);
    expect(textContent.type).toBe('text');
    if (textContent.type !== 'text') {
      throw new Error('Expected JSON text content');
    }
    expect(JSON.parse(textContent.text)).toMatchObject({
      current_project: { description },
    });
  });

  it('returns null when no project description is configured', async () => {
    const projectContext = {
      getProjectContext: jest.fn().mockResolvedValue({
        project: {
          id: 'project-1',
          title: 'Main Project',
          status: null,
          roles: ['viewer'],
          createdAt: null,
        },
      }),
    } as unknown as jest.Mocked<McpProjectContextFacade>;
    const projectSettings = {
      getDescription: jest.fn().mockResolvedValue(null),
    } as unknown as jest.Mocked<ProjectSettingsFacade>;
    const tool = new GetProjectContextTool(
      projectContext,
      projectSettings,
      dataMarts,
      publicOrigin
    );

    const result = await tool.handler({}, context);
    const structuredContent = result.structuredContent as {
      current_project: { description: string | null };
    };

    expect(structuredContent.current_project.description).toBeNull();
  });

  it('returns project context with a null description when loading the description fails', async () => {
    const projectContext = {
      getProjectContext: jest.fn().mockResolvedValue({
        project: {
          id: 'project-1',
          title: 'Main Project',
          status: 'active',
          roles: ['admin'],
          createdAt: '2026-06-01 12:30:45',
        },
      }),
    } as unknown as jest.Mocked<McpProjectContextFacade>;
    const projectSettings = {
      getDescription: jest.fn().mockRejectedValue(new Error('Project settings unavailable')),
    } as unknown as jest.Mocked<ProjectSettingsFacade>;
    const tool = new GetProjectContextTool(
      projectContext,
      projectSettings,
      dataMarts,
      publicOrigin
    );

    const result = await tool.handler({}, context);

    expect(result.structuredContent).toMatchObject({
      current_project: {
        id: 'project-1',
        title: 'Main Project',
        description: null,
        status: 'active',
        roles: ['admin'],
        created_at: '2026-06-01 12:30:45',
      },
    });
  });

  it('rejects explicit project_id input', () => {
    const tool = new GetProjectContextTool(
      {} as McpProjectContextFacade,
      {} as ProjectSettingsFacade,
      dataMarts,
      publicOrigin
    );

    expect(() => tool.parseInput({ project_id: 'project-2' })).toThrow();
  });

  it('describes when to use it and how to explain project switching', () => {
    const tool = new GetProjectContextTool(
      {} as McpProjectContextFacade,
      {} as ProjectSettingsFacade,
      dataMarts,
      publicOrigin
    );

    expect(tool).toMatchObject({
      name: 'get_project_context',
      requiredScopes: ['mcp:read'],
      outputSchema: expect.objectContaining({
        current_project: expect.any(Object),
        project_switching: expect.any(Object),
      }),
      annotations: {
        title: 'Get Project Context',
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    });
    expect(tool.description).toContain('current OWOX project');
    expect(tool.description).toContain('complete admin-maintained project description');
    expect(tool.description).toContain('before the first project-specific operation');
    expect(tool.description).toContain('disconnect and reconnect');
    expect(tool.description).toContain('choose the desired project');
  });

  describe('a project without a published Data Mart', () => {
    const projectContext = {
      getProjectContext: jest.fn().mockResolvedValue({
        project: { id: 'project-1', title: 'New', status: 'active', roles: ['admin'] },
      }),
    } as unknown as jest.Mocked<McpProjectContextFacade>;
    const projectSettings = {
      getDescription: jest.fn().mockResolvedValue(null),
    } as unknown as jest.Mocked<ProjectSettingsFacade>;
    const writer: McpAuthContext = {
      ...context,
      roles: ['admin'],
      scopes: ['mcp:read', 'mcp:write'],
    };

    // The first call of a conversation must tell the agent that the project is empty.
    it('returns getting_started so that the agent knows the project is empty', async () => {
      const empty = {
        listDataMarts: jest.fn().mockResolvedValue({ dataMarts: [] }),
      } as unknown as jest.Mocked<McpDataMartsFacade>;
      const tool = new GetProjectContextTool(projectContext, projectSettings, empty, publicOrigin);

      const result = await tool.handler({}, writer);
      const output = z.object(tool.outputSchema).strict().parse(result.structuredContent);

      expect(output.getting_started).toMatchObject({
        reason: 'no_published_data_marts',
        can_create_data_marts: true,
      });
      expect(output.getting_started?.instructions).toContain('create_owox_storage');
    });

    it('returns the project context without getting_started when the lookup fails', async () => {
      const failing = {
        listDataMarts: jest.fn().mockRejectedValue(new Error('db down')),
      } as unknown as jest.Mocked<McpDataMartsFacade>;
      const tool = new GetProjectContextTool(
        projectContext,
        projectSettings,
        failing,
        publicOrigin
      );

      const result = await tool.handler({}, writer);

      expect(result.structuredContent).toMatchObject({ current_project: { id: 'project-1' } });
      expect(result.structuredContent).not.toHaveProperty('getting_started');
    });
  });
});
