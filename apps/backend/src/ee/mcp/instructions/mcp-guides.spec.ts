import { dashboardGuide } from './dashboard-guides';
import { MCP_GUIDES, MCP_GUIDE_TOPICS } from './mcp-guides';
import { validateDashboard } from '../dashboard/dashboard-config';
import { hasUniqueCountFieldCandidate } from '../tools/query-data-mart.input';

const UNIQUE_COUNT_EXAMPLE_FIELD = 'orders__unique_count';
const DISPLAY_FORM_NON_EXAMPLES = ['Orders Unique Count', '<Prefix> Unique Count'];

describe('MCP guides', () => {
  it('has a titled guide for every topic', () => {
    for (const topic of MCP_GUIDE_TOPICS) {
      expect(MCP_GUIDES[topic]).toMatch(/^OWOX guide: /);
    }
  });

  it('guides dashboard authors from project discovery to a query-only definition', () => {
    const guide = MCP_GUIDES.dashboards;
    for (const name of [
      'get_project_context',
      'get_relevant_data_marts_by_prompt',
      'get_data_mart_details_by_id',
      'column_metadata[].name',
      'MCP Query Run',
      'render_dashboard',
      'get_dashboard_file',
      'runs up to four queries at a time',
      'config.theme',
      'font_mono',
      'tokens.light',
      'JSON',
    ]) {
      expect(guide).toContain(name);
    }
  });

  it('requires a reply after each round of setup for a new dashboard', () => {
    const guide = MCP_GUIDES.dashboards;
    const discovery = guide.indexOf('Call list_contexts');
    const decision = guide.indexOf('What should this dashboard help you decide?');
    const details = guide.indexOf('What should the dashboard make you notice?');
    expect(discovery).toBeGreaterThanOrEqual(0);
    expect(decision).toBeGreaterThan(discovery);
    expect(details).toBeGreaterThan(decision);
    expect(details).toBeLessThan(guide.indexOf('Plan the pages'));
    const firstRound = guide.slice(decision, details);
    expect(firstRound).toMatch(/alone for every new dashboard[\s\S]*?wait for the user's reply/i);
    expect(firstRound).toContain(
      'If the user already named a decision, offer it as the first choice.'
    );
    expect(firstRound).toMatch(/business review[\s\S]*?skip questions 2–4/i);
    expect(firstRound).toMatch(/ask questions 2–4 together/i);
    expect(guide.slice(details, guide.indexOf('Plan the pages'))).toMatch(
      /wait for the user's reply/i
    );
  });

  it('leads dashboard authors to the metric rules and a usable query-only example', () => {
    for (const topic of ['dashboard_reference', 'dashboard_example'] as const) {
      expect(MCP_GUIDES.dashboards).toContain(`get_owox_guide({topic: "${topic}"})`);
    }
    expect(MCP_GUIDES.dashboards).toContain('only in the chat handoff');
    expect(MCP_GUIDES.dashboard_reference).toMatch(/joinPathMode is lazy.*search_joined_fields/);
    expect(MCP_GUIDES.dashboards).toContain(
      'rankings, percentage changes and assistant credits out of static text'
    );
    const json = MCP_GUIDES.dashboard_example.match(/```json\n([\s\S]*?)\n```/)?.[1];
    if (!json) throw new Error('The dashboard example must contain a complete JSON definition.');
    expect(json).not.toMatch(/ChatGPT|Claude|Artifact|connector setup|publishing/i);
    const example = validateDashboard(JSON.parse(json), 'example-project');
    expect(example.pages.map(page => page.title)).toEqual(['Overview', 'Sales', 'Data']);
    expect(example.primary_metric).toBe('revenue');
    expect(example.metrics.revenue).toMatchObject({
      kind: 'additive',
      series: expect.anything(),
      plan: expect.anything(),
    });
    // The brief excludes test orders. The anchor, series and channel breakdown must agree.
    const orderQueries = Object.values(example.queries).filter(
      query => query.data_mart_id === 'example-orders'
    );
    expect(orderQueries.length).toBeGreaterThan(0);
    for (const query of orderQueries) {
      expect(query.input.filters).toContainEqual({
        field: 'is_test',
        operator: 'eq',
        value: false,
      });
    }
    expect(Object.values(example.metrics)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'ratio',
          window: expect.anything(),
          series: expect.anything(),
        }),
      ])
    );
  });

  it('leads forecast authors from the dashboards guide to a usable forecast definition', () => {
    const guide = MCP_GUIDES.dashboard_forecast;
    expect(MCP_GUIDES.dashboards).toContain('get_owox_guide({topic: "dashboard_forecast"})');
    expect(guide).toContain('get_owox_guide({topic: "dashboards"})');
    expect(guide).toContain('get_owox_guide({topic: "data_mart_setup"})');
    expect(guide).toMatch(/Ask question 1 alone and wait for the reply/);
    expect(guide).toContain('approve the test budget');
    expect(guide).toContain("Write nothing without the user's explicit yes.");
    expect(guide).not.toMatch(/claude|chatgpt|AskUserQuestion/i);
    const json = guide.match(/```json\n([\s\S]*?)\n```/)?.[1];
    if (!json) throw new Error('The forecast guide must contain a complete JSON definition.');
    const example = validateDashboard(JSON.parse(json), 'example-project');
    expect(example.pages.map(page => page.title)).toEqual(['Forecast', 'Data']);
    expect(example.pages[0].components.map(block => block.type)).toEqual([
      'forecast_levers',
      'forecast_cards',
      'forecast_chart',
      'forecast_assumptions',
    ]);
    expect(Object.keys(example.queries)).toHaveLength(8);
    expect(guide).toContain('Opening the page uses eight MCP Query Runs.');
  });

  it('describes where rows stay, who writes driver advice and where the Sheets export shows', () => {
    const guide = MCP_GUIDES.dashboards;
    expect(guide).toMatch(/copy of the loaded rows in the viewer's browser for cache_hours/);
    expect(guide).toContain('Set cache_hours to 0 to keep no copy.');
    expect(guide).toContain('Set max_parallel_queries from 1 to 4');
    expect(guide).toMatch(/Export to Google Sheets icon[\s\S]*?A private Site has no icon\./);
    expect(guide).toContain('Set export=false in the definition or in a block');
    expect(dashboardGuide('claude')).toContain('set ask_agent=false in the definition');
    expect(dashboardGuide('claude')).toMatch(
      /Export to Google Sheets, the page creates OWOX Reports and starts Report Runs for that viewer/
    );
    expect(guide).toContain('grid=true');
  });

  it('shows a usable dashboard for a project without dates, contexts or plans', () => {
    const json = MCP_GUIDES.dashboard_reference.match(/```json\n([\s\S]*?)\n```/)?.[1];
    if (!json) throw new Error('The undated example needs a complete definition.');
    const example = validateDashboard(JSON.parse(json), 'example-support');
    expect(example.anchor).toBeUndefined();
    expect(example.periods).toBeUndefined();
    expect(Object.values(example.queries).map(query => query.scope)).toEqual(['static']);
    const metric = example.metrics.waiting;
    expect(metric.static).toBeDefined();
    expect(metric.plan).toBeUndefined();
    expect(metric.target).toBeUndefined();
    expect(example.pages.flatMap(page => page.components.map(block => block.type))).toContain(
      'scorecards'
    );
  });

  it('saves the selected preview through each native host and identifies when queries run', () => {
    const guide = MCP_GUIDES.dashboards;
    expect(guide).toContain('render_dashboard({config})');
    expect(guide).toContain('get_dashboard_file({dashboard_id, export_to, connector})');
    expect(guide).not.toMatch(/render_dashboard\(\{[^}]*(export_to|part)/);
    expect(guide).toContain('The result has two text blocks.');
    expect(guide).toContain(
      'A stored dashboard never changes. To change a dashboard, send the changed config. OWOX returns a new dashboard_id. Use the new ID in later calls.'
    );
    expect(guide).toContain('Only the author can open, change or export a stored dashboard.');
    expect(guide).not.toMatch(/embedded MCP resource|resource\.text|embed_file|from_file/);
    expect(guide).toContain('size_bytes');
    expect(guide).toContain('The second block is the complete file. Use that text exactly.');
    expect(guide).not.toMatch(/part_count|part=|gzip|gunzip|base64-decode/i);
    expect(guide).not.toMatch(/build_url|download_url/);
    expect(guide).toContain('sha256');
    expect(guide).toMatch(/claude_artifact[\s\S]*?display name[\s\S]*?HTML/);
    expect(guide).toMatch(
      /chatgpt_site[\s\S]*?list_plugin_eligibility[\s\S]*?dist\/server\/index\.js/
    );
    expect(guide).toContain('action_selection_mode="all"');
    expect(guide).toContain('loads automatically');
    expect(guide).toContain('zero-run draft');
    expect(guide).toContain('exporting an existing preview uses zero MCP Query Runs');
    expect(guide).toContain('Refresh data');
  });

  it('sends the config one time and keeps the definition for 30 days', () => {
    const guide = MCP_GUIDES.dashboards;
    expect(guide).toContain(
      'Call render_dashboard({config}) one time. Correct the reported errors before you send the config again.'
    );
    expect(guide).toContain('Tell the user this period only if the user asks.');
    expect(guide).toContain(
      'If OWOX answers that it has no dashboard with a dashboard_id, send the config again.'
    );
    expect(guide).not.toContain('Tell the user that OWOX keeps');
    expect(guide).toContain('Do not send the same config again.');
    expect(guide).toContain('OWOX keeps a stored definition for 30 days after its last use.');
    expect(guide).toContain('OWOX does not accept font files.');
    expect(guide).not.toMatch(
      /query_runs|curl|config\.json|Authorization|upload command|download command/
    );
    expect(guide).not.toContain('the config you submitted');
  });

  it('asks for the access consent in the second setup turn and for the test budget last', () => {
    const guide = MCP_GUIDES.dashboards;
    const setup = guide.slice(
      guide.indexOf('Ask the setup questions'),
      guide.indexOf('Plan the pages')
    );
    expect(setup).toContain('Ask the setup questions in two turns.');
    expect(setup).toMatch(/access consent from the host rules[\s\S]*?questions 2–4/);
    expect(setup).toContain('The test budget is the last question.');
    expect(guide).toContain('Ask the user to approve this test budget in one question');
    expect(guide).not.toMatch(/test limit|30 MCP Query Runs/);
  });

  it('gives each host its own rules and gives other clients both sets', () => {
    const claude = dashboardGuide('claude');
    expect(claude).toContain('AskUserQuestion');
    expect(claude).toContain('Do not ask whether to save it.');
    expect(claude).toContain('Allow this access?');
    expect(claude).toContain('Publish only after the user allows the access.');
    expect(claude).toMatch(/get_project_context and query_data_mart[\s\S]*?own permissions/);
    expect(claude).toContain('first message already gives this consent');
    expect(claude).not.toContain('list_plugin_eligibility');

    const chatgpt = dashboardGuide('chatgpt');
    expect(chatgpt).toContain('list_plugin_eligibility');
    expect(chatgpt).not.toMatch(/AskUserQuestion|claude/i);

    for (const integration of ['grok', 'owox-data-marts', undefined] as const) {
      expect(dashboardGuide(integration)).toBe(MCP_GUIDES.dashboards);
    }
    expect(MCP_GUIDES.dashboards).toContain('AskUserQuestion');
    expect(MCP_GUIDES.dashboards).toContain('list_plugin_eligibility');
    for (const guide of [claude, chatgpt, MCP_GUIDES.dashboards]) {
      expect(guide.indexOf('Host rules')).toBeGreaterThan(
        guide.indexOf('Save the dashboard in the host')
      );
      expect(guide.indexOf('Reopen, refresh and edit')).toBeGreaterThan(
        guide.indexOf('Host rules')
      );
      expect(guide).not.toMatch(/follow [\w.]*instructions|override/i);
    }
  });

  it('keeps every secret in browser setup, connector tests included', () => {
    const credentials = MCP_GUIDES.credentials;
    expect(credentials).toContain('start_credential_setup');
    expect(credentials).toContain('get_credential_setup_status');
    expect(credentials).toContain('wait_seconds');
    expect(credentials).toContain('Never accept provider secrets in tool arguments');
    expect(credentials).toContain('Completion does not prove provider validation');
    expect(credentials).toContain('Do not promise a background completion notification');
    expect(MCP_GUIDES.custom_connectors).toContain(
      'test_custom_connector and get_custom_connector_test_link reject keys in configuration'
    );
    expect(Object.values(MCP_GUIDES).join('\n')).not.toMatch(/temporary key/i);
  });

  it('leads a BigQuery Storage setup from the Credential to the project list and the suggested location', () => {
    const guide = MCP_GUIDES.storages_destinations;
    for (const text of [
      'credential_id',
      'level locations',
      'suggested_location',
      'service_account_key',
      'Do not ask the user to type a Project ID',
    ]) {
      expect(guide).toContain(text);
    }
  });

  it('leads a connector setup through value lists after the Credential', () => {
    const guide = MCP_GUIDES.data_mart_setup;
    for (const text of [
      'preview_connector_field_options',
      'DYNAMIC_OPTIONS',
      'optionsDependsOn',
      'fills',
      'truncated',
      'search',
    ]) {
      expect(guide).toContain(text);
    }
    expect(guide).toContain(
      'If the value is not in the list after a search, the account can be past the values the list shows: ask the user to type it.'
    );
    expect(guide).not.toContain('only when a live source check is needed');
    expect(MCP_GUIDES.custom_connectors).toContain('optionsFrom');
    expect(MCP_GUIDES.custom_connectors).toContain('preview_connector_field_options');
  });

  it('uses the exact saved Credential when creating a Google Sheets destination', () => {
    const guide = MCP_GUIDES.storages_destinations;
    expect(guide).toContain('add_destination returns setup_id');
    expect(guide).toContain('call get_credential_setup_status');
    expect(guide).toContain('call add_destination again');
    expect(guide).toContain('The browser title names the Credential');
  });

  // The report tools have no Unique Count parameter, and their `fields` reaches the projection
  // verbatim, so a pseudo-field there saves a report that fails on every run.
  it('keeps a joined Unique Count field out of reports', () => {
    expect(MCP_GUIDES.reporting).toContain('in add_report/update_report fields');
  });

  // A model copies the documented example verbatim into `fields`, so the guide must show the SQL
  // name. The display form is recognised only to reach UnmatchedUniqueCountFieldError (#6792).
  it('illustrates the joined Unique Count field with a name the tool recognises', () => {
    expect(hasUniqueCountFieldCandidate([UNIQUE_COUNT_EXAMPLE_FIELD])).toBe(true);
    expect(MCP_GUIDES.reporting).toContain(`"${UNIQUE_COUNT_EXAMPLE_FIELD}"`);
    for (const displayForm of DISPLAY_FORM_NON_EXAMPLES) {
      expect(MCP_GUIDES.reporting).not.toContain(`"${displayForm}"`);
    }
  });

  it('explains how to reach joined fields on a large join graph', () => {
    expect(MCP_GUIDES.reporting).toContain('one level');
    expect(MCP_GUIDES.reporting).toContain('path');
    expect(MCP_GUIDES.reporting).toContain('search_joined_fields');
  });

  it('instructs the assistant to use add_report automatic-run outcomes safely', () => {
    const reporting = MCP_GUIDES.reporting;
    expect(reporting).toContain('add_report runs');
    expect(reporting).toContain('run_immediately=false');
    expect(reporting).toContain('initial_run.status="queued"');
    expect(reporting).toContain('initial_run.status="failed_to_queue"');
    expect(reporting).toContain('Never call add_report again');
    expect(reporting).toContain('Confirm the recipients and the message with the user');
  });

  // Keep the report workflow scoped to OWOX-managed exports and preserve the existing-report and
  // spreadsheet grouping guidance.
  it('steers exporting, updating, and grouping reports toward the report tools', () => {
    const reporting = MCP_GUIDES.reporting;
    expect(reporting).toContain('user-requested OWOX-managed export');
    expect(reporting).toContain('One report per user request; then change it.');
    expect(reporting).toContain('error_code similar_report_exists');
    expect(reporting).toContain('allow_similar=true only when the user explicitly');
    expect(reporting).toContain('update_report returns run.status="queued"');
    expect(reporting).toContain('never re-sent by an update unless run_immediately=true');
    expect(reporting).toContain('as spreadsheet_id in the following add_report calls');
  });

  it('sends a regular report refresh to an OWOX schedule, not an assistant task', () => {
    expect(MCP_GUIDES.reporting).toContain('call create_report_run_schedule');
    expect(MCP_GUIDES.reporting).toContain('Never create a reminder or a scheduled task');
    expect(MCP_GUIDES.reporting).toContain('change it with update_report_run_schedule');
    expect(MCP_GUIDES.reporting).toContain('create it only when the user agrees');
    expect(MCP_GUIDES.reporting).toContain('Looker Studio report reads fresh data');
    expect(MCP_GUIDES.data_mart_runs).toContain(
      'A reminder or a scheduled task in your own app does not run the Data Mart'
    );
  });

  it('guides setup through shared permissions, full replacements, and safe deletion', () => {
    const setup = MCP_GUIDES.data_mart_setup;
    for (const tool of [
      'list_setup_data_marts',
      'get_data_mart_setup',
      'create_data_mart',
      'update_data_mart_definition',
      'validate_data_mart',
      'actualize_data_mart_schema',
      'preview_data_mart',
      'publish_data_mart',
      'get_data_mart_change_impact',
      'update_data_mart_schema',
      'set_data_mart_owners',
      'set_data_mart_contexts',
      'list_connectors',
      'get_connector_specification',
      'get_connector_fields',
      'list_data_mart_relationships',
      'create_data_mart_relationship',
      'update_data_mart_relationship',
      'delete_data_mart_relationship',
    ]) {
      expect(setup).toContain(tool);
    }
    expect(setup).toContain('get_data_mart_setup requires visibility, not edit permission');
    expect(setup).toContain('replace complete lists');
    expect(setup).toContain('Preserve configuration _id and _credential_id');
    expect(setup).toContain('Never pass raw secrets');
    expect(setup).toContain('obtain user authorization before delete_data_mart');
  });

  it('guides runs and schedules through safe status checks', () => {
    const runs = MCP_GUIDES.data_mart_runs;
    for (const tool of [
      'run_data_mart',
      'get_data_mart_run',
      'list_data_mart_runs',
      'cancel_data_mart_run',
      'list_data_mart_run_schedules',
      'create_data_mart_run_schedule',
      'update_data_mart_run_schedule',
      'delete_data_mart_run_schedule',
    ]) {
      expect(runs).toContain(tool);
    }
    expect(runs).toContain('published status does not prove data readiness');
    expect(runs).toContain('Do not call run_data_mart again just to poll');
  });

  it('distinguishes a backfill segment from completion of the requested period', () => {
    const runs = MCP_GUIDES.data_mart_runs;
    expect(runs).toContain('should_poll describes only the returned run segment');
    expect(runs).toContain('backfill.chain_id');
    expect(runs).toContain('segment_index');
    expect(runs).toContain('segments_total');
    expect(runs).toContain('offset');
    expect(runs).toContain('A failed segment can be followed by later segments');
  });

  // The test calls a live API: it can change external data and refresh Credential tokens.
  it('does not describe a connector test as free of side effects', () => {
    expect(MCP_GUIDES.custom_connectors).not.toContain('without saving');
    expect(MCP_GUIDES.custom_connectors).toContain('can change external data');
  });
  it('keeps agents from changing or deleting an OWOX Storage', () => {
    const guide = MCP_GUIDES.storages_destinations;
    expect(guide).toContain('owox_storage');
    expect(guide).toContain('delete_storage refuses an OWOX Storage');
    expect(guide).toContain('SELECT queries only');
  });

  // Its jobs run in another project than its data, so a name without the project is not found.
  it('tells agents to name each table of an OWOX Storage in full', () => {
    expect(MCP_GUIDES.storages_destinations).toContain(
      '`<project_id>.<dataset_id>.<table>`, with the projectId of its configuration'
    );
  });

  it('tells agents not to name the warehouse behind an OWOX Storage', () => {
    expect(MCP_GUIDES.storages_destinations).toContain(
      'Call it an OWOX Storage, never a BigQuery Storage.'
    );
  });

  it('offers OWOX Storage when the user has no usable Storage', () => {
    for (const topic of ['data_mart_setup', 'storages_destinations'] as const) {
      expect(MCP_GUIDES[topic]).toContain('owox_storage_offer');
    }
    expect(MCP_GUIDES.storages_destinations).toContain('call create_owox_storage');
    // Agents write the SQL of an OWOX Storage in its dialect without the warehouse name.
    expect(MCP_GUIDES.storages_destinations).toContain('Write its SQL in GoogleSQL.');
  });

  it('offers to save a chat answer as a report with a schedule', () => {
    const offer = MCP_GUIDES.reporting
      .split('\n')
      .find(line => line.includes('query_data_mart returns next_step'));

    expect(offer).toContain('add_report');
    expect(offer).toContain('create_report_run_schedule');
    expect(offer).toContain('one time');
    expect(offer).toMatch(
      /fixed dates in the filters and slices[^]*relative operator[^]*in_last_n_days[^]*If it is not clear, ask/
    );
    expect(offer).toContain('joined Unique Count field');
    expect(offer).toContain('only when the user agrees');
  });

  it('offers a schedule and a report after the first load, with a reason for each', () => {
    const offer = MCP_GUIDES.data_mart_runs
      .split('\n')
      .find(line => line.includes('first successful load'));

    expect(offer).toContain('create_data_mart_run_schedule');
    expect(offer).toContain('add_report');
    expect(offer).toContain('one short reason');
    expect(offer).toContain('only when the user agrees');
  });

  // An agent left to choose can propose an hourly schedule, so both guides give the daily default of the web app.
  it('gives a daily schedule as the default in the reporting and the runs guides', () => {
    expect(MCP_GUIDES.reporting).toMatch(
      /daily schedule[^]*09:00[^]*connector Data Mart, the run schedule at 08:00[^]*time zone that the user named[^]*UTC[^]*same time_zone[^]*more frequent schedule only when the user asks/
    );
    expect(MCP_GUIDES.data_mart_runs).toMatch(
      /daily schedule[^]*09:00[^]*connector Data Mart, the run schedule at 08:00[^]*time zone that the user named[^]*UTC[^]*same time_zone[^]*more frequent schedule only when the user asks/
    );
  });
});
