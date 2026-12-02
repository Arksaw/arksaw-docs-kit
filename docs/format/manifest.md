---
nav_order: 1
summary: "arksaw.yaml, the project manifest: format version, project details and folder names."
---

# Manifest

Every project has an `arksaw.yaml` at the root of its repository. The site takes the project's name, description, start date and tags from it, so it is the one place to change them.

```yaml
arksaw: 1                      # format version, required
project:
  slug: marionette-fpv         # required
  name: Marionette             # required
  description: One line.       # required, plain text
  started: 2026-11-22          # required, ISO date
  tags: [fpv, robotics]        # optional
docs: docs                     # optional, default "docs"
updates: updates               # optional, default "updates"
```

## Fields

| Field | Required | Rules |
| --- | --- | --- |
| `arksaw` | yes | The format version. This kit reads version `1`. |
| `project.slug` | yes | Lower-case words joined by hyphens: `^[a-z0-9]+(-[a-z0-9]+)*$`. It must match the slug the project is registered under on the site. |
| `project.name` | yes | One line of plain text. |
| `project.description` | yes | One line of plain text. |
| `project.started` | yes | An ISO date, `YYYY-MM-DD`. |
| `project.tags` | no | A list of lower-case slugs. |
| `docs` | no | The docs folder, relative to the root. Default `docs`. |
| `updates` | no | The updates folder, relative to the root. Default `updates`. It may be missing. |

The two folders must not overlap or leave the repository. Unknown keys are warnings, so a typo does not go unnoticed.

## Diagnostics

Problems in the manifest are reported against `arksaw.yaml` with the line of the offending key, with codes such as `manifest.slug`, `manifest.started` and `manifest.unknown_key`. A missing manifest is not a diagnostic: the CLI stops with an error, and the library throws.
