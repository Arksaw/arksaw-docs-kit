---
nav_order: 0
---

# docs-kit

docs-kit is the shared documentation toolkit for Arksaw projects. Each project keeps its docs and updates in its own repository as Markdown; docs-kit checks them, previews them, and publishes them to projects.arksaw.com. The site compiles every published bundle with the same compiler, so a page that passes `arksaw-docs check` on a laptop or in CI renders the same way on the site.

It is one package, `@arksaw/docs-kit`, used three ways:

- **The `arksaw-docs` CLI**, run in a project repository: `check`, `serve`, `build`, `new`, `migrate`, `login`, `publish` and `media push`, and the read commands (`search`, `docs ls`, `docs read` and more) for the published docs of every project. See the [CLI reference](cli.md).
- **A shared GitHub action** that checks the docs on every push and pull request and publishes them from the default branch. See [GitHub action](github-action.md).
- **A library** that arksaw-site imports to compile bundles. See [Library](library.md).

## Quick start

In a project repository, install the kit and add a manifest:

```sh
npm i -D github:Arksaw/arksaw-docs-kit#v0.5.0
```

```yaml
# arksaw.yaml
arksaw: 1
project:
  slug: my-project
  name: My project
  description: One line about the project.
  started: 2026-11-22
```

Write pages in `docs/`, then:

```sh
npx arksaw-docs check     # every problem, with file and line
npx arksaw-docs serve     # live preview on http://127.0.0.1:8000/
```

Projects that used Marionette's Python docs builder convert their docs with `npx arksaw-docs migrate` first.

## What the format looks like

A page is CommonMark with YAML front matter and a few directives. Raw HTML is off.

```markdown
---
summary: One line for the section's contents list.
nav_order: 2
---

# Page title

A paragraph with a [link to another page](../specs/room-data.md#versions).

![A photo of the quad](images/quad/top.jpg "From above")

::video{src="media/first-flight.mp4" caption="The first flight"}

> **Note:** callouts work as on GitHub.
```

The [format reference](format/index.md) covers every part.
