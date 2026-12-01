# docs-kit

The shared documentation toolkit for Arksaw projects. One compiler, used two ways:

- **As a library** by [arksaw-site](https://github.com/Arksaw/arksaw-site), which pulls each
  project's `arksaw.yaml`, `docs/` and `updates/` and compiles them into arksaw.com.
- **As a CLI** (`arksaw-docs`) in each project repo, for checking, previewing and scaffolding
  pages with the same code the site runs.

## What a project publishes

```
arksaw.yaml     format version, project slug, name, description, tags
docs/           project docs; folders are sections, configured by _section.yaml
updates/        dated posts, one file each
```

Pages are CommonMark with YAML front matter and a fixed set of directives. Raw HTML is off.
A folder's `_section.yaml` can enforce a page template: filename pattern, front matter fields
and required headings.

Large media is not committed. `arksaw-docs media push <file>` uploads it to arksaw.com and
writes a small `<file>.ref` pointer beside it; pages reference the plain path.

## Status

Not built yet. Planned commands: `check`, `serve`, `new`, `media push`.
