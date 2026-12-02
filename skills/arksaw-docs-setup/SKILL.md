---
name: arksaw-docs-setup
description: Start Arksaw docs in a project repository that has none, with arksaw-docs init, a manifest, a first section and optional section schemas, and install the arksaw-docs Claude Code skills. Use when a project has no arksaw.yaml yet, when asked to set up, bootstrap or add docs and publishing to the Arksaw site to a repository, or to choose its sections and page templates.
---

# Starting Arksaw docs in a project

The project's own AGENTS.md or CLAUDE.md wins wherever it disagrees with this skill.

Before you finish, run `npx arksaw-docs check` and fix every diagnostic it prints, warnings included.

## 1. Install the kit and scaffold

```sh
npm i -D github:Arksaw/arksaw-docs-kit#v0.5.0
npx arksaw-docs init --slug my-project --name "My project" --description "One line about it." --started 2026-11-22
```

Without flags, `init` takes the slug and name from the folder name, and today's date. It writes `arksaw.yaml`, `docs/index.md`, a starter section (`docs/guides/` with `_section.yaml`, `index.md` and one page), an empty `updates/`, `.github/workflows/docs.yml`, and `/_site/` in `.gitignore`. It refuses to overwrite anything, so it only works on a project without docs. Run `npx arksaw-docs check` straight after: it must report no problems.

## 2. The manifest

```yaml
arksaw: 1                    # format version
project:
  slug: my-project           # the project's address on the site; must match its registration
  name: My project
  description: One line.     # plain text, shown on the site
  started: 2026-11-22        # ISO date
  tags: [robotics]           # optional, lower-case slugs
docs: docs                   # optional folder names
updates: updates
```

## 3. Choose sections

Each folder in `docs/` is a section with an `index.md` landing page (title, what belongs there, `::toc`) and a `_section.yaml` (`title`, `nav_order`). Create a section per kind of page readers look for, such as specs, hardware, guides, research, tests; rename or replace the starter `guides/` section to fit.

Where every page in a section should follow one template, give the section a schema:

- **A preset**, when one fits: `schema: arksaw/research-note` (dated notes that answer one question) or `schema: arksaw/flight-test` (planned and flown tests).
- **An inline `page:` block** for anything else: a file name pattern, required front matter fields, required h2 headings in order. A `page:` block next to a preset adds to it.

```yaml
title: Specs
nav_order: 2
page:
  fields:
    summary: { type: string, required: true }
  headings: [Format, Versions]
```

Then `npx arksaw-docs new <section> "<title>"` scaffolds pages that pass.

House style: describe the current design only, a summary on every page, a caption on every figure, photos beside the page that shows them and downscaled.

## 4. Install the skills

```sh
npx arksaw-docs skills install
```

This writes the kit's skills to `.claude/skills/arksaw-docs-*/SKILL.md`; commit them. `npx arksaw-docs skills list` shows their state; re-run `install` after upgrading the kit (`check` prints a notice when they are older than the kit).

## 5. CI and registration

The workflow is already written. For registering the project on the site, repository settings and what CI errors mean, use the `arksaw-docs-ci` skill.

## Reference

Documented at https://projects.arksaw.com/projects/arksaw-docs/docs/cli/scaffolding, https://projects.arksaw.com/projects/arksaw-docs/docs/format/manifest and https://projects.arksaw.com/projects/arksaw-docs/docs/format/section-schemas; the source is `docs/` in the `Arksaw/arksaw-docs` repository.
