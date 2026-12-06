---
name: arksaw-docs-write
description: Add or edit a page in an Arksaw project's docs (the docs/ folder next to arksaw.yaml), checked and previewed with the arksaw-docs CLI. Use when asked to write, update, restructure or fix documentation pages, add a section, fix broken links or anchors, or when arksaw-docs check reports problems in docs pages.
---

# Writing an Arksaw docs page

The project's own AGENTS.md or CLAUDE.md wins wherever it disagrees with this skill.

Before you finish, run `npx arksaw-docs check` and fix every diagnostic it prints, warnings included.

## 1. Find the right place

- `arksaw.yaml` names the docs folder (default `docs/`). Each folder in it is a section; its `_section.yaml` gives the title and order, and may give a page template (`schema:` or `page:`).
- Read the section's `index.md` first: it says what belongs there and the shape its pages follow.
- Edit the page that already covers the subject rather than adding a near-duplicate. A topic has one home page; from any other page, link to it and repeat none of its explanation, configuration or diagrams.
- When you delete or rename a page, search the docs for what linked to it, promised it (an index or overview that lists it) or only made sense beside it, and fix those too. `check` finds the broken links, not the leftover sentences.

## 2. Create the page

- If the section's `_section.yaml` has `schema:` or `page:`, create the page with the CLI so it has the required file name, front matter and headings:

  ```sh
  npx arksaw-docs new research "Battery sag under load"
  ```

  Fill in every empty front matter field it leaves (it tells you which), and replace each hint paragraph.
- Otherwise create `<section>/<lower-case-slug>.md` by hand.

## 3. Front matter and title

```markdown
---
summary: One plain sentence saying what the page answers; it is the page's line in its section's contents list.
nav_order: 3
---

# Page title
```

- `summary`: write one on every page. Without it the first long paragraph is used, which is rarely a good summary.
- `nav_order`: lower comes first in the sidebar. Leave it out to sort after ordered pages, by title.
- `draft: true` keeps a page out of the build and out of what `publish` uploads; links to it become errors. Remove it when the page is ready. Images and other files beside a draft are still uploaded, so keep anything that must stay private outside the docs folder.
- The first `# heading` is the title. Use exactly one.
- Quote a front matter value that contains `: ` (YAML).

## 4. Body

- **Describe the current design only.** No superseded designs, no "previously", no change history: rewrite in place so the page reads as if it had always been this way. Git is the history.
- **Links:** relative paths to `.md` files, optionally with a heading: `[room data](../specs/room-data.md#storage-and-versions)`, `[below](#setup)`. Heading ids are GitHub's: lower case, punctuation dropped, spaces to hyphens; a repeated heading gets `-1`, `-2`. Link to the most specific heading that answers the reader's question. External links are full `https://` URLs. Never link to `/absolute` paths or to files that are not pages.
- **Callouts:** `> **Note:** ...` or `> [!WARNING]` on its own line (Note, Tip, Important, Warning, Caution).
- **Code:** fenced blocks with a language (`sh`, `yaml`, `json`, `python`...).
- **Section index pages:** put `::toc` on its own line under the title; it becomes the list of the section's pages with their summaries. Never write that list by hand.
- **No raw HTML:** it shows as text. Use the directives instead (`::toc`, `::video{...}`, `:::gallery`).
- **Images, video, diagrams, Mermaid and OpenAPI:** see the `arksaw-docs-media` skill. Name media files for what they show: the file name is the item's slug and its history on the site, so renaming starts it over.

## Everything here is public

A published page can be read by anyone, even when the repository is private. Write as if for a stranger:

- **No secrets:** passwords, tokens, keys, connection strings, or values copied from `.env` and secret stores. Name a setting (`DATABASE_URL`); never show its value.
- **No internal infrastructure:** private IP addresses, internal hostnames, cluster, node and registry names, or the layout of private networks. Say "the registry" or "the cluster"; use `example.com` and `192.0.2.x` in examples.
- **No private sources:** do not name, quote or link private repositories, internal wikis, tickets or chat, or describe what is in them. A reader cannot follow the link, and the name alone tells them something they should not know.
- **No real people or customers:** no personal emails, names, account numbers or real customer and financial data. Use made-up examples.
- **Do not advertise weaknesses.** Not secrets, but a map for an attacker: which sign-in has only a password, what has no backup, complete lists of open ports, versions of services reachable from outside. Describe how the thing works without listing where it is weakest.
- **Follow the project's publishing and version policy** where its AGENTS.md or CLAUDE.md has one (for example: no version numbers outside one reference page).
- **Check pasted output.** Command output, logs, config files and stack traces often carry hostnames, paths with usernames, and tokens. Read every pasted block and replace anything internal before committing.

If a page cannot make its point without one of these, it does not belong in the published docs; keep it in the repository outside the docs folder.

## Tell it visually

A page that explains how something works, or how to use it, pairs its text with something to look at. Choose by what is being explained:

- **A screen or a UI state** gets a screenshot of exactly that state (see the `arksaw-docs-media` skill).
- **A flow, pipeline or decision** gets a diagram: Mermaid when it is boxes and arrows that change with the code, an SVG when the drawing itself matters (see the `arksaw-docs-media` skill for which).
- **An HTTP API** gets an OpenAPI reference page (`::openapi{src="api/openapi.yaml"}`), generated from the code; other pages link to its operations instead of repeating them.
- **A calculation or rule** gets a worked example: realistic made-up inputs in a table, the steps, and the result, using the same names the product shows.
- **Command-line use** gets the command and its output as a fenced code block, never a picture of a terminal.

Order each topic as: one paragraph on what it is and why it matters, the picture or example, then the detail. Someone who reads only the figures and their captions should still follow the story.

For a rule with edge cases, write the normal case first, then one short subsection per edge case, each with its own small example of the input and what the user then sees and where (which screen, which column, which total). Name the cases as a reader would search for them ("Paying down a loan", not "Case 3").

## 5. Check, fix, preview

```sh
npx arksaw-docs check     # every problem, then a summary; exit 1 on any error
npx arksaw-docs serve     # http://127.0.0.1:8000/, reloads on save; problems show in a box on each page
```

If `serve` says the port is in use, another preview already has it and the page in the browser is that project's, not this one: run `npx arksaw-docs serve --port 8001`.

A diagnostic reads `file:line: severity code message`, for example:

```
docs/research/x.md:42: error link.fragment link ../specs/a.md#setup: the page has no heading #setup
```

Open the file at that line, fix the cause (here: link to the heading's real id, found in `serve` or by slugging the heading text), and run `check` again until it prints `0 errors, 0 warnings`.

## Reference

The format is documented at https://projects.arksaw.com/projects/arksaw-docs/docs/format/pages and https://projects.arksaw.com/projects/arksaw-docs/docs/format/directives; the source is `docs/format/` in the `Arksaw/arksaw-docs` repository.
