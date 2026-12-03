// The docs workflow a project uses. This is the single source for its shape: `init` writes it,
// and the arksaw-docs-ci skill shows it verbatim (a test keeps them in step), as do the published
// docs (docs/publishing/publishing-from-ci.md in Arksaw/arksaw-docs).

/** The workflow for a project, pinned to the kit version `version` (e.g. "0.4.0"). */
export function docsWorkflow(version: string, branch = 'main'): string {
  return `name: Docs

on:
  # Pull requests: check only. No path filter here, so a required "Docs" check always reports.
  pull_request:
  # Pushes to the default branch: check, then publish.
  push:
    branches: [${branch}]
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
    if: \${{ github.event_name == 'pull_request' || github.ref != format('refs/heads/{0}', github.event.repository.default_branch) }}
    runs-on: ubuntu-latest
    permissions:
      contents: read
    # A newer run for the same pull request or branch replaces an older one.
    concurrency:
      group: arksaw-docs-check-\${{ github.ref }}
      cancel-in-progress: true
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: Arksaw/arksaw-docs-kit@v${version}

  # Pushes to the default branch, and manual runs from it: check, then publish. Only this job
  # has id-token: write, for the GitHub OIDC token that publishing sends.
  publish:
    if: \${{ github.event_name != 'pull_request' && github.ref == format('refs/heads/{0}', github.event.repository.default_branch) }}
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
      - uses: Arksaw/arksaw-docs-kit@v${version}
        with:
          publish: 'true'
`;
}
