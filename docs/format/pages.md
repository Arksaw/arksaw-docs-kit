---
nav_order: 2
summary: Pages, front matter, sections and their order, links, headings, callouts and code.
---

# Pages and sections

Each `.md` file in the docs folder is a page. Folders are sections, and a folder's `index.md` is its section's landing page. `docs/index.md` is the docs home.

## Page URLs

A page's path is its file path below the docs folder without `.md`: `docs/research/vision-performance.md` is `research/vision-performance`. A folder's `index.md` takes the folder's path (`research`), and `docs/index.md` is the empty path, the docs home. Use lower-case letters, digits and hyphens in file names. `#`, `?` and `%` are errors (`page.filename`), because they break links to the page; other characters get a `page.filename` warning.

## Front matter

A page may start with YAML front matter between `---` lines. The kit knows these keys:

| Key | Type | Meaning |
| --- | --- | --- |
| `summary` | string | The page's line in its section's contents list and its description on the site. Without it, the first paragraph of at least 50 characters is used (or the first paragraph), cut to 200 characters. |
| `nav_order` | number | Order within the section; lower first. Pages without one come after those with one. |
| `date` | ISO date | A date for the page. On updates it overrides the date in the file name. |
| `draft` | boolean | `true` leaves the page out of the build unless drafts are asked for (`--drafts`). Links to a draft are errors. |
| `tags` | list of slugs | Updates only. |

A section's [schema](section-schemas.md) can require more keys. Other keys are allowed unless the schema says otherwise; they reach the site in the page's `frontMatter`.

## Title

The page title is its first `# heading`. Without one, the page gets a `page.title.missing` warning and is titled from its file name. Updates must have one.

## Sections and their order

Each folder is a section. A `_section.yaml` in the folder names and orders it, and may give its pages a [schema](section-schemas.md):

```yaml
title: Research
nav_order: 6
```

The order matches Marionette's Python builder exactly:

- **Top level:** the docs home, then the pages directly in the docs folder by `nav_order` and then title, then one section per folder.
- **Sections** at the top level sort by `nav_order` and then folder name; a folder without `_section.yaml` is titled from its name ("flight-tests" becomes "Flight Tests") and comes after those with an order.
- **Inside a section,** pages and subsections sort together by `nav_order`, then pages before subsections, then by title (pages) or folder name (subsections).
- **Reading order** (previous and next) walks the same tree depth first, each section's `index.md` first.

## Links

Link to other pages by their `.md` file, relative to the current file, with an optional heading:

```markdown
[room data](../specs/room-data.md)
[versions](../specs/room-data.md#storage-and-versions)
[earlier on this page](#setup)
[the launch post](../../updates/2026-11-30-first-light.md)
```

Every relative link must resolve to a page, an update or a heading on one, or `check` reports an error: `link.broken`, `link.fragment`, `link.draft`. Links to a folder go to its `index.md`. Absolute links may use `https`, `http` or `mailto`. Links to other files (`link.file`), to anything outside the docs and updates folders (`link.outside`) site-absolute links such as `/projects/x` (`link.absolute`), and links through a folder or file whose name starts with `.` or a `node_modules` folder (`path.unpublished`, since those are never published) are errors, because none of them would work on the site.

## Headings

Every h2, h3 and h4 gets a GitHub-style id, computed as the Python builder and GitHub do: lower case, everything but letters, digits, `_`, `-` and spaces dropped, spaces to hyphens. Repeated headings get `-1`, `-2` and so on. So `page.md#some-heading` links work on GitHub, in the preview and on the site.

## Markdown

Pages are [CommonMark](https://commonmark.org/) plus tables, strikethrough and task lists (`- [ ]`, `- [x]`). Raw HTML is disabled: tags show as text, and `check` warns about them (`markdown.raw_html`). Use the [directives](directives.md) instead.

### Callouts

A blockquote that starts with a bold label, or with GitHub's alert marker, is a callout. The labels are Note, Tip, Important, Warning and Caution.

```markdown
> **Note:** this is the template, not a test.

> [!WARNING]
> Props off before powering the quad on the bench.
```

### Code

Fenced code blocks are highlighted when the page is compiled, so the site needs no script. Name the language after the fence: `sh`, `json`, `yaml`, `python`, `typescript`, `c`, `cpp`, `markdown` and about twenty more. Unknown languages show as plain text.

## Updates

Updates are dated posts in the updates folder, one file each, named `YYYY-MM-DD-<slug>.md` with a lower-case slug. The date comes from the file name unless front matter `date` overrides it. They take the same Markdown, links and media as pages, and `tags` in front matter. Link to one with a relative link to its file; it compiles to the site's permalink for the update.
