---
summary: What a project publishes and how each part is written.
---

# Format reference

A project repository holds three things the kit reads:

```
arksaw.yaml     format version, project slug, name, description, start date, tags
docs/           project docs; each folder is a section
updates/        dated posts, one file each
```

These pages define each part. The [CLI](../cli.md) checks all of it with `arksaw-docs check`, and the site compiles it with the same code.

::toc
