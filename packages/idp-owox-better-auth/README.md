# @owox/idp-owox-better-auth

Better Auth IDP provider for OWOX Data Marts authentication.

## Setup

### 1. Environment Configuration

```env
# OWOX IDP
IDP_PROVIDER=owox-better-auth

IDP_OWOX_DB_TYPE=sqlite

## MySQL Config
# IDP_OWOX_DB_TYPE=mysql
# IDP_OWOX_MYSQL_HOST=localhost
# IDP_OWOX_MYSQL_USER=root
# IDP_OWOX_MYSQL_PASSWORD=your-password
# IDP_OWOX_MYSQL_DB=idp_owox
# IDP_OWOX_MYSQL_PORT=3306
# IDP_OWOX_MYSQL_SSL=true

IDP_OWOX_CLIENT_BASE_URL=https://idp.example.com
IDP_OWOX_CLIENT_BACKCHANNEL_PREFIX=/your-custom-prefix
IDP_OWOX_C2C_SERVICE_ACCOUNT=service-account@example.com
IDP_OWOX_C2C_TARGET_AUDIENCE=audience-string
IDP_OWOX_CLIENT_ID=your-client-id
IDP_OWOX_PLATFORM_SIGN_IN_URL=https://platform.example.com/auth/sign-in
IDP_OWOX_PLATFORM_SIGN_UP_URL=https://platform.example.com/auth/sign-up
IDP_OWOX_SIGN_OUT_REDIRECT_URL=https://platform.example.com/auth/signed-out
IDP_OWOX_JWT_ISSUER=https://idp.example.com

# Microsoft NAA extension exchange (disabled unless explicitly enabled)
# IDP_OWOX_EXTENSION_MICROSOFT_ENABLED=true
# IDP_OWOX_EXTENSION_MICROSOFT_AUDIENCES=api://your-entra-api-app-id
# IDP_OWOX_EXTENSION_MICROSOFT_SCOPE=identity.exchange
# IDP_OWOX_EXTENSION_ALLOWED_ORIGINS=https://addin.example.com

# Better Auth IDP
IDP_BETTER_AUTH_SECRET=your-super-secret-key-at-least-32-characters-long
IDP_BETTER_AUTH_MAGIC_LINK_TTL=3600
IDP_BETTER_AUTH_PROVIDERS=google,email,microsoft

# Email delivery (SendGrid)
SENDGRID_API_KEY=your-sendgrid-api-key
IDP_OWOX_SENDGRID_VERIFIED_SENDER_EMAIL=verified-sender@example.com
IDP_OWOX_SENDGRID_VERIFIED_SENDER_NAME=OWOX Data Marts

# Social login (Google)
# IDP_BETTER_AUTH_GOOGLE_CLIENT_ID=xx
# IDP_BETTER_AUTH_GOOGLE_CLIENT_SECRET=xx
# IDP_BETTER_AUTH_MICROSOFT_CLIENT_ID=xx
# IDP_BETTER_AUTH_MICROSOFT_CLIENT_SECRET=xx
# IDP_BETTER_AUTH_MICROSOFT_TENANT_ID=common
# IDP_BETTER_AUTH_MICROSOFT_AUTHORITY=https://login.microsoftonline.com
```

## Configuration Reference

| Variable                                  | Required |                   Default                   | Description                                                                                                   |
| ----------------------------------------- | :------: | :-----------------------------------------: | ------------------------------------------------------------------------------------------------------------- |
| `IDP_PROVIDER`                            | **Yes**  |                      –                      | Set to `owox-better-auth`                                                                                     |
| `IDP_OWOX_DB_TYPE`                        |    No    |                  `sqlite`                   | Database type: `sqlite` or `mysql`                                                                            |
| `IDP_OWOX_SQLITE_DB_PATH`                 |    No    | `<app data>/sqlite/idp/owox-better-auth.db` | SQLite database file path                                                                                     |
| `IDP_OWOX_MYSQL_HOST`                     |    No    |                      –                      | MySQL host                                                                                                    |
| `IDP_OWOX_MYSQL_USER`                     |    No    |                      –                      | MySQL user                                                                                                    |
| `IDP_OWOX_MYSQL_PASSWORD`                 |    No    |                      –                      | MySQL password                                                                                                |
| `IDP_OWOX_MYSQL_DB`                       |    No    |                      –                      | MySQL database                                                                                                |
| `IDP_OWOX_MYSQL_PORT`                     |    No    |                   `3306`                    | MySQL port                                                                                                    |
| `IDP_OWOX_MYSQL_SSL`                      |    No    |                   `false`                   | Enable SSL: `true`, JSON, or string                                                                           |
| `IDP_OWOX_CLIENT_BASE_URL`                | **Yes**  |                      –                      | Identity client base URL                                                                                      |
| `IDP_OWOX_CLIENT_BACKCHANNEL_PREFIX`      | **Yes**  |                      –                      | Identity client path prefix for backchannel endpoints                                                         |
| `IDP_OWOX_C2C_SERVICE_ACCOUNT`            | **Yes**  |                      –                      | Service account email for C2C impersonation                                                                   |
| `IDP_OWOX_C2C_TARGET_AUDIENCE`            | **Yes**  |                      –                      | Target audience for C2C impersonation                                                                         |
| `IDP_OWOX_CLIENT_ID`                      | **Yes**  |                      –                      | Client id for PKCE                                                                                            |
| `IDP_OWOX_PLATFORM_SIGN_IN_URL`           | **Yes**  |                      –                      | Platform sign-in URL (redirect target)                                                                        |
| `IDP_OWOX_PLATFORM_SIGN_UP_URL`           | **Yes**  |                      –                      | Platform sign-up URL (redirect target)                                                                        |
| `IDP_OWOX_SIGN_OUT_REDIRECT_URL`          |    No    |               `/auth/sign-in`               | Custom redirect after sign-out                                                                                |
| `IDP_OWOX_ALLOWED_REDIRECT_ORIGINS`       |    No    |    origins from platform sign-in/up URLs    | Allowlist for redirect-to/app-redirect-to                                                                     |
| `IDP_OWOX_JWT_ISSUER`                     | **Yes**  |                      –                      | Expected JWT issuer                                                                                           |
| `IDP_OWOX_JWT_CACHE_TTL`                  |    No    |                    `1h`                     | JWKS cache TTL                                                                                                |
| `IDP_OWOX_JWT_CLOCK_TOLERANCE`            |    No    |                    `5s`                     | Clock skew tolerance                                                                                          |
| `IDP_OWOX_PROJECT_MEMBERS_CACHE_TTL`      |    No    |                    `15m`                    | Project members cache TTL (ms string like `15m`, `1h`)                                                        |
| `IDP_BETTER_AUTH_SECRET`                  | **Yes**  |                      –                      | Secret key for signing (min. 32 characters)                                                                   |
| `PUBLIC_ORIGIN`                           |    No    |           `http://localhost:3000`           | Base URL for callbacks                                                                                        |
| `IDP_BETTER_AUTH_SESSION_MAX_AGE`         |    No    |              `1800` (30 mins)               | Session duration (seconds)                                                                                    |
| `IDP_BETTER_AUTH_TRUSTED_ORIGINS`         |    No    |               `PUBLIC_ORIGIN`               | Trusted origins for auth service                                                                              |
| `IDP_BETTER_AUTH_MAGIC_LINK_TTL`          |    No    |                   `3600`                    | Magic-link token TTL (seconds)                                                                                |
| `IDP_BETTER_AUTH_FORBIDDEN_EMAIL_DOMAINS` |    No    |                      –                      | Comma-separated forbidden email domain suffixes (e.g. `test,example`). Empty by default (no domain blocking). |
| `IDP_BETTER_AUTH_PROVIDERS`               |    No    |                  `google`                   | UI-only toggle: `google` always on; add `email`, `microsoft` separated by commas                              |
| `IDP_BETTER_AUTH_GOOGLE_CLIENT_ID`        |    No    |                      –                      | Google OAuth client id (enables Google)                                                                       |
| `IDP_BETTER_AUTH_GOOGLE_CLIENT_SECRET`    |    No    |                      –                      | Google OAuth client secret                                                                                    |
| `IDP_BETTER_AUTH_MICROSOFT_CLIENT_ID`     |    No    |                      –                      | Microsoft OAuth client id (enables Microsoft)                                                                 |
| `IDP_BETTER_AUTH_MICROSOFT_CLIENT_SECRET` |    No    |                      –                      | Microsoft OAuth client secret                                                                                 |
| `IDP_BETTER_AUTH_MICROSOFT_TENANT_ID`     |    No    |                  `common`                   | Microsoft tenant id (e.g. common, consumers, or GUID)                                                         |
| `IDP_BETTER_AUTH_MICROSOFT_AUTHORITY`     |    No    |     `https://login.microsoftonline.com`     | Microsoft authority URL                                                                                       |
| `SENDGRID_API_KEY`                        | **Yes**  |                      –                      | SendGrid API key for sign-in emails and project membership emails (see below)                                 |
| `IDP_OWOX_SENDGRID_VERIFIED_SENDER_EMAIL` | **Yes**  |                      –                      | Verified sender email in SendGrid                                                                             |
| `IDP_OWOX_SENDGRID_VERIFIED_SENDER_NAME`  |    No    |                      –                      | Sender display name for sign-in and project membership emails                                                 |
| `GOOGLE_TAG_MANAGER_CONTAINER_ID`         |    No    |                      –                      | Google Tag Manager container ID (e.g., `GTM-XXXXXXX`). When set, GTM scripts are injected on all auth pages.  |
| `IDP_OWOX_SERVER_EVENTS_COLLECT_URL`      |    No    |                      –                      | GA4-compatible `g/collect` URL for server-side auth page events. Unset disables them.                         |
| `IDP_OWOX_SERVER_EVENTS_MEASUREMENT_ID`   | With URL |                      –                      | Measurement id sent as `tid`                                                                                  |
| `IDP_OWOX_SERVER_EVENTS_VISITOR_COOKIE`   | With URL |                      –                      | Name of the first-party cookie that identifies the visitor; events are sent only with it                      |
| `IDP_OWOX_SIGNALS_COOKIE_PREFIX`          |    No    |                      –                      | Signal cookie and query parameter name prefix: 3 to 56 characters ending with `_`. Unset disables them.       |
| `IDP_OWOX_SIGNALS_COOKIE_DOMAIN`          |  Paired  |                      –                      | Bare domain on which those cookies are set and cleared; set with the prefix                                   |

## Project membership emails

The provider always sends three emails through SendGrid, with the sender above:

- **invitation** to a person invited to a project;
- **access request** to every active Project Admin when someone asks for a role;
- **access approval** to the person whose request an admin approved.

There is no setting to turn them off. With a real `SENDGRID_API_KEY`, inviting an address in a local or test project emails that address. The project title in these emails is reduced to plain text, so it cannot become a link (`formatProjectTitle`).

## Server-side auth page events

Disabled unless `IDP_OWOX_SERVER_EVENTS_COLLECT_URL` is set. Then the provider
sends, in GA4 `g/collect` format:

- `page_view` when it renders the sign-in or sign-up page;
- `login` with `uid` = the user id after a completed sign-in. For direct App
  sign-in, the page location is the Better Auth completion request
  (`/auth/better-auth/callback/<provider>` or `/auth/better-auth/sign-in/email`).
  A legacy Platform handoff reports `/auth/callback`.

Events are sent only for a visitor with the cookie named by
`IDP_OWOX_SERVER_EVENTS_VISITOR_COOKIE`, and that cookie is forwarded. The
provider never sets it: a visitor without it is not reported. The client id
(`cid`) is the Google Analytics client id from the `_ga` cookie, the same as
the page's own tag sends; without a `_ga` cookie, `cid` is left out. The page URL keeps only campaign and click-id
query parameters (`utm_*`, `gclid` and the like), the referrer is sent without
its query, and every event carries the event parameter `event_source=server`.
The visitor's IP, User-Agent, language and Client Hints are forwarded.

Sending runs in the background with a 3-second timeout and never blocks or
fails a page or a sign-in; a failed send is logged as a warning.

## User signals

A signal is a fact about what a visitor did before entering the app, for example
what they chose on another site of the same domain. The provider stores signals for the user
and returns them with the current user; it never acts on them. Anyone can forge
a signal, so nothing that grants access, a role, a limit or a price may depend
on one, and a reader should react only to the names and values it knows.

Disabled unless both `IDP_OWOX_SIGNALS_COOKIE_PREFIX` and
`IDP_OWOX_SIGNALS_COOKIE_DOMAIN` are set; setting only one is a configuration
error. Nothing is read, stored or returned while it is disabled.

### Sending a signal

Set a cookie named `<prefix><name>` on the configured domain with path `/`, or
add a query parameter of the same name to a link to the sign-in or sign-up
page. The value is URL-encoded JSON:

```json
{
  "value": { "topic": "reports", "level": "basic" },
  "context": { "page": "/guides/reports" },
  "at": 1700000000000
}
```

- The whole JSON is at most 1024 characters and has no keys other than `value`,
  `context` and `at`.
- `<name>` and every field name: a lowercase letter, then lowercase letters,
  digits or `_`, at most 32 characters. A field cannot be named like a built-in
  object member, such as `constructor`.
- `value` is required and has 1 to 8 fields. Each is lowercase letters and
  digits in groups joined by `-`, at most 64 characters.
- `context` is optional and has up to 4 fields. Each is like a `value` field,
  or a path made of `/`, letters, digits, `-`, `_` and `.`, without `//`, at
  most 200 characters.
- `at` is optional: when it happened, in milliseconds. It is kept if it lies
  within the last 90 days and at most 5 minutes ahead.

A signal that breaks a rule is dropped whole, except for an unusable `at`,
which is only left out. A new kind of signal needs no change here: any name
that follows the rules is stored.

### What the provider does

A query parameter that holds a valid signal is turned into the cookie,
readable by scripts and kept for one day, and the page is reloaded without the
parameter. A link adds cookies only while the signal cookies, those already
held included, stay within 4096 bytes and 10 in number; what does not fit is
dropped. A held cookie that the link names but does not replace is cleared, so
an empty parameter removes a signal. Cookies are read after a completed
sign-in and on every current-user request (`/auth/api/user`), at most 10 per
request. View-only sessions are skipped.

A signal is identified by its name and `value`. Seeing the same one again
updates its last seen time and, when given, its `context` and `at`; its count
grows at most once a minute. A user keeps at most 50 signals; after a new one is
added, the least recently seen beyond 50 are removed.

The cookie is cleared on the configured domain with path `/` once it is read,
also when it is refused. If storing fails, the cookie is kept. A cookie set on
another domain or path cannot be cleared this way and is read again on every
request until it expires, so set signal cookies only as described above. A
cookie whose name does not follow the rule is neither read nor cleared.

Stored signals are returned as `signals` in the current-user response, most
recently seen first, each with `name`, `value`, `context`, `occurredAt`,
`firstSeenAt`, `lastSeenAt` and `seenCount`.

## Troubleshooting

### "IDP_BETTER_AUTH_SECRET is not set" Error

Make sure your `.env` file contains a valid `IDP_BETTER_AUTH_SECRET` with at least 32 characters.

### Database Connection Issues

For MySQL, verify your connection settings and ensure the database exists.

### Permission Denied

Ensure the user has permission for the action they're trying to perform.

## Architecture

### Email/password & magic-link flow

- Sign-in page shows Email + Password (Google remains available); it posts to Better Auth email sign-in and completes PKCE when `state` is present.
- Sign-up page shows only Email. A magic link is sent; after clicking it, the user lands on `/auth/password/setup` to set a password, then sees a success screen with a sign-in link.
- Forgot password lives at `/auth/forgot-password` and reuses the same magic-link + password setup flow.
- Magic-link confirm page: `/auth/magic-link?token=...&callbackURL=...` renders a confirm button before calling Better Auth verify.
- Password setup and success pages: `/auth/password/setup` (POST to save) and `/auth/password/success`.
- Email delivery uses `@owox/internal-helpers` SendGrid integration and one shared EJS template (`resources/templates/email/action-email.ejs`) with intent-specific wording. The same template carries the project invitation email sent after a member is invited.

### Component interaction

```text
Entry point (OwoxBetterAuthIdp)
 ├── Config layer (idp-owox-config, idp-better-auth-config)
 ├── Client layer (IdentityOwoxClient)
 ├── Facade layer (OwoxTokenFacade)
 ├── Controllers (PageController, PasswordFlowController)
 ├── Service layer
 │    ├── auth/ (BetterAuthSessionService, PkceFlowOrchestrator, MagicLinkService)
 │    ├── core/ (TokenService, UserContextService)
 │    ├── email/ (MagicLinkEmailService)
 │    ├── middleware/ (AuthFlowMiddleware, BetterAuthProxyHandler)
 │    └── rendering/ (TemplateService)
 └── Utils (account-resolver, cookie-policy, url-utils, email-utils, request-utils …)
```

### Social login

- Extensible via `SocialProvider` interface — currently Google and Microsoft.
- Providers are registered as Better Auth social plugins with custom `mapProfile` mapping.
- `callbackProviderId` is captured from the social callback route and used to resolve the correct account.

## Customizing the auth UI

### How it works

- Rendering goes through `TemplateService`, which stitches layout + page: `renderSignIn()` and `renderSignUp()` inject `pageTitle` and `heading` and place the page body into `layouts/auth.ejs`.
- The service first looks for templates in `dist/resources/templates`, and if missing, falls back to `src/resources/templates`. After changing files in `src`, run `npm run build` to refresh `dist`.
- Templates are EJS and styled with Tailwind via CDN (`partials/head.ejs` contains the Tailwind config with OWOX brand colors).

### Where the files live

- Layout: `src/resources/templates/layouts/auth.ejs` — splits the screen into brand panel + content and pulls in header/footer.
- Pages: `pages/sign-in.ejs` (email+password + Google), `pages/sign-up.ejs` (email only → magic link), `pages/forgot-password.ejs`, `pages/magic-link-confirm.ejs`, `pages/password-setup.ejs`, `pages/password-success.ejs`.
- Partials:
  - `head.ejs` — `<head>`, Tailwind include, color palette.
  - `brand-panel.ejs` — left panel with background and logo.
  - `footer.ejs` — terms and privacy links.
- Email template: `resources/templates/email/action-email.ejs` (magic link, password reset and project invitation).

### What and how to change

- Text/links: edit the relevant `pages/*.ejs` or `partials/footer.ejs`.
- Page heading: adjust `heading` in `TemplateService.renderSignIn|renderSignUp`.
- Buttons and social-login logic: in `pages/sign-in.ejs` and `pages/sign-up.ejs` (the `fetch` handlers).
- Provider visibility in the UI is controlled by `IDP_BETTER_AUTH_PROVIDERS` (comma-separated: `google,email,microsoft`; Google is always enabled).
- Magic-link / password reset UI and copy: in `pages/forgot-password.ejs`, `pages/magic-link-confirm.ejs`, `pages/password-setup.ejs`, `pages/password-success.ejs`.
- Styles/colors: tweak the Tailwind config in `partials/head.ejs` or utility classes in each section.
- Branding (background, logo, tagline): in `partials/brand-panel.ejs`.

### Quick steps

1. Edit the needed `.ejs` in `src/resources/templates/**`.
2. Check rendering locally (via the app that consumes this package).
3. Run `npm run build` to update `dist/resources/templates`.
4. Commit changes in `src` (and `dist` if you ship built artifacts).
