# Release & Versioning Strategy

This repository follows a structured release strategy with the following principles:

- **Long-term API stability**: Avoid breaking changes in OSS and Cloud for as long as practical
- **Major bumps = marketing**: 2.0.0, 3.0.0 used sparingly; not necessarily breaking
- **Patch digit always 0**: All normal changes use **minor** bumps (`x.y.0`) to minimize maintenance burden (postpone patch version complexity for as long as possible)
- **Publishable packages** (`owox`, `@owox/backend`, `@owox/connectors` always share **identical versions**.

## Version & Distribution Tags

| Naming   | Version Example              | npm tag | Container tag | Audience |
|----------|------------------------------|---------|---------------|----------|
| Release  | `0.7.0`, `1.8.0`             | `latest`| `latest`      | Community|
| Snapshot | `0.5.0-next-20250630211639`  | —       | `next`        | Cloud    |

Snapshots are published as container images only. They are not published to npm:
every merge to `main` added a version to each package's registry metadata, and
`@owox/backend` grew large enough that npm needed up to fifteen minutes to serve
a newly published version, which is time the image build spent waiting. Because
npm forbids unpublishing, that metadata could only ever grow.

This covers every released package. `@owox/plugin-sdk`, `@owox/api-client` and
`@owox/ctl` are not in the container image, so they have no snapshot channel at
all — changes to them reach consumers in a release.

## Installation Commands

| Need             | Command                                                              |
| ---------------- | -------------------------------------------------------------------- |
| Release (newest) | `npm install -g owox`                                                |
| Release (exact)  | `npm install -g owox@1.8.0`                                          |
| Snapshot (newest)| `docker pull ghcr.io/owox/owox-data-marts:next`                      |
| Snapshot (exact) | `docker pull ghcr.io/owox/owox-data-marts:0.5.0-next-20250630211639` |

## Changeset Policy

A changeset is a release note for a change to shipped product behavior. Decide
whether one is required from the observable release impact, not merely from the
files or packages touched by the implementation.

### When a Changeset Is Required

Create a changeset when a release includes something users or operators need to
know, including:

- new or changed user-visible functionality or workflows;
- a bug fix whose effect is visible to users;
- a change to a public API, CLI, configuration, environment variable, schema,
  or integration contract;
- compatibility, migration, or deployment behavior that requires user or
  operator awareness.

### When a Changeset Is Not Required

Do not create a changeset for a change that has no observable release impact,
such as:

- tests, formatting, or generated-file maintenance only;
- an internal refactor with no behavior or contract change;
- CI, local developer tooling, or agent-instruction changes only;
- documentation-only changes that do not alter a shipped package.

If a pull request combines internal work with a release-relevant outcome, create
a changeset for the release-relevant outcome only.

### What a Changeset Contains

A changeset carries the version bump and one bold title, and nothing else:

```markdown
---
'owox': minor
---

**Cheaper incremental imports into Google BigQuery**
```

Write the title in user-facing language: say what gets better for the reader,
and for what, in sentence case. Do not add a description, images or links to the
changeset.

The public changelog is the page
[owox.com/product/changelog](https://www.owox.com/product/changelog). Each entry
there is the changeset's title plus a summary of one to three sentences: who
gets what better, with any breaking or migration consequence first. The summary
is written on owox.com, not in this repository, and it is ready before the
release that ships the change. The filename without `.md` is the entry's key: it
joins the changeset to its changelog entry and is the entry's anchor on the
page, so do not rename a changeset once its entry exists.

For OWOX-managed work, the author of the change writes the summary, and also
puts it into the pull request description under a heading `Changelog summary`.
For a contribution from outside OWOX, the maintainer who merges it writes the
summary.

A changeset that carried a description before this rule stays as it is: do not
rewrite it, and do not report it in a review.

Everything a summary has no room for belongs in the pull request description:
screenshots, limits, the steps of a migration. The changelog entry links to the
pull request. How to use what changed belongs in the documentation.

`apps/owox/CHANGELOG.md` and the other `CHANGELOG.md` files are generated from
the changeset titles when a release is cut. Do not edit them and do not write
for them.

## Contributor Workflow

### 1. Making Changes

```bash
# Make your changes
# Create a changeset only when the policy above requires one
npx changeset

# Keep only the bold title in the generated file

# Choose the appropriate bump type:
# - major: for breaking changes (use sparingly)
# - minor: for new features, improvements (recommended)
# - patch: not used in this strategy

# Add everything and commit
git add .
git commit -m "feat: your feature description"
git push
```

### 2. Automated Process

On every push to `main`:

1. **Snapshot Build** (`publish.yml`): Automatically builds and pushes a snapshot container image to the `next` tag for testing and early access. The image is built from tarballs packed in the same job, so it never waits on the npm registry
2. **Release Build** (`publish.yml`): When the "Version Packages" PR is merged, the workflow publishes the new release version to the `latest` tag
3. **Version PR** (`release-pr.yml`): Changesets bot creates/updates a "Version Packages" PR that collects all pending changesets

## Cutting a Release

A release is the merge of the "Version Packages" PR. The merge publishes the
packages to npm and the container image to the `latest` tag. npm forbids
unpublishing, so the merge is final. OWOX Cloud runs snapshots, so a release
needs no deployment.

1. **Announce it.** Tell the maintainers a release is coming and ask whether
   anything blocks it. From this point nobody merges into `main` until step 6.
   The releaser decides whether a reported blocker holds the release.
2. **Run the checks.** The bot opens the PR from `changeset-release/main`, so
   its workflow runs wait as `action_required`. Re-run Code Quality root, Code
   Quality OWOX and Test and Build @owox/docs with `gh run rerun <run-id>`. The
   PR changes only changelogs, package versions and `package-lock.json`, so Test
   OWOX, the E2E suites and Audit all repeat what `main` already ran and can be
   cancelled.
3. **Check what the release holds.** The PR lists the changesets it consumes
   and adds their titles to `apps/owox/CHANGELOG.md`. Every one of them needs
   its entry, with a summary, ready for
   [owox.com/product/changelog](https://www.owox.com/product/changelog), and no
   entry may be assigned to this version for a change that has not merged. Fix
   a wrong title with a regular PR to `main`; the bot then regenerates the
   release PR.
4. **Merge.** Approve and merge the PR.
5. **Wait for the publish.** `publish.yml` keeps only the newest pending run, so
   a merge right behind the release can replace the release run. Wait until the
   Snapshot run on the release commit succeeds, then check that
   `npm view owox dist-tags.latest` prints the new version and that the
   `<version>` and `latest` tags of `ghcr.io/owox/owox-data-marts` share one
   digest (`docker buildx imagetools inspect`). If the image is missing, the run
   logs a warning with the recovery: start Snapshot from `workflow_dispatch`
   with `rebuild_latest_image`, from a ref whose HEAD is the release commit.
6. **Announce that it is out.** Tell the maintainers the release is published
   and `main` is open again.

## Security

- Never commit API keys or sensitive configuration
- Use environment variables for configuration
- Security audit runs automatically during the publishing process
- Vulnerabilities are automatically detected and reported

## Troubleshooting

If you encounter issues with the automated publishing:

1. Check the GitHub Actions workflow runs in the repository
2. Verify that all tests and linting pass locally
3. Contact the maintainers if the automated process fails
