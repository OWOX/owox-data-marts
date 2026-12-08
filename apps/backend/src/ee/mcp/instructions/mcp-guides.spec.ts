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
    expect(guide).toContain('render_dashboard({config, export_to, connector})');
    expect(guide).toContain('render_dashboard({config, export_to, connector, dashboard_id})');
    expect(guide).toContain('fingerprint');
    expect(guide).toContain('embedded MCP resource');
    expect(guide).toContain('content[].resource.text');
    expect(guide).toContain('size_bytes');
    expect(guide).toContain('part=1');
    expect(guide).toContain('part_count');
    expect(guide).toContain('gzip+base64');
    expect(guide).toMatch(/concatenate data in part order[\s\S]*?base64-decode[\s\S]*?gunzip/i);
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
