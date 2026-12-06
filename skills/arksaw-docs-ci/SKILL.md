---
name: arksaw-docs-ci
description: Set up, change or debug the GitHub Actions workflow that checks an Arksaw project's docs on pull requests and publishes them from the default branch, including one-time site registration, generating an OpenAPI document before the check, and every publish rejection or build failure. Use when adding .github/workflows/docs.yml, when an ::openapi reference must be generated in CI, when a docs publish or check fails in CI (not_registered, wrong_branch, untrusted_event, slug_mismatch, too_large, invalid_bundle, busy, compile.timeout), or to republish.
---

# Arksaw docs in CI

The project's own AGENTS.md or CLAUDE.md wins wherever it disagrees with this skill.

Before you finish, run `npx arksaw-docs check` and fix every diagnostic it prints, warnings included.

## The workflow

`.github/workflows/docs.yml`, exactly as `npx arksaw-docs init` writes it. Change only the branch name if the default branch is not `main`:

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
  # Pull requests, and manual runs from other branches: check only. This job cannot ask GitHub
  # for the token that publishes, whatever a pull request's code does.
  docs:
    if: ${{ github.event_name == 'pull_request' || github.ref != format('refs/heads/{0}', github.event.repository.default_branch) }}
    runs-on: ubuntu-latest
    permissions:
      contents: read
    # A newer run for the same pull request or branch replaces an older one.
    concurrency:
      group: arksaw-docs-check-${{ github.ref }}
      cancel-in-progress: true
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: Arksaw/arksaw-docs-kit@v0.6.0

  # Pushes to the default branch, and manual runs from it: check, then publish. Only this job
  # has id-token: write, for the GitHub OIDC token that publishing sends.
  publish:
    if: ${{ github.event_name != 'pull_request' && github.ref == format('refs/heads/{0}', github.event.repository.default_branch) }}
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    # One publish at a time per repository, and a newer push replaces a queued older one, so an
    # older publish can never finish last.
    concurrency:
      group: arksaw-docs-publish
      cancel-in-progress: false
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: Arksaw/arksaw-docs-kit@v0.6.0
        with:
          publish: 'true'
```

What it does, and why each part is there:

- **Pull requests run `check` only**, in the `docs` job. They never publish, and have no path filter, so a required "Docs" check always reports (a path-filtered required check waits forever on pull requests that do not touch docs).
- **Pushes to the default branch, and manual runs (`workflow_dispatch`) from it, publish**, in the `publish` job. The push trigger is path-filtered to the docs, so unrelated pushes do not publish.
- **Pin the action to a tag** (`@v0.6.0` here) and keep it in step with the kit version in the project's `package.json` (`github:Arksaw/arksaw-docs-kit#v0.6.0`), so CI checks with the same rules as your laptop. Upgrade both together, and run `npx arksaw-docs skills install` in the same change: the check fails when the project's installed skills do not match the kit that runs it.
- **Permissions are per job**: `contents: read` for the checkout in both, and `id-token: write`, for the GitHub OIDC token publish sends, on the `publish` job only. The `docs` job runs on pull requests, with whatever they change (the docs, and any generator you add), so it must never be able to ask for that token: do not grant `id-token: write` at the top of the workflow or on the `docs` job. There are no stored secrets; do not add an Arksaw token secret.
- **Concurrency**: one publish at a time per repository; a newer push replaces a queued older one, so an older publish can never finish last. A newer check of the same pull request replaces the older one.
- **Never publish from `pull_request_target`, `issue_comment` or `workflow_run`.** Those events run with the base repository's permissions on behalf of code or people that may not be trusted; the site rejects their tokens (`untrusted_event`).
- **Self-hosted runners**: change `runs-on` to your runner label if you must, and never on a public repository (anyone's pull request could run code on it).
- **Branch protection**: make the "Docs" check required on the default branch, so broken docs cannot merge.

## Generating an OpenAPI document first

A page with `::openapi{src="api/openapi.yaml"}` needs that file when `check` and `publish` run. Generate it from the code rather than editing it by hand. Two ways:

- **Commit the generated file** (simplest). Regenerate it in the same commit as the API change, and add a CI step on pull requests that regenerates it and fails when it differs (`git diff --exit-code docs/api/openapi.yaml`), so it cannot drift.
- **Generate it in the docs workflow**, before the kit's action, and keep it out of git (`.gitignore`). Add the same steps to both jobs, between the checkout and `Arksaw/arksaw-docs-kit`, and add the API's source folders to the push `paths`, or API changes will not republish:

```yaml
  push:
    branches: [main]
    paths:
      - arksaw.yaml
      - docs/**
      - updates/**
      - .github/workflows/docs.yml
      - src/api/**              # whatever the document is generated from
```

```yaml
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci
      - run: npm run openapi -- --output docs/api/openapi.yaml   # the project's own generator
      - uses: Arksaw/arksaw-docs-kit@v0.6.0   # in the publish job, with its "with: publish" as above
```

Locally, run the same generator before `npx arksaw-docs check` or `serve` (a `docs:openapi` script helps), or `check` reports the file missing.

Either way: write one file (bundle `$ref`s to other files into it; `check` rejects external references), OpenAPI 3.0 or 3.1 (convert Swagger 2.0), and keep the file name stable, because it is the reference's slug and history on the site. The generator must not need secrets or network services that pull requests cannot reach.

## One-time setup

1. **Register the project on the site** (an Arksaw admin does this): the repository `owner/name`, the branch that publishes, and the project slug, which must equal `project.slug` in `arksaw.yaml`. The registered branch must be the one the workflow publishes from, normally the repository's default branch: rename the branch before asking for the registration, not after, or every publish is rejected with `wrong_branch` until the registration is changed. From the first publish on, every Markdown file in the docs folder is a public page and every other file there is uploaded to the site, so move internal material out first.
2. **The project repository must allow GitHub-authored actions** (Settings, Actions, General: allow actions created by GitHub, for `actions/checkout`), and actions from the Arksaw organisation.
3. **The kit repository must be shared with the organisation**: in `Arksaw/arksaw-docs-kit`, Settings, Actions, General, Access: "Accessible from repositories in the 'Arksaw' organization". Without it the workflow fails at "Set up job" with "repository not found".

The site accepts GitHub OIDC token subjects with or without GitHub's immutable repository and owner ids, so either repository setting works.

## When a publish is rejected

| Error | Meaning | Fix |
| --- | --- | --- |
| `not_registered` | No site registration for this repository. | Ask an admin to register it (setup step 1). |
| `wrong_branch` | The run's ref is not the registered branch. | Publish from that branch, or change the registration. |
| `untrusted_event` | The run came from an event the site never trusts. | Publish only from `push` and `workflow_dispatch`. |
| `slug_mismatch` | `project.slug` differs from the registration. | Fix `arksaw.yaml`, or the registration. |
| `too_large` | The bundle is over 250 MB, or a file over 25 MB. | `npx arksaw-docs media push <file>` for large media; `check` names the files. |
| `invalid_bundle` | The upload was not a valid bundle. | Usually a CLI and site version mismatch: update the kit pin. Report it if it persists. |
| `busy` | Another publish for this project is still running. | Re-run the job when it finishes. |
| `401 unauthenticated` | No usable OIDC token. | Check `id-token: write` on the `publish` job. |

## When the build fails

The publish step prints the site's diagnostics and exits 1; the live docs are unchanged.

- **Content diagnostics** (`link.broken`, `schema.*`...): the same ones `npx arksaw-docs check` prints locally. Fix them and push.
- **`compile.timeout` or `compile.memory`**: the site stopped a compile that ran too long or used too much memory. Look for a huge page, an enormous SVG or table, a very large OpenAPI document, or a pathological pattern in a `_section.yaml`; split or simplify it.
- **`openapi.invalid`, `openapi.version`, `openapi.ref.unresolved`, `media.missing` on an OpenAPI file**: the document is not one valid OpenAPI 3 file, or the generation step did not run before the action. Run the generator and `check` locally.

## Republishing

Run the workflow by hand: Actions, Docs, Run workflow, on the default branch. It checks and publishes the branch's current state.

## Reference

The workflow and every publish error are documented at https://projects.arksaw.com/projects/arksaw-docs/docs/publishing/publishing-from-ci; its source is `docs/publishing/publishing-from-ci.md` in the `Arksaw/arksaw-docs` repository.
