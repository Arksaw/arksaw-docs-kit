# docs-kit

The shared documentation toolkit for Arksaw projects. One compiler, used three ways:

- **As a CLI** (`arksaw-docs`) in each project repo: start docs (`init`), check, preview, scaffold,
  migrate and publish docs, upload large media, and install Claude Code skills (`skills`); and,
  anywhere, read the published docs of every project (`search`, `tags`, `docs ls`, `docs read`, ...).
- **As a browser-safe client** (`@arksaw/docs-kit/client`) for the site's read API, with the same
  read commands, so the site's browser terminal runs exactly what the CLI runs.
- **As a shared GitHub action** (`action.yml`) that checks docs on every push and pull request and
  publishes them from the default branch with the job's GitHub OIDC token.
- **As a library** (`@arksaw/docs-kit`) that arksaw-site ([Arksaw/arksaw-docs](https://github.com/Arksaw/arksaw-docs))
  uses to compile each published bundle. It loads from CommonJS and ESM, with type declarations.

`CONTRACT.md` is the interface between this kit and the site: source layout, manifest, pointer
files, library API, placeholder HTML, bundle format and HTTP API.

## What a project publishes

```
arksaw.yaml     format version, project slug, name, description, start date, tags
docs/           project docs; folders are sections, configured by _section.yaml
updates/        dated posts, YYYY-MM-DD-<slug>.md
```

Pages are CommonMark with YAML front matter and four directives (`::toc`, `::video{...}`,
`::openapi{...}`, `:::gallery`). Raw HTML is off. Images use image syntax with the title as
caption; SVG diagrams are sanitised and inlined so they follow the theme; Mermaid diagrams (`.mmd`
files or fenced blocks with an `id`) are drawn in the reader's browser by a script the kit ships
(`clientAssets.mermaid`, or `@arksaw/docs-kit/mermaid.js`; third-party licences in
`dist/browser/THIRD_PARTY_NOTICES.txt`); an OpenAPI 3.0 or 3.1 document becomes a static API reference. Every
media file has a slug, taken from its file name and unique per kind, which the site uses to keep
its history. A folder's `_section.yaml` can enforce a page
template (file name pattern, front matter fields, required headings), alone or from a shared
preset such as `arksaw/research-note` or `arksaw/flight-test`.

Large media is not committed. `arksaw-docs media push <file>` uploads it to the site and writes a
small `<file>.ref` pointer beside it; pages reference the plain path.

The full reference is published at https://projects.arksaw.com/projects/arksaw-docs/docs, together
with the site's documentation; its source is `docs/` in `Arksaw/arksaw-docs`. This repository's own
`docs/` holds a single page pointing there, which CI checks.

## Using it in a project

```sh
npm i -D github:Arksaw/arksaw-docs-kit#v0.7.0   # the prepare script builds it on install
npx arksaw-docs init                             # once: arksaw.yaml, docs/, updates/, the workflow
npx arksaw-docs skills install                   # Claude Code skills in .claude/skills/
npx arksaw-docs check                            # file:line: severity code message
npx arksaw-docs serve                            # live preview
npx arksaw-docs new research "Battery sag under load"
npx arksaw-docs migrate                          # once, for docs written for the old Python builder
npx arksaw-docs login && npx arksaw-docs publish # from a laptop; CI uses the action instead
```

Reading published docs needs no login for public projects:

```sh
npx arksaw-docs search "battery sag"             # matches across projects, each with the command to read it
npx arksaw-docs tags                             # every tag and how much it is used; tags <tag> shows what carries it
npx arksaw-docs docs ls arksaw-docs              # a project's page tree
npx arksaw-docs docs read arksaw-docs format/media  # a page's Markdown; add --json for the API response
```

The docs workflow a project uses is written by `init` and documented, with the GitHub Actions
permissions it needs, at https://projects.arksaw.com/projects/arksaw-docs/docs/publishing/publishing-from-ci. The
seven shipped skills and how installed copies are tracked are described at
https://projects.arksaw.com/projects/arksaw-docs/docs/publishing/skills.

## Developing

Node 24 (`.nvmrc`).

```sh
npm ci              # installs and builds dist/ (prepare)
npm run lint
npm run typecheck
npx playwright install chromium   # once, for the browser tests
npm test            # vitest: compiler, sanitisers, CLI against a fake site, built-package smoke
                    # tests, then the Mermaid script in Chromium under a strict CSP (test/browser)
node dist/cli.cjs check   # the one-page docs/ fixture must pass with no diagnostics
```

`test/marionette.test.ts` is an optional acceptance run: when `../marionette_fpv` exists, it
copies Marionette's docs to a temporary folder, migrates, checks and builds them, and (when
`markdown-it-py` is installed) compares page order, titles, summaries and heading ids with
Marionette's Python builder. It skips otherwise.

Layout:

```
src/index.ts          library entry: compileProject, renderHtml, contentCss, FORMAT_VERSION,
                      sanitizeSvg, clientAssets
src/compiler/         manifest, front matter, Markdown and directives, media, SVG sanitiser,
                      OpenAPI renderer
src/client/           @arksaw/docs-kit/client: read API client and read commands (browser-safe)
src/browser/          the Mermaid script, bundled into dist/browser/ with Mermaid inside: host
                      page (mermaid.ts), renderer frame (renderer.ts), final allowlist (sanitize.ts)
src/schema/           _section.yaml schemas and the shared presets
src/site/             the static preview site used by serve and build, styled like a docs page
                      on the site (chrome.ts copies the site's palette, typeface and layout)
src/cli/              the arksaw-docs commands (templates.ts: the project docs workflow)
skills/               the Claude Code skills `skills install` copies into projects
test/                 tests, a fake site server, small synthetic fixtures; test/browser: Chromium
action.yml            the shared composite action
```

## Licence

Apache-2.0; see `LICENSE`. The bundled Mermaid script carries its own notices in
`dist/browser/THIRD_PARTY_NOTICES.txt`. The preview serves IBM Plex Mono from the
`@fontsource/ibm-plex-mono` dependency, under the SIL Open Font License 1.1.
