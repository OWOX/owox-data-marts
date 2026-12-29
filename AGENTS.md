# Agent Instructions

Preserve unrelated work and use the repository's declared npm workspaces and
commands. Before reviewing or changing code, resolve the affected surface:

- `apps/web`: `app.owox.com` web UI and feature-scoped browser behavior;
- `apps/backend`: NestJS app backend and local persistence;
- `packages/idp-protocol`: identity-provider contracts;
- `packages/idp-owox-better-auth`: OWOX Better Auth implementation and IB C2C
  client boundary.

For every review, read [`docs/review-rules.md`](docs/review-rules.md). For backend
architecture, use [`apps/backend/README.md`](apps/backend/README.md) and
[`apps/backend/MODULAR_CONVENTIONS.md`](apps/backend/MODULAR_CONVENTIONS.md) as
the sources of truth. Use
[`docs/contributing/repository/repository-structure.md`](docs/contributing/repository/repository-structure.md)
for repository structure and
[`docs/contributing/testing.md`](docs/contributing/testing.md) for test commands.

Before completing an implementation, determine whether it needs a changeset by
following the policy in
[`docs/contributing/repository/release-strategy.md`](docs/contributing/repository/release-strategy.md).
A changeset is not required for every change.

For changes to database routing, plugin-owned collections, migrations, events,
or internal analytics delivery, also read
[`docs/data-and-event-boundaries.md`](docs/data-and-event-boundaries.md).

When a change crosses OWOX repositories, also use the Factory system map and
cross-repository review skill. Repository-local instructions remain
authoritative for this codebase.

## User Documentation

The user documentation is published at
[www.owox.com/docs](https://www.owox.com/docs). Its text is kept outside this
repository: the pages that used to live under `docs/` are removed, and a
connector's `README.md` in `packages/connectors/src/Sources/<Name>/` only links
to its page. Four things stay here and change
with the code: the engineering documents (`docs/contributing/`,
`docs/review-rules.md`, `docs/data-and-event-boundaries.md` and the
`CONTRIBUTING.md` files), `docs/connectors/manifest-reference.llms.txt`,
`docs/api/coverage.md` with its check (`npm run test:api-coverage`), and the
`README.md` files of the repository, the apps and the packages, connectors
excepted.

When a change alters what a user, operator or API caller sees, configures or
calls, its documentation page changes too:

- an OWOX engineer changes the page with the Factory `owox-docs-page` skill;
- an outside contributor describes the documentation change in the pull request
  description, and the reviewing OWOX engineer carries it to the page.

## Managed Runtime Deployment

This repository owns the ODM environment-variable contract: variable names,
types, defaults, validation, and application behavior. The OWOX managed staging
and production deployment lives in the separate `OWOX/k8s` repository.

When adding, removing, renaming, or changing the meaning of a deployed variable:

- update or verify `.env.example` and the relevant configuration loader/schema;
  the variable's documentation is the
  [Environment Variables](https://www.owox.com/docs/getting-started/deployment-guide/environment-variables)
  page, changed as [User Documentation](#user-documentation) says;
- inspect the `k8s` ODM ConfigMap and both environment overlays for deployed
  consumers and rollout compatibility;
- keep secret values out of both repositories. OWOX-managed secret values live
  in Google Secret Manager; `k8s` owns only their CSI configuration and pinned
  version references.

Requests to deploy, roll out, or promote an existing ODM image belong to `k8s`;
do not change application source merely to perform that operation. A versioned
release is the "Version Packages" merge described in
[Cutting a Release](docs/contributing/repository/release-strategy.md#cutting-a-release).
