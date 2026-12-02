---
nav_order: 5
summary: Page templates a section can enforce, the shared presets, and how arksaw-docs new uses them.
---

# Section schemas

A section's `_section.yaml` can give its pages a template: a file name pattern, front matter fields, and the h2 headings each page has, in order. `check` reports every page that breaks it, with file and line, and `arksaw-docs new` uses it to scaffold new pages.

The schema applies to the pages directly in the folder. It does not apply to the folder's `index.md`, to files listed in `exclude`, or to subfolders, which have their own `_section.yaml`.

## Format

```yaml
title: Flight tests
nav_order: 5
schema: arksaw/flight-test          # optional: start from a shared preset
page:                               # optional: this section's own rules
  filename: '^ft-\d{3}-[a-z0-9-]+\.md$'
  exclude: [template.md]
  fields:
    status:
      type: string
      enum: [planned, ready, flown, analysed, cancelled]
      required: true
    pilot:
      type: string
  additionalFields: true
  headings:
    - Objective
    - What we want to learn
    - text: Open questions
      optional: true
      hint: Decisions this test needs that are not made yet.
  additionalHeadings: false
  new:
    file: 'ft-{n:3}-{slug}.md'
    title: 'FT-{n:3}: {title}'
    frontMatter:
      nav_order: '{n}'
      status: planned
```

### page keys

| Key | Default | Meaning |
| --- | --- | --- |
| `filename` | any | A regular expression the file name must match (`schema.filename`). See [patterns](#patterns). |
| `exclude` | none | File names the schema skips, such as a template page. |
| `fields` | none | Front matter fields, by name; see below. |
| `additionalFields` | `true` | `false` makes any other front matter key an error (`schema.field.unknown`). The keys every page may use (`summary`, `nav_order`, `date`, `draft`, `tags`) are always allowed. |
| `headings` | none | The page's h2 headings, in order; see below. |
| `additionalHeadings` | `true` | `false` makes any other h2 an error (`schema.heading.unexpected`). |
| `new` | | How `arksaw-docs new` names and fills a new page; see below. |

### Fields

Each field has a `type`: `string`, `number`, `integer`, `boolean`, `date` (ISO `YYYY-MM-DD`) or `list` (a list of strings). Optional keys:

- `required: true`: the field must be present and not empty (`schema.field.missing`).
- `enum`: the allowed values (`schema.field.enum`); for a list, each item must be one.
- `pattern`: a regular expression the value (or each item) must match (`schema.field.pattern`). See [patterns](#patterns).
- `description`: shown in the error when the field is missing.

A value of the wrong type is `schema.field.type`.

### Patterns

`filename` and `pattern` use [RE2 syntax](https://github.com/google/re2/wiki/Syntax), the same as JavaScript regular expressions for everyday use, but without lookaround (`(?=`, `(?!`, `(?<=`), backreferences (`\1`) or repeat counts over 1000. RE2 always runs in time proportional to the text, so a pattern in a project cannot stall the site. A pattern may be at most 256 characters, and a value longer than 1024 characters is reported rather than tested. A pattern RE2 cannot run is a `schema.invalid` error on the `_section.yaml` line that holds it. Like a JavaScript `test()`, a pattern matches anywhere in the value unless anchored with `^` and `$`.

### Headings

`headings` lists the h2 headings in the order a page must have them. An entry is the heading text, or a mapping with `text`, `optional: true` and a `hint` (the placeholder text `new` writes under it). Matching ignores case and surrounding spaces.

- A required heading that is missing is `schema.heading.missing`, reported where it should have been.
- Headings out of order are `schema.heading.order`; a heading listed twice on the page is `schema.heading.duplicate`.
- Optional headings may be left out, but when present they keep their place in the order.
- Other headings may go anywhere unless `additionalHeadings` is `false`.

### new

| Key | Default | Meaning |
| --- | --- | --- |
| `file` | `'{slug}.md'` | The new file's name: a plain file name ending in `.md`, without `/` or a leading `.`. A template that fills to anything else is refused. |
| `title` | `'{title}'` | The new page's `# heading`. |
| `frontMatter` | none | Front matter to write, with templates in string values. |

Templates fill `{title}` (as given), `{slug}` (the title as a file name), `{date}` (today) and `{n}`, one more than the highest number in an existing file name that matches `file`; `{n:3}` pads it to three digits (at most 10).

## Presets

`schema: arksaw/<name>` starts from a preset shipped with the kit. A `page:` block in the same file then changes it: `fields` are merged by name, and every other key replaces the preset's.

### arksaw/research-note

For dated notes that answer one question, from Marionette's research notes.

- **File name:** lower-case words joined by hyphens.
- **Fields:** `summary` (string, required), `nav_order` (integer), `date` (date).
- **Headings:** Question, then optional Setup, optional Risks and unknowns, Recommendation, optional Sources. Other headings may go anywhere, so findings sections sit between Question and Recommendation.
- **new:** writes today's date.

### arksaw/flight-test

For flight test pages, from Marionette's flight tests and their template.

- **File name:** `ft-NNN-<slug>.md`; `template.md` is excluded.
- **Fields:** `summary` (string, required), `nav_order` (integer, required: the test's number), `status` (`planned`, `ready`, `flown`, `analysed` or `cancelled`), `date` (date).
- **Headings, exactly these, in order:** Objective, What we want to learn, Success criteria, Prerequisites, Setup, Safety, Procedure, Data to record, Results, Analysis, Follow-ups, and optionally Open questions.
- **new:** `ft-{n:3}-{slug}.md`, titled `FT-{n:3}: {title}`, with `nav_order` set to the number and `status: planned`.

## Scaffolding a page

```sh
npx arksaw-docs new flight-tests "Trainer handover in a hover"
# docs/flight-tests/ft-007-trainer-handover-in-a-hover.md
```

The new page has the front matter the schema requires, the required headings with their hints, and a title. Required fields that need your words, such as `summary`, are left empty, so `check` reports them until you fill them in. Optional headings are listed in the command's output rather than written into the page.
