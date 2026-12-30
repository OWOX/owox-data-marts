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
# Without TLS the provider still connects and writes a warning.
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
# Generate your own value: openssl rand -base64 32
IDP_BETTER_AUTH_SECRET=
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
| `IDP_BETTER_AUTH_MICROSOFT_AUTHORITY`     |    No    |     `https://login.microsoftonline.com`     | Microsoft authority URL; blank uses the default                                                               |
| `SENDGRID_API_KEY`                        | **Yes**  |                      –                      | SendGrid API key for sign-in emails and project membership emails (see below)                                 |
| `IDP_OWOX_SENDGRID_VERIFIED_SENDER_EMAIL` | **Yes**  |                      –                      | Verified sender email in SendGrid                                                                             |
| `IDP_OWOX_SENDGRID_VERIFIED_SENDER_NAME`  |    No    |                      –                      | Sender display name for sign-in and project membership emails                                                 |
| `GOOGLE_TAG_MANAGER_CONTAINER_ID`         |    No    |                      –                      | Google Tag Manager container ID (e.g., `GTM-XXXXXXX`). When set, GTM scripts are injected on all auth pages.  |
| `IDP_OWOX_SERVER_EVENTS_COLLECT_URL`      |    No    |                      –                      | GA4-compatible `g/collect` URL for server-side auth page events. Unset disables them.                         |
| `IDP_OWOX_SERVER_EVENTS_MEASUREMENT_ID`   | With URL |                      –                      | Measurement id sent as `tid`                                                                                  |
| `IDP_OWOX_SERVER_EVENTS_VISITOR_COOKIE`   | With URL |                      –                      | Name of the first-party cookie that identifies the visitor; events are sent only with it                      |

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
  A legacy Platform handoff reports `/auth/callback`;
- `sign_up` right after `login` when Identity OWOX reports that the user has
  never signed in before, with `uid`, `event_action` = `signUp`, `project_id`
  and `creation_source`. Only a direct App sign-in reports it: a legacy
  Platform handoff does not, and neither does a view-only session.

Events are sent only for a visitor with the cookie named by
`IDP_OWOX_SERVER_EVENTS_VISITOR_COOKIE`, and that cookie is forwarded. The
provider never sets it: a visitor without it is not reported. The client id
(`cid`) is the Google Analytics client id from the `_ga` cookie, the same as
the page's own tag sends; without a `_ga` cookie, `cid` is left out. The page URL keeps only campaign and click-id
query parameters (`utm_*`, `gclid` and the like), the referrer is sent without
its query, and every event carries the event parameter `event_source=server`.
The visitor's IP, User-Agent, language and Client Hints are forwarded.

Independently of this setting, the same first sign-in leaves the
`idp-owox-sign-up` cookie for 30 minutes. The web app reads it once, when it
loads Google Tag Manager, to push `sign_up` to the data layer for client
analytics, with the creation source in `details`, then removes it. A user who
signs up from an MCP client and returns to it does not open the web app, so
that sign-up is reported by the server event only.

Sending runs in the background with a 3-second timeout and never blocks or
fails a page or a sign-in; a failed send is logged as a warning.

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

#### Microsoft account keys

The Microsoft callback uses `oid:tid` for new bindings and for the outgoing sign-in identity. Better Auth 1.7 resolves its database key through `accountSubject`. Changing `mapProfileToUser` alone would leave the database key as `oid`.

The callback can reuse a legacy `oid` row when its stored tenant, issuer, audience, owner and verified mailbox agree with the new sign-in. It keeps the stored key intact. Conflicting owners and tenant mismatches stop sign-in before account creation. A matching email alone cannot link a Microsoft identity.

For a new explicit Microsoft link to an existing user, App derives a stable internal `account.id` from that owner, so the database cannot simultaneously store two different newly linked Microsoft rows for the owner. Historical rows are not rewritten, and the external `accountId` remains `oid:tid`.

Each callback reserves the object ID in Better Auth's verification store for 60 seconds. Before inserting a binding, App checks the reservation owner and expiration inside the signup transaction. If the reservation was lost or the database rejects a duplicate, the transaction rolls back the new user and issues no session.

When Microsoft is configured, IdP initialization ensures the unique index `account_microsoft_subject_uq` exists after Better Auth migrations. SQLite uses a partial index. MySQL indexes a SHA-256 digest of the entire lowercased Microsoft account ID because existing columns can be `TEXT`. Other providers are unrestricted. A short key and its full pair remain separate keys, so ownership checks and reconciliation are still required. Duplicate Microsoft keys stop initialization. App never picks an owner or deletes a binding to make the index succeed.

For a returning exact pair whose owner has been reconciled, App uses the owner's stored verified address when the profile contains only a phone number or guest UPN. It also keeps that owner and address when the Microsoft profile address later changes and is already used by another local record; the callback does not relink the exact pair by profile email. For a new binding without a verified mailbox claim, App offers email confirmation. The user requests a one-time email, confirms it, explicitly links Microsoft to the verified account, then signs in with Microsoft. In the same browser, confirmation restores the saved App destination; if the old App state has expired, App creates a fresh attempt while the saved parameters remain available. Confirming the email alone creates no Microsoft binding. An existing account can also start the authenticated `/link-social` flow. Ordinary sign-in never links accounts by email alone.

Platform refresh can use Microsoft only when one stored tenant-qualified identity is unambiguous, including when its matching short key belongs to the same user. A stale Microsoft login preference with no Microsoft row falls through to the next valid stored login method. A short key alone or multiple distinct Microsoft identities require interactive Microsoft sign-in because the current refresh payload cannot select an identity; App never guesses between them or infers a tenant from a short key. New linking cannot create that ambiguous state. App preserves the refreshed session cookie.

For a tenant domain, App resolves the GUID through the configured HTTPS authority's OpenID metadata only when a Microsoft token flow needs it. Other sign-in methods remain available if discovery is temporarily unavailable. Microsoft accepts no token until discovery returns the exact configured-authority issuer; concurrent attempts share one request, and a later attempt retries after a failure. For direct ID-token sign-in or linking, App installs that checked GUID as Better Auth's expected issuer before its signature and issuer verification. A tenant GUID, `common`, `organizations` or `consumers` needs no discovery request.

##### Coordinated release

Older instances write short keys and ignore the new reservation. A rolling deployment with live Microsoft callbacks can create two bindings or two users.

1. Before the maintenance window, compare App and downstream keys and owners. Resolve conflicting owners, missing evidence and duplicate keys separately, including case variants. Verify discovery and email delivery in the target environment. For MySQL, verify functional index support (MySQL 8.0.13 or later) and DDL privileges. Rehearse the index build on a representative copy and allow for locking and startup time on the entire account table.
2. Pause Microsoft sign-in and linking at ingress for both App and Platform, including direct token requests. Drain callbacks already in flight, then block callbacks too. Stop other writers of Microsoft bindings. Verify the old instances have no requests in flight before reconciling keys.
3. Run the separately approved reconciliation with verified tenant evidence. Check each owner and compare again. Stop on any unexplained difference. This package never rewrites historical rows.
4. Start one updated instance and verify the Microsoft unique index before replacing the remaining instances. If initialization fails, keep traffic paused and investigate. Verify the image revision on every backend and ensure no old instance can receive callbacks. Compare keys and owners again. Require zero unexplained differences.
5. Allow only test accounts first. Check repeat sign-in, explicit linking, registration, App and Platform refresh, and unchanged owner and binding counts on retries. Resume traffic only after these checks pass. Monitor failed sign-ins, short keys and duplicate owners.

For rollback, pause and drain again before switching versions. Keep Microsoft traffic closed until the serving version and the reconciled keys are compatible. Routing existing pairs to an old short-key writer can recreate duplicates.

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
  - `brand-panel.ejs` — right panel (desktop only) with the animated background, tagline, slide carousel and ratings.
  - `footer.ejs` — terms and privacy links.
- Email template: `resources/templates/email/action-email.ejs` (magic link, password reset and project invitation).

### What and how to change

- Text/links: edit the relevant `pages/*.ejs` or `partials/footer.ejs`.
- Page heading: adjust `heading` in `TemplateService.renderSignIn|renderSignUp`.
- Buttons and social-login logic: in `pages/sign-in.ejs` and `pages/sign-up.ejs` (the `fetch` handlers).
- Provider visibility in the UI is controlled by `IDP_BETTER_AUTH_PROVIDERS` (comma-separated: `google,email,microsoft`; Google is always enabled).
- Magic-link / password reset UI and copy: in `pages/forgot-password.ejs`, `pages/magic-link-confirm.ejs`, `pages/password-setup.ejs`, `pages/password-success.ejs`.
- Styles/colors: tweak the Tailwind config in `partials/head.ejs` or utility classes in each section.
- Brand panel (tagline, carousel slides and their images, ratings): in `partials/brand-panel.ejs`. The animated background and slide transitions are styled in `partials/head.ejs`; the logo is in `layouts/auth.ejs`.

### Quick steps

1. Edit the needed `.ejs` in `src/resources/templates/**`.
2. Check rendering locally (via the app that consumes this package).
3. Run `npm run build` to update `dist/resources/templates`.
4. Commit changes in `src` (and `dist` if you ship built artifacts).
