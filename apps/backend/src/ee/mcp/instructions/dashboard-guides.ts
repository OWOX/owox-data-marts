import type { McpClientIntegration } from '../../../idp/facades/mcp-client.facade';

const GUIDE_START = `OWOX guide: Dashboards

For every new dashboard, read the project metadata, then ask the setup questions below. Finish setup before you plan pages, write the definition, call query_data_mart or call render_dashboard. To save, reopen or refresh an existing dashboard, reuse its dashboard_id or its saved definition. For an edit, keep the agreed choices and clarify only what the change requires.

Use the OWOX renderer for every dashboard. Check that the connected OWOX server offers render_dashboard and get_dashboard_file. If it is unavailable, identify the missing tool before starting setup. Use its built-in chart components and its exported file. Never write a replacement HTML page or chart script. Use the user's language for questions, titles and labels. Give host names, connector setup, sharing and publishing instructions only in the chat handoff.

Every displayed result must come from a live dashboard query. Use notes for definitions, filters and coverage. Keep observed amounts, rankings, percentage changes and assistant credits out of static text. Documented targets and business thresholds can appear in the definition. When revising an older dashboard, replace stale claims with a metric or chart that updates on refresh.

For a forecast of revenue, new customers, CAC, profit or cash with levers, also read get_owox_guide({topic: "dashboard_forecast"}) before the setup questions.

Read the project before asking about the dashboard
- If several OWOX connections fit, ask which project to use. Call get_project_context. Copy current_project.id and current_project.title. Read the description for the business, key metric, currency, rules and design system.
- Call list_contexts. Read each relevant context's goal, critical metric, leading metrics and linked Data Marts. Identify its named plan or a written target with a value, period and field. Verify linked fields in the Data Mart.
- Use get_relevant_data_marts_by_prompt with the user's words and relevant context_ids. For an open-ended question or a project without contexts, use summarize_data_catalog. Use list_data_marts to browse. If discovery returns getting_started, stop and give the user its next steps for the first published Data Mart.
- Read field metadata when you need it for the choices. Use get_data_mart_details_by_id with detail_level="with_joined_fields" when a date or dimension needs a join. Restrict discovery to the question. Include personal fields only if the request needs them.
- Record gaps as you read. Look for missing descriptions, plans, activity dates, calculated ratios and join keys. Note levels or running totals whose definitions omit how they change over time. When an accessible Data Mart has little documentation, build what its fields support. Carry each relevant gap into the Data Owner's recommendations.

Ask the setup questions
Ask the setup questions in two turns. Use the host's choice control. The host rules below name it for some hosts. If the host has no choice control, list the choices in chat. Accept answers in the user's own words. Offer at most four options per question. Keep each option to one line. Spell out periods and comparisons.

1. What should this dashboard help you decide? Ask this question alone for every new dashboard. If the user already named a decision, offer it as the first choice. Use actual context names with their critical metrics and plans or targets. Group related contexts if needed. Without contexts, offer metrics from the available Data Marts. Allow multiple selections. Always include “Not sure. Build a business review.” End your turn and wait for the user's reply.

If the user chooses the business review, skip questions 2–4. Use the project's key metric and every context with a plan. If the project has no stated key metric, use the central Data Mart and state the assumption. Keep any preferences the user gave and use the defaults for the rest.

For any other answer, including free text, ask questions 2–4 together in the next turn. Tailor the options to the decision the user chose. Show any choices the user already supplied so they can confirm or change them.

2. What should the dashboard make you notice? Offer breakdowns the fields or their joins support, relevant thresholds and exclusions such as test orders. Allow multiple selections.
3. Which period and comparison should open first? Recommend year to date against the same dates last year. Offer the last 28 days against the previous 28 days. For the last full month, offer the previous month or the same month last year. Name the plan Data Mart, identify a documented target or say that no plan was found. If the sources have no date, explain why you omitted the period choice.
4. Which look should it use? If the user stated the branding, or the Project description names a design system, use it and ask only for confirmation. Otherwise ask for the company website to use for colors, fonts and logo. Offer “default” for the OWOX look. Offer only these choices. Do not add other choices, such as a light theme or a dark theme.

Add the access consent from the host rules to the turn with questions 2–4, if the host has one. If the user chose the business review, ask for that consent alone in the next turn.

The test budget is the last question. Ask it after you list the queries, as “Choose and verify the queries” describes.

End your turn after these questions and wait for the user's reply. If the reply covers only some questions, use defaults for the rest. State the agreed decision and any defaults in one sentence before building. Ask who will open the dashboard only if the audience is unknown and affects sharing.

Apply business rules from the answers to all affected queries. Offer once to draft a project or field description for the Data Owner. Leave project edits to a separate request.

Plan the pages
- Put Overview first. Set primary_metric to the project's key metric or the first metric the user chose. Show that metric and each selected context's critical metric as scorecards. Add the primary metric's plan comparison and its five largest drivers when the data supports them.
- For a live summary above the tabs on a dated dashboard, set summary_metrics to the selected metric IDs. Count those queries on every page that uses the summary. Keep the title and lede independent of observed values.
- Use one page per chosen context, named for that context. Without contexts, group the available metrics by business topic. Lead with the critical metric and its leading metrics. Follow with a full-width plan comparison, half-width trends, drivers and two to four relevant breakdowns. Use a waterfall or a table when it helps explain the change.
- Put Data last. Use a data block for the Data Marts behind each tab, source freshness, notes and improvements. Use only the blocks the decision and available data support.

Choose and verify the queries
- Read get_owox_guide({topic: "dashboard_reference"}) before choosing query shapes or calculating metrics. Check get_data_mart_details_by_id for every selected source. Reuse metadata you already read. Check joins, field descriptions, usage, allowedAggregations and operators_by_category.
- List the queries each page needs, including its anchor, plans and drivers. Tell the user how many MCP Query Runs the opening page can use before you open a live preview. Estimate the cost of the tests separately. You test each new query one time, and each test costs one MCP Query Run. Ask the user to approve this test budget in one question and wait for the reply. If the user already set a budget, use it and do not ask. Run paid checks only within the user's authorization.
- Test each distinct new or changed query before you finalize the definition. Use its Data Mart, fields, business filters and the date bounds described in the reference. Matching column names alone do not verify two queries. Reuse a result only for identical inputs. Run at most four probes at a time.
- Correct a failed or truncated query and test the correction within the approved test budget. Stop probing after a denial or unknown outcome. Name the unverified queries in a draft. For a zero-run draft, give the user the JSON without testing queries or opening a live preview. Schema validation alone does not verify data.

Apply the user's branding
- Use the user's choices first, then the project's design system, then the supplied company website. For a website, read its home page, one linked main stylesheet and its logo. Take the colors, fonts and corner radius from that source.
- With no brand preference, omit config.theme. The default uses the OWOX app icon, dark palette, square corners, Roboto text and Space Mono numbers. The dark palette uses yellow for Refresh data.
- For a custom logo, use a supplied mark, site icon or header logo that reads on the selected background. Set logo to {src, alt} with a direct public HTTPS image URL or an embedded base64 image. OWOX reads the link and embeds the logo. Encode an accessible local attachment. Use a static PNG, JPEG, GIF, WebP or SVG logo up to 50,000 bytes. Use scale from 0.5 to 1.5 when needed. Set logo to false if requested. If the official logo is unavailable, retain the OWOX icon and tell the user.
- Set font_body for text and font_mono for numbers. Give each one a font family name. Use an installed family, or load the family with a Google Fonts stylesheet in fonts_css. OWOX does not accept font files. If the brand font is not on Google Fonts, use the closest Google font. The viewer loads default fonts or the selected Google Fonts stylesheet from Google.
- Put base colors in tokens.dark. For a fixed light brand, set color_scheme="light". To follow the viewer, set follow_viewer=true and supply the brand colors for both tokens.dark and tokens.light. Set radius in pixels and grid=true when the design calls for them.
- Use --metric, --key-figure, --text-link and --focus-ring for the brand accent. Pair --cta-fill with readable --cta-ink. Distinguish the second series (--metric-2), prior period (--prior) and plan (--plan). Keep green, amber and red for status.
- Match the site's backgrounds with --bg-page, --bg-surface and --bg-nested. Use --border-quiet, --border-default and --border-hover for borders. Use --text-primary, --text-secondary, --text-muted and --text-decor for text. Supply only changed tokens, in hex, rgb() or rgba().
- Check contrast in every selected mode. Use at least 4.5:1 for body text and small labels, and 3:1 for large figures and chart marks. Tell the user where the colors, logo and fonts came from, including any substitutions.

Build the query-only definition
- Read get_owox_guide({topic: "dashboard_example"}) before writing the first new definition. Use the example for query and component syntax. Choose the metrics, filters and page layout from this project's data and the user's answers. Replace all example identifiers and business rules.
- Follow the input schema of render_dashboard. Set version to 1. Write a short noun phrase for title. Put a one-sentence explanation in lede and an optional heading in kicker. Include project {id, title}, named queries, named metrics and pages with ordered components. Use stable IDs. Set currency, locale and time_zone from the brief. The defaults are USD, en-US and UTC. Clarify an unknown currency before labeling monetary values. Use the complete term “Data Mart” in reader-facing text.
- Give each query a data_mart_id, scope and input. Name its purpose and source in label for the run log. Select fields by their exact technical names. Use {field, operator, value} for filters or slices. Use {field, function} for aggregations, {field, unit} for date_buckets and {field, direction} for sort.
- Select each aggregated, bucketed or sorted field. Use a limit from 1 to 1000. Reference result columns by column_metadata[].name, including any aggregation suffix. Reuse identical queries across components.
- Use static for undated values, the date anchor and complete plans. Set date_field on each range or window query. Set anchor to {query, value} from a static MAX date query. Keep the opening period's dates out of saved filters. The viewer adds date bounds and keeps the business filters. A range query needs a date bucket. Set limit to at least 366 for a daily series. A monthly range defaults to 36 and needs at least 36.
- A window query reads the selected period. Count a second read if the view compares this value across periods. Set periods.default and periods.compare for the brief.
- Give each metric a label, format, kind, direction, sources and a static, window or series reference. For static or window, specify {query, value}. For a series, specify {query, date, value}. Describe what it measures in about.
- Give charts a title and a one-line description. Apply Fact to OWOX values, AI calc to page arithmetic, Estimate to forecasts and Hypothesis to explanations to test. Record the Data Mart ID, title, native field names and join path in each metric's or breakdown's sources. Derived blocks inherit their sources.

Send the definition to OWOX
- Check references, units, bounds and query shapes against the discovered fields. OWOX validates the definition in stages: structure, then references, then brand files. It reports the errors of the first stage that fails. Correct them and send the definition again.
- OWOX stores each valid dashboard and returns its dashboard_id. The same config gives the same ID. After OWOX has the dashboard, use the dashboard_id in later calls. Do not send the same config again. If the render_dashboard schema that you see requires config, send the same config. OWOX returns the same dashboard_id.
- A stored dashboard never changes. To change a dashboard, send the changed config. OWOX returns a new dashboard_id. Use the new ID in later calls.
- Only the author can open, change or export a stored dashboard. A different user gets the definition from a shared Artifact, Site or JSON file and sends it as a new dashboard.
- Call render_dashboard({config}) one time. Correct the reported errors before you send the config again.
- A compatible MCP Apps host shows the preview after render_dashboard({config}) or render_dashboard({dashboard_id}). Render one time per definition. If the dashboard does not appear, the host cannot show previews. Continue with a file.
- OWOX keeps a stored definition for 30 days after its last use. This period applies to dashboard_id in your tool calls. A saved Artifact or Site contains the definition and continues to work after that period. Tell the user this period only if the user asks. If OWOX answers that it has no dashboard with a dashboard_id, send the config again. No tool returns a stored definition. To change a dashboard later, you need its definition. The exported file contains the definition. If you have a workspace, keep the exported file there. Write a separate JSON copy only if the user asks for it, or if the user plans to edit this dashboard or to build similar dashboards later. A separate copy costs one more full write of the definition. Use the original logo link in the copy. In a text-only host, give copyable JSON when the user asks for a copy. Respect a request for a preview only.
- The visible page loads automatically when the viewer opens the dashboard. On a saved Artifact, the page keeps a copy of the loaded rows in the viewer's browser for cache_hours, 12 by default and 24 at most. The copy belongs to that viewer. When the viewer reopens the dashboard in that time, the page checks the connection, shows the copy with its time and runs no query. It does not check access to each Data Mart again. Set cache_hours to 0 to keep no copy. A preview and a private Site keep no copy. Changing the page, period or comparison reads only inputs the viewer has not tried. If the viewer switches pages during a load, requests already in progress finish before the next page loads. Refresh data updates the visible page. After a partial failure, it retries only the missing or failed reads. Saving the definition or exporting an existing preview uses zero MCP Query Runs. Each successful query_data_mart call costs one MCP Query Run and needs mcp:read and mcp:write. Count the date anchor, each time window and any yearly chunks when estimating distinct calls.

Save the dashboard in the host
1. Get the file for the host. Call get_dashboard_file({dashboard_id, export_to, connector}). If OWOX reports that it has no such dashboard, call render_dashboard({config}) again or ask the user for the saved JSON. Never reconstruct a dashboard from displayed rows or a screenshot. To use a changed logo, send the config again. OWOX reads the linked logo each time it receives a config. A changed logo gives a new dashboard_id.
2. The result has two text blocks. The first block gives the receipt with filename, size_bytes, sha256 and the host settings. The second block is the complete file. Use that text exactly. Do not change, shorten or reformat it.
3. If you can run code, check the file's byte count and SHA-256 hash against size_bytes and sha256. Use the requested host's publisher with that exact file.
4. Give the user the saved Artifact or the private Site URL after its host reports success. If the publisher is unavailable, give the user the exported file and identify the remaining host step. Report hosted data access only after an authorized load or refresh succeeds in that host.`;

const CLAUDE_HOST_RULES = `Host rules: Claude
- In Claude Code and the Claude desktop app, the choice control is AskUserQuestion when that tool is available. Send questions 2–4 and the access consent in one AskUserQuestion call.
- Save each new dashboard as a private Claude Artifact. Do not ask whether to save it. A new Artifact is private. If the user asks for a preview only, do not save.
- The access consent is one line: “The dashboard will be saved as a private Claude Artifact. The page reads OWOX through get_project_context and query_data_mart with each viewer's own permissions. When a viewer selects Export to Google Sheets, the page creates OWOX Reports and starts Report Runs for that viewer. Each person who can open the page sees a shared run log with viewer names, queries and errors. The page keeps a copy of the loaded rows in the viewer's browser. If the page has driver advice, Claude gets the numbers on the page to write it. Each query costs one MCP Query Run each time the page loads, usually 10 to 30 for the opening page. Allow this access?” Offer “Allow” first and “Preview only” second.
- If the user's first message already gives this consent, or asks for a preview only, use that as the answer. Do not ask for the consent.
- Publish only after the user allows the access. Then export the file, publish it and declare its capabilities without more questions.
- In get_dashboard_file, use export_to="claude_artifact". Copy the exact display name of the user's OWOX MCP connection into connector. Use the artifact-capabilities guide when available to verify the display name.
- Publish the exported HTML as the Artifact document. The file already has the claude:search description that the Artifact publisher asks for. Do not add or change it. Pass the returned capabilities to the publisher, including get_project_context and query_data_mart. The capabilities also name the viewer's profile and the storage of the shared run log. They can also name the report tools for Export to Google Sheets, model sampling for driver advice, and downloads and scenario storage for a forecast. Pass all of them without changes. Open the published link. If a previous version reports a missing connector API, export fresh HTML and update that Artifact.
- Claude can ask the user to confirm connector access for the page. Claude also asks each viewer on first use. The user and each viewer decide.
- For a shared Artifact, the viewer's connection name must match the exported name.
- To show only the author's playbook for drivers on the Artifact, set ask_agent=false in the definition or in one drivers block.`;

const CHATGPT_HOST_RULES = `Host rules: ChatGPT
- In get_dashboard_file, use export_to="chatgpt_site" for a private ChatGPT Site, including when the user describes the dashboard as HTML. The returned dashboard-worker.mjs serves both the page and POST /api/dashboard/query. A static upload cannot serve that query route.
- Call Sites list_plugin_eligibility. Select the allowed OWOX plugin that contains the connected project's connector. Copy its canonical connector ID into connector. Check that get_project_context and query_data_mart are available. If either action or an eligible connection is missing, give the user the query-only JSON and explain the limitation.
- Keep the project ID when updating an existing private Site. For a new Site, use enable_plugins=true. With worker-esm-starter, put the exact Worker in worker/index.js before building. Verify the filename, size and hash of the built dist/server/index.js. Recheck plugin eligibility for that Site. Declare the returned plugin and connector IDs in .openai/hosting.json.
- Set action_selection_mode="all" because query_data_mart requires write access. This requests connector-wide access. The dashboard uses only get_project_context and query_data_mart. Publish the private Site through Sites.`;

const GUIDE_END = `Reopen, refresh and edit
- In chat, name the decision, opening period, comparison and source Data Marts. Report the checks you ran and what the dashboard could not measure. Give the opening page's estimated MCP Query Runs and the cost of loading the other pages. Distinguish shared queries already loaded in this view. The viewer can inspect the “Run log” after loading. Tell the user that you can write a JSON copy for later edits.
- When explaining a load, describe the current implementation. The viewer waits for the date anchor, then runs up to four queries at a time. Set max_parallel_queries from 1 to 4 to change this limit. The run log shows the last 20 data loads with their exact queries. On a saved Artifact, each person who can open the page sees the same log. On a saved Artifact, the loaded rows stay in the viewer's browser for cache_hours. Driver figures update with the data. On a saved Artifact, and in a preview whose host supports model sampling, the assistant writes the actions and checks for the drivers on screen from the numbers on the page. In other views, the actions and checks come from the author's playbook. Each driver has a button that copies a prompt for a deeper investigation in a chat with the OWOX connection. If the user asks for that investigation in the chat, use the driver, both periods, Data Marts and join paths. Use the method in dashboard_reference.
- Share the saved Artifact or private Site through its host's sharing controls. Each viewer needs their own OWOX connection to the same project and access to the referenced Data Marts. If access fails, check the connection, project, tool permissions and host consent before retrying. Reopening starts a fresh view. It shows that viewer's browser copy or loads the opening page through that viewer's connection.
- Each tab and block has a link: add #<tab> or #<tab>--<block> to the saved Artifact or Site URL. <tab> is the tab title in lowercase ASCII letters and digits joined by hyphens, or tab-N for the Nth tab when its title has none. <block> is the block id in the same form, or block-N for the Nth block of a tab without an id. A name is cut to 48 characters. A name that repeats an earlier one gets -2, -3 and so on. A tab named settings, sidebar, customize, upgrade, downloads or comment-… gets the prefix tab-, because an Artifact host keeps these names. A link whose name matches no tab or block opens the first tab. Give blocks short stable ids when the user wants to share links to them. Changing a tab title or a block id breaks its old links. Every block head also has a full-screen icon, and every table sorts by any column.
- On a saved Artifact and in a preview, each block with data has an Export to Google Sheets icon. The viewer selects a Google Sheets Destination. The page then creates or updates one OWOX Report for each source query and starts the Report Runs through the viewer's connection. A later export of the same block from the same browser updates these Reports. An export of the same block from another browser creates new Reports in a new spreadsheet. Without browser storage, each new view creates new Reports. Set export=false in the definition or in a block to remove the icon. A private Site has no icon.
- If the user requests a chart's data in Google Sheets in the chat, use get_owox_guide({topic: "reporting"}). Use the chart, dates and Google Sheets Destination the user chose. Ask for any missing choice. Use the same Data Mart, fields, grain and filters. Explain any arithmetic the dashboard performs. For multiple source queries, use one spreadsheet with a sheet per Report. Reuse the matching Report on a later export. Give the viewer the sheet links after the runs finish.
- Close with “Get more from this dashboard” when you observed model gaps. Put the same advice in improvements. Give up to five actions. Name the context or Data Mart, the field or join key, and the block each action would unlock. Use {text, data_mart_id, field} to link a known field. Prioritize unanswered questions from the brief. Offer to draft the description or plan layout for the Data Owner.
- To edit the dashboard, start from its definition. Without the definition, start from the complete query-only JSON. Preserve the title, project, theme, stable IDs, sources and unaffected queries unless the user requests changes. Recheck changed queries within the approved test budget. Send the changed config to render_dashboard and use the new dashboard_id. If the user requests a file, call get_dashboard_file with the new dashboard_id. For a requested update, use the existing Artifact or Site when the publisher supports it.
- When you share JSON, include only the definition and authorized brand assets. Keep result rows, sample data, credentials, tokens and executable code out of the definition. Anyone with the definition can see its schema, filters and business targets. A shared conversation may already contain visible results.`;

function hostRules(integration?: McpClientIntegration): string[] {
  if (integration === 'claude') return [CLAUDE_HOST_RULES];
  if (integration === 'chatgpt') return [CHATGPT_HOST_RULES];
  return [CLAUDE_HOST_RULES, CHATGPT_HOST_RULES];
}

export function dashboardGuide(integration?: McpClientIntegration): string {
  return [GUIDE_START, ...hostRules(integration), GUIDE_END].join('\n\n');
}

export const DASHBOARD_GUIDE = dashboardGuide();

export const DASHBOARD_REFERENCE_GUIDE = `OWOX guide: Dashboard metrics and queries

Choose fields at the right grain
- Read the Data Mart and field descriptions to find what one row represents. Use displayName for presentation and name for queries. Where a field lacks a label, use its technical name and note the missing definition.
- Use the Data Owner's existing join to group the base Data Mart by a related dimension. Match joined_fields[].aliasPath to joins[].aliasPath. Check the keys, relationship meaning and any usage warning about duplicate rows. Query the qualified field name exactly as returned. In sources, identify each Data Mart and use the field's native name for its link. Record the join path in via.
- If joinPathMode is lazy, use search_joined_fields to find a field beyond the listed level. To check a deeper match, pass its parent join path to get_data_mart_details_by_id.
- A matching key alone does not establish a join. Without a defined join, use the base Data Mart's own dimensions. Record the missing relationship and the breakdown it would unlock. Request only the fields the question needs.
- Select a calculated field with calculated.level="metric" directly. A calculated field with no level also defines a metric. OWOX computes it at the requested grain. Keep its usage caveat in about or notes. A calculated field with level="column" follows its own allowedAggregations.
- Use allowedAggregations for operations across rows. Never use page arithmetic to bypass an aggregation the field disallows. Use the business definition for operations across dates. A balance can sum across accounts on one day and still represent a level on that date. If the definition is unclear, ask whether values add over days, represent a level or already contain a running total. Record the answer in kind or plan.cumulative and the missing description in improvements.
- Use COUNT_DISTINCT on an allowed identifier or the Data Mart's Unique Count field. Add counts across days or groups only when each entity belongs to exactly one of them. For returning customers, request the distinct count for the whole period.

Set the calendar and query scope
- Anchor dated queries to a static MAX of the primary Data Mart's date. Set anchor.query and anchor.value to that query and its returned column. The viewer uses the earlier of the latest source date and yesterday in config.time_zone. It uses UTC when the definition omits time_zone.
- Use the default period list unless the user asks to change it. Year to date compares January 1 through the anchor with the same dates last year. The last 7, 28 or 365 days compare with the preceding span. The last full Monday–Sunday week compares with the previous week. The last full month or quarter compares with the same one last year. The last full year compares with the previous year.
- Use periods.default for the opening period and periods.compare for previous or last_year. Year to date always compares with the same dates last year. Set periods.default to mtd to open on month to date. If you supply periods.options, include the opening period.
- A static query runs as written. Use it for the anchor, an undated value, or a complete plan. A range query receives date bounds from January 1 two calendar years before the anchor year through the anchor. The viewer splits daily ranges by calendar year. Use a DAY or MONTH date bucket on the matching date field.
- A window query reads the selected period. If the view compares this value across periods, it also reads the comparison period. Set as_of=true on a window for a level on each period's last day. Keep business filters in input. The viewer filters date_field from the first day (gte) to the start of the day after the last day (lt). This includes timestamps throughout the last day. The field can come from a join.
- Include every projected aggregate, bucket and sort field in input.fields. Use filters for the blended result and slices for eligible fields before a join. Choose their operators from the documented field category or sliceCategory. Set limit to cover the full result, up to 1000 rows. Set a daily range limit of at least 366. A monthly range defaults to 36. Increase it if the query returns more than one row per month.

Choose the metric and its plan
- An additive metric represents a flow, such as revenue or orders by order date. Use a daily range series with one value per day. Explain that OWOX calculates each day's value and the dashboard sums those values. Use a window when the user needs only a whole-period value.
- A monthly trend can use a monthly series alone. For a scorecard, summary or driver calculation over part of a month, add a window query or use a DAY bucket on the series date field. Use a daily series for scorecard forecasts.
- For a ratio, average, margin or rate, select the modeled metric in a window over the whole period. For its trend, use a separate range with a MONTH bucket and one value per month. Omit extra dimensions from that query. Never sum or average rates across buckets. When two Data Marts contain only the raw parts, leave the ratio out. Name the calculated field the Data Owner could add.
- For a snapshot such as inventory or active customers, use an as_of window for the metric and its breakdowns. Use a daily series for the trend. Each month shows its last loaded level. Forecasts apply only to additive series.
- Use format="percent" for fractions (0.028 displays as 2.8%), "ratio" for multiples, "currency" for money, and "number" or "decimal" for other quantities. Use direction="down" when lower is better, for example cost per click or returns.
- Use a plan only when a context or the project description names its Data Mart. Use a static query for the full plan, including future planned days needed for a full-year comparison. A plan query defaults to 1000 rows. If you supply a smaller limit, verify that it covers the full plan. Put the source's date and value columns in plan. Give each date one planned value at its documented grain.
- For a daily additive plan, sum the days in the period. For a monthly plan, set grain="month". The dashboard prorates each month by the fraction of its days in the period.
- For a daily running-total plan, set cumulative=true on an additive metric. The period amount is the closing total minus the total before the period starts. Use a zero opening total only before the plan starts. If the period contains no cumulative plan rows, its plan is unavailable. For a snapshot plan, supply one value column. Use the planned level on or before the closing date.
- For a planned ratio, supply numerator and denominator arrays from the plan's documented formula. Divide their sums for the period. Prefix a column with "-" to subtract it. For example, planned completion can use ["orders","-cancelled","-returned"] divided by ["orders"] when those categories are disjoint.
- Quote a written target in sources with role="Target". Name its context. Set horizon="period" for a target that applies to each period or "year" for an annual total. When the horizon is unclear, ask. When no field measures the target, explain the gap in notes and omit it from scorecards.

Explain comparisons and drivers
- Variance is fact minus plan. Change is current fact minus comparison fact. For a rate, express the difference in percentage points. A period target gap is target minus fact. For an annual target, compare with the full-year forecast when available.
- Scorecards try the plan first, then a period target, then the comparison. Meeting or beating the reference gives green in the metric's direction. For a missed positive reference, a ratio of at least 0.8 gives amber. Use fact divided by reference for an upward goal and reference divided by fact for a downward goal. For a missed negative reference, a gap of up to 20% of its magnitude gives amber. Larger misses and missed zero references give red. A missing value gives a neutral status.
- For a full-year forecast, divide this year's to-date total by last year's to-date total. Multiply last year's remaining actuals by that ratio. Add the result to this year's to-date total. The calculation needs a nonzero prior to-date total. A month forecast divides month-to-date actuals by elapsed days and multiplies by days in the month. Label forecasts Estimate and disclose incomplete history.
- A sparkline compares the latest three full monthly values with the preceding three. A move of at least 1% gets the color of the metric's direction. Otherwise the line stays neutral. The scorecard's status uses its reference.
- Use plan_vs_fact for a series against plan. Monthly bars show absolute amounts. A cumulative line shows an additive running total. Use a line for rates and levels. Use one dimension per chart. In a six-column layout, span=6 fills the row and span=3 fills half.
- Use one dimension per breakdown. Let OWOX calculate one value per dimension member and period. Blank members appear as Unattributed. Use target_value for a documented target column at that grain. Mark rate breakdowns with ratio=true.
- A table references a breakdown by ID. It shows shares for additive values. For rates and snapshot levels, it uses the total from OWOX. A missing value or total appears as a dash. A waterfall bridges the comparison total to the current total through additive contributions. Use window queries with additive breakdowns for waterfall and drivers. Use comparable units in each driver list. Use separate driver lists for different units. Rates, overlapping distinct counts and undated breakdowns cannot explain additive change.
- On Overview, rank the five largest absolute movements of the primary metric. On context pages, rank the relevant leading or critical metric. Keep a driver's original unit. Set to_primary.multiply only for a documented conversion, such as a change in paid sessions × conversion rate × order value. Show the converted impact as an Estimate. Overlapping dimensions can explain the same change.
- Each driver shows both periods under “What happened” (Fact). “Why it matters” shows its share of the change and the available plan or forecast comparisons (Estimate). For “What to do” and “What to check”, supply playbook[breakdown_id].up and .down when the project gives enough context. Give each direction two specific do items and two check items. The viewer selects the direction from live data and labels that advice Hypothesis. Keep observed figures out of the playbook.
- If the user asks to investigate a driver, carry its metric, dates, dimension member, fields and joins into the conversation. Break the change into volume, rate and value where the model supports it. Test the hypotheses one dimension deeper. Aim to explain 80% of the change with distinct contributions. Report the portion the evidence explains. Apply the same test budget.

Handle sparse data
- Without a project description or contexts, start from the user's selected metrics and group them by topic. Without a documented plan, use a documented period target or the comparison. Without either, show the measured value alone.
- When no relevant Data Mart has a date field, use static scorecards and static breakdowns. Omit anchor, summary_metrics, period options, time charts, forecasts and drivers. If only one source lacks dates, keep that source's block static and explain its coverage.
- Record known tracking breaks, exclusions, join duplication, late loads and partial periods in notes. An event date and a source update timestamp answer different questions. Label missing history as unavailable. Do not interpret an unmeasured period as zero.
- Give each improvement a specific action, source and outcome. For example, if Orders has no channel but shares session_id with Sessions, suggest the Data Owner verify that join to enable revenue by channel.

Undated example
The user wants to check the current support queue. The only Data Mart has ticket IDs and states. It has no date, plan or context. Its definition identifies the waiting state and permits a distinct ticket count. This view runs one query when it opens.

\`\`\`json
{
  "version": 1, "title": "Support queue",
  "project": { "id": "example-support", "title": "Support operations" },
  "primary_metric": "waiting",
  "queries": {
    "waiting_tickets": {
      "label": "Waiting tickets in Support Tickets", "data_mart_id": "example-tickets", "scope": "static",
      "input": { "fields": ["ticket_id"], "filters": [{ "field": "state", "operator": "eq", "value": "waiting" }],
        "aggregations": [{ "field": "ticket_id", "function": "COUNT_DISTINCT" }] }
    }
  },
  "metrics": {
    "waiting": { "label": "Waiting tickets", "kind": "snapshot", "format": "number", "direction": "down",
      "about": "Distinct tickets currently in the waiting state.",
      "static": { "query": "waiting_tickets", "value": "ticket_id | COUNTUNIQUE" },
      "sources": [{ "role": "Fact", "data_mart_id": "example-tickets", "title": "Support Tickets", "fields": [{ "name": "ticket_id" }, { "name": "state" }] }] }
  },
  "pages": [
    { "title": "Overview", "components": [{ "type": "scorecards", "title": "Queue size", "metrics": ["waiting"] }] },
    { "title": "Data", "components": [{ "type": "data" }, { "type": "notes", "items": ["Support Tickets holds the current state. No historical snapshots are available."] }] }
  ],
  "improvements": [{ "text": "Keep dated snapshots of Support Tickets to compare queue size over time.", "data_mart_id": "example-tickets" }]
}
\`\`\`

Budget and verify
- Count distinct inputs for the visible page, including its summary and any plans it shows. A static anchor or plan costs one successful MCP Query Run. A daily range normally costs three and a monthly range costs one. Each window costs one run per period used. A dated breakdown uses both periods. A driver conversion uses only the factor's current value. A metadata project check uses zero MCP Query Runs. Identical inputs can reuse results in the open view.
- Independent reads continue if OWOX reports an error for one query. If the host refuses a read before OWOX gets it, for example because of a request limit, the viewer waits, sends that read one more time and continues at a lower rate. If the host refuses the second try also, or the connector cannot confirm a result, the viewer pauses new reads. Requests already in progress can finish. Check the OWOX Run history if the outcome is unknown. Select Refresh data, or Retry in the block, to retry failed or missing reads. If OWOX identifies one denied Data Mart, the viewer clears its rows on every page. It clears all rows when project or connector access is lost or the denied source is unknown.
- As a starting budget, aim for about 30 query runs on a broad Overview and fewer than 10 per context page. Use fewer for a narrow request. If the user's choices exceed that budget, state the cost and offer a smaller version. Give the opening estimate before you open the preview.
- Within the approved test budget, probe every distinct query you add or change, including the anchor, plan and breakdowns. Use the same Data Mart, fields, joins, filters, slices, aggregations and buckets as the viewer. A successful query against another Data Mart or filter does not verify this one.
- Probe a daily range over the last full month and a monthly range over its full range. For a window, use the opening period. For an as_of window, use the closing day only. For the probe, add two filters on date_field. Use gte with the first date and lt with the day after the last date. For November, the bounds are November 1 and December 1. The viewer will add its own bounds to the saved definition.
- A short plan probe can use limit=31 to inspect rows and server totals. A sample verifies column names and grain. Verify the saved plan query with its actual limit before reporting full coverage.
- Check the source ID, column_metadata[].name, returned_rows, limit, truncated, plausible units and source totals. Aggregated columns can have names such as "revenue | SUM". Use result names exactly. If truncated is true, raise the limit or narrow the query before interpreting rows. Recheck a correction only within the approved test budget.
- Check each daily source's earliest and latest available date when history matters. Within the approved test budget, MIN and MAX can establish coverage. Compare with the primary anchor. A weekly spend feed can lag daily revenue and understate the latest period. Disclose what you verified and which comparisons remain uncertain.`;

export const DASHBOARD_EXAMPLE_GUIDE = `OWOX guide: Dashboard definition example

This fictional retailer wants to know whether settled revenue meets its plan and which channels explain the change. The user excludes test orders. Orders documents is_test as a boolean and joins to Sessions on session_id. The Sales context names a daily revenue plan and a conversion target. Sessions defines conversion_rate for any requested grain and already excludes test traffic.

Use this example to see how the query, metric, source and component references fit together. Replace the project, Data Marts, fields, join, target and business rules with verified values from the user's project. The example contains only the definition.

\`\`\`json
{
  "version": 1,
  "title": "Sales plan and performance",
  "project": { "id": "example-project", "title": "Example retailer" },
  "currency": "USD",
  "time_zone": "America/New_York",
  "primary_metric": "revenue",
  "periods": { "default": "ytd" },
  "anchor": { "query": "latest_order", "value": "order_date | MAX" },
  "queries": {
    "latest_order": {
      "data_mart_id": "example-orders", "scope": "static", "label": "Latest order date in Orders",
      "input": { "fields": ["order_date"], "filters": [{ "field": "is_test", "operator": "eq", "value": false }],
        "aggregations": [{ "field": "order_date", "function": "MAX" }] }
    },
    "daily_revenue": {
      "data_mart_id": "example-orders", "scope": "range", "date_field": "order_date", "label": "Daily revenue from Orders",
      "input": {
        "fields": ["order_date", "net_revenue"],
        "filters": [{ "field": "is_test", "operator": "eq", "value": false }],
        "date_buckets": [{ "field": "order_date", "unit": "DAY" }],
        "aggregations": [{ "field": "net_revenue", "function": "SUM" }], "limit": 366
      }
    },
    "planned_revenue": {
      "data_mart_id": "example-plan", "scope": "static", "label": "Daily plan from Sales Plan",
      "input": { "fields": ["plan_date", "revenue_goal"], "limit": 1000 }
    },
    "channel_revenue": {
      "data_mart_id": "example-orders", "scope": "window", "date_field": "order_date",
      "label": "Order revenue by session channel",
      "input": {
        "fields": ["sessions__channel", "net_revenue"],
        "filters": [{ "field": "is_test", "operator": "eq", "value": false }],
        "aggregations": [{ "field": "net_revenue", "function": "SUM" }], "limit": 100
      }
    },
    "period_conversion": {
      "data_mart_id": "example-sessions", "scope": "window", "date_field": "session_date",
      "label": "Period conversion from Sessions", "input": { "fields": ["conversion_rate"] }
    },
    "monthly_conversion": {
      "data_mart_id": "example-sessions", "scope": "range", "date_field": "session_date",
      "label": "Monthly conversion from Sessions",
      "input": {
        "fields": ["session_date", "conversion_rate"],
        "date_buckets": [{ "field": "session_date", "unit": "MONTH" }], "limit": 36
      }
    }
  },
  "metrics": {
    "revenue": {
      "label": "Settled revenue", "kind": "additive", "format": "currency", "direction": "up",
      "about": "Orders records settled revenue per order. The dashboard excludes test orders and adds the daily amounts.",
      "series": { "query": "daily_revenue", "date": "order_date", "value": "net_revenue | SUM" },
      "plan": { "query": "planned_revenue", "date": "plan_date", "value": "revenue_goal", "grain": "day" },
      "sources": [
        { "role": "Fact", "data_mart_id": "example-orders", "title": "Orders", "fields": [{ "name": "net_revenue" }, { "name": "order_date" }, { "name": "is_test" }] },
        { "role": "Plan", "data_mart_id": "example-plan", "title": "Sales Plan", "fields": [{ "name": "plan_date" }, { "name": "revenue_goal" }], "text": "The Sales context names this plan." }
      ]
    },
    "conversion": {
      "label": "Session conversion rate", "kind": "ratio", "format": "percent", "direction": "up",
      "about": "Sessions calculates the share of sessions with an order over the requested period.",
      "window": { "query": "period_conversion", "value": "conversion_rate" },
      "series": { "query": "monthly_conversion", "date": "session_date", "value": "conversion_rate" },
      "target": { "value": 0.03, "horizon": "period", "label": "Sales context" },
      "sources": [
        { "role": "Fact", "data_mart_id": "example-sessions", "title": "Sessions", "fields": [{ "name": "conversion_rate" }, { "name": "session_date" }] },
        { "role": "Target", "text": "The Sales context sets this target. “At least 3% of sessions should produce an order in each reporting period.”" }
      ]
    }
  },
  "pages": [
    { "title": "Overview", "components": [
      { "type": "scorecards", "metrics": ["revenue", "conversion"] },
      { "type": "plan_vs_fact", "metric": "revenue", "mode": "monthly", "title": "Revenue against plan", "tags": ["Fact", "AI calc", "Estimate"], "description": "Monthly revenue against the daily plan, with an estimate for the current month." },
      { "type": "drivers", "from": ["by_channel"], "top": 5, "title": "Channels with the largest revenue changes", "tags": ["Fact", "Estimate", "Hypothesis"], "description": "Channels ranked by the size of their change in settled revenue.",
        "playbook": { "by_channel": {
          "down": {
            "do": ["Review the campaigns that send traffic through this channel.", "Prioritize changes after identifying which campaigns account for the decline."],
            "check": ["Did order volume fall?", "Did the value of settled orders fall?"]
          },
          "up": {
            "do": ["Review the campaigns behind the increase.", "Check whether the strongest campaigns can serve more customers."],
            "check": ["Did more sessions convert?", "Did a few large orders account for the increase?"]
          }
        } }
      }
    ] },
    { "title": "Sales", "components": [
      { "type": "scorecards", "metrics": ["revenue", "conversion"] },
      { "type": "plan_vs_fact", "metric": "revenue", "mode": "cumulative", "title": "Revenue against the year’s plan", "tags": ["Fact", "AI calc", "Estimate"], "description": "Cumulative settled revenue and plan over the year, with a full-year estimate when history permits." },
      { "type": "trend", "metric": "conversion", "title": "Conversion by month", "span": 3, "tags": ["Fact"], "description": "Sessions calculates each month's rate against the Sales target." },
      { "type": "breakdown", "id": "by_channel", "query": "channel_revenue", "metric": "revenue",
        "dimension": "sessions__channel", "dimension_label": "Channel", "value": "net_revenue | SUM", "span": 3, "top": 8,
        "title": "Revenue by channel", "tags": ["Fact"], "description": "Settled order revenue grouped by the channel of the session that produced each order.",
        "sources": [
          { "role": "Fact", "data_mart_id": "example-orders", "title": "Orders", "fields": [{ "name": "net_revenue" }, { "name": "order_date" }, { "name": "is_test" }] },
          { "role": "Channel", "data_mart_id": "example-sessions", "title": "Sessions", "via": "Orders joins to Sessions on session_id.", "fields": [{ "name": "channel" }] }
        ]
      },
      { "type": "waterfall", "from": "by_channel", "title": "Change in revenue by channel", "tags": ["AI calc"], "description": "Channel changes connect the comparison total to the current total." },
      { "type": "table", "from": "by_channel", "title": "Channel details", "tags": ["Fact", "AI calc"], "description": "Revenue for both periods and each channel's share of the total." }
    ] },
    { "title": "Data", "components": [
      { "type": "data", "title": "About these numbers" },
      { "type": "notes", "items": ["The revenue plan covers the current year. Earlier years have no planned amounts."] }
    ] }
  ],
  "improvements": [
    { "text": "Add a device category to Sessions so Sales can compare conversion on mobile and desktop.", "data_mart_id": "example-sessions" }
  ]
}
\`\`\`

Opening Overview can use up to ten MCP Query Runs. Its inputs are one anchor, three daily chunks, one plan, two channel windows, two conversion windows and one monthly series. The Sales page reuses those inputs in the same open view.`;

export const DASHBOARD_FORECAST_GUIDE = `OWOX guide: Forecast dashboards

A forecast dashboard shows next year's revenue, new customers, CAC, operating profit and cash need. The viewer moves levers on the page. Use it when the user asks for a forecast, unit economics, CAC payback, next year's ad budget or the cash that growth needs. It is a render_dashboard definition with a forecast section. First read get_owox_guide({topic: "dashboards"}). Its rules for the renderer, project discovery, branding, the test budget, the access consent, saving and edits apply here. This guide replaces its setup questions 1–3 and its page plan.

Never put a number into the definition. A baseline is an OWOX field or a fixed operation on OWOX fields. The page calculates the forecast from the baselines and the levers. The only number you write is the user's own figure in an input baseline.

Who calculates what
- Fact: a value that OWOX returned. It is a field, or a series summed over months (field and series baselines).
- Assumption: a baseline that the page calculates from Facts by a fixed rule (ratio, cohort_curve and seasonality baselines). The page marks each one with “!”. A ratio and a cohort_curve carry suggest, the calculated field that makes the baseline a Fact.
- Your input: a number the user gave in their own words (input baselines, with quote).
- Estimate: the forecast, which the page calculates from the baselines and the levers.
- Baselines are a narrow exception to the rule against page arithmetic across queries. Prefer a calculated field when one exists. Then the baseline is a field and a Fact.

Window, anchor and queries
- The anchor is the last complete day of the revenue Data Mart. Set anchor to a static MAX query of its date. A day from today on is still being written.
- The window is the last 12 full months up to the anchor. It ends at the last full month of the earliest source in forecast.source_dates. Ad spend often ends some days before orders. Every baseline reads the same window.
- When the anchor is not the last day of its month, that month is partial. No baseline uses it. The chart shows it as a hatched Fact.
- The horizon starts in the month after the anchor's month. It is 12 months (next_12_months) or runs through December of next year (through_next_december).
- A trailing query has date_field and months. With months=24, it reads a monthly series over the 24 months to the anchor. It needs a MONTH date bucket on date_field and a limit of at least 49. With months=12, it reads one total over the window and has no date buckets.
- A cohort query has acquired_field and ordered_field. Select both dates and one aggregated value. Use a MONTH date bucket on both dates and limit=1000. It reads the 36 months to the anchor on both dates.
- The viewer adds the date filters. The filters and slices of a forecast query hold business rules only. OWOX rejects a number or a date there.

Baselines
- revenue (required): a series of a revenue field by month.
- spend: a series of an ad spend field by month. Without spend, the forecast covers existing customers only and has no budget or CAC lever.
- new_customers: a series that counts customers by a valid acquisition date.
- cac: a field for CAC, or a ratio of spend to new_customers over the window. This CAC is blended: it includes organic customers.
- A cohort_curve gives the revenue per new customer by month since the first order. It reads a cohort query. Its sizes names the new-customers series. The series and the cohort query must count by the same acquisition date field.
- A seasonality baseline for spend and one for revenue. Its “of” names a series.
- margin (required): a field for gross margin, a ratio of profit to revenue fields, or Your input with the user's number. Read the description of a margin field. A margin that is already net of marketing is not usable, because the model subtracts spend separately.
- fixed_costs: Your input for the fixed costs per month. Set value to null to leave them out. Then the page shows the contribution until the viewer sets the fixed costs lever.
- aov (required): the average order value, as a field or a ratio. The page uses it for the first month of a new customer when it has no cohort curve.
- customer_base: the customers with an order in the window, as a field. A cohort_curve needs it. The page uses it when the acquisition date is not valid.

How the page calculates
- Acquisition date. A registration date is often not an acquisition date: customers registered in 2026 can have orders from 2024. In the probe, reject the field if a cohort has revenue in a month before its acquisition month. The page repeats this check on each load. If no field passes, the page uses no_curve. Then suggest a First Order Date: a SQL Data Mart with each customer's first order, joined to the orders Data Mart on the customer ID.
- cohort_curve. The page divides the cumulative revenue per customer at age k+1 by that at age k. It uses the cohorts seen at both ages, weighted by size. Ages after the last age that 3 or more cohorts reach use the mean of the last three measured ages. Customers acquired in the loaded range follow the curve at their age. Earlier customers keep their window revenue times the ratio of the window to the 12 months before it. The page scales the cohort of the partial anchor month to a full month. If OWOX truncates the cohort result, the page uses no_curve.
- no_curve. The first month is the average order value. Later months are (window revenue − new customers × average order value) ÷ the months with revenue in the window ÷ customer base. Existing customers keep the window's repeat revenue, times revenue seasonality.
- seasonality. The page divides each calendar month's value over the 24 months to the window's end by its centred 12-month moving average. It normalises the result to a mean of 1. With fewer than 24 months, each month has the same weight, and the page says so.
- The model for each horizon month t = 1…H. budget_t = B × spend seasonality(t) ÷ Σ spend seasonality. B is the budget lever, the total of the horizon. CAC, first-month revenue, gross margin and fixed costs move in a straight line from the baseline at t = 1 to the lever's target at t = H. The viewer sets repeat revenue (per new customer, months 2–12) and existing customers' monthly revenue in money. Both act as multipliers that start from 1. New customers N_t = budget_t ÷ CAC_t. New revenue_t = Σ over j ≤ t of N_j × r(t − j), where r is the revenue per new customer at that age. Revenue_t = existing customers' revenue_t + new revenue_t. Gross profit = revenue × margin. Operating profit_t = gross profit − budget − fixed costs. Cumulative cash is its running sum. Peak cash need = max(0, −lowest cumulative cash).
- Lever ranges come from the page: half to double the baseline, margin 0–100% and fixed costs from 0 to double. If the user left fixed costs out, their range ends at half of existing customers' monthly revenue. The definition never sets a target or a range.
- Blended CAC overstates how new customers scale with budget. At zero budget the model wins no customers. Say so in the notes.

Read the project
- Call get_project_context and list_contexts. Use get_relevant_data_marts_by_prompt for each input: revenue (orders, order lines), ad spend, new customers (a first-order or acquisition date), margin (profit, cost of goods) and average order value.
- Call get_data_mart_details_by_id for each Data Mart you use. Use detail_level="with_joined_fields" when a date is in a joined Data Mart. Copy field names exactly.
- Map each baseline to a Fact or an Assumption. You choose the fields that count as “new customer” and “spend”. Do not ask the user. Show the choice when you present the page.
- Record the gaps: no valid acquisition date, no margin field, no spend, ratios that exist only as two raw fields.

Ask the forecast questions
Ask question 1 alone and wait for the reply. Then ask the other questions together. Use the host's choice control, as the dashboards guide describes. Use plain words without abbreviations.

1. What should this forecast help you decide? Offer “Next year's ad budget”, “Whether new customers pay back what they cost”, “How much cash growth needs before it pays off” and “Not sure: full unit economics”. Use the answer for the title, the lede and the notes.
2. Which horizon? Offer “Next 12 months” and “Through December” of next year.
3. Which costs does OWOX not hold? Ask for the gross margin only when no usable margin field exists. For fixed costs per month, offer “Leave fixed costs out” and “I'll type them”. Never offer a figure of your own. A figure the user types becomes an input baseline with the user's words in quote.
4. Which look should it use? Use question 4 of the dashboards guide.

Add the access consent from the host rules of the dashboards guide to the turn with questions 2–4. If spend and revenue use different currencies, stop and ask which currency to use. Never convert.

Probe the queries
- Ask the user to approve the test budget, as the dashboards guide describes. Then run each query one time with query_data_mart and the date filters that the page adds. Run at most four probes at a time.
- Probe the anchor and the MAX date of each source. Probe a 24-month trailing query from the first day of its first month to the anchor. Probe a 12-month trailing query over the window. Probe the cohort query over the 36 months to the anchor on both dates. Use gte with the first day and lt with the day after the last day.
- Check the column names, for example "net_revenue | SUM" for an aggregate. Check that no result is truncated.
- Check the acquisition date: no cohort has revenue before its acquisition month.
- Check the currencies and the description of the margin field.
- Check that the baselines are plausible. Calculate CAC, margin and first-month revenue yourself one time. Keep these numbers for the calculated fields. Never write them into the definition.

Write the definition
- Follow the input schema of render_dashboard. Use one Forecast page with forecast_levers, forecast_cards, forecast_chart and forecast_assumptions, then the Data page. A dashboard with forecast blocks only has no period selector.
- forecast.horizon is next_12_months or through_next_december.
- forecast.source_dates lists {query, value} for the static MAX query of each source that can end before the anchor. A source can end up to 24 months before the anchor.
- forecast.baselines holds named entries with op, label and an optional format. A series has {query, date, value} over a 24-month trailing query. A field has {query, value} over a 12-month trailing query. A ratio has {numerator, denominator, suggest}, and each part names a series or field baseline. A cohort_curve has {query, sizes, suggest}. A seasonality has {of}. An input has {value, source: "user answer", quote}, and its value is a number or null.
- suggest is {data_mart_id, name, formula, description}. It describes the calculated field that makes the Assumption a Fact.
- The page reads the keys revenue, spend, new_customers, cac, margin, fixed_costs, aov and customer_base. Set format on each other baseline.
- forecast.levers lists the levers to show, in order: budget, cac, first_month_revenue, repeat, existing, margin and fixed_costs.
- Use the tags Assumption and Your input next to Fact and Estimate.
- Keep observed figures out of titles, descriptions and notes. The page shows the numbers. render_dashboard warns when the lede, a description, a note or an improvement quotes a figure. In a dashboard that also has review blocks, the warning applies to the descriptions of the forecast blocks only, and the other text can quote a documented target. Correct that text and send the definition again.
- Send the definition to render_dashboard and save it with get_dashboard_file, as the dashboards guide describes.

Forecast example
This fictional retailer has Orders, Customers and Ad Spend Data Marts. Orders joins to Customers on the customer ID. Customers holds each customer's first order date. No Data Mart holds CAC, margin or average order value, so the page calculates them as Assumptions. The user left fixed costs out. Opening the page uses eight MCP Query Runs. Replace the project, Data Marts, fields and joins with verified values from the user's project.

\`\`\`json
{
  "version": 1,
  "title": "Unit economics forecast",
  "lede": "Next year's revenue, new customers and profit at the current ad budget. Move the levers to try another budget, CAC or margin.",
  "project": { "id": "example-project", "title": "Example retailer" },
  "currency": "USD",
  "time_zone": "America/New_York",
  "anchor": { "query": "latest_order", "value": "order_date | MAX" },
  "queries": {
    "latest_order": { "data_mart_id": "example-orders", "scope": "static", "label": "Latest order date in Orders",
      "input": { "fields": ["order_date"], "aggregations": [{ "field": "order_date", "function": "MAX" }] } },
    "latest_spend": { "data_mart_id": "example-ad-spend", "scope": "static", "label": "Latest spend date in Ad Spend",
      "input": { "fields": ["date"], "aggregations": [{ "field": "date", "function": "MAX" }] } },
    "monthly_revenue": { "data_mart_id": "example-orders", "scope": "trailing", "months": 24, "date_field": "order_date", "label": "Net revenue by month from Orders",
      "input": { "fields": ["order_date", "net_revenue"], "aggregations": [{ "field": "net_revenue", "function": "SUM" }],
        "date_buckets": [{ "field": "order_date", "unit": "MONTH" }], "limit": 49 } },
    "monthly_spend": { "data_mart_id": "example-ad-spend", "scope": "trailing", "months": 24, "date_field": "date", "label": "Ad spend by month from Ad Spend",
      "input": { "fields": ["date", "spend"], "aggregations": [{ "field": "spend", "function": "SUM" }],
        "date_buckets": [{ "field": "date", "unit": "MONTH" }], "limit": 49 } },
    "monthly_new_customers": { "data_mart_id": "example-customers", "scope": "trailing", "months": 24, "date_field": "first_order_date", "label": "New customers by first order month from Customers",
      "input": { "fields": ["first_order_date", "customer_id"], "aggregations": [{ "field": "customer_id", "function": "COUNT_DISTINCT" }],
        "date_buckets": [{ "field": "first_order_date", "unit": "MONTH" }], "limit": 49 } },
    "cohort_revenue": { "data_mart_id": "example-orders", "scope": "cohort", "acquired_field": "customers__first_order_date", "ordered_field": "order_date", "label": "Net revenue by first order month and order month",
      "input": { "fields": ["customers__first_order_date", "order_date", "net_revenue"], "aggregations": [{ "field": "net_revenue", "function": "SUM" }],
        "date_buckets": [{ "field": "customers__first_order_date", "unit": "MONTH" }, { "field": "order_date", "unit": "MONTH" }], "limit": 1000 } },
    "window_totals": { "data_mart_id": "example-orders", "scope": "trailing", "months": 12, "date_field": "order_date", "label": "Gross profit, net revenue and orders over the window",
      "input": { "fields": ["gross_profit", "net_revenue", "order_id"], "limit": 1,
        "aggregations": [{ "field": "gross_profit", "function": "SUM" }, { "field": "net_revenue", "function": "SUM" }, { "field": "order_id", "function": "COUNT_DISTINCT" }] } },
    "window_customers": { "data_mart_id": "example-orders", "scope": "trailing", "months": 12, "date_field": "order_date", "label": "Customers with an order in the window",
      "input": { "fields": ["customer_id"], "aggregations": [{ "field": "customer_id", "function": "COUNT_DISTINCT" }], "limit": 1 } }
  },
  "metrics": {},
  "forecast": {
    "horizon": "next_12_months",
    "source_dates": [{ "query": "latest_spend", "value": "date | MAX" }],
    "baselines": {
      "revenue": { "op": "series", "label": "Net revenue", "query": "monthly_revenue", "date": "order_date", "value": "net_revenue | SUM" },
      "spend": { "op": "series", "label": "Ad spend", "query": "monthly_spend", "date": "date", "value": "spend | SUM" },
      "new_customers": { "op": "series", "label": "New customers", "query": "monthly_new_customers", "date": "first_order_date", "value": "customer_id | COUNTUNIQUE" },
      "cac": { "op": "ratio", "label": "Blended CAC", "numerator": "spend", "denominator": "new_customers",
        "suggest": { "data_mart_id": "example-customers", "name": "blended_cac", "formula": "ad spend ÷ new customers by month, in a SQL Data Mart that reads Ad Spend and Customers", "description": "Ad spend per customer won in the same month. Organic customers are included." } },
      "curve": { "op": "cohort_curve", "label": "Net revenue per new customer by month since the first order", "query": "cohort_revenue", "sizes": "new_customers",
        "suggest": { "data_mart_id": "example-orders", "name": "months_since_first_order", "formula": "DATE_DIFF(order date, first order date, MONTH)", "description": "Months between the customer's first order and this order. 0 is the first month." } },
      "season_spend": { "op": "seasonality", "label": "Spend seasonality", "of": "spend" },
      "season_revenue": { "op": "seasonality", "label": "Revenue seasonality", "of": "revenue" },
      "gross_profit": { "op": "field", "label": "Gross profit over the window", "format": "currency", "query": "window_totals", "value": "gross_profit | SUM" },
      "revenue_window": { "op": "field", "label": "Net revenue over the window", "format": "currency", "query": "window_totals", "value": "net_revenue | SUM" },
      "orders_window": { "op": "field", "label": "Orders over the window", "format": "number", "query": "window_totals", "value": "order_id | COUNTUNIQUE" },
      "aov": { "op": "ratio", "label": "Average order value", "numerator": "revenue_window", "denominator": "orders_window",
        "suggest": { "data_mart_id": "example-orders", "name": "average_order_value", "formula": "SUM(net_revenue) ÷ COUNT DISTINCT(order_id)", "description": "Net revenue per order." } },
      "customer_base": { "op": "field", "label": "Customers with an order in the window", "format": "number", "query": "window_customers", "value": "customer_id | COUNTUNIQUE" },
      "margin": { "op": "ratio", "label": "Gross margin", "numerator": "gross_profit", "denominator": "revenue_window",
        "suggest": { "data_mart_id": "example-orders", "name": "gross_margin", "formula": "SUM(gross_profit) ÷ SUM(net_revenue)", "description": "Gross profit as a share of net revenue, before marketing." } },
      "fixed_costs": { "op": "input", "label": "Fixed costs per month", "value": null, "source": "user answer", "quote": "" }
    },
    "levers": ["budget", "cac", "first_month_revenue", "repeat", "existing", "margin", "fixed_costs"]
  },
  "pages": [
    { "title": "Forecast", "components": [
      { "type": "forecast_levers", "title": "Levers", "description": "Move a lever and every number below follows." },
      { "type": "forecast_cards", "title": "Next 12 months" },
      { "type": "forecast_chart", "title": "Revenue by month", "description": "The last 12 full months as recorded, then the forecast for existing customers and for the customers the budget wins." },
      { "type": "forecast_assumptions", "title": "Baselines and assumptions", "description": "Each number the forecast starts from, its source and the calculated field that makes it a Fact." }
    ] },
    { "title": "Data", "components": [
      { "type": "data" },
      { "type": "notes", "items": ["CAC is blended: ad spend divided by all new customers, organic customers included. A budget of zero wins no customers in this model."] }
    ] }
  ]
}
\`\`\`

What the viewer gets
- The Levers block has a scenario selector. Default is today's values. Lever positions stay in each viewer's browser until the viewer saves a scenario.
- A save icon appears when the levers differ from the selected scenario. The viewer saves a new scenario or updates one of their own scenarios. The viewer can delete their own scenarios.
- A scenario stores each lever as a share of its baseline, not as an amount. On a saved Artifact, saved scenarios are in the Artifact's shared storage. Each person who can open the page sees them and can apply them. A viewer needs the Contributor role to save. In a preview and on a private Site, scenarios stay in the viewer's browser.
- The download icon saves the forecast as a CSV file with the levers, months and baselines. The icon shows when the host can save a file.
- On a saved Artifact and in a preview, the Google Sheets icon exports the source data from OWOX, not the forecast.
- Scenarios and downloads do not go into OWOX.

Present the forecast
- Say what the page shows and for which horizon. Give the number of MCP Query Runs of the first open.
- Name the baselines that are Facts and those that are Assumptions. Say how the page calculates each Assumption. Name the fields you chose as “new customer” and “spend”.
- Name the mode: the cohort curve, or the first order value plus repeat revenue. Give the reason.
- Explain the levers, the scenarios, the download and the Google Sheets icon for the user's host.
- Give the sharing rules of the dashboards guide. To save shared scenarios on a saved Artifact, a viewer needs the Contributor role.

Make the Assumptions Facts
- When the user is satisfied, offer the calculated fields in one table: Data Mart, field name, formula and description. Write nothing without the user's explicit yes.
- On yes, read get_owox_guide({topic: "data_mart_setup"}). For each field, call get_data_mart_setup. Then call update_data_mart_schema with the complete schema plus the new field. The call replaces the whole schema, so never send only the new field. Then call validate_data_mart.
- Query the new field over the window and compare it with your probe value. If the difference is within 1%, change a ratio baseline to a field. A cohort_curve and a seasonality stay Assumptions. Send the changed definition to render_dashboard and update the saved Artifact or Site. If the difference is larger, stop and explain it. A join that multiplies rows is the usual cause.
- A ratio across two Data Marts, such as CAC from spend and customers, usually needs a SQL Data Mart that reads both by month. Propose it. Create it only on the user's yes. If the user cannot edit the Data Mart, give the user the text for its Data Owner.

Never
- Put a number into a baseline. Only an input holds a figure, and only the user's figure with the user's words.
- Divide two queries outside a declared baseline, or show a baseline without its Fact, Assumption or Your input label.
- Set lever targets or ranges in the definition.
- Write a calculated field, change a schema or create a Data Mart without the user's yes.`;
