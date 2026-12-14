import type { McpScope, Role } from '@owox/idp-protocol';
import type { McpClientIntegration } from '../../../idp/facades/mcp-client.facade';
import { MCP_SERVER_GUIDE_URL } from '../tools/mcp-docs-urls';
import { MCP_GUIDE_TOPICS, mcpGuide, type McpGuideTopic } from './mcp-guides';

// claude.ai lists these under "Add from OWOX Data Marts". Claude Code shows prompts as slash
// commands and resources as @ mentions. A prompt carries its guide, so the model gets the rules
// without a get_owox_guide call.

export interface McpPrompt {
  name: string;
  title: string;
  description: string;
  text: string;
  // The scope and role of the first write tool of the task. A connection without them does not get
  // the prompt, so the user does not answer the model's questions before an authorization error.
  requiredScopes?: McpScope[];
  requiredRole?: Role;
}

export interface McpTextResource {
  name: string;
  uri: string;
  title: string;
  mimeType: string;
  text: string;
}

// Tool descriptions tell the model to call get_owox_guide first, so the prompt says that it has the guide.
const withGuide = (
  task: string,
  topic: McpGuideTopic,
  integration?: McpClientIntegration
): string =>
  `${task} The guide for this task follows, so do not call get_owox_guide({topic: "${topic}"}).\n\n${mcpGuide(topic, integration)}`;

export const mcpPrompts = (integration?: McpClientIntegration): McpPrompt[] => [
  {
    name: 'explore_data',
    title: 'Explore my data',
    description: 'Summarize the Data Marts in this project and suggest questions about them.',
    text: 'Show me what data my OWOX Data Marts project has. Call summarize_data_catalog. Then suggest questions that I can ask about this data.',
  },
  {
    name: 'create_report',
    title: 'Create a report',
    description:
      'Export Data Mart data to Google Sheets, Looker Studio, email, Slack, Microsoft Teams or Google Chat.',
    text: withGuide(
      'Help me create an OWOX report from a Data Mart. If I did not name the Data Mart, the fields or the Destination, ask me.',
      'reporting'
    ),
    requiredScopes: ['mcp:write'],
  },
  {
    name: 'set_up_data_mart',
    title: 'Set up a Data Mart',
    description: 'Create a Data Mart from a connector, SQL, a table or a view, then publish it.',
    text: withGuide(
      'Help me set up an OWOX Data Mart. If I did not name the source and the Storage, ask me.',
      'data_mart_setup'
    ),
    requiredScopes: ['mcp:write'],
    requiredRole: 'editor',
  },
  {
    name: 'check_data_mart_runs',
    title: 'Check Data Mart runs',
    description: 'Find failed or stuck runs of a Data Mart and explain the cause.',
    // list_data_mart_runs reads one Data Mart, so without a name the model would read every Data Mart.
    text: withGuide(
      'Check the recent runs of my OWOX Data Mart. If I did not name the Data Mart, ask me. Find failed or stuck runs and explain the cause.',
      'data_mart_runs'
    ),
  },
  {
    name: 'build_dashboard',
    title: 'Build a dashboard',
    description:
      'Design a dashboard for a business question using published Data Marts in this project.',
    text: withGuide(
      'Help me build a dashboard for this OWOX project. Read the project metadata. Ask me the decision question first and wait for my reply.',
      'dashboards',
      integration
    ),
  },
];

// The claude.ai menu cuts a title after about 34 characters.
const GUIDE_TITLES: Record<McpGuideTopic, string> = {
  reporting: 'Reporting guide',
  data_mart_setup: 'Data Mart setup guide',
  data_mart_runs: 'Data Mart runs guide',
  credentials: 'Credentials guide',
  storages_destinations: 'Storages and Destinations guide',
  custom_connectors: 'Custom connectors guide',
  dashboards: 'Dashboard authoring guide',
  dashboard_reference: 'Dashboard metrics and queries',
  dashboard_example: 'Dashboard definition example',
  dashboard_forecast: 'Forecast dashboard guide',
};

export const mcpResources = (integration?: McpClientIntegration): McpTextResource[] => [
  ...MCP_GUIDE_TOPICS.map(topic => ({
    name: `guide_${topic}`,
    uri: `owox://guides/${topic}`,
    title: GUIDE_TITLES[topic],
    mimeType: 'text/markdown',
    text: mcpGuide(topic, integration),
  })),
  {
    name: 'mcp_documentation',
    uri: 'owox://docs/mcp',
    title: 'MCP documentation',
    mimeType: 'text/plain',
    text: `The OWOX Data Marts MCP documentation is at ${MCP_SERVER_GUIDE_URL}. It tells how to connect a client, which tools need which scope, what costs credits, and how to fix common errors.`,
  },
];
