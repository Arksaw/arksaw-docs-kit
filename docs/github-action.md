---
nav_order: 4
summary: The shared action that checks docs on every push and publishes them from the default branch, and the settings it needs.
---

# GitHub action

This repository is also a composite GitHub action. It sets up Node, builds the kit from the action's own checkout, runs `arksaw-docs check`, and when asked runs `arksaw-docs publish`. Publishing authenticates with the job's GitHub OIDC token, so the project repository needs no secret.

## Using it

`npx arksaw-docs init` writes this workflow as `.github/workflows/docs.yml`; add it by hand to a project that already has docs. It is the one shape every project uses, and the `arksaw-docs-ci` skill shows the same file. Change only the branch if the default branch is not `main`.

```yaml
name: Docs

on:
  # Pull requests: check only. No path filter here, so a required "Docs" check always reports.
  pull_request:
  # Pushes to the default branch: check, then publish.
  push:
    branches: [main]
    paths:
      - arksaw.yaml
      - docs/**
      - updates/**
      - .github/workflows/docs.yml
  # Manual runs: republish (from the default branch) or check (from any other branch).
  workflow_dispatch:

permissions: {}

jobs:
  docs:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    # One publish at a time per repository, and a newer push replaces a queued older one, so an
    # older publish can never finish last. Pull request checks cancel their own superseded runs.
    concurrency:
      group: ${{ github.event_name == 'pull_request' && format('arksaw-docs-check-{0}', github.ref) || 'arksaw-docs-publish' }}
      cancel-in-progress: ${{ github.event_name == 'pull_request' }}
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: Arksaw/arksaw-docs-kit@v0.5.0
        with:
          publish: ${{ github.event_name != 'pull_request' && github.ref == format('refs/heads/{0}', github.event.repository.default_branch) }}
```

- **Pull requests** run `check` only. They have no path filter, so a required "Docs" check always reports: a path-filtered required check never runs on pull requests that do not touch docs, and GitHub then waits for it forever.
- **Pushes to the default branch**, filtered to the docs paths, check and then publish. **Manual runs** (`workflow_dispatch`) publish from the default branch and only check elsewhere; use one to republish.
- **Permissions** are granted per job: `contents: read` and `id-token: write`. No secrets are stored.
- **Concurrency**: publishes run one at a time per repository, and a newer push replaces a queued older one, so an older publish never finishes last. Pull request checks cancel their own superseded runs.
- **Pinning**: the action is pinned to the tag matching the kit version. Keep it in step with the kit version in the project's `package.json`, so CI and laptops check with the same rules.
- **Never** add `pull_request_target`, `issue_comment` or `workflow_run` triggers that publish: the site rejects their tokens (`untrusted_event`).
- **Self-hosted runners**: set `runs-on` to your runner's label if needed, never on a public repository.
- **Branch protection**: make the "Docs" check required on the default branch.

### Inputs

| Input | Default | Meaning |
| --- | --- | --- |
| `site-url` | `https://projects.arksaw.com` | The site to publish to. It is also the OIDC token's audience, which the site checks against its own URL. |
| `publish` | `false` | `true` to publish after a clean check. Set it only for pushes to the branch the project is registered with on the site; publishes from other branches are refused. |
| `working-directory` | `.` | The folder holding `arksaw.yaml`. |
| `node-version` | `24` | The Node.js version that builds and runs the kit. |

Pin the action to a tag or a commit sha, as with any action.

## When a publish is rejected

| Error | Meaning | Fix |
| --- | --- | --- |
| `not_registered` | The site has no registration for this repository. | An admin registers the repository, branch and slug. |
| `wrong_branch` | The run's ref is not the registered branch. | Publish from the registered branch. |
| `untrusted_event` | The run came from an event the site never trusts (`pull_request_target`, `issue_comment`, `workflow_run`). | Publish only from `push` and `workflow_dispatch`. |
| `slug_mismatch` | `project.slug` differs from the registration. | Fix `arksaw.yaml` or the registration. |
| `too_large` | The bundle or a file in it is over the limit. | Move large media to the site with `media push`. |
| `invalid_bundle` | The upload is not a valid bundle. | Update the kit pin; report it if it persists. |
| `busy` | Another publish for the project is running. | Run the job again when it finishes. |

A build can also fail after it was accepted: with the same content diagnostics `check` reports, or with `compile.timeout` or `compile.memory` when a compile ran too long or used too much memory (look for a huge page, SVG or table). The live docs stay as they were.

## Permissions

The calling job needs:

```yaml
permissions:
  contents: read
  id-token: write
```

`id-token: write` lets the job request a GitHub OIDC token, which `publish` sends to the site. Without it, `publish` stops with an error that names this permission. `contents: read` is for the checkout. Workflows triggered from forks do not get an OIDC token, which is one more reason to publish only on pushes.

## What the site checks

The site verifies the OIDC token's signature, issuer and audience, then looks up the repository in the token's `repository` claim. The repository must be registered on the site for this project, and the token's `ref` must be the registered branch. The first accepted publish pins the repository's numeric id, so a deleted and re-created repository with the same name cannot publish. The manifest's `project.slug` must match the registration.

## Letting other repositories use this action

This repository is private, so GitHub only lets other repositories use it as an action once an owner allows it:

1. In `Arksaw/arksaw-docs-kit`, open **Settings**, then **Actions**, then **General**.
2. Under **Access**, choose **Accessible from repositories in the 'Arksaw' organization**, and save.

The organization's own Actions policy (**Organization settings**, **Actions**, **General**) must also allow actions from repositories in the organization. Nothing else is needed in the project repositories: GitHub fetches the action with the workflow's own token.

## How it runs

The action's steps are: `actions/setup-node` with the given version; `npm ci` in the action's folder, whose `prepare` script builds the kit; `node dist/cli.cjs check` in the working directory; and, if `publish` is `true`, `node dist/cli.cjs publish`. `ARKSAW_SITE` is set from `site-url` for both commands.
