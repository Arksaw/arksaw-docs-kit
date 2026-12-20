---
name: arksaw-docs-setup
description: Start Arksaw docs in a project repository that has none, with arksaw-docs init, a manifest, a first section and optional section schemas, and install the arksaw-docs Claude Code skills. Use when a project has no arksaw.yaml yet, when asked to set up, bootstrap or add docs and publishing to the Arksaw site to a repository, or to choose its sections and page templates.
---

# Starting Arksaw docs in a project

The project's own AGENTS.md or CLAUDE.md wins wherever it disagrees with this skill.

Before you finish, run `npx arksaw-docs check` and fix every diagnostic it prints, warnings included.

## 1. Install the kit and scaffold

```sh
npm i -D github:Arksaw/arksaw-docs-kit#v0.7.0
npx arksaw-docs init --slug my-project --name "My project" --description "One line about it." --started 2026-11-22
```

Look at what is already in `docs/` first. From the first push to the registered branch, every Markdown file in the docs folder is a public page, whether anything links to it or not, and every other file in the docs and updates folders is uploaded to the site. Move plans, runbooks and other internal notes to another folder (and fix the paths that pointed at them) before that folder becomes the docs folder. `init` refuses a `docs/` that is not empty for this reason.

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

Before choosing `tags`, run `npx arksaw-docs tags` and use existing tags that fit. Add a new one only when none fits, it is no near-duplicate of one listed (`tools` beside `tooling`), and it could plausibly apply to more than this one project. No tag is fine.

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

## 4. Decide the rules before the first page

Rules that arrive after the pages are written cost a rewrite of every page. Settle these first and write them in the project's AGENTS.md or CLAUDE.md, where every writer and reviewer reads them:

- **A publishing policy in two parts.** What must never appear (secrets, internal addresses and names, real people; the `arksaw-docs-write` skill has the list), and what must not be advertised even though it is no secret: which sign-in has only a password, what has no backup, complete lists of open ports, versions of services reachable from outside.
- **A version policy.** Either the docs name no versions at all, or one reference page is the only place they appear. Version numbers scattered over many pages go stale together.
- **One home page per topic, and a list of the homes.** A topic several pages touch (signing in, storage, a shared service) is explained in full on one page. Every other page links to it and repeats none of its configuration or diagrams.
- **The entry page as reader questions.** Plan `docs/index.md` as the questions a reader arrives with, each with one path into a section, and give every page at least one link from the prose of another page.

When several people or agents write at once, also:

- **Write a facts sheet first**: canonical names, counts, and the identifiers that may be published. Have someone who knows the system check it against the system itself, because every writer repeats a wrong line faithfully.
- **Give each section one owner**, so no two writers edit the same file.

House style: describe the current design only, a summary on every page, a caption on every figure, photos beside the page that shows them and downscaled.

## 5. Install the skills

```sh
npx arksaw-docs skills install
```

This writes the kit's skills to `.claude/skills/arksaw-docs-*/SKILL.md`; commit them. `npx arksaw-docs skills list` shows their state; re-run `install` after upgrading the kit, in the same change as the new pin: `check` fails, locally and in CI, when the installed skills are older than the kit, when one it ships is missing, or when one it no longer ships remains (`check --no-skills`, or `check-skills: 'false'` on the action, only reports it).

## 6. CI and registration

The workflow is already written. For registering the project on the site, repository settings and what CI errors mean, use the `arksaw-docs-ci` skill.

## Reference

Documented at https://projects.arksaw.com/projects/arksaw-docs/docs/cli/scaffolding, https://projects.arksaw.com/projects/arksaw-docs/docs/format/manifest and https://projects.arksaw.com/projects/arksaw-docs/docs/format/section-schemas; the source is `docs/` in the `Arksaw/arksaw-docs` repository.
