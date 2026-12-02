---
nav_order: 3
summary: The shared action that checks docs on every push and publishes them from the default branch, and the settings it needs.
---

# GitHub action

This repository is also a composite GitHub action. It sets up Node, builds the kit from the action's own checkout, runs `arksaw-docs check`, and when asked runs `arksaw-docs publish`. Publishing authenticates with the job's GitHub OIDC token, so the project repository needs no secret.

## Using it

Add a workflow to the project repository, for example `.github/workflows/docs.yml`:

```yaml
name: Docs

on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read
  id-token: write

jobs:
  docs:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: Arksaw/arksaw-docs-kit@v0.1.0
        with:
          publish: ${{ github.event_name == 'push' && github.ref == 'refs/heads/main' }}
```

Pull requests and other branches are checked only. A push to `main` is checked and then published.

### Inputs

| Input | Default | Meaning |
| --- | --- | --- |
| `site-url` | `https://projects.arksaw.com` | The site to publish to. It is also the OIDC token's audience, which the site checks against its own URL. |
| `publish` | `false` | `true` to publish after a clean check. Set it only for pushes to the branch the project is registered with on the site; publishes from other branches are refused. |
| `working-directory` | `.` | The folder holding `arksaw.yaml`. |
| `node-version` | `24` | The Node.js version that builds and runs the kit. |

Pin the action to a tag or a commit sha, as with any action.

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
