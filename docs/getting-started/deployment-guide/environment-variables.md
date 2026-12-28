# Environment Variables

This document describes how to configure environment variables for working with OWOX Data Marts.
The system automatically loads configuration when starting the application with the `owox serve` command.

## Table of Contents

- [Core Principles](#core-principles)
- [Configuration Methods](#configuration-methods)
- [Environment Loading Priority](#environment-loading-priority)
- [Troubleshooting](#troubleshooting)

## Core Principles

OWOX Data Marts can receive environment variables in two ways:

- **From system environment** - variables set directly in the runtime environment
- **From configuration file** - variables loaded from a `.env` file

Depending on the selected database type for the backend (`DB_TYPE`) and identity provider (`IDP_PROVIDER`), you need to set the corresponding additional environment variables:

- **For `DB_TYPE=mysql`** - add MySQL connection variables (`DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD`, `DB_DATABASE`)
- **For `IDP_PROVIDER=better-auth`** - add Better Auth variables (`IDP_BETTER_AUTH_SECRET`, `IDP_BETTER_AUTH_BASE_URL`, etc.)
- **For the MCP server on a self-managed deployment** - set `IDP_PROVIDER=better-auth`, the public HTTPS `PUBLIC_ORIGIN` and, for Report Runs, `LICENSE_KEY`. See [Enable the MCP Server on a Self-Managed Deployment](mcp-server.md)
- **For Report Run execution on self-managed deployments** - follow [Configure a Self-Managed License Key](license-key-setup.md) to create a LICENSE-bound key in [Project Settings → License keys](../../project/license-keys.md), match it to `PUBLIC_ORIGIN`, and set it as `LICENSE_KEY`. Without a valid key the deployment runs as `COMMUNITY`: configuration stays fully available, but Report Runs finish as `RESTRICTED`. When the key's project uses all its credits, **Upgrade your plan** in the run error opens **Plans and pricing** of that project in OWOX Data Marts Cloud
- **For the shared Cloud deployment** - provision a separate INTERNAL-bound `LICENSE_KEY` through the deployment secret process; Project Settings never issues this key. It must be bound to the Cloud `PUBLIC_ORIGIN`, must not carry a customer billing project, and requires the complete `BALANCE_ENDPOINT_*` integration. Rotate it through the same secret process and retain every old signing key until the last license it signed expires
- **For OWOX Storage (OWOX Cloud only)** - set `OWOX_STORAGE_ENGINE=bigquery` together with the `BALANCE_ENDPOINT_*` variables, because Integrated Backend creates and deletes the datasets of each OWOX Storage and gives them to the service account of the storage's project, which its Transformations use too. Optionally set `OWOX_STORAGE_STORAGE_LIMIT_GIB` (the size limit of each storage, the same on every plan; default 100). No key is used. Integrated Backend keeps the datasets in one GCP project and runs the jobs of the storages in another, a process project. In the datasets project, grant every identity ODM runs as (in OWOX Cloud, the Workload Identity principal of each ODM workload that serves requests or runs jobs) `roles/bigquery.metadataViewer` (list the tables of a storage and read their sizes; it gives no access to table data). Integrated Backend grants `roles/iam.serviceAccountTokenCreator` on the service account of each project with a storage to the members in its `owox-storage.token-creator-members` setting, so add these identities there. A partial setup stops startup
  - **Only in a deployment whose identities are token creators.** Set `OWOX_STORAGE_ENGINE` only in a deployment whose identities are in `owox-storage.token-creator-members` of the Integrated Backend that `BALANCE_ENDPOINT_BASE_URL` points to. In another deployment, for example a staging deployment that calls the production Integrated Backend, the create succeeds and makes real datasets, but ODM cannot impersonate the account, so every query and connector run of the storage fails
  - **Number of projects with a storage.** The service account of each project with an OWOX Storage is one member of the `roles/bigquery.jobUser` binding of the process project. One IAM allow policy holds at most 1,500 principals. At this limit, every first storage of a project and every restore of a project's only storage fails. Before about 1,200 such projects, a second process project is necessary. It needs changes in Integrated Backend and in ODM, because both know only one process project (see **Project ids**). The deletion of a project's last storage frees its member
  - **Project ids.** Do not change the datasets project or the process project of Integrated Backend while storages exist. ODM keeps both ids for each storage, and a restore that returns another id fails. Another project for new storages needs changes in Integrated Backend and in ODM
  - **Credentials of ODM.** ODM impersonates the service accounts of the projects with its Application Default Credentials. Runs of custom connectors (connectors with a manifest) start with a reduced environment. That environment does not pass `GOOGLE_APPLICATION_CREDENTIALS`. Bundled connectors get the full environment. So ODM must get its credentials from the metadata server (GKE Workload Identity or a Compute Engine service account). A key file set in `GOOGLE_APPLICATION_CREDENTIALS` does not reach custom connector runs, and their loads into an OWOX Storage fail
  - **First load into a new storage.** Google applies the access of ODM to the service account of a new or restored storage, and the permission of that account to run jobs, with a delay. ODM waits up to 45 seconds for both before the create or restore completes. Sometimes Google needs more time, up to about a minute. Then a load that starts in this time fails. Start the load again
  - **Daily query limit.** ODM counts no query bytes. Daily quotas of the process project cap them: one quota for the service account of each project, which its storages in US and EU share, and one for all storages together. At a quota, the process project refuses the queries and connector loads of the storages it covers until midnight Pacific Time. ODM shows its own message for a refused query, and a refused connector run shows the error of Google Cloud. A larger limit for one project needs a larger per-user quota, which applies to every project. Before a query runs on an OWOX Storage, ODM runs a dry run and refuses every statement other than `SELECT`
- **For the Cloud deployment that issues customer license keys** - set `LICENSE_ISSUANCE_ENABLED=true` together with `LICENSE_SIGNING_SERVICE_ACCOUNT_KEY_JSON` (a user-managed key of the OWOX license service account, injected from the secret store) and the `BALANCE_ENDPOINT_*` variables. Self-managed deployments never set these

OWOX Cloud deployments using `IDP_PROVIDER=owox-better-auth` can enable **My profile**
by setting `CLOUD_ACCOUNT_API_ORIGIN` to the HTTPS origin of Integrated Backend.
Deploy the Account API and allow the App origin in Integrated Backend before
setting this optional variable. The app validates the configured origin at startup.

OWOX Cloud deployments using `IDP_PROVIDER=owox-better-auth` can enable project creation,
renaming and deletion by setting `CLOUD_PROJECT_API_ORIGIN` to the HTTPS origin of Integrated
Backend. Deploy the project-management API and allow the App origin in Integrated Backend
before setting this optional variable. The app validates the configured origin at startup.

In OWOX Cloud, App uses Integrated Backend to switch projects in an existing session.
Deploy the read-only project lookup in Analytics first, then deploy the project-switch endpoint
in Integrated Backend before updating App. Integrated Backend also uses the Analytics lookup
to refresh existing view-only sessions.

The [.env.example](https://github.com/OWOX/owox-data-marts/blob/main/.env.example) file in the project root directory is a starting point with the most common variables. The sections below describe the variables it leaves out.

## Configuration Methods

You can configure environment variables using one of the following methods:

### Option A: Through Configuration File

By default, the `owox serve` command looks for a `.env` file in the current directory (where you run the command).

#### Creating Configuration File

Create and edit the `.env` file and set the values required for your configuration:

```bash
# Common variables
PORT=3030
LOG_FORMAT=pretty

# Database
DB_TYPE=sqlite
SQLITE_DB_PATH=./database/backend.db

# Identity provider
IDP_PROVIDER=none
```

#### Running the Application

Various ways to specify the path to the file:

```bash
# 1. If .env is in the current directory
owox serve

# 2. If .env is in another location - via flag
owox serve --env-file /path/to/.env
owox serve -e /path/to/.env
```

### Option B: Through Docker/Containers

When using containers, environment variables are passed from outside the container inside through the corresponding platform mechanisms (Docker, Kubernetes, etc.).

> **🐳 Containers**: Environment variables are set outside the container and passed inside during startup. Inside the container, the application sees them as regular environment variables.

### Option C: Through Hosting Platform

Most hosting platforms provide their own interface for setting environment variables. Usually it's an "Environment Variables" or "Config Vars" section in project settings.

### Option D: Through Command Line Arguments

Some environment variables can be configured directly through command line arguments. This option provides the highest priority for configuration:

```bash
# Using command line arguments (highest priority)
owox serve --port 3030 --log-format json

# Combined with environment file
owox serve --env-file .env.production --port 3030
```

> **⚠️ Limited scope**: Only a limited set of variables can be configured through command line arguments. Currently supported: `PORT` (via `--port`), `HOST` (via `--host`) and `LOG_FORMAT` (via `--log-format`). For other variables, use environment files or system environment variables.

### Option E: Through Environment Variables

Set environment variables directly before running the command:

```bash
# Linux/macOS/Windows (Git Bash)
DB_TYPE=sqlite SQLITE_DB_PATH=./database/backend.db IDP_PROVIDER=none owox serve

# Windows (Command Prompt)
set DB_TYPE=sqlite && set SQLITE_DB_PATH=./database/backend.db && set IDP_PROVIDER=none && owox serve

# Windows (PowerShell)
$env:DB_TYPE="sqlite"
$env:SQLITE_DB_PATH="./database/backend.db"
$env:IDP_PROVIDER="none"
owox serve
```

## Environment Loading Priority

This section describes the internal logic of the environment variable loading system. Understanding this order will help you configure the correct setup and diagnose problems.

The system loads environment variables in the following priority order (highest to lowest):

### 1. Command Line Arguments (Highest Priority)

Variables specified through command line arguments override all other sources:

```bash
owox serve --port 3030 --log-format json
```

> **⚠️ Note**: Only `--port`, `--host` and `--log-format` are currently supported as command line arguments.

### 2. System Environment Variables

Variables set directly in the runtime environment (system environment variables or variables set through hosting platform interfaces).

### 3. Explicitly Specified Environment File

When you specify a path to a configuration file via `--env-file`:

```bash
owox serve --env-file /path/to/.env.production
```

### 4. Default .env File

If no environment file is explicitly specified, the system looks for a `.env` file in the current directory:

```bash
owox serve
```

### 5. Default Values (Lowest Priority)

If variables are not set through any of the above methods, the system uses default values:

```text
PORT=3000
LOG_FORMAT=pretty
```

### Priority Example

**Example demonstrating priority:**

```bash
# All these sources can provide PORT value:
# 1. Command line argument (highest priority): --port 3030
# 2. System environment: export PORT=3010
# 3. Explicitly specified file: PORT=3020 in custom.env
# 4. Default .env file: PORT=3000
# 5. Default value: PORT=3000 (lowest priority)

owox serve --env-file custom.env --port 3030
# Result: PORT=3030 (from command line argument)
```

## Public URLs

- **PUBLIC_ORIGIN**: Base public URL of the application (scheme + host [+ optional port]).
  - Examples: `http://localhost:3000`, `https://data-marts.example.com`
  - Default: `http://localhost:${PORT}`
  - In production, set this to your actual deployment URL.
  - For a licensed self-managed deployment, it must match the Public origin of the configured [license key](license-key-setup.md).

- **LOOKER_STUDIO_DESTINATION_ORIGIN**: Public origin used to generate the deployment URL for the Data Studio Destination.
  - If empty, it falls back to `PUBLIC_ORIGIN`.
  - Example: `https://looker.example.com`

- **MCP_DYNAMIC_CLIENT_ALLOWED_REDIRECT_ORIGINS**: Web AI assistants that can connect to the MCP server: the HTTPS origins of their OAuth callbacks, separated by commas.
  - The list does not apply to OAuth callbacks over HTTP on localhost (`http://localhost`, `http://127.0.0.1` or `http://[::1]`). Desktop and command-line clients, such as Claude Code, use them.
  - Default: `https://claude.ai,https://chatgpt.com,https://grok.com,https://x.ai`. These are the origins of Claude, ChatGPT and Grok on the web and in their desktop apps.
  - A set value replaces the default. Include all origins that you need. An empty value allows only HTTP callbacks on localhost.

- **MCP_DYNAMIC_CLIENT_REGISTRATION_ENABLED**: Lets new AI assistants register with the MCP server.
  - Default: `true`.
  - `false` rejects new registrations. Assistants that are already registered continue to work.

- **MCP_PUBLIC_BASE_URL**: Public origin of the MCP server.
  - Default: `PUBLIC_ORIGIN`. A self-managed deployment serves MCP at `${PUBLIC_ORIGIN}/mcp` and does not need this variable.
  - Example for OWOX Cloud: `https://mcp.owox.com`
  - `MCP_OAUTH_RESOURCE` defaults to `${MCP_PUBLIC_BASE_URL}/mcp` when not set.
  - Project-specific MCP URLs are derived from this value. For `MCP_PUBLIC_BASE_URL=https://mcp.owox.com`, the project URL format is `https://{projectId}.mcp.owox.com/mcp`.
  - Do not configure a separate project-domain environment variable. OWOX Cloud must route both `mcp.owox.com` and `*.mcp.owox.com` to the same MCP backend and preserve `Host`, `X-Forwarded-Host`, and `X-Forwarded-Proto`.

- **OWOX_AUTH_PUBLIC_BASE_URL**: Public origin of the OAuth authorization server for MCP clients. People sign in and give access to an assistant there.
  - Default: `PUBLIC_ORIGIN`.
  - Set it only when the MCP server and the application use different hosts, as in OWOX Cloud (`https://app.owox.com`).

## Google Sheets Source sign-in

**Connect** on a **Sheets Source Google account** Credential uses its own Google OAuth client. Without these variables the Credential form offers only the values typed by hand.

- **OAUTH_GOOGLE_SHEETS_CLIENT_ID** and **OAUTH_GOOGLE_SHEETS_CLIENT_SECRET**: the OAuth client, of type Web application.
- **OAUTH_GOOGLE_SHEETS_REDIRECT_URI**: the client's callback URL.
- **OAUTH_GOOGLE_SHEETS_PICKER_API_KEY**: an API key restricted to the Google Picker API and the web app's referrers.
- **OAUTH_GOOGLE_SHEETS_PROJECT_NUMBER**: the number of the same Cloud project, used as the Picker App ID.

Enable the Google Sheets API, the Google Picker API and the Google Drive API in that Cloud project. The Data Mart form needs the Drive API to list the spreadsheets a Credential can open; without it the form shows a spreadsheet ID or URL input. This project setting is separate from the `drive.file` access each user grants when they sign in. Setup steps: [Google Sheets credentials](../../../packages/connectors/src/Sources/GoogleSheets/CREDENTIALS.md#oauth2).

## Microsoft Ads Source sign-in with Google

Some advertisers sign in to Microsoft Advertising with Google. Microsoft Advertising accepts only a Google token for them: a Microsoft sign-in with the same email fails with error `126 IdentityTypeMismatch`. With these variables the Microsoft Ads Credential form offers **Sign in with Google** next to **Sign in with Microsoft**. Without them it offers only **Sign in with Microsoft**.

- **OAUTH_MICROSOFT_ADS_GOOGLE_CLIENT_ID** and **OAUTH_MICROSOFT_ADS_GOOGLE_CLIENT_SECRET**: a Google OAuth client of type Web application. It asks only for `openid email profile`, scopes that need no Google verification.
- **OAUTH_GOOGLE_REDIRECT_URI**: `https://<your-domain>/oauth/google/callback`, registered as an authorized redirect URI of that client. Google sign-in for Storages and Destinations uses the same callback page and variable, so a deployment that offers it already has the value. Users sign in with Google on the domain this URL names.

Requests still use the Microsoft Ads developer token from `OAUTH_MICROSOFT_ADS_DEVELOPER_TOKEN`. Microsoft Advertising may refuse tokens of a Google client that is not your own, so use a client created in your Cloud project. Setup steps: [Microsoft Ads credentials](../../../packages/connectors/src/Sources/MicrosoftAds/CREDENTIALS.md#if-you-sign-in-to-microsoft-advertising-with-google).

## Reddit Ads Source sign-in

The Reddit Ads Credential form shows **Continue with Reddit** when these variables are set. Without them it offers only the values typed by hand.

- **OAUTH_REDDIT_ADS_CLIENT_ID** and **OAUTH_REDDIT_ADS_CLIENT_SECRET**: the Reddit app. Create it in Reddit Ads under **Developer Applications**: [Reddit Ads credentials, Step 1](../../../packages/connectors/src/Sources/RedditAds/CREDENTIALS.md#step-1-create-a-reddit-app).
- **OAUTH_REDDIT_ADS_REDIRECT_URI**: `https://<your-domain>/oauth/reddit-ads/callback`, registered as the redirect URI of that app.
- **OAUTH_REDDIT_ADS_SCOPE**: the scope to request. Optional. Default: `adsread`.

Setup steps: [Reddit Ads credentials](../../../packages/connectors/src/Sources/RedditAds/CREDENTIALS.md#oauth).

## Cloud billing pages

- **CLOUD_BILLING_ENABLED**: Enables Credit consumption, Subscription, Pricing, and the
  Checkout result. It also enables the Credit consumption links in Data Quality and in Failed runs emails, and links **Upgrade your plan** in the credit limit error to Pricing when the license key names no billing project. Defaults to `false`. Enable it in the managed Cloud runtime.
- **CLOUD_BILLING_API_ORIGIN**: Public HTTPS origin of the Integrated Backend, for example
  `https://integrated-backend.bi.owox.com`. Use an origin without credentials, a path, a
  query, or a fragment. Setting `CLOUD_BILLING_ENABLED=true` requires a valid origin at
  startup. The server exposes both configured variables through `/api/flags`.

The browser sends billing requests to this origin using the current user's App access token.
Before deploying this version of App to an environment with Cloud billing enabled, deploy
the Integrated Backend version with the Pricing and Checkout APIs. Verify that it accepts
the token and allows the App origin for catalog reads, checkout creation, and checkout
status. Stripe returns customers to the App origin after checkout.

## OWOX Cloud sign-in

For `IDP_PROVIDER=owox-better-auth`, new sign-in and sign-up attempts start in App. App
uses its existing server-to-server credentials to request a PKCE code from Integrated Backend.
Deploy the ROI identity response with `viewOnly` first, then the Integrated Backend version
with `POST /internal-api/idp/app-session/authorize`, then the App version.

Keep `IDP_OWOX_PLATFORM_SIGN_IN_URL` and `IDP_OWOX_PLATFORM_SIGN_UP_URL` configured while
Platform uses the shared sign-in forms for its own sessions. Verify direct sign-in, project
access and session refresh in production App before deploying Platform's standalone Google
sign-in. Legacy links that start an App sign-in through Platform then open the App sign-in
page directly.
Set `IDP_OWOX_SIGN_OUT_REDIRECT_URL` to `https://app.owox.com/auth/sign-in` in production
with the App update to keep sign-out on the App domain.

## Listen address

- **HOST**: Address the application server listens on. The `--host` argument of `owox serve` sets it too.
  - Default: `127.0.0.1` when `IDP_PROVIDER` is `none` or not set. Then only this computer can connect. With any other identity provider, the server listens on all interfaces.
  - Set `0.0.0.0` to accept connections from other hosts.
  - Without an identity provider, every request gets the admin role. With a non-loopback `HOST`, any client that can reach the port gets admin access, and the server logs a warning at startup. To share the application with other people, set `IDP_PROVIDER=better-auth`.
  - The container image sets `HOST=0.0.0.0`, because a container receives published ports on its own network interface. Publish the port on `127.0.0.1` (`-p 127.0.0.1:3000:3000`) to keep it on this computer.

## Reverse proxy

- **TRUST_PROXY_HOPS**: Number of reverse proxies in front of the application that append to `X-Forwarded-For`.
  - The application's client address (Express `req.ip`) is taken that many entries from the right of `X-Forwarded-For`; entries further left come from the client and are ignored.
  - Count the entries your proxies append. Example: `2` behind a Google Cloud external Application Load Balancer, which appends both the client address and its own.
  - A number from `0` to `10`, read like the other numeric settings; a value outside that range or not a whole number stops the application at startup. A blank value means the default.
  - Default: `1`.
  - `0` trusts no proxy at all: the protocol (and `req.hostname`) also come from the connection instead of `X-Forwarded-Proto` and `X-Forwarded-Host`. Use it only when clients connect to the application directly; behind a proxy that terminates TLS the application would see `http` and stop marking auth cookies `Secure`.
  - A value larger than the real number of proxies lets clients set their own address through `X-Forwarded-For`.
  - Better Auth reads `X-Forwarded-For` itself for its rate limits and is not affected by this setting.

## CORS

- **CORS_ALLOWED_HEADERS**: Additional comma-separated request headers allowed by the
  API CORS configuration.
  - The values are added to the default allowed headers:
    `content-type`, `authorization`, `x-owox-authorization`.
  - Example for local tunnels or proxies:
    `CORS_ALLOWED_HEADERS=ngrok-skip-browser-warning,x-custom-header`

## MySQL SSL

`DB_MYSQL_SSL`, `IDP_BETTER_AUTH_MYSQL_SSL`, `IDP_OWOX_MYSQL_SSL` enable TLS for MySQL (mysql2). Supported formats:

- Boolean-like (strings)
  - `true` → `{}` (enable TLS with default options: `rejectUnauthorized: true`)
  - `false` or empty → no `ssl` field (TLS disabled)

- JSON object (forwarded to mysql2 TLS options)
  - Strict CA verification:
    - `{"rejectUnauthorized": true}`
  - Custom CA bundle (inline PEM):
    - `{"rejectUnauthorized": true, "ca": "-----BEGIN CERTIFICATE-----\\n...\\n-----END CERTIFICATE-----\\n"}`
  - Mutual TLS (client cert + key):
    - `{"rejectUnauthorized": true, "cert": "-----BEGIN CERTIFICATE-----\\n...\\n-----END CERTIFICATE-----\\n", "key": "-----BEGIN PRIVATE KEY-----\\n...\\n-----END PRIVATE KEY-----\\n"}`
  - Minimum TLS version (TLS 1.2):
    - `{"minVersion": "TLSv1.2", "rejectUnauthorized": true}`

See also: mysql2 official SSL documentation — <https://sidorares.github.io/node-mysql2/docs/documentation/ssl>

## DuckDB storage

| Variable                 | Purpose                                                                                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DUCKDB_DATA_DIR`        | Directory for DuckDB storage files. Default `<SQLite directory>/duckdb`, next to the SQLite database. Only used by DuckDB storages. Keep it on a persistent volume. |
| `DUCKDB_STORAGE_ENABLED` | Offers DuckDB as a storage type. `true` or `false`, case-insensitive. Default `true` when `DB_TYPE=sqlite`, otherwise `false`.                                      |

With `DB_TYPE=mysql`, set `DUCKDB_STORAGE_ENABLED=true` only when exactly one backend instance runs and `DUCKDB_DATA_DIR` is on a persistent disk: DuckDB files are local to the instance that writes them.

## Connectors

Ads connectors can resolve short links in landing URL fields to the address their service points to.
Resolution runs only for known short link services (`bit.ly`, `tinyurl.com`, `t.co`, `lnkd.in`,
`youtu.be`, `amzn.to`, `ow.ly`, `buff.ly`, `cutt.ly`, `is.gd`, `rebrand.ly`) and for
the domains you list here. Links on other domains stay unchanged. In OWOX Cloud, OWOX manages
this value; contact support to add a domain.

| Variable                       | Purpose                                                                                                                           |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `CONNECTOR_SHORT_LINK_DOMAINS` | Comma-separated domains of your own short link services, for example `links.example.com`. Subdomains match too. Empty by default. |

## Email and run notifications

OWOX Data Marts sends two kinds of email through SendGrid:

- reports to the [Email](../../destinations/supported-destinations/email.md),
  [Slack](../../destinations/supported-destinations/slack.md) and
  [Microsoft Teams](../../destinations/supported-destinations/microsoft-teams.md) destinations, and to
  [Google Chat](../../destinations/supported-destinations/google-chat.md) destinations that use
  **Channel Email** delivery;
- [run notifications](../../notifications/notification-settings.md) about failed and successful
  Data Mart runs. They are off until you turn them on.

With `EMAIL_PROVIDER=none` none of these emails is sent, and each attempt is logged as an error.
Sign-in emails of `IDP_PROVIDER=owox-better-auth` are separate: they always go through SendGrid,
whatever `EMAIL_PROVIDER` says.

| Variable                              | Purpose                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `EMAIL_PROVIDER`                      | `sendgrid` or `none`, case-insensitive. Default `none`. Leave it unset rather than empty: an empty or any other value stops startup.                                                                                                                                                                                                             |
| `SENDGRID_API_KEY`                    | SendGrid API key. A secret. Required with `EMAIL_PROVIDER=sendgrid`, and always required with `IDP_PROVIDER=owox-better-auth`, which sends sign-in emails from `IDP_OWOX_SENDGRID_VERIFIED_SENDER_EMAIL`.                                                                                                                                        |
| `SENDGRID_VERIFIED_SENDER_EMAIL`      | Sender address of reports to the destinations listed above. It must be a verified sender in SendGrid. Required with `EMAIL_PROVIDER=sendgrid`.                                                                                                                                                                                                   |
| `SENDGRID_VERIFIED_SENDER_NAME`       | Sender name of reports to the destinations listed above. Optional.                                                                                                                                                                                                                                                                               |
| `NOTIFICATIONS_ENABLED`               | `true` or `false`, case-insensitive. Default `false`. Turns run notifications on for the whole deployment. While it is `false`, no run notification is sent by email or webhook, whatever a project's [notification settings](../../notifications/notification-settings.md) say. A blank value means the default; any other value stops startup. |
| `NOTIFICATIONS_VERIFIED_SENDER_EMAIL` | Sender address of run notification emails. It must be a verified sender in SendGrid. Required with `EMAIL_PROVIDER=sendgrid`, even while `NOTIFICATIONS_ENABLED` is `false`.                                                                                                                                                                     |
| `NOTIFICATIONS_VERIFIED_SENDER_NAME`  | Sender name of run notification emails. Optional.                                                                                                                                                                                                                                                                                                |

With `EMAIL_PROVIDER=sendgrid`, the application stops at startup when `SENDGRID_API_KEY`,
`SENDGRID_VERIFIED_SENDER_EMAIL` or `NOTIFICATIONS_VERIFIED_SENDER_EMAIL` is missing, so set all
three together. Run notifications by webhook need no email provider: with `NOTIFICATIONS_ENABLED=true`
and `EMAIL_PROVIDER=none`, webhooks are sent and notification emails fail.

## Plugins

Plugins are third-party web apps embedded in a sandboxed iframe. These variables control
who may publish them, how OWOX Data Marts reads their GitHub sources and how it runs their
schedules.

| Variable                                                     | Purpose                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OWOX_DEPLOYMENT_PLUGIN_PUBLISHER_API_KEY_IDS`               | Comma-separated API key IDs allowed to publish, suspend and resume plugins for the whole deployment.                                                                                                                                                                                                      |
| `GITHUB_TOKEN`                                               | Read-only, fine-grained PAT for reading private plugin repositories. Self-managed deployments.                                                                                                                                                                                                            |
| `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY` | [OWOX Data Marts GitHub App](https://github.com/apps/owox-data-marts) credentials, for reading private repositories in the cloud. Required together. The key takes the whole PEM with newlines as `\n`, or just its base64 body with the BEGIN/END lines stripped when a secret store mangles the armour. |
| `GITHUB_API_BASE_URL`                                        | GitHub REST base URL. Override only for GitHub Enterprise.                                                                                                                                                                                                                                                |
| `PLUGIN_HOST_SYNC_MIN_INTERVAL_SEC`                          | Optional minimum seconds between two synchronizations of the same plugin. Defaults to `30` with GitHub App or server-token access and `300` with anonymous access. An explicit value overrides every access mode. During the cooldown, publishing reuses the last validated version.                      |
| `PLUGIN_HOST_REMOTE_PROBE_TIMEOUT_MS`                        | Timeout for probing a plugin's delivery URL. Default `8000`.                                                                                                                                                                                                                                              |
| `PLUGIN_HOST_MAX_SCHEDULES_PER_INSTALLATION`                 | Schedules one plugin installation may have, from `1` to `1000`. Default `20`. `ctx.schedules.list()` returns every schedule with its parameters, so this limit and the next one bound its response.                                                                                                       |
| `PLUGIN_HOST_MAX_SCHEDULE_PARAMETERS_KIB`                    | Largest `parameters` of a schedule, in KiB, from `1` to `256`, the most an action's input takes. Default `64`.                                                                                                                                                                                            |
| `PLUGIN_HOST_SCHEDULE_RETRY_SEC`                             | Seconds before a schedule that could not start for a passing reason, such as an unavailable identity provider or a busy validator, tries again. From `1` to `86400`. Default `60`. Rounded down to the minute, never after the schedule's next run; below `60`, at the next poll.                         |
| `PLUGIN_HOST_SCHEDULE_STUCK_SEC`                             | Seconds after which the scheduler takes back a schedule that a replica began to start and never finished, for example because it stopped. From `600` to `86400`, since a replica may spend minutes starting the schedules it claimed. Default `600`.                                                      |
| `PLUGIN_HOST_QUEUE_SWEEP_INSTALLATIONS`                      | Installations with queued plugin runs that the sweep reads per page each minute, from `1` to `10000`. Default `500`.                                                                                                                                                                                      |

### Plugin collections database

Plugin JSON collections use a named database connection. With no additional variables it
falls back option-by-option to the main `DB_*` configuration (and to `SQLITE_DB_PATH` for
SQLite), which is the recommended local and self-hosted setup. A Cloud deployment can isolate
this data in a separate MySQL instance by setting the variables below.

| Variable                            | Fallback                            |
| ----------------------------------- | ----------------------------------- |
| `PLUGIN_COLLECTIONS_DB_TYPE`        | `DB_TYPE`                           |
| `PLUGIN_COLLECTIONS_SQLITE_DB_PATH` | `SQLITE_DB_PATH` / default app path |
| `PLUGIN_COLLECTIONS_DB_HOST`        | `DB_HOST`                           |
| `PLUGIN_COLLECTIONS_DB_PORT`        | `DB_PORT`                           |
| `PLUGIN_COLLECTIONS_DB_USERNAME`    | `DB_USERNAME`                       |
| `PLUGIN_COLLECTIONS_DB_PASSWORD`    | `DB_PASSWORD`                       |
| `PLUGIN_COLLECTIONS_DB_DATABASE`    | `DB_DATABASE`                       |
| `PLUGIN_COLLECTIONS_DB_MYSQL_SSL`   | `DB_MYSQL_SSL`                      |

Blank override values count as absent. The collection connection has its own migration table,
and `RUN_MIGRATIONS` applies pending migrations to both databases. Migration status also checks
both by default. A down migration targets only the main database by default; set
`MIGRATIONS_DATA_SOURCE=pluginCollections` when intentionally reverting the latest collection
migration. `MIGRATIONS_DATA_SOURCE=all` is rejected for down migrations because the two histories
advance independently.

The publisher allowlist **is** the authorization model for deployment-scope publishing —
it stands in for an administration panel that is deliberately not built. An unset or blank
value denies everyone; it never means "any key". A Project Admin without an allowlisted key
can still publish to their own project, and any member can publish for themselves.

A vendor may name your origin in a `Content-Security-Policy: frame-ancestors` directive
instead of allowing `*` or `https:`. The origin compared against is `PUBLIC_ORIGIN`, the
same value the rest of the deployment uses — the page that embeds a plugin is served from
it, so a plugin-specific copy could only drift away from the real one.

GitHub access falls back in order: App installation token, then `GITHUB_TOKEN`, then
anonymous. Public repositories need no credential at all, and an App configured but not
installed on a given public repository does not block it.

See the [plugin authoring guide](../../plugins/authoring-guide.md#deploy-with-github-pages) for
what this means on the plugin side.

## OWOX AI

OWOX AI lets a member choose the AI of your deployment for a plugin that needs the logical `ai`
Credential, instead of an own AI Credential. The `fast` and `reasoning` models need `AI_BASE_URL`,
`AI_API_KEY`, `AI_PLUGIN_FAST_MODEL` and `AI_PLUGIN_REASONING_MODEL`, all set. `AI_MODEL` is never
a fallback for plugins. The `embedding` model is available only when the chat variables and
`AI_PLUGIN_EMBEDDING_MODEL` are set.

The `decision` model is on only when `AI_PLUGIN_DECISION_PROVIDER`, `AI_PLUGIN_DECISION_BASE_URL`,
`AI_PLUGIN_DECISION_API_KEY` and `AI_PLUGIN_DECISION_MODEL` are all set. It does not depend on the
variables of the chat models: a deployment can provide `decision` without `fast` and `reasoning`,
and the other way round. A call to `decision` never falls back to a chat model. Choose a model
with zero data retention where that matters; OWOX Data Marts does not check it.

| Variable                      | Purpose                                                                                                                                                       |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AI_PROVIDER`                 | `openai` or `openrouter`. Any other value means `openai`. Default `openai`.                                                                                   |
| `AI_BASE_URL`                 | Base URL of the AI provider API.                                                                                                                              |
| `AI_API_KEY`                  | API key of the AI provider.                                                                                                                                   |
| `AI_MODEL`                    | Model of AI Insights. Plugins do not use it.                                                                                                                  |
| `AI_PLUGIN_FAST_MODEL`        | Model ID that serves the `fast` model of plugins.                                                                                                             |
| `AI_PLUGIN_REASONING_MODEL`   | Model ID that serves the `reasoning` model of plugins.                                                                                                        |
| `AI_PLUGIN_EMBEDDING_MODEL`   | Model ID that serves the `embedding` model of plugins. Optional.                                                                                              |
| `AI_PLUGIN_DECISION_PROVIDER` | Provider of the `decision` model of plugins. Only `cloudflare-workers-ai`. Another value stops startup.                                                       |
| `AI_PLUGIN_DECISION_BASE_URL` | Base URL of the decision API. `https://` only, for example `https://api.cloudflare.com/client/v4/accounts/<account_id>/ai`.                                   |
| `AI_PLUGIN_DECISION_API_KEY`  | Secret. A Workers AI token with `Workers AI - Read` and `Workers AI - Edit`.                                                                                  |
| `AI_PLUGIN_DECISION_MODEL`    | Model ID that serves the `decision` model of plugins, for example `@cf/cloudflare/clef-flash`.                                                                |
| `AI_ALLOWED_PROVIDERS`        | OpenRouter only. Comma-separated providers that may serve a request of AI Insights or OWOX AI. Empty by default, which sets no restriction.                   |
| `AI_DATA_COLLECTION`          | OpenRouter only. Data collection policy sent with each request of AI Insights or OWOX AI. Default `deny`. An empty value means the default.                   |
| `AI_ZDR`                      | OpenRouter only. When `true`, only zero data retention providers serve a request of AI Insights or OWOX AI. Default `true`. An empty value means the default. |

Plugin code cannot change the routing of a request. For a plugin request, a provider can ignore a
call option that it does not support, for example `temperature`. In OWOX Cloud, each successful
OWOX AI call is an AI Process Run; see [Consumption units](../billing/consumption-units.md). A
self-managed deployment does not bill OWOX AI calls.

## Connector execution limits

These variables bound the cost of running and testing custom (no-code) connectors. All three
are validated at startup: a value that is not a whole number inside the stated range stops the
application with a configuration error instead of being silently ignored.

| Variable                              | Purpose                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MAX_CONNECTOR_TESTS_PER_PROJECT`     | Concurrent live connector tests (`POST /connectors/custom/test`) a single project may run. A Custom Connector list of values takes a slot too: in the Data Mart setup form, in **Load options** of the Connector Builder and in MCP. Default `3`, range `1`–`1000`. Mirrors `MAX_CONNECTOR_RUNS_PER_PROJECT`, which bounds the same class of work for scheduled runs. |
| `MAX_CONNECTOR_TESTS_TOTAL`           | Concurrent live connector tests and Custom Connector lists of values across all projects **on one instance**. Default `10`, range `1`–`1000`. See the per-instance note below.                                                                                                                                                                                        |
| `CONNECTOR_RUN_LOG_FLUSH_INTERVAL_MS` | How often a running connector flushes its accumulated logs and errors to the database, in milliseconds. Default `2000`, range `0`–`3600000`. `0` disables incremental streaming, so logs are written once when the run ends.                                                                                                                                          |

`MAX_CONNECTOR_TESTS_TOTAL` is a **per-instance** limit, not a deployment-wide one — the name
does not convey this. Each replica counts only the tests it is running itself and knows nothing
about its peers, so a deployment of N replicas admits up to `MAX_CONNECTOR_TESTS_TOTAL x N`
connector tests at once. Size the value against what one replica can carry, then multiply by the
replica count to get the real ceiling on the backing host and on the upstream APIs being called.

Each test and each Custom Connector list of values spawns a real Node child process that drives
outbound HTTP to a host the manifest author controls, so both caps bound processes in flight
rather than requests per second. The per-project cap keeps one project from taking a whole
instance; the total cap keeps many projects from doing together what none of them can do alone.

A blank value for any of these three means its default, so a key templated to an empty string
leaves streaming on and the caps at their defaults.

Lowering `CONNECTOR_RUN_LOG_FLUSH_INTERVAL_MS` increases database write volume for the entire
duration of every connector run, because each flush rewrites the run's whole log and error
buffer. Raise it, or set `0`, on deployments where run logs matter less than database load.

## Troubleshooting

### Checking Variable Loading

The system outputs detailed messages about the loading process to help you understand what's happening during environment setup:

```bash
owox serve --env-file .env.production
```

Expected success messages:

- `📂 Using specified environment file: .env.production`
- `🔄 Starting to process environment file: .env.production`
- `✅ Set 5 variables`
- `✨ Environment file processed successfully`

Expected file path resolution messages:

- `📂 Using specified environment file: /path/to/.env.production` (when `--env-file` is specified)
- `⚙️ Using default environment file: /current/directory/.env` (default fallback)

Expected file processing messages:

- `🔄 Starting to process environment file: .env.production`
- `✅ Set 5 variables`
- `⏭️ Skipped 2 existing variables: PORT (already exists), LOG_FORMAT (already exists)`
- `🗑️ Ignored 1 invalid variables: EMPTY_VAR (empty string value)`
- `✨ Environment file processed successfully`

### Common Errors

#### File Not Found

```text
🔍 Environment file not found: /path/to/.env.production
```

**Solution**: Check the correctness of the file path and ensure the file exists.

#### File Reading Error

```text
📖 Failed to read file /path/to/.env: ENOENT: no such file or directory
```

**Solution**: Verify file permissions and path accessibility.

#### Parsing Error

```text
💥 Empty content or failed to parse environment file: /path/to/.env
```

**Solution**: Check the syntax of the `.env` file and ensure it's not empty. The file should contain valid `KEY=value` pairs.

#### Variables Not Loading

```text
🔍 Environment file not found: /current/directory/.env
🚫 Failed to process environment file
```

**Solution**:

1. Create a `.env` file in the root directory
2. Specify the correct path via `--env-file`
3. Set variables directly in the environment (without using a file):
   - Via environment variables: `PORT=3030 DB_TYPE=sqlite owox serve`
   - Via hosting platform environment variables interface
   - Via system environment variables

### Debug Tips

#### Common Variable Issues

When variables are ignored or skipped, the system provides specific reasons:

- `EMPTY_VAR (empty string value)` - Variable has no value after trimming
- `INVALID_KEY (invalid key)` - Key is empty or contains only whitespace
- `UNDEFINED_VAR (undefined/null value)` - Variable is undefined or null
- `PORT (already exists)` - Variable already exists and override is disabled
