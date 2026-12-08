# Plugin authoring guide

Use this guide while building and maintaining an OWOX Data Marts plugin. It defines the production
plugin contract, SDK usage, UI foundation, deployment, releases, publication, and updates.

If the repository and development tools are not ready yet, first follow
[Get Started](./project-setup.md).

## Scaffold with Void and Vite+

Start with one React and TypeScript app. [Void](https://void.cloud/guide/quickstart) serves
the page and its HTTP routes, and [Vite+](https://viteplus.dev/guide/) builds them together.

Create `package.json` in the prepared repository. Void and its React adapter import `vite`.
The override tells npm to resolve those imports to Vite+'s bundled core, so the app uses
one copy of Vite. Keep the override in sync when you upgrade Vite+.
See [Vite+ project-local installation](https://viteplus.dev/guide/local-cli#manual-installation).

```json
{
  "name": "my-owox-plugin",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vp dev",
    "build": "vp build",
    "typecheck": "tsc --noEmit",
    "postinstall": "void prepare"
  },
  "dependencies": {
    "@owox/plugin-sdk": "^0.45.0",
    "react": "^19.2.4",
    "react-dom": "^19.2.4"
  },
  "devDependencies": {
    "@types/react": "^19.2.14",
    "@types/react-dom": "^19.2.3",
    "@void/react": "1.11.0",
    "typescript": "^7.0.2",
    "vite-plus": "1.7.0",
    "void": "1.11.0"
  },
  "overrides": {
    "vite": "npm:@voidzero-dev/vite-plus-core@8.3.8000"
  }
}
```

Create `vite.config.ts` with the Void plugin and its React adapter.

```ts
import { voidReact } from '@void/react/plugin';
import { defineConfig } from 'vite-plus';
import { voidPlugin } from 'void';

export default defineConfig({
  plugins: [voidPlugin(), voidReact()],
});
```

Create `void.config.ts` to serve the page and HTTP routes at runtime.

```ts
import { defineConfig } from 'void/config';

export default defineConfig({
  output: 'server',
  routing: { typedRoutes: true },
});
```

Create `pages/index.tsx` for the UI.

```tsx
export default function PluginPage() {
  return <h1>My OWOX plugin</h1>;
}
```

To accept backend action calls, add [`routes/owox.ts`](#write-the-backend) and
[declare the actions in `plugin.json`](#declare-actions). Keep the manifest at the repository
root so OWOX Data Marts can read it from the GitHub Release commit.

Install dependencies, initialize the TypeScript configuration, and run the app locally.
The `postinstall` script generates Void's route types on install, including in CI.
If Void prompts you about `AGENTS.md`, keep the plugin instructions you already have.

```bash
npm install
npx void init --tsconfig
npm run typecheck
npm run build
npm run dev
```

Add `node_modules/`, `dist/`, `.void/`, `.cloudflare/`, and `.void-wrangler.jsonc` to `.gitignore`.
Commit `package-lock.json` and `void.lock.json` if Void generates it. Call `connect()` in the
browser after the page mounts, and test the SDK handshake in [an installed plugin](#test-the-installed-plugin).

[Choose one host for the whole plugin](#choose-a-host-and-deploy).

## Understand the plugin runtime

An OWOX Data Marts plugin is a small web application hosted outside OWOX Data Marts. OWOX opens
the application inside a protected frame and connects it to the installing member through
`@owox/plugin-sdk`.

### Security and trust model

These constraints follow from the plugin sandbox.

**The page runs in an opaque origin.** It has no cookies, `localStorage`, `sessionStorage`,
`IndexedDB`, or service workers. Keep short-lived state in memory. For state that must persist, use
[host-managed plugin collections](#persist-plugin-state-as-json-with-collections). For work that
must not run in the browser, use [backend actions](#run-code-on-your-backend-with-actions).

**Forms do not submit.** The frame is sandboxed without `allow-forms`, so the browser blocks every
form submission before a `submit` event fires. Handle a button's `click` instead of a form's
`submit`.

**Calls from the page to your own server arrive with `Origin: null`.** Such a server must answer
`Access-Control-Allow-Origin: *`, and it cannot authenticate requests with cookies.
[Backend actions](#run-code-on-your-backend-with-actions) avoid this: OWOX Data Marts calls your
backend server-to-server and tells it who is calling.

**Your assets are cross-origin to your page.** An opaque origin matches nothing, including the
host that served the page, so anything fetched in CORS mode needs `Access-Control-Allow-Origin: *`
from its server. This includes `<script type="module">`, fonts, and every `fetch` request. GitHub
Pages sends the required header; a plain static server may not. Without it, the page can load while
the browser blocks its module script and the plugin runs no code. A page with an inline script and
no assets does not encounter this issue.

**The entry page must be embeddable.** It must not send `X-Frame-Options`. If it sends a
`Content-Security-Policy` with `frame-ancestors`, the directive must permit OWOX Data Marts by
using `*`, `https:`, or the exact origin of the deployment. Publication checks this and refuses a
page that could not be displayed.

**The plugin never holds an OWOX credential.** Calls through `ctx.owox` are brokered by the host,
which attaches the member's token. Requests have the authority of the member who installed the
plugin—never more, and never on behalf of another member. Protected routes still apply their
server-side authorization and reject calls that member may not make.

Never place GitHub tokens, OWOX API keys, or other credentials in plugin source files,
`AGENTS.md`, coding-agent prompts, commits, or release notes. Plugin code must not read or store an
OWOX credential. Use `OWOX_API_KEY` only for `owox-ctl` or an external script running outside the
plugin.

- Add `.env`, `.env.*`, and `.dev.vars*` to `.gitignore`; keep only a secret-free
  `.env.example` when useful.
- Let `gh` use its own authenticated credential store.
- Put backend runtime secrets in the deployment host's secret manager. Keep them out of
  `VITE_*` variables, which Vite+ can embed in public browser code.

## Use the plugin SDK

Replace `pages/index.tsx` with a page that calls
[`connect()`](https://www.npmjs.com/package/@owox/plugin-sdk) after React mounts in the browser.
Use the returned context to load data marts and show a message if the connection or request fails.

```tsx
import { connect } from '@owox/plugin-sdk';
import { useEffect, useState } from 'react';

export default function PluginPage() {
  const [status, setStatus] = useState('Loading data marts…');

  useEffect(() => {
    let active = true;

    async function loadDataMarts() {
      try {
        const ctx = await connect();
        const dataMarts = await ctx.owox.dataMarts.list();
        if (active) setStatus(`Data marts: ${dataMarts.length}`);
      } catch {
        if (active) {
          setStatus('Could not load data marts. Open the plugin in OWOX Data Marts and try again.');
        }
      }
    }

    void loadDataMarts();
    return () => {
      active = false;
    };
  }, []);

  return <p role="status">{status}</p>;
}
```

`connect()` completes a handshake with the OWOX Data Marts host. It rejects outside an OWOX Data
Marts frame or if no host answers within 10 seconds.

| Context value                        | What it provides                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ctx.owox`                           | Authenticated [OWOX Data Marts API client](../api/api-client.md), supplied by [`@owox/plugin-sdk`](https://www.npmjs.com/package/@owox/plugin-sdk). Use the API client documentation to discover available methods. Do not install `@owox/api-client` or provide an API key inside a plugin; the SDK owns its transport, which cannot be replaced or inspected. |
| `ctx.credentials`                    | Project-owned Credential handles declared by the current plugin version and selected for this installation. Raw secrets never enter the plugin frame.                                                                                                                                                                                                           |
| `ctx.collections(name)`              | Provides a host-managed JSON collection declared by the current plugin version.                                                                                                                                                                                                                                                                                 |
| `ctx.actions`                        | Runs the actions your backend declares in `plugin.json`; see [backend actions](#run-code-on-your-backend-with-actions). `undefined` on a host without them.                                                                                                                                                                                                     |
| `ctx.ui.openExternal(url)`           | Asks the host to open an external HTTPS address in a new tab.                                                                                                                                                                                                                                                                                                   |
| `ctx.ui.navigate(path)`              | Asks the host to navigate to a page inside OWOX Data Marts—for example, `/ui/${ctx.projectId}/data-marts/${id}`—in place of the plugin frame. Resolutions off the app's origin are refused.                                                                                                                                                                     |
| `ctx.ui.link(path)`                  | Gives `href` and `onClick` for an `<a>` to an OWOX page, so a member can open it in a new tab; see [link to OWOX pages](#link-to-owox-pages).                                                                                                                                                                                                                   |
| `ctx.appOrigin`                      | The origin of the page that runs your plugin, for example `https://app.owox.com`; `undefined` when it is unknown. Use it to build links, not as proof that the page is OWOX Data Marts.                                                                                                                                                                         |
| `ctx.route`                          | The plugin's own route the member opened, e.g. `/dashboards/42`; `undefined` on a host without page links.                                                                                                                                                                                                                                                      |
| `ctx.ui.setRoute(path)`              | Tells the host which of your pages is showing, so the address in the browser is a link to it.                                                                                                                                                                                                                                                                   |
| `ctx.ui.copyLink(path?)`             | Asks the host to copy a link to one of your pages (the current one by default) and confirm it.                                                                                                                                                                                                                                                                  |
| `ctx.ui.startLoading()`              | Shows the host's loading bar until you call `stop()` on the result; see [loading bar](#show-the-loading-bar).                                                                                                                                                                                                                                                   |
| `ctx.ui.setUnsaved(dirty, message?)` | Asks the host to confirm before the member leaves a screen with unsaved changes; see [unsaved changes](#warn-about-unsaved-changes).                                                                                                                                                                                                                            |
| `ctx.signal`                         | Aborts when the host tears the plugin down.                                                                                                                                                                                                                                                                                                                     |
| `ctx.userId`, `ctx.projectId`        | Provides display context without exposing tokens. The member's name and avatar are available through `ctx.owox.auth` when needed.                                                                                                                                                                                                                               |
| `ctx.theme`                          | The host theme now, `light` or `dark`; see [theme](#make-the-plugin-feel-native).                                                                                                                                                                                                                                                                               |
| `ctx.onThemeChange(listener)`        | Calls `listener` with the new theme when the member or the OS changes it. Returns a function that stops the calls. Needs `@owox/plugin-sdk` 0.47.0 or later; an older host sends no changes.                                                                                                                                                                    |

See the [API client method reference](../api/api-client.md) and [Support Matrix](../api/coverage.md)
for currently supported calls. Requests time out after 30 seconds. Streamed reads do not, because
data traversals can run for minutes. `ctx.actions.invoke` and `ctx.actions.wait` are not limited
either: they poll for up to 20 seconds at a time until the action ends. At most 32 requests may be
in flight at once.

### Low-level API escape hatch

Prefer the typed `ctx.owox` resources. For an endpoint that has no typed abstraction, the client
also exposes `getJson<T>(path, query?)`, `postJson<T>(path, body, accept?)`, `putJson<T>(path,
body)`, `patchJson<T>(path, body)`, `deleteJson<T = void>(path)`, and `getStream(path, query?)`.
The generic does not validate the response at runtime, so validate returned data yourself. Paths
must be root-relative `/api/...` and are limited to 2,048 characters; unsafe or redirecting paths
are refused.

### Handle request errors

A failed `ctx.owox`, collection, or credential call rejects with a `PluginTransportError`. Its
`payload` holds `code`, `message`, and, for API errors, `status` and `details`:

| `payload.code`   | Meaning                                                                                                                      |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `HTTP_ERROR`     | The API answered with an error. `status` is the HTTP status, `message` the API's message, and `details` its error details.   |
| `SUSPENDED`      | An administrator suspended the plugin while it was open.                                                                     |
| `FORBIDDEN`      | The host refused the request before sending it, for example because of its path or method.                                   |
| `NETWORK_ERROR`  | The host could not complete the request.                                                                                     |
| `TIMEOUT`        | The host did not answer within 30 seconds, or 120 seconds for an AI Credential call.                                         |
| `PROTOCOL_ERROR` | The request could not be exchanged: the handshake was not complete, a response was malformed, or 32 requests were in flight. |

For `HTTP_ERROR`, `apiCode` holds the API's own error code when it sends one, for example
`PLUGIN_COLLECTION_NOT_ENTITY_BOUND`, and `details.errors` holds field errors. Backend actions
reject with a `PluginActionError` instead; an `INVALID_INPUT` from `ctx.actions.start` or
`ctx.actions.invoke` reaches the page that way, with `errors`. See
[Handle action errors](#handle-action-errors).

An exact Credential's `asFetch()` rejects only when the host fails the request. A provider's own
error, such as 401, 403, 429, or 500, resolves with a `Response` whose `ok` is `false`: check
`response.ok` and handle the provider's status and body yourself.

Some typed methods wrap the failure in an `OWOXApiError` and keep the `PluginTransportError` as its
`cause`. `dataMarts.traverseData()`, for example, rejects with "Failed to open OWOX Data Mart data
stream" whatever the API answered. Neither class is exported to plugin code, so find the payload by
`error.name` and walk `cause`:

```ts
import type { PluginErrorPayload } from '@owox/plugin-sdk';

function describeError(error: unknown): string {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (current.name === 'PluginTransportError' && 'payload' in current) {
      const { code, status, message } = current.payload as PluginErrorPayload;
      return [code, status, message].filter(Boolean).join(' ');
    }
  }
  return error instanceof Error ? error.message : String(error);
}
```

Show the member what failed instead of a blank or empty view.

### Make pages shareable

A plugin's pages are reachable at `/ui/<project>/plugins/<pluginId>/open<route>`, where `<route>` is
your own route. Read `ctx.route` after `connect()` and show that page; call `ctx.ui.setRoute(route)`
whenever the member moves to another page, and `ctx.ui.copyLink()` from your own Share button.

- `ctx.route` is `undefined` on a host without page links — that is how you detect support; hide
  your Share button then. A host that supports page links always sends a route, at least `/`.
- Treat `ctx.route` as untrusted, link-supplied input: use it only to choose what to show. Never
  start a write, a run, or a credential use from it without the member's own click, and never put
  secrets or personal data in a route — it appears in the address bar, history, and analytics. It
  may still carry percent-encoded sequences (e.g. `%2F`); decode deliberately.
- A route starts with `/`, may carry `?query` and `#hash`. Its path must not contain `.` or `..`
  segments, `\`, an empty segment, or a trailing space; control, bidi, and invisible characters are
  refused anywhere in the route — the host refuses such a route and opens your plugin at `/`.
  `ctx.route` is percent-encoded, as in the address, and never carries a `utm_*` parameter — one you
  report through `setRoute` or `copyLink` is dropped the same way. A query or hash may carry a
  backslash or a trailing space; percent-encode a bidi or zero-width character you put in a route
  yourself, or it is refused.
- Use `ctx.ui.setRoute` for the plugin's own pages; `ctx.ui.navigate` is for host pages.
- Call `ctx.ui.copyLink()` from a click handler: the host copies only during the member's own
  interaction, one link at a time.
- The host replaces the address rather than adding history entries, so the browser's Back button
  leaves the plugin instead of stepping through its pages.
- A member without the plugin who opens such a link is offered the install: automatically if a
  publication lists the plugin for them, otherwise via a banner on the page.

### Link to OWOX pages

Use `ctx.ui.link(path)` to show a link to a page of OWOX Data Marts. Build the path from
`ctx.projectId` and the IDs that you read through `ctx.owox`.

```tsx
const path = `/ui/${ctx.projectId}/data-marts/${encodeURIComponent(dataMartId)}/overview`;
const link = ctx.ui.link(path);

return link ? (
  <a {...link}>{title}</a>
) : (
  <button onClick={() => ctx.ui.navigate(path)}>{title}</button>
);
```

- A click opens the page in place of your frame, as `ctx.ui.navigate` does.
- Cmd-click on macOS, Ctrl-click on Windows and Linux, and a middle click open the page in a new
  tab.
- The context menu can open the link in a new tab or window, or copy its address.
- Use `link.onClick` on every link to an OWOX page. Without it, a plain click loads OWOX in your
  frame. The browser refuses that page, and your plugin stops until the member reloads the page.
- To add your own click handler, call `link.onClick(event)` from it, before any `await`. Do not
  call `preventDefault()` before it, and do not stop propagation in elements inside the link.
  Without React, set `a.href = link.href` and call `a.addEventListener('click', link.onClick)`.
- `ctx.ui.link` throws for a path that does not start with a single `/` (for example `//host` or
  `/\host`) or that has a tab or a line break.
- `ctx.ui.link` is for app pages under `/ui/`. For your own plugin pages, use `ctx.route` and
  `ctx.ui.setRoute`.
- `ctx.ui.link` returns `undefined` only when the host origin is unknown. Show a `navigate` button
  then.
- Do not set `target="_blank"`. The default plugin sandbox blocks it.

To open a page without a link, for example after a save, call `ctx.ui.navigate(path)`. A query
parameter can also open one record on the page, for example in a side sheet:

```ts
// Opens the Context sheet, where the member can edit the description.
ctx.ui.navigate(
  `/ui/${ctx.projectId}/project-settings/contexts?context=${encodeURIComponent(contextId)}`
);
```

Each path below starts with `/ui/<project>`.

| Page              | Path                                                                        |
| ----------------- | --------------------------------------------------------------------------- |
| Data Marts        | `/data-marts`                                                               |
| New Data Mart     | `/data-marts/create`                                                        |
| Data Mart         | `/data-marts/<dataMartId>/<tab>`                                            |
| Insight           | `/data-marts/<dataMartId>/insights-v2/<insightId>`                          |
| Runs              | `/data-marts/runs`                                                          |
| Schedules         | `/data-marts/schedules`                                                     |
| Reports           | `/data-marts/reports`                                                       |
| Insights          | `/data-marts/insights`                                                      |
| Models            | `/data-marts/models`                                                        |
| Storages          | `/data-storages`                                                            |
| Destinations      | `/data-destinations`                                                        |
| Connectors        | `/connectors`                                                               |
| Connector builder | `/connectors/builder/<connectorId>`                                         |
| Credentials       | `/credentials`                                                              |
| Search            | `/search`                                                                   |
| Project Settings  | `/project-settings/<tab>`                                                   |
| My API keys       | `/me/api-keys`                                                              |
| Plugins           | `/plugins`, `/plugins/<pluginId>`, `/plugins/schedules`, `/plugins/history` |

A Data Mart `<tab>` is `overview`, `data-setup`, `quality`, `insights-v2`, `reports` (the
Destinations tab), `triggers`, or `run-history`. A Project Settings `<tab>` is empty (the Overview
tab), `members`, `contexts`, `credit`, `subscription`, `license-keys`, or `notifications`. Some
pages and tabs are not available on every deployment or for every role.

The connector builder opens for editors. A viewer sees a notice.

| Path                                               | Parameter                               | Opens                                                                    |
| -------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------ |
| `/data-marts/<dataMartId>/data-setup`              | `field=<fieldName>`                     | The Output Schema with that field, by its technical name                 |
| `/data-marts/<dataMartId>/reports`                 | `reportId=<reportId>`                   | The report sheet                                                         |
| `/data-marts/<dataMartId>/triggers`                | `trigger=<triggerId>`                   | The trigger sheet                                                        |
| `/data-marts/<dataMartId>/insights-v2/<insightId>` | `source=<artifactId>`                   | The Data Artifact sheet                                                  |
| `/data-marts/<dataMartId>/insights-v2/<insightId>` | `reportId=<reportId>`                   | The report sheet                                                         |
| `/data-marts/reports`                              | `reportId=<reportId>`                   | The report sheet                                                         |
| `/data-marts/schedules`                            | `trigger=<triggerId>`                   | The schedule sheet                                                       |
| `/data-marts/models`                               | `storage=<storageId>&relationship=<id>` | The relationship sheet on the canvas of that storage                     |
| `/data-storages`                                   | `id=<storageId>`                        | The storage sheet                                                        |
| `/data-destinations`                               | `id=<destinationId>`                    | The destination sheet                                                    |
| `/credentials`                                     | `credential=<credentialId>`             | The Credential sheet                                                     |
| `/search`                                          | `q=<text>`                              | The search results for that text                                         |
| `/project-settings/members`                        | `member=<userId>`                       | The member sheet                                                         |
| `/project-settings/members`                        | `request=<requestId>`                   | The membership request sheet                                             |
| `/project-settings/contexts`                       | `context=<contextId>`                   | The Context sheet                                                        |
| `/project-settings/license-keys`                   | `licenseKey=<licenseKeyId>`             | The license key sheet                                                    |
| `/project-settings/notifications`                  | `notification=<type>`                   | The notification sheet: `FAILED_RUNS_ALL_DM` or `SUCCESSFUL_RUNS_ALL_DM` |
| `/plugins/schedules`                               | `plugin=<pluginId>`                     | The schedules of that plugin                                             |
| `/plugins/schedules`                               | `plugin=<pluginId>&schedule=<id>`       | The schedule panel                                                       |
| `/plugins/schedules`                               | `tab=runs&run=<runId>`                  | The run, expanded in the run history                                     |

- A link only opens a page or a record. The member makes every change.
- A record opens only for a member who can open it from the list on that page. In other cases,
  and when the record does not exist, the page shows the list. It can also show a short message.
- Encode each ID and each value with `encodeURIComponent`.

### Show the loading bar

Use the host's loading bar instead of your own. It is the bar that OWOX Data Marts shows at the top
of the page for its own requests.

When you do not know how long the work takes, start and stop the bar. It moves on its own:

```ts
async function loadDataMarts() {
  const loading = ctx.ui.startLoading();
  try {
    return await ctx.owox.dataMarts.list();
  } finally {
    loading.stop();
  }
}
```

When you can count the work, also set the progress:

```ts
const loading = ctx.ui.startLoading();
try {
  for (const [index, item] of items.entries()) {
    await save(item);
    loading.setProgress((index + 1) / items.length);
  }
} finally {
  loading.stop();
}
```

- Start one loading for each piece of work. The bar stays while any of them runs and hides
  shortly after the last one stops. A second `stop()` does nothing.
- `setProgress(fraction)` takes a fraction from 0 to 1. A value below 0 counts as 0, and a value
  above 1 counts as 1. `NaN` and non-numbers are ignored.
- Without a fraction, the bar moves on its own. With more than one loading, the bar shows their mean
  progress, or moves on its own while one of them has no fraction.
- The bar never moves back. If your fraction is below what the bar already shows, the bar waits
  until your fraction passes it. A loading that starts right after other loading ended continues the
  same bar, so this also applies to its first fractions.
- Call `stop()` in a `finally` block. The host clears the bar when your plugin closes or its page
  reloads.
- An older host shows no bar, and the calls do not fail.

### The menu bar on a phone

On a screen narrower than 768 px, the host shows a 44 px bar above your plugin. The bar holds the
menu button and the project name. You write no code for it.

The bar hides when the member scrolls down. It shows again when the member scrolls up, and always at
the top of the page. The SDK sends the scroll position of the document to the host.

- Let the document scroll. The SDK reports only the scroll of the document. A scroll inside an inner
  element, such as a grid or a list, does not move the bar.
- The page needs room to scroll. A page that is only a little higher than the frame keeps the bar.
- A plugin that is built with an older SDK keeps the bar visible.
- An older host ignores the reports, and the calls do not fail.

### Warn about unsaved changes

Tell the host when your screen has changes that the member has not saved. Call
`ctx.ui.setUnsaved(true, message)` when the first change appears. Call `ctx.ui.setUnsaved(false)`
when the member saves or discards the changes.

```ts
function onChange(next: Settings) {
  setDraft(next);
  ctx.ui.setUnsaved(!isEqual(next, saved), 'Your Setup choices are not saved.');
}

async function onSave() {
  await save(draft);
  ctx.ui.setUnsaved(false);
  ctx.ui.navigate(`/ui/${ctx.projectId}/data-marts`);
}
```

- While the flag is set, the host asks before the member leaves the plugin page. It guards the
  sidebar, the browser Back and Forward buttons, `ctx.ui.navigate`, a reload, and a tab close.
- A link in your plugin that calls `ctx.ui.navigate` is guarded. Do not ask the member a second
  time. The host does not guard a change of screen inside your frame. Ask the member in your own
  code.
- `ctx.ui.setRoute` to another path clears the flag. If the changes stay after the route change,
  call `setUnsaved(true)` again after `setRoute`. A React effect that depends only on `dirty` does
  not do this, because `dirty` does not change. A change of only the query or the hash keeps the
  flag. While the dialog is open, a route change does not clear the flag.
- If your plugin saves the changes while the dialog is open, call `setUnsaved(false)`. The host
  then closes the dialog and completes the member's leave.
- `message` is plain text, up to 200 characters. The host removes control and invisible characters.
  The prompt for a reload or a tab close shows the browser's own text, not yours.
- While the dialog is open, the host does not follow `ctx.ui.navigate`. It updates the address only
  after the member decides.
- After a save, call `setUnsaved(false)` before `ctx.ui.navigate`. Then the dialog does not open.
- The host clears the flag when your plugin closes or its page reloads.
- An older host ignores the call, and the call does not fail.

### Use project Credentials

Declare external access in `plugin.json`; do not ask a member to paste a provider secret into the
plugin itself:

```json
{
  "credentials": [
    "github",
    { "id": "ai", "models": ["fast", "reasoning"] },
    { "id": "openai", "optional": true }
  ]
}
```

`github`, `openai`, `anthropic`, `gemini`, `openrouter`, and `google-service-account` are built-in
exact definitions. An object may set `optional: true`; otherwise installation requires an explicit
Credential selection.
The logical `ai` requirement may declare one or more unique capabilities from `fast`, `reasoning`,
`embedding`, and `decision`. It can be satisfied by any selected Credential whose definition implements the AI
contract and provides the requested mappings; the logical requirement does not select a provider.
The shorthand string `"ai"` means required `fast` AI.

An external exact requirement uses `@owner/repository`. Public definition repositories work
without deployment credentials. Private definition repositories use the same configured GitHub
access as private plugin repositories.

See [Credential definitions](credential-definitions.md) for the external definition format,
release rules, and compatibility contract.

An exact handle exposes a guarded `fetch` implementation. OWOX adds authentication and permits
only HTTPS requests to origins declared by the selected Credential definition:

```ts
import { exactCredential } from '@owox/plugin-sdk';

const github = exactCredential(ctx.credentials, 'github');
if (!github) throw new Error('GitHub access is not configured');

const response = await github.asFetch()('https://api.github.com/user');
if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
```

Logical AI handles implement the Vercel AI SDK provider v4 contract:

```ts
import { generateText } from 'ai';

const model = ctx.credentials.ai;
if (!model) throw new Error('Fast AI is not configured');

const result = await generateText({ model, prompt: 'Summarize this report' });
```

The project maintainer maps `fast`, `reasoning`, `embedding`, and `decision` to provider models. A plugin sees
the logical capability, not the provider secret. The common `"ai"` requirement declares `fast`, so
`ctx.credentials.ai` is itself the fast model and `ctx.credentials.ai.fast` is an alias for it.
Additional named models are available only when declared. Logical AI never exposes `asFetch()`;
declare an exact provider if the plugin needs provider-specific APIs. Optional or unusable handles
are absent from the context, so check a handle before using it.

`ctx.credentials.ai` can also be OWOX AI, which the installing member chooses in the install
dialog instead of an AI Credential. The plugin code and `plugin.json` do not change. The models
depend on the deployment. `fast` and `reasoning` need the chat configuration, `embedding` needs the
chat configuration and its own model, and `decision` needs the decision configuration only. The provider can ignore a call option that it does not support, for example
`temperature`. On OWOX Cloud, each successful call is billed as an AI Process Run. See
[Environment variables](../getting-started/deployment-guide/environment-variables.md#owox-ai).

#### Choose from a fixed list

For a job such as "pick the best component for this data", declare the `decision` model. It
answers typed questions about one state. The table below shows which routes also return
probabilities:

```json
{ "credentials": [{ "id": "ai", "models": ["decision"] }] }
```

`ctx.credentials.ai.decision` works with `experimental_decide` from `ai` 7.x. A plugin that
declares only `decision` has no `fast` model. Give each question `instructions`:

```ts
import { experimental_decide as decide } from 'ai';

const decision = ctx.credentials.ai?.decision;
if (!decision) throw new Error('Decision AI is not configured');

const { answers } = await decide({
  model: decision,
  state: [{ type: 'text', text: 'Revenue by week for the last 12 weeks' }],
  questions: {
    component: {
      type: 'choice',
      instructions: 'Select the best component to show this data.',
      criteria: { line_chart: null, bar_chart: null, table: null },
    },
  },
});
```

A question has one of these types: `choice`, `score`, or `boolean`. The `box` type is not
supported. What a call returns depends on the Credential that the member selected:

| Route                | `choice` and `score` | `boolean`                          |
| -------------------- | -------------------- | ---------------------------------- |
| OpenAI Credential    | Probabilities        | Probability                        |
| Gemini Credential    | Probabilities        | Probability                        |
| Anthropic Credential | No probabilities     | Probability estimated by the model |
| OWOX AI              | Probabilities        | Probability                        |

OpenRouter and openai-compatible Credentials do not provide `decision`. A call fails when the
project has no decision model; OWOX never answers it with a chat model.

A release that changes the `ai` requirement, for example to add `decision` to an installed plugin,
removes the OWOX AI choice and the AI Credential access of every installation. Each member chooses
OWOX AI or an AI Credential again on the plugin's **Credentials** tab. Until then,
`ctx.credentials.ai` is absent for that member.

OWOX checks each call before the provider gets it. These rules apply to every route, and a call
that breaks one gets `400`:

- A call has 1 to 64 questions.
- A question ID has 1 to 100 letters, digits, `_`, `.` or `-`.
- Each question needs non-empty `instructions`.
- A `choice` question needs 2 to 255 options, and an option ID cannot be empty.
- A `score` question needs 2 to 10 levels, and each level needs a description.
- A file part needs `data` of the type `data`, `url`, `text` or `reference`.

OWOX AI has more rules:

- The state is text or JSON only. A file or image part gets `400`.
- Workers AI refuses a state that it estimates as larger than the context of the model, and the
  call gets `413`. Cloudflare documents that Workers AI can shorten a long text state to fit the
  model, so a state below that estimate can lose part of its text. Keep the state within the
  context of the model that the deployment uses.

OWOX AI provides `decision` only when the deployment sets it. On OWOX Cloud, each successful OWOX
AI decision call is billed as an AI Process Run under the same rules as other OWOX AI calls. A
self-managed deployment does not bill it. See
[OWOX AI](../project/credentials.md#owox-ai).

#### Call Google APIs with a service account

A `google-service-account` requirement must declare the OAuth scopes the plugin needs:

```json
{
  "credentials": [
    {
      "id": "google-service-account",
      "scopes": ["https://www.googleapis.com/auth/documents"]
    }
  ]
}
```

OWOX mints an access token for exactly these scopes and adds it to requests to
`https://*.googleapis.com`. A release that changes the scopes asks members to configure the
Credential again. Use `@googleapis/docs` and `@googleapis/sheets` rather than the full
`googleapis` package, and give the client the handle's fetch with no `auth`:

```ts
import { docs_v1 } from '@googleapis/docs';
import { exactCredential } from '@owox/plugin-sdk/server';

const google = exactCredential(ctx.credentials, 'google-service-account');
if (!google) throw new Error('Google access is not configured');

const docs = new docs_v1.Docs({ fetchImplementation: google.asFetch() });
await docs.documents.batchUpdate({
  documentId,
  requestBody: { requests: [{ insertText: { location: { index: 1 }, text: 'Hello' } }] },
});
```

A request body is capped at 1 MiB and a response at 5 MiB, so read a long document in parts. The
Docs API allows 60 write requests per minute per project for one service account.

When Google refuses the stored key, the request fails with `CREDENTIAL_REJECTED` (403) and the
Credential is marked as rejected until a member replaces the key or checks it again; the
Credentials page's Validation filter lists such Credentials. When Google issues no access token for
the declared scopes, the request fails with `CREDENTIAL_SCOPE_INVALID` (400); fix the scopes in
`plugin.json`.

#### List the provider permissions

An exact requirement may list the provider permissions that the member gives the key:

```json
{
  "credentials": [
    {
      "id": "github",
      "permissions": {
        "required": [
          { "name": "Contents: Read and write", "reason": "Commits the exported model" },
          { "name": "Metadata: Read" }
        ],
        "recommended": [
          {
            "name": "Pull requests: Read and write",
            "reason": "Opens a pull request with the export"
          }
        ]
      }
    }
  ]
}
```

Each item has a `name`. The `reason` is optional.
A `name` has 1 to 100 characters.
A `reason` has 1 to 200 characters.
Each list has at most 20 items.
A name must be unique across both lists.
The logical `ai` requirement cannot have `permissions`.

OWOX shows the lists in the install dialog, on the Credentials tab, and in the Add Credential sheet
that opens from the requirement.
The lists are notes for the member. OWOX does not check the key against them.
A release that changes the lists keeps the grants of the members.
The lists show from the first release that OWOX syncs after it supports them, so publish a new release.

## Read Data Mart data

`ctx.owox.dataMarts.traverseData()` streams a Data Mart's rows. Its columns, filters, sorting,
aggregation, date buckets, the grouping for metric filters (`havingGroupBy`), and Unique Count
(`uniqueCount`) are documented in the
[API client reference](../api/api-client.md#stream-data-mart-rows). Five things are not visible
from the rows:

- **Schema.** `dataMarts.list()` returns no schema. Read a Data Mart's fields, with their types and
  reporting settings, from `schema.fields` of ``ctx.owox.getJson(`/api/data-marts/${id}`)``. For
  joined fields, read ``ctx.owox.getJson(`/api/data-marts/${id}/blendable-schema`)``:
  `blendedFields[].name` is the column name to request, and `availableSources[].aliasPath`
  identifies a joined source. A `pre-join` filter may reference only a joined source's columns.
  A Data Mart with more than 5,000 join paths fails this request with `TOO_MANY_JOIN_PATHS`. To
  read such a Data Mart, add `?lazyJoinPaths=true`. The response then has `joinPathMode: 'lazy'`
  and lists only the first level of joined sources. A source with `hasChildren: true` has more
  sources below it. Read them with
  ``ctx.owox.getJson(`/api/data-marts/${id}/blendable-schema/children?path=${aliasPath}`)``.
  Send an empty `path` for the first level. To get the schema of chosen columns, `POST` their
  `columnNames` and `aliasPaths` to `/api/data-marts/${id}/blendable-schema/resolve`. The response
  holds the chosen columns and their joined sources. When the names match more than 20,000 join
  paths, this request fails with `TOO_MANY_JOIN_PATH_CANDIDATES`. To find a joined source or field
  by name, call `GET /api/data-marts/${id}/blendable-schema/search` with the query `q`. It must
  have at least 2 characters. To get the next page of hits, send `nextCursor` of the previous page
  as `cursor`. Set the page size with `limit` (default 100, maximum 200). A page can be empty and
  still have a `nextCursor`. Read pages until `nextCursor` is `null`. The children, resolve and
  search requests also work on a Data Mart with 5,000 join paths or fewer. A plugin that does not
  send `lazyJoinPaths` keeps the current behavior.
- **Grand totals.** Rows do not carry them. OWOX computes totals for the read's metrics in a
  separate query and records them on the run. The run exists when `traverseData` returns,
  if OWOX can record it. Read
  `ctx.owox.runs.forDataMart(id).get(data.runId)` before or after the rows. Its `totals` is `null`
  when there was nothing to total or the totals query failed.
  `additionalParams.httpData.totalsError` gives the reason when the totals query failed. The
  `status` and the row count come when the stream ends. Totals never include a Unique Count. Per-group
  counts do not add up to it. For the overall count, read again without `column`.
- **Total row count.** Pass `includeTotalRowCount: true` to read `data.totalRowCount`, the row
  count of the full result, without `limit`. `rowCount` of the run is the number of rows sent. The
  count is a second query, so it can differ from the rows when the data changes between the two.
  The [API client reference](../api/api-client.md#stream-data-mart-rows) lists when
  `data.totalRowCount` is `undefined`. The run holds the reason in
  `additionalParams.httpData.totalRowCountError`.
- **Executed SQL.** `additionalParams.httpData.executionSqlQuery` of the same run holds the SQL with
  values inlined. The SQL returns the same rows as the read. A read without output controls can read
  the table directly. The field is absent when OWOX cannot build the SQL.
- **Errors.** A failure while opening the stream arrives wrapped, as described in
  [Handle request errors](#handle-request-errors).

## Make the plugin feel native

Plugins run in an iframe and do not inherit OWOX Data Marts styles. They must import and bundle
their own CSS. `@owox/ui` is an internal package, not a public plugin dependency, so do not import
it.

For now, keep a small UI foundation in the plugin repository. This makes the plugin independent
and can later be replaced by an official starter or a versioned plugin UI package without changing
the plugin contract.

Use semantic variables and the standard page structure in `src/styles.css`:

```css
:root {
  color-scheme: light;
  font-family: Inter, ui-sans-serif, system-ui, sans-serif;
  --background: oklch(1 0 0);
  --foreground: oklch(0.3346 0.0123 279.25);
  --card: oklch(1 0 0);
  --muted: oklch(0.97 0 0);
  --muted-foreground: oklch(0.5148 0.0128 274.72);
  --border: oklch(0.922 0 0);
  --primary: oklch(0.6179 0.2295 250.87);
  --primary-foreground: oklch(0.985 0 0);
}

:root.dark {
  color-scheme: dark;
  --background: oklch(0.205 0 0);
  --foreground: oklch(0.985 0 0);
  --card: oklch(0.145 0 0);
  --muted: oklch(0.269 0 0);
  --muted-foreground: oklch(0.708 0 0);
  --border: oklch(0.269 0 0);
}

* {
  box-sizing: border-box;
}
body {
  margin: 0;
  background: var(--background);
  color: var(--foreground);
}
.dm-page {
  min-height: 100vh;
}
.dm-page-header {
  padding: 1.5rem 3rem;
}
.dm-page-header-title {
  margin: 0;
  font-size: 1.5rem;
  font-weight: 500;
}
.dm-page-content {
  padding: 0 3rem 3rem;
}
.dm-card {
  padding: 1rem;
  border: 1px solid var(--border);
  border-radius: 0.625rem;
  background: var(--card);
}
.dm-muted {
  color: var(--muted-foreground);
}

@media (max-width: 640px) {
  .dm-page-header {
    padding: 1rem 1.25rem;
  }
  .dm-page-content {
    padding: 0 1.25rem 1.25rem;
  }
}
```

Use those classes for the application shell:

```tsx
<div className="dm-page">
  <header className="dm-page-header">
    <h1 className="dm-page-header-title">Plugin name</h1>
  </header>
  <main className="dm-page-content">
    <section className="dm-card">Plugin content</section>
  </main>
</div>
```

After `connect()`, apply the host theme before rendering. The member can change the theme while
your plugin is open, and with the System theme the OS can change it too. `ctx.onThemeChange`
(`@owox/plugin-sdk` 0.47.0 or later) gives you each change without a reload. On an older SDK,
`ctx.theme` keeps the theme from the start and `ctx.onThemeChange` does not exist:

```ts
const applyTheme = (theme: 'light' | 'dark') => {
  document.documentElement.classList.toggle('dark', theme === 'dark');
  document.documentElement.style.colorScheme = theme;
};
applyTheme(ctx.theme);
ctx.onThemeChange(applyTheme);
```

Read `ctx.theme` and subscribe in one step. A copy of `ctx.theme` does not update. In React,
`useSyncExternalStore(ctx.onThemeChange, () => ctx.theme)` keeps a component current. The CSS
above sets `color-scheme` with the class. If your CSS does not, set it in `applyTheme`. When the
host is dark and your page declares no scheme, Chrome paints your frame with an opaque white
backdrop.

Keep reusable controls in `src/components/ui/`. Radix or shadcn-style primitives can be kept
locally, and [Lucide](https://lucide.dev/) is a good default for icons. Use semantic variables
instead of fixed colors, visible keyboard focus, accessible names, and responsive layouts. Every
data-driven screen should include loading, empty, error, and success states.

Do not depend on undocumented host HTML or CSS: it cannot cross the iframe boundary and may change
without notice.

### Read custom connector logos

Bundled connectors come from `GET /api/connectors`. To draw a card for a custom connector, read
`GET /api/connectors/custom/summaries` with `getJson`. It needs the viewer role.

```ts
type ConnectorSummary = {
  id: string;
  name: string;
  title: string;
  logo: string | null;
  hosts: string[];
};
const names = [...new Set(dataMarts.map(m => m.connectorSourceName).filter(Boolean))];
const connectors = names.length
  ? await ctx.owox.getJson<ConnectorSummary[]>('/api/connectors/custom/summaries', {
      names: names.join(','),
    })
  : [];
```

- Match `name` to `connectorSourceName` without regard to case.
- Draw `logo` only when it is a `data:image/…;base64` value. Otherwise show initials.
- Link a card to the connector builder with `id`. See the page table in
  [Link to OWOX pages](#link-to-owox-pages).
- `hosts` lists the API hosts of the active published version. Connectors that call one API can
  share a card. `hosts` is empty when no version is published or the stored manifest cannot be
  read.
- When `GET /api/connectors` also lists the exact name, with the same case, use that bundled
  entry, because a run uses the bundled connector.
- The endpoint never returns a manifest.
- Without `names`, it returns every custom connector of the project.

## Define the plugin manifest

Add `plugin.json` at the repository root:

```json
{
  "name": "Example Plugin",
  "description": "What this plugin helps a member accomplish",
  "delivery": {
    "type": "remote",
    "url": "https://my-plugin.example.com/"
  },
  "credentials": []
}
```

After the first successful deployment, set `delivery.url` to the deployed page's exact HTTPS URL.
The URL must be publicly reachable without a sign-in prompt and must avoid private or metadata
networks, including through redirects.

The manifest contains the plugin-authored fields above. OWOX Data Marts derives plugin identity
from the GitHub repository and the current version from the eligible GitHub Release tag. Renaming
or transferring a repository does not create another plugin; two repositories with identical
contents are two different plugins.

`plugin.json` gives the plugin no OWOX API key and no OWOX permissions. The plugin acts with the
permissions of the member who installed it. The `permissions` lists in `credentials` are only notes
about the provider permissions for the key; see
[List the provider permissions](#list-the-provider-permissions). The plugin can call only the
SDK-supported APIs. A `backend` block adds one line to the install dialog: the plugin runs code
on the backend's origin with the member's access, including when the plugin is closed.

## Persist plugin state as JSON with collections

Use host-managed collections to persist plugin state that must survive reloads, browser changes,
or device changes. Collections are asynchronous and server-backed, so the same member can retrieve
their state in another browser or on another device.

> **Why collections instead of browser storage?** The plugin sandbox makes browser persistence
> unavailable. See the [security and trust model](#security-and-trust-model) for the restrictions.

Add every collection to the `collections` array in `plugin.json`. For example, a plugin can declare
private preferences with `scope: "member"`:

```json
{
  "collections": [
    {
      "name": "preferences",
      "scope": "member"
    }
  ]
}
```

Use a stable document ID for a preference or draft that has one current value:

```ts
interface Preferences {
  compactView: boolean;
  selectedTab: string;
}

const preferences = ctx.collections<Preferences>('preferences');

await preferences.put('current', { compactView: true, selectedTab: 'overview' });
const saved = await preferences.get('current');
const prefs = saved?.document ?? { compactView: false, selectedTab: 'overview' };
```

Choose the scope based on who owns the state:

| Scope     | Visibility and namespace                                                                                                                           | Typical uses                                                                                                     |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `member`  | Private to the current member for this plugin and project. It is not shared with other project members or with the same member in another project. | Preferences, personal layouts, drafts, and last-used settings. This is the usual replacement for `localStorage`. |
| `project` | Shared by eligible members of the project.                                                                                                         | Shared dashboards, configuration, and other collaborative state.                                                 |

Collection declarations are immutable in structure within a compatibility line. A release may add
collections and change action mappings, but cannot remove a collection or change its name, scope,
or entity binding — such a release is rejected and the previous version stays current; the reason
appears in the publisher diagnostics and on the plugin page. Opening a new line waives the check —
it is how a breaking collection change ships deliberately. From 1.0.0 on, the line is the major
version, so the declared break is a major bump. Below 1.0.0, where SemVer promises no stability,
the line narrows to the minor version: a 0.x plugin ships a breaking change by bumping the minor,
without leaving 0.x.

### Bind collection documents to OWOX entities

A `member`- or `project`-scoped collection can optionally bind each document to a `data-mart`,
`storage`, `destination`, or `report`. Binding does not change its visibility: member-scoped
documents remain private, while project-scoped documents remain shared with eligible project
members. OWOX checks the mapped existing action on every request. For a bound collection,
`parentId` is required on create and cannot change later.

A collection without `entityBinding` takes no `parentId`. OWOX reads `entityBinding` from the
current version's `plugin.json`, not from your working copy. A `put` that omits `parentId` on a
bound collection, or sends it to an unbound one, fails with `HTTP_ERROR`, status 400, and a message
naming the collection and the current version. The API's codes are
`PLUGIN_COLLECTION_PARENT_ID_REQUIRED` and `PLUGIN_COLLECTION_NOT_ENTITY_BOUND`.

Adding or removing `entityBinding` on an existing collection, or changing its `type`, is a breaking
change that needs a new line; changing its `actions` is not. Documents saved before that change
keep their old `parentId`, which the new declaration cannot authorize, so they become unreachable.
To bind existing data, declare a new collection with `entityBinding` instead, which a release
within the line may do, and copy the documents into it with their `parentId`.

Each operation mapping must use an action supported by the bound entity type:

| Entity type              | Allowed action identifiers                                                               |
| ------------------------ | ---------------------------------------------------------------------------------------- |
| `data-mart`              | `SEE`, `USE`, `EDIT`, `DELETE`, `CONFIGURE_SHARING`, `MANAGE_OWNERS`, `MANAGE_TRIGGERS`  |
| `storage`, `destination` | `SEE`, `USE`, `EDIT`, `DELETE`, `CONFIGURE_SHARING`, `MANAGE_OWNERS`, `COPY_CREDENTIALS` |
| `report`                 | `SEE`, `EDIT`, `DELETE`, `RUN`                                                           |

See [Actions and access by entity](../project/ownership-and-sharing.md#actions) for what each action
means and which members receive it.

```json
{
  "collections": [
    {
      "name": "dashboards",
      "scope": "project",
      "entityBinding": {
        "type": "data-mart",
        "actions": {
          "read": "SEE",
          "create": "SEE",
          "update": "SEE",
          "delete": "SEE"
        }
      }
    }
  ]
}
```

```ts
const dashboards = ctx.collections<Dashboard>('dashboards');

await dashboards.put('revenue', dashboard, { parentId: dataMartId });
const saved = await dashboards.get('revenue');
const page = await dashboards.list({ limit: 50 });
await dashboards.delete('revenue');
```

### Design collection data for network persistence

Collections store non-secret JSON only. Do not put credentials, access tokens, refresh tokens, or
other secrets in a document. Keep rapidly changing state in memory, then debounce or batch writes
instead of sending a request for every keystroke, drag event, or resize. Provide an in-memory
default while the initial collection read is loading, and handle network errors explicitly.

Platform limits are 1 MiB per document, 10,000 documents and 100 MiB per namespace, 500 MiB per
plugin and project, and 2 GiB across collections in a project. JSON may contain at most 100 nested
containers. List pages contain at most 100 documents and 4 MiB of JSON. Entity-bound collections
inspect at most 10 stored documents per request so authorization checks stay bounded. Such a page
can contain fewer items than requested, or no items, while still returning a non-null `nextCursor`;
continue until the cursor is null.

Collection data survives uninstall, suspension, and recoverable deletion. Documents bound to a
recoverably deleted parent are inaccessible until the parent is restored. There is no document
schema validation or automatic migration; the plugin owns compatibility of its JSON. Mutation and
authorization-denial audit records never include document bodies. They use rolling 90-day
retention and are additionally capped at 50,000 rows per plugin/project and 500,000 rows per
project, with the oldest records removed first.

## Run code on your backend with actions

A plugin can declare actions that run in its Void server route. Deploy the route and the page
together on the same origin. The plugin page starts an action with `ctx.actions`. OWOX Data Marts
checks the input against the action's JSON Schema, calls the backend, and gives it an execution
token. The token acts with the installing member's access and
works only while that action runs. It keeps the role the member had when the action started until
the action ends, at most `timeoutSeconds`, even if the member leaves the project or gets another
role meanwhile; the installation is checked on every request. Credential secrets stay in OWOX Data
Marts; the backend uses Credentials through `ctx.credentials`, as the page does. AI Credentials need
`@owox/plugin-sdk` 0.40.0 or later; a backend on an older SDK gets only exact ones. An AI Credential
that is not usable is left out of `ctx.credentials` and does not stop the action.

The [SDK README](../../packages/plugin-sdk/README.md) describes the same API in its "Backend
actions" and "`@owox/plugin-sdk/server`" sections.

Use an action for work that should not run in the page: calls that need a Credential's secret
header, jobs longer than one request, and work that must finish after the member closes the
plugin.

The backend calls back the deployment's `PUBLIC_ORIGIN`. OWOX Data Marts Cloud is public; a
self-managed deployment can use actions only when the backend can reach its `PUBLIC_ORIGIN`.

### Declare actions

```json
{
  "name": "Acme Docs",
  "description": "Updates Acme documents from Data Mart data",
  "delivery": { "type": "remote", "url": "https://acme-docs.owox.app/" },
  "backend": {
    "url": "/owox",
    "actions": {
      "update-document": {
        "timeoutSeconds": 60,
        "input": {
          "type": "object",
          "required": ["documentId"],
          "properties": { "documentId": { "type": "string" } }
        }
      }
    }
  }
}
```

- `backend.url` is resolved against `delivery.url` the way a link is, so `/owox` above means
  `https://acme-docs.owox.app/owox`. Use a relative `backend.url` on the same public HTTPS origin
  as the page.
- Up to 50 actions. Names match `^[a-z][a-z0-9-]{0,63}$`.
- `timeoutSeconds` is 1 to 300, 30 by default.
- `input` is an optional [JSON Schema 2020-12](https://json-schema.org/draft/2020-12) of at most
  32 KiB. It must compile in Ajv strict mode: `properties` needs `"type": "object"`, every name in
  `required` must be defined in `properties`, and unknown keywords such as `x-ui` are refused.
  Only a local, non-recursive `$ref` works, and it may not have `#` after its first character.
  `pattern`, `patternProperties`, `format` and `uniqueItems` are not allowed, because a regular
  expression or a pairwise comparison from a schema could stall the server that validates it.
  `$async`, `$dynamicRef` and `$recursiveRef` are not supported. A schema that expands to more than
  2,000 nodes with every `$ref` inlined is refused; each `enum` entry and each name in
  `dependentRequired` or `dependencies` counts as a node. The release check rejects such a schema
  with `ACTION_INPUT_UNSUPPORTED`. It does the same when the input schemas of a release together
  take longer than 2 seconds, or more memory than allowed, to compile.
- Within a compatibility line a release may add actions and change `url` on the same origin,
  `timeoutSeconds` and `input`, but not remove an action; that release is rejected with
  `ACTIONS_INCOMPATIBLE`. It cannot add a backend or move its origin either
  (`BACKEND_ORIGIN_CHANGED`). A new compatibility line can, and once its release is current,
  every installation runs it. Members see the origin on the plugin's page.

### Call an action from the page

Wait for the result:

```ts
const ctx = await connect();
const result = await ctx.actions?.invoke('update-document', { documentId });
```

`invoke` cancels the action when you abort its `signal` or when the member leaves the plugin page.
If the member closes or reloads the tab instead, nothing is cancelled and the execution can run
until `timeoutSeconds`. `invoke` gives the page no execution ID while the action runs. When the
page needs it then, for example to read it again after the plugin is reopened, use `start` and
then `wait` or `get`. To let an action finish after the member leaves, start it and read it later:

```ts
if (ctx.actions) {
  const { id } = await ctx.actions.start('update-document', { documentId });
  // later, even after a reload
  const execution = await ctx.actions.get(id);
  const result = await ctx.actions.wait(id);
  await ctx.actions.cancel(id);
}
```

An execution from `get` also carries `scheduleId`: the schedule that started it, or `null`.

OWOX clears an execution's `input` and `result` 24 hours after it finishes, so a later `get`
returns `result: null`. It clears the `errorMessage` of a failure your backend reported with its
own code at the same time.

Input nested deeper than 100 levels is refused with `INVALID_INPUT`. So is input whose validation
exceeds its time and memory budget, with the message "Input validation exceeded its budget".

At most 5 actions run at once per installation. An installation can also start at most 60 actions
per minute and 5,000 per 24 hours, and OWOX refuses new starts once 100 MiB of inputs and results it
has not cleared yet are stored. Every execution that starts counts, even a cancelled or failed one.
So does a queued run that was cancelled, failed or timed out before it started; only a run still
waiting does not.
Each waiting `invoke` or `wait` holds one of the 32 request slots of the page while it polls.

### Handle action errors

A failed action rejects with a `PluginActionError`. Find it by `error.name` and read `code` and
`message`. It also carries `errors` for `INVALID_INPUT`, as `{instancePath, message}`, and
`executionId` when the action had started:

| `code`                          | Meaning                                                                                             |
| ------------------------------- | --------------------------------------------------------------------------------------------------- |
| `ACTION_NOT_DECLARED`           | The current version does not declare this action.                                                   |
| `INPUT_TOO_LARGE`               | The input is over 256 KiB.                                                                          |
| `INVALID_INPUT`                 | The input fails the schema, nests over 100 levels or exceeds its budget.                            |
| `TOO_MANY_EXECUTIONS`           | The installation hit a run, start or storage limit, or too many validations.                        |
| `TIMED_OUT`                     | The action did not finish within `timeoutSeconds`, or a run waited 24 hours.                        |
| `CANCELLED`                     | The action was cancelled.                                                                           |
| `BACKEND_UNREACHABLE`           | OWOX Data Marts could not connect to the backend.                                                   |
| `BACKEND_INVALID_RESPONSE`      | The answer was not a valid result or error, or the result cannot be stored.                         |
| `ACTION_FAILED`                 | The handler threw an error with no valid `code`, or one with a reserved code.                       |
| `INSTALLATION_INACTIVE`         | Rare: the plugin was uninstalled while the action started or a run waited.                          |
| `PLUGIN_SUSPENDED`              | A queued run was due to start while the plugin was suspended.                                       |
| `OWNER_NOT_MEMBER`              | The schedule's owner left the project, or their account was locked, before a scheduled run started. |
| `UNAUTHORIZED`                  | The backend did not accept the execution token or the request.                                      |
| `HOST_NOT_ALLOWED`              | The calling host is not in `hosts` or, without `hosts`, not public HTTPS.                           |
| `PLUGIN_MISMATCH`               | The execution belongs to a plugin other than the backend's `repositoryId`.                          |
| `ACTION_NOT_IMPLEMENTED`        | The backend declares no handler for this action.                                                    |
| `EXECUTION_CONTEXT_UNAVAILABLE` | The backend could not read the execution from OWOX Data Marts.                                      |
| any other                       | An OWOX refusal of the request, or the code your backend returned.                                  |

A start from a plugin that is no longer installed is refused with `AUTHORIZATION_ERROR`. Refusals
become a `PluginActionError` only for `start`, `invoke` and the `ctx.schedules` calls; a refusal
from `get`, `wait` or `cancel`, such as `EXECUTION_NOT_FOUND`, stays a `PluginTransportError` that
carries `apiCode`.

Transport failures still reject with `PluginTransportError`; for a suspended plugin its
`payload.code` is `SUSPENDED`.

### Write the backend

Create `routes/owox.ts` in the same Void app as the page. Void maps its `POST` export to `/owox`.

```ts
import { createBackend } from '@owox/plugin-sdk/server';
import { defineHandler } from 'void';

const backend = createBackend({
  repositoryId: '123456789',
  actions: {
    'update-document': async (input, ctx) => {
      const { documentId } = input as { documentId: string };
      const dataMarts = await ctx.owox.dataMarts.list();
      return { documentId, dataMarts: dataMarts.length };
    },
  },
});

export const POST = defineHandler(ctx => backend.fetch(ctx.req.raw));
```

- `repositoryId` is the plugin's GitHub repository id, which stays the same when the repository is
  renamed or transferred. Find it with `gh api repos/OWNER/NAME --jq .id`. An execution of another
  plugin is refused with `PLUGIN_MISMATCH` before a handler runs. OWOX names the plugin; a host you
  do not list in `hosts` can name any.
- Without `hosts`, any OWOX Data Marts deployment on a public HTTPS origin may call the backend,
  Cloud or self-managed. A host that uses `http:`, is an IP address or a single-label name, or is
  `localhost` or a name under `.localhost`, `.local`, `.internal` or `.home.arpa` is refused with
  `HOST_NOT_ALLOWED` before any request. Everything the handler reaches through `ctx` goes back to
  the deployment that called.
- `hosts` lists the exact origins allowed to call, such as `hosts: ['https://app.owox.com']`. Set
  it when a handler also uses the backend's own secrets or storage, and to allow an internal or
  `http:` deployment. A request naming another host is refused before anything runs.
- `@owox/plugin-sdk/server` without `hosts` runs only on Cloudflare Workers. Deployed Workers block
  connections to private addresses. List `hosts` when you run the Worker locally with `vp dev`,
  especially behind a tunnel. The Worker needs the global `navigator`, which comes with a
  compatibility date of 2022-03-21 or later and no `no_global_navigator` flag. On Node, import
  `createBackend` from `@owox/plugin-sdk/server/node`. On other runtimes, such as Bun or Deno,
  list `hosts`.
- Before a handler runs, `createBackend` asks the named host for the execution. A request whose
  token that host does not accept gets 401 and runs nothing.
- The handler gets the validated `input` and `ctx`: `ctx.owox`, `ctx.credentials`,
  `ctx.collections(name)`, `ctx.execution` (`executionId`, `action`, `input`, `trigger`,
  `scheduleId`, `deadlineAt`, `pluginVersion`, `installationId`, `projectId`, `userId` and `plugin`,
  with the plugin's `id` and `repositoryId`), `ctx.host`, the OWOX origin to build links to OWOX
  pages with, and `ctx.signal`, which aborts at the deadline. When OWOX drops the call, for example
  on cancel or on its own timeout, Cloudflare Workers cancels the whole invocation: the handler
  stops, code after an `await` does not run, and `request.signal` never fires. Do not rely on
  cleanup after an `await`. On Node with `@hono/node-server`, the handler keeps running and
  `ctx.signal` aborts.
- Return JSON of at most 1 MiB, nested at most 100 levels. A result outside these limits fails
  the execution with `BACKEND_INVALID_RESPONSE`. To fail with your own code, throw an error with
  a `code` such as `DOCUMENT_LOCKED`; codes match `^[A-Z][A-Z0-9_]{0,63}$`. Any other error, such
  as a plain `throw new Error()`, ends the execution with `ACTION_FAILED`. Codes that start with
  `BACKEND_`, and the codes OWOX Data Marts sets itself, are reserved.
- Never log the `x-owox-execution-token` header.

See [Choose a host and deploy](#choose-a-host-and-deploy) to deploy the page and action endpoint together.

## Run actions on a schedule

A plugin can create schedules for its own installation. Each member installs a plugin separately,
so each member creates their own schedules. As with Data Mart schedules, OWOX Data Marts starts a
scheduled action on time with the access of the member who created the schedule, its owner. It
starts the action whether or not anyone has the plugin open. In OWOX Data Marts, the plugin's page
lists its schedules, and members pause, resume and delete them under **Plugins → Schedules**. That
page also lists their runs; a queued or running run can be cancelled there. A project admin sees
and manages every plugin schedule and run of the project on the same page.

```ts
import type { PluginContext } from '@owox/plugin-sdk';

/** One schedule per watch: every Monday at 09:00 in the member's own time zone. */
async function scheduleWeeklyCheck(ctx: PluginContext, watchId: string) {
  if (!ctx.schedules) {
    return; // This OWOX Data Marts deployment has no schedules.
  }
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const existing = (await ctx.schedules.list()).find(
    schedule => (schedule.parameters as { watchId?: string } | null)?.watchId === watchId
  );
  if (existing) {
    return ctx.schedules.update(existing.id, { cron: '0 9 * * 1', timeZone });
  }
  return ctx.schedules.create({
    name: 'Weekly check',
    action: 'run-check',
    parameters: { watchId },
    cron: '0 9 * * 1',
    timeZone,
  });
}
```

- `cron` is any expression of at most 255 characters that the
  [`cron`](https://www.npmjs.com/package/cron) package accepts, as in Data Mart schedules. It needs
  a run in the next eight years: `0 9 30 2 *`, the 30th of February, is refused. There is no
  minimum interval, but OWOX checks schedules once a minute, so a schedule runs at most once a
  minute.
- `timeZone` is required: an IANA time zone of 1 to 64 characters that `Intl.DateTimeFormat`
  accepts, such as `Europe/Kyiv`. Names such as `local` or `system`, which mean the server's zone,
  are refused. The member's zone is `Intl.DateTimeFormat().resolvedOptions().timeZone`.
- `parameters` become the action's `input`. They must match the action's `input` schema and be at
  most 64 KiB. OWOX checks them on every create and update, and again before every run.
- `enabled: false` creates a paused schedule. `name` is optional, at most 200 characters after
  OWOX trims it; an empty name is stored as no name.
- An installation has at most 20 schedules. A self-managed deployment can change this limit and
  the 64 KiB one; see [Environment variables](../getting-started/deployment-guide/environment-variables.md#plugins).
- `list()`, `get(id)`, `update(id, patch)`, `pause(id)`, `resume(id)` and `delete(id)` manage
  them. `update` changes `action`, `parameters`, `cron`, `timeZone` and `name`; only `pause` and
  `resume` change whether a schedule runs. Each schedule carries `nextRunAt`, `disabledReason` and
  `lastRun`.
- Schedule ids are UUIDs. A call with an id that is not a UUID rejects with a
  `PluginTransportError` (`HTTP_ERROR`, status 400), not `SCHEDULE_NOT_FOUND`. In the plugin page,
  an id that contains `/`, `%` or `\`, or is `.` or `..`, rejects with a `FORBIDDEN`
  `PluginTransportError` before any request is sent.
- Only the plugin's own frame can create or change schedules; in OWOX Data Marts, members and
  project admins only pause, resume and delete them. A backend reads them with
  `ctx.schedules.list()` and `get(id)`.

OWOX disables a schedule at run time and records why in `disabledReason`:

| `disabledReason`      | Cause                                                           |
| --------------------- | --------------------------------------------------------------- |
| `ACTION_NOT_DECLARED` | The current version no longer declares the action.              |
| `INVALID_PARAMETERS`  | The parameters no longer match the action's `input` schema.     |
| `PAUSED_BY_ADMIN`     | A project admin paused the schedule in **Plugins → Schedules**. |

A disabled schedule does not run until `resume`, which checks it again. A run that fails in the
queue with `ACTION_NOT_DECLARED` or `INVALID_INPUT` disables its schedule the same way. A run that
the action fails, or that times out, does not.

While the member who created the schedule is not an active project member, or their account is
locked, OWOX skips the schedule's runs and leaves it enabled, so it runs again once they are back. A
run already queued then fails with `OWNER_NOT_MEMBER`. **Plugins → Schedules** shows a project admin
which schedules wait for their owner.

`ctx.schedules.resume` of a schedule with `PAUSED_BY_ADMIN` is refused with the code
`SCHEDULE_PAUSED_BY_ADMIN`. Only a resume in **Plugins → Schedules**, by the owner or an admin,
lifts it. The plugin can still pause, update and delete that schedule.

> **Warning:** A release that drops an action or changes its `input` schema disables that action's
> schedules in every installation within a minute, with `ACTION_NOT_DECLARED` or
> `INVALID_PARAMETERS`. A later release that restores the action does not enable them again; each
> schedule has to be resumed.

Scheduled runs count toward the installation's action limits. When a limit is reached, the run waits
as `QUEUED` and starts once the limit allows, oldest first; a run held by the 24-hour limit can wait
up to a day. A run still queued after 24 hours ends `TIMED_OUT` with the message "The run waited 24
hours in the queue". An update that changes a schedule's `action` or `parameters` cancels its queued
run. When OWOX cannot validate a scheduled run's parameters within its time budget, it tries again a
minute later by default, or at the next run if that comes first, and does not disable the schedule.
While a run waits or runs, the schedule skips its next slots. The schedules of an uninstalled plugin
stop and run again after a restore; those of a suspended plugin skip their runs.

In the backend, `ctx.execution.trigger` is `schedule` and `ctx.execution.scheduleId` names the
schedule. Make scheduled actions safe to run twice: when a replica fails, OWOX can run a slot
again. After downtime, OWOX makes one overdue run, not one per missed slot.

```ts
'run-check': async (input, ctx) => {
  const { watchId } = input as { watchId: string };
  // A scheduled run takes its date in the schedule's time zone, not the backend's.
  const timeZone =
    ctx.execution.trigger === 'schedule' && ctx.execution.scheduleId
      ? (await ctx.schedules.get(ctx.execution.scheduleId)).timeZone
      : 'UTC';
  const today = new Date().toLocaleDateString('en-CA', { timeZone }); // 2026-10-20
  return { watchId, today };
},
```

A refusal with any OWOX error code rejects with a `PluginActionError`, not only the codes below.
A failure without a code stays a `PluginTransportError`, and so does the refusal of a suspended
plugin, with the code `SUSPENDED`. These codes are the usual ones:

| `code`                     | Meaning                                                                        |
| -------------------------- | ------------------------------------------------------------------------------ |
| `INVALID_SCHEDULE`         | The cron expression, the time zone or the name is invalid or too long.         |
| `ACTION_NOT_DECLARED`      | The current version does not declare the action.                               |
| `INVALID_PARAMETERS`       | The parameters fail the schema or nest over 100 levels; `errors` lists fields. |
| `PARAMETERS_TOO_LARGE`     | The parameters are over the limit, 64 KiB by default.                          |
| `TOO_MANY_SCHEDULES`       | The installation has as many schedules as allowed, 20 by default.              |
| `SCHEDULE_BUSY`            | OWOX was starting this schedule's run for over 5 seconds; try again.           |
| `SCHEDULE_NOT_FOUND`       | This installation has no schedule with this id.                                |
| `SCHEDULE_PAUSED_BY_ADMIN` | `resume` of a schedule that a project admin paused.                            |
| `TOO_MANY_EXECUTIONS`      | Too many inputs are being validated at once; try again.                        |

Show the member why a change failed, for example after `scheduleWeeklyCheck` above:

```ts
import type { PluginActionError } from '@owox/plugin-sdk';

function describeScheduleError(error: unknown): string {
  if (error instanceof Error && error.name === 'PluginActionError') {
    const { code, message } = error as PluginActionError;
    return code === 'TOO_MANY_SCHEDULES' ? 'Delete a schedule to add another.' : message;
  }
  return error instanceof Error ? error.message : String(error);
}
```

## Choose a host and deploy

Build the same Void app with Vite+ for every option. Choose one host per plugin.
Serve the page, its assets, and any `/owox` endpoint from the same public HTTPS origin.

| Host | When to use it | Availability |
| --- | --- | --- |
| [OWOX-hosted plugins](#deploy-an-owox-hosted-plugin) | **Recommended** | [Private preview](#request-a-preview-invitation) |
| [Cloudflare Workers](#deploy-to-cloudflare-workers) | Deploy the full app to your own Cloudflare account | Cloudflare account |
| [Google Cloud Run](#deploy-to-google-cloud-run) | Run the full app on Node.js in Google Cloud | Google Cloud project |
| [GitHub Pages](#deploy-with-github-pages) | Publish a static plugin with no backend actions | GitHub Pages site |

### Configure HTML caching and asset CORS

On hosts that let you configure response headers, serve every plugin HTML page with
`Cache-Control: no-cache`. This tells browsers and shared caches to revalidate HTML before
reusing it, so a new navigation picks up the asset URLs from the current deployment. Apply
this policy at the public URL in `plugin.json` and any cache in front of the origin.
Fingerprinted JavaScript and CSS keep their normal cache policy.
See [Vite's guidance on load errors after deploying](https://vite.dev/guide/build.html#load-error-handling).

For OWOX-hosted plugins and Cloudflare Workers, use this `void.config.ts`. The HTML rule covers
the scaffold's root page. The asset rule lets the plugin iframe load bundled assets.

```ts
import { defineConfig } from 'void/config';

export default defineConfig({
  output: 'server',
  routing: {
    typedRoutes: true,
    headers: {
      '/': ['Cache-Control: no-cache'],
      '/assets/*': ['Access-Control-Allow-Origin: *'],
    },
  },
});
```

Apply the cache rule to any other HTML routes. Add CORS rules for any other asset paths that
need them, such as fonts.
See [Void's custom header rules](https://void.cloud/guide/edge/headers).

For Node.js, keep the HTML cache rule in `void.config.ts` and set asset CORS in the
[Node.js entry point](#deploy-to-google-cloud-run).

See [Security and trust model](#security-and-trust-model) for the iframe's asset and embedding rules.

### Deploy an OWOX-hosted plugin

OWOX-hosted plugins are in **private preview**. OWOX runs Void Platform at
[`owox.app`](https://owox.app). Use the Void CLI to connect, manage your project, and deploy.
OWOX Data Marts must be able to reach the deployed page and `/owox` without a separate sign-in.

Use the [shared header configuration](#configure-html-caching-and-asset-cors) in `void.config.ts`.
For backend actions, use `createBackend` from `@owox/plugin-sdk/server` in
[`routes/owox.ts`](#write-the-backend).

#### Request a preview invitation

Open the support chat in [OWOX Data Marts](https://app.owox.com/) and ask for an invitation to
the private preview for OWOX-hosted plugins. Include the email address you’ll use to sign in
and a brief description of the plugin you plan to build.
Once invited, use that email address when `void connect` opens the browser to sign in.

#### Create or link a public Void project

Run in the plugin repository after installing its dependencies.

```bash
npx void connect https://owox.app
npx void project link
```

Choose **Create new project** and enter a slug, or select an existing project owned by your
team. To link an existing project by slug, use
`npx void project link PLUGIN_SLUG`. Confirm that the project's app hostname is
public. A project owner or admin can check or change this with
`npx void project zero-trust status` or `npx void project zero-trust public`. Use the project's
public URL, typically `https://PLUGIN_SLUG.owox.app/`, in `delivery.url`.

#### Store a project deploy token in GitHub Actions

Run this with the project owner's Void login and an authenticated `gh` account authorized to
set repository Actions secrets. Replace `PLUGIN_SLUG` and `OWNER/PLUGIN_NAME`. An agent can
run the same block after you complete any interactive sign-in. The block gives the token to
`gh` over standard input and reports only the secret name.

```bash
(
  set +x
  set -e
  set -o pipefail
  export VOID_API_URL=https://owox.app
  project=PLUGIN_SLUG
  repo=OWNER/PLUGIN_NAME

  token=$(
    npx void project token create --name github-actions \
      --project "$project" --expires-in 90 --json |
      jq -er 'select(.apiUrl == "https://owox.app") | .token | strings | select(length > 0)'
  )
  printf '%s' "$token" | gh secret set VOID_TOKEN --app actions --repo "$repo"
  unset token
  gh secret list --app actions --repo "$repo" --json name --jq '.[] | select(.name == "VOID_TOKEN") | .name'
)
```

This requires `jq` and a shell that supports `pipefail`, such as Bash or Zsh.
The deploy token is scoped to one project and expires within 90 days. Use
`npx void project token list --project PLUGIN_SLUG` to check its expiry. To rotate it,
replace `create --name github-actions` with `renew CREDENTIAL_ID` in the same block.
Renewal revokes the previous token, so update the Actions secret in the same operation.
See [Void project deploy credentials](https://void.cloud/reference/cli/project#void-project-token-create-list-renew-revoke).

#### Deploy from GitHub Actions

Create `.github/workflows/deploy.yml` and replace `PLUGIN_SLUG`. Use the same supported Node.js
version locally and in CI. Every push to `main` deploys the page and its routes together.
The Void CLI runs the plugin build as part of deployment.
In CI, `--no-login` skips browser sign-in. The deploy step authenticates with `VOID_TOKEN`.

```yaml
name: Deploy to owox.app

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: deploy-owox-app
  queue: max

jobs:
  deploy:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    env:
      VOID_API_URL: https://owox.app
      VOID_PROJECT: PLUGIN_SLUG
    steps:
      - uses: actions/checkout@v6
        with:
          persist-credentials: false
      - uses: actions/setup-node@v6
        with:
          node-version: '24.22.2'
          cache: npm
      - run: npm ci
      - run: npm run lint --if-present
      - run: npm run typecheck --if-present
      - run: npm test --if-present
      - name: Connect to Void
        run: npx void connect "$VOID_API_URL" --no-login
      - name: Deploy the plugin
        run: npx void deploy --platform void --project "$VOID_PROJECT"
        env:
          VOID_TOKEN: ${{ secrets.VOID_TOKEN }}
```

After pushing, use `gh run list --workflow deploy.yml --limit 1` and
`gh run watch RUN_ID --exit-status`. To retry a failed production deployment,
rerun the job in GitHub Actions.

### Deploy to Cloudflare Workers

Use Void's default Cloudflare target. Add `cloudflare: { name: 'acme-docs', workers_dev: true }`
to `void.config.ts`, replacing `acme-docs` with your Worker name. The workflow uses a
`workers.dev` hostname. Enable a Workers subdomain in the account before deploying.
Use the [shared header configuration](#configure-html-caching-and-asset-cors) in `void.config.ts`.

#### Configure GitHub Actions for Cloudflare Workers

Create a scoped Cloudflare API token with **Workers Scripts: Edit** for the deployment account.
Give it access to any additional resources your app actually uses. Save it as the repository's
`CLOUDFLARE_API_TOKEN` Actions secret. Add `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_WORKERS_SUBDOMAIN`
as repository variables. Use the account's Workers subdomain for the latter, such as `my-team`.
See [Void's Cloudflare CI requirements](https://void.cloud/integrations/cloudflare#deploying-from-ci).

Create `.github/workflows/deploy-workers.yml`. Void runs the Vite+ build and deploys the page,
assets, and routes to a single Worker.

```yaml
name: Deploy plugin to Cloudflare Workers

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: deploy-cloudflare-workers
  queue: max

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with:
          persist-credentials: false
      - uses: actions/setup-node@v6
        with:
          node-version: '24.22.2'
          cache: npm
      - run: npm ci
      - run: npm run lint --if-present
      - run: npm run typecheck --if-present
      - run: npm test --if-present
      - name: Build and deploy with Void
        run: npx void deploy --platform cloudflare
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ vars.CLOUDFLARE_ACCOUNT_ID }}
          CLOUDFLARE_WORKERS_SUBDOMAIN: ${{ vars.CLOUDFLARE_WORKERS_SUBDOMAIN }}
```

Use the public Worker URL printed in the deployment log as `delivery.url`. Keep `backend.url`
relative if the plugin declares actions.

### Deploy to Google Cloud Run

Set `target: 'node'` in `void.config.ts` and import the action handler's `createBackend` from
`@owox/plugin-sdk/server/node`. Keep the page and `routes/owox.ts` in the same Void project.

```bash
npm install @hono/node-server
```

Void's Node build contains the app and routes in `dist/ssr` and the assets in `dist/client`.
Use the [HTML cache rule](#configure-html-caching-and-asset-cors) in `void.config.ts`.
Void's Node.js static file middleware serves bundled assets before the route header rules
run. Create `server.mjs` at the repository root to add the CORS header that the iframe
needs for those files. Include any fonts or other assets that need CORS outside `/assets/`
in the path check.

```js
import { serve } from '@hono/node-server';
import app from './dist/ssr/app.js';

serve({
  port: Number(process.env.PORT ?? 8080),
  async fetch(request, env) {
    const response = await app.fetch(request, env);
    if (!new URL(request.url).pathname.startsWith('/assets/')) {
      return response;
    }
    const asset = new Response(response.body, response);
    asset.headers.set('Access-Control-Allow-Origin', '*');
    return asset;
  },
});
```

Run `npm run build` and `PORT=8080 node server.mjs` to test the built app locally.
Deploy it using a `Dockerfile` at the repository root.

```dockerfile
FROM node:24.22.2-bookworm-slim
WORKDIR /app
COPY . .
RUN npm ci && npm run build
ENV NODE_ENV=production
CMD ["node", "server.mjs"]
```

In both `.gcloudignore` and `.dockerignore`, exclude `node_modules/`, `dist/`, `.git/`,
`.void/`, `.cloudflare/`, `.void-wrangler.jsonc`, `.env`, `.env.*`, `.dev.vars*`, and
`gha-creds-*.json`.
Add `gha-creds-*.json` to `.gitignore` too. The Google authentication action writes a
temporary credentials file in the workspace.

#### Configure GitHub Actions for Cloud Run

Enable the Cloud Run, Cloud Build, and Artifact Registry APIs. Set up
[Workload Identity Federation](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-google-cloud-platform)
for this repository and restrict it to the deployment branch. Grant the federated service account
the [permissions for deployment from source](https://docs.cloud.google.com/run/docs/deploying-source-code#permissions_required_to_deploy).
Set `GOOGLE_CLOUD_PROJECT`, `GOOGLE_WIF_PROVIDER`, and `GOOGLE_DEPLOY_SERVICE_ACCOUNT` as repository
variables.

Create `.github/workflows/deploy-cloud-run.yml`. Replace the example service name and region.
Cloud Build uses the `Dockerfile` to run the Void build and deliver the page and routes in one
container.

```yaml
name: Deploy plugin to Google Cloud Run

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read
  id-token: write

concurrency:
  group: deploy-cloud-run
  queue: max

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with:
          persist-credentials: false
      - uses: actions/setup-node@v6
        with:
          node-version: '24.22.2'
          cache: npm
      - run: npm ci
      - run: npm run lint --if-present
      - run: npm run typecheck --if-present
      - run: npm test --if-present
      - uses: google-github-actions/auth@v3
        with:
          workload_identity_provider: ${{ vars.GOOGLE_WIF_PROVIDER }}
          service_account: ${{ vars.GOOGLE_DEPLOY_SERVICE_ACCOUNT }}
      - name: Build and deploy the container
        uses: google-github-actions/deploy-cloudrun@v3
        with:
          project_id: ${{ vars.GOOGLE_CLOUD_PROJECT }}
          service: acme-docs
          region: europe-west1
          source: .
```

After the first deployment, [allow public invocation](https://docs.cloud.google.com/run/docs/authenticating/public)
on the service once. The iframe and the OWOX action caller send no Google identity token.
`createBackend` still verifies OWOX execution tokens for `POST /owox`. The default Cloud Run
request timeout of 300 seconds covers the largest action `timeoutSeconds`. Set `delivery.url`
to the service's public HTTPS URL and keep `backend.url` at `/owox` if the plugin declares actions.

### Deploy with GitHub Pages

Use GitHub Pages for a plugin without server routes or backend actions. Deploy at the
root of a custom domain or of an `OWNER.github.io` user or organization site. Prerendered
Void pages emit root-relative asset URLs, so a project site under `/PLUGIN_NAME/` needs
a [custom domain](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site)
to use this build. Publishing Pages from a private repository requires an eligible GitHub plan.

GitHub Pages does not let you configure response headers, so you cannot set
`Cache-Control: no-cache` on HTML. After a new deployment, the plugin may be temporarily
unavailable if cached HTML points to JavaScript or CSS files that the new deployment no longer serves.
See [GitHub's note on Pages response headers](https://github.com/orgs/community/discussions/60087).

Use the same Void and Vite+ scaffold. In `void.config.ts`, set `output: 'static'` to
prerender the pages and add `routing.trailingSlash: true` for directory indexes.
Keep the app free of server routes and server-side loaders that require a live server.
Keep the Void and React plugins and the default root `base` in `vite.config.ts`.

Run `npm run build` and check for `dist/client/index.html`. Publish `dist/client`, including the
generated assets. Pages serves the CORS headers needed by the plugin iframe.

#### Add the GitHub Actions workflow

Create `.github/workflows/deploy-pages.yml`:

```yaml
name: Deploy plugin to GitHub Pages

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: pages
  cancel-in-progress: true

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - uses: actions/setup-node@v6
        with:
          node-version: '24.22.2'
          cache: npm
      - run: npm ci
      - run: npm run lint --if-present
      - run: npm run typecheck --if-present
      - run: npm test --if-present
      - run: npm run build
      - uses: actions/configure-pages@v5
      - uses: actions/upload-pages-artifact@v3
        with:
          path: dist/client

  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - id: deployment
        uses: actions/deploy-pages@v4
```

#### Enable and verify GitHub Pages

The GitHub CLI can ask GitHub to use the Actions workflow:

```bash
gh api --method POST repos/OWNER/PLUGIN_NAME/pages -f build_type=workflow
```

This command needs permission to administer Pages for the repository. If GitHub refuses it, open
**Settings → Pages** in the repository and select **GitHub Actions** under **Build and deployment
→ Source**. GitHub documents both the [Pages API](https://docs.github.com/en/rest/pages/pages?apiVersion=2022-11-28#create-a-github-pages-site)
and the [web settings](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site).

After pushing, find and watch the workflow:

```bash
gh run list --workflow deploy-pages.yml --limit 1
gh run watch RUN_ID --exit-status
```

Replace `RUN_ID` with the value shown by the first command. Continue with [Verify your deployment](#verify-your-deployment).

### Verify your deployment

Check the deployed page over HTTPS with no credentials. Confirm that the response is
`200` and serves HTML. A sign-in redirect means the page is private. If your host
supports custom response headers, also confirm `Cache-Control: no-cache`.

```bash
curl -fsS -D - -o /dev/null -w 'HTTP status: %{http_code}\n' https://my-plugin.example.com/
```

Open the page in a browser and copy a bundled JavaScript URL from the Network tab. Replace
`ASSET_URL` below with that full HTTPS URL. Confirm that the response is `200` and includes
`Access-Control-Allow-Origin: *`. The `Origin: null` header matches requests from the plugin iframe.

```bash
curl -fsS -D - -o /dev/null -H 'Origin: null' 'ASSET_URL'
```

Put the exact page URL in `plugin.json`, push the
manifest change, and wait for the deployment before creating a release. For a plugin with
actions, confirm `/owox` uses the same origin and refuses a POST without an OWOX execution token.
Test an authenticated action from the installed plugin.

## Create a release

OWOX Data Marts reads versions from GitHub Releases. A release becomes eligible when it is:

- published rather than saved as a draft;
- not marked as a GitHub prerelease;
- tagged exactly `MAJOR.MINOR.PATCH`, optionally with a leading `v`;
- attached to a resolvable commit with a valid root `plugin.json`;
- configured with a public, embeddable delivery page.

After the deployment succeeds, create the first production release:

```bash
gh release create v0.1.0 --target main --generate-notes
```

To use GitHub's web interface instead, open **Releases**, select **Draft a new release**, create
the tag `v0.1.0` from `main`, describe the change, leave **Set as a pre-release** unchecked, and
select **Publish release**. See [Managing releases](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository).

Prerelease identifiers such as `v1.2.3-rc.1` and build metadata such as `v1.2.3+build.7` are not
eligible, even though both are valid SemVer. Use GitHub's prerelease checkbox for test releases.

The highest eligible version becomes current for everyone using the plugin, and members cannot
pin an older version.

## Publish and install

Publishing makes a plugin findable. **Publish & Install** also offers to install it for you; every
other member decides whether to install it. **Install** on the **Plugins** page or on the plugin's
page opens the plugin. Unpublishing later does not uninstall existing installations.

### Publish in OWOX Data Marts

1. Open **Plugins** in OWOX Data Marts.
2. Select **Publish Plugin**.
3. Enter `OWNER/PLUGIN_NAME` in **GitHub repository**.
4. Under **Who can find it**, choose **Only me** for testing. A Project Admin can choose
   **Everyone in this project** after the plugin is ready.
5. Select **Publish & Install** and confirm installation. The plugin opens and appears in your
   menu. To publish without installing, select **Publish only** from the button's menu.

Publishing a plugin you have already installed changes only who can find it. The confirmation says
that you already have it installed, your installation stays as it is, and **Publish & Install**
opens the plugin.

For an agent or script, use the already configured [`owox-ctl`](../api/owox-ctl.md):

```bash
# Publish only for yourself while testing.
owox-ctl plugins publish OWNER/PLUGIN_NAME --scope member

# Publish for everyone in the project. Requires Project Admin access.
owox-ctl plugins publish OWNER/PLUGIN_NAME --scope project

# Deployment administrators can publish to selected projects.
owox-ctl plugins publish OWNER/PLUGIN_NAME --scope deployment --project-id PROJECT_ID

# Deployment administrators can publish to every current and future project.
owox-ctl plugins publish OWNER/PLUGIN_NAME --scope deployment --all-projects
```

Member publication is the recommended first step for authors. Deployment scope is restricted to
deployment administrators using API keys named in `OWOX_DEPLOYMENT_PLUGIN_PUBLISHER_API_KEY_IDS`;
it also requires either one or more `--project-id` choices or `--all-projects`. Use selected
project IDs when possible: `--all-projects` makes the plugin findable in every current and future
project, and projects cannot be excluded from that audience. The operator's side of this — the
key allowlist, rollout verification, withdrawal and suspension — is covered in
[Trusted plugins for the whole deployment](./trusted-plugins.md).

A public repository needs no GitHub App setup. For a private repository, publish once and follow
the installation link returned by OWOX Data Marts to grant the correct GitHub App access, then
publish again. A self-managed deployment may use its own GitHub App, so use the link returned by
that deployment.

### Uninstall or restore

Unpublishing removes a listing, not an installation. A plugin you installed stays under
**Plugins** in the sidebar and on the **Plugins** page even after nothing lists it any more; its
card is marked as not listed.

To remove it, open the **…** menu next to the plugin in the sidebar and select **Uninstall**.
With a mouse, the menu appears when you point at the plugin; expand the sidebar first if it is
collapsed. The same action is in the **⋮** menu of the plugin's page, which **Settings** in that
sidebar menu opens. Uninstalling stops the plugin only for you: who can find it does not change,
other members keep their installations, and any Credential access you granted ends.
Uninstalling also stops the plugin's schedules, and restoring runs them again.

To bring an uninstalled plugin back, open **Plugins**, select **⋮** → **Plugin history**, and
select **Restore** next to the plugin's latest removal, or under **Restore a removed plugin** when
that removal is not loaded yet. The **Publications** filter shows no Restore. The **Plugins**
section stays in the sidebar while you have a plugin to restore, and restoring works even when
nothing lists the plugin. If the plugin needs Credentials, restoring asks for that access again.

### Plugin history

**Plugins** → **⋮** → **Plugin history** lists, newest first, what happened to the plugins you
can reach in this project:

- your own installs, removals, and restores, which other members do not see;
- publications for this project, with the member who published or unpublished, and your own
  publications for yourself;
- changes to a plugin's Verified listing, version updates, and suspensions.

**Installations** and **Publications** narrow the list. A Verified listing change shows for every
project the listing is set to reach or has ever named, so it does not always mean the plugin
appeared in, or left, this project. Events within the same second may appear in either order.

## Test the installed plugin

Publish the first release to **Only me**, install it, and test it inside OWOX Data Marts. The
page can run locally with `npm run dev` for UI work. Verify the real `@owox/plugin-sdk` handshake,
sandbox behavior, and backend actions from the installed plugin. To open it, select its card on the
**Plugins** page or its row under **Plugins** in the sidebar.

Exercise the key flows with the installing member's real access. Confirm loading, empty, error,
and success states; light and dark themes; narrow and wide layouts; navigation; and every
`ctx.owox` call the plugin uses. Fix issues, deploy the corrected files, and create a higher
eligible release before sharing the plugin more broadly.

## Update or roll back

For a normal update, change and test the plugin, deploy it, and create a higher production release
such as `v0.1.1`. OWOX Data Marts checks relevant repositories daily. To check now, select
**Check and Update** next to the version on the plugin's page. If you installed the plugin, this
button also appears next to the version when you point to its card on the **Plugins** page. You can
also use the command line:

```bash
owox-ctl plugins update OWNER/PLUGIN_NAME
```

A valid higher release applies to every installation. There is no member-level version pinning.
To roll back, restore the last working source, deploy it, and create a new higher patch release
that explains the restoration; do not try to move or recreate an older tag.

Check a release before you create it:

```bash
owox-ctl plugins check OWNER/PLUGIN_NAME --ref main
```

The check runs the release rules against a branch, tag, or commit:

- the manifest;
- collection compatibility with the highest recorded version in the candidate's compatibility line;
- the delivery URL;
- backend actions: action compatibility, the backend origin and the backend URL;
- Credential definitions.

It lists every failed rule it can evaluate, with release sync's rejection codes. It records
nothing and does not delay **Check and Update** or the daily check. The command prints JSON to
stdout and a summary to stderr. It exits with code 1 when it finds issues.

Without `--version`, the check takes the next version after the current one. Below `1.0.0` that
is the next patch; from `1.0.0` it is the next minor. A plugin with no current version then gets
no collection compatibility check. Pass `--version MAJOR.MINOR.PATCH` to check another version.
The check reports `VERSION_CONFLICT` for a recorded version and for an unrecorded version below
the current one.

Deployment publishers and members who manage a publication of the plugin can run the check. They
see GitHub errors in full. When OWOX Data Marts cannot read the repository, the error includes the
GitHub App installation URL. `PLUGIN_HOST_SYNC_MIN_INTERVAL_SEC` limits checks per plugin and
caller: 30 seconds by default with GitHub App or token access, 300 seconds without.

OWOX Data Marts records the exact commit referenced by each eligible release, but the delivery URL
does not pin the files served there. Once an eligible release version is recorded, moving,
deleting, or recreating its tag cannot rewrite that recorded version; use a new higher eligible
release to roll back. Deploying different files changes what installed members run even before
another release is created. Treat every deployment to the production URL as a production change
and keep its release metadata aligned.

## Troubleshoot

If the plugin cannot be published or opens as a blank page, verify that:

- `npm run build` succeeds with Void and Vite+ for the chosen host;
- the deployed page and `/owox`, if declared, use the same public HTTPS origin;
- a GitHub Pages site serves `dist/client` at the domain root;
- an OWOX-hosted plugin deploys with an active `VOID_TOKEN` scoped to its Void project;
- the deployment succeeds and the HTTPS address opens without signing in;
- `plugin.json` is at the repository root and contains that exact delivery address;
- the GitHub Release is published, is not a prerelease, and has an eligible version tag;
- scripts, fonts, and fetched assets are served with `Access-Control-Allow-Origin: *`;
- the entry page is not blocked by `X-Frame-Options` or `frame-ancestors`;
- an action's `input` schema stays within the size limits, uses no `pattern`,
  `patternProperties`, `format`, `uniqueItems`, `$async` or non-local, recursive `$ref`, and
  compiles in Ajv strict mode as JSON Schema 2020-12 (`ACTION_INPUT_UNSUPPORTED`);
- a release keeps every action of its compatibility line (`ACTIONS_INCOMPATIBLE`) and adds no
  backend and moves no backend origin within it (`BACKEND_ORIGIN_CHANGED`);
- the OWOX Data Marts GitHub App can read the repository when it is private;
- the plugin catches errors and shows a useful message instead of a blank screen.

An administrator can suspend a plugin across a deployment. A suspended plugin cannot be opened,
installed, or restored, but existing installations are not removed. Resuming makes it available
again on the current version.

## Definition of done

Before sharing the plugin with a project, confirm that:

- the repository contains `AGENTS.md`, `plugin.json`, both toolchain configuration files, the
  npm lockfile, and the deployment workflow or configuration for the chosen host;
- one deployment serves the page, its assets, and any `/owox` endpoint together;
- build, lint, type checking, and tests pass;
- the installed personal test in OWOX Data Marts covers narrow and wide layouts, light and dark
  themes, and understandable loading, empty, error, and success states;
- no credential or `.env` file is committed;
- the deployed page and all its assets load from a public HTTPS address;
- the production release points to the intended commit and has an eligible version tag;
- the plugin has been published to **Only me**, installed, and tested with the installing member's
  real access, including every `ctx.owox` call it uses;
- every backend action has been run from the installed plugin, including a failure, and the
  page shows its `PluginActionError` usefully;
- the plugin description matches what the plugin actually does;
- project-wide publication happens only after the personal installation passes.

## Reference links

- [GitHub CLI](https://cli.github.com/)
- [`@owox/plugin-sdk` package guide](../../packages/plugin-sdk/README.md)
- [TypeScript/JavaScript API client](../api/api-client.md)
- [API Support Matrix](../api/coverage.md)
- [owox-ctl](../api/owox-ctl.md)
- [Void deployment guide](https://void.cloud/guide/deployment)
- [Vite+](https://viteplus.dev/guide/)
- [GitHub Pages custom workflows](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)
- [GitHub Pages API](https://docs.github.com/en/rest/pages/pages?apiVersion=2022-11-28#create-a-github-pages-site)
- [GitHub Releases](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)
