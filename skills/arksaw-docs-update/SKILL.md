---
name: arksaw-docs-update
description: Write a dated update (a post or progress note) for an Arksaw project in the updates/ folder, with its date, summary, tags and links into the docs. Use when asked to post an update, write release or progress notes, announce a milestone or test result, or when check reports update.filename or other problems in updates/.
---

# Posting an Arksaw update

The project's own AGENTS.md or CLAUDE.md wins wherever it disagrees with this skill.

Before you finish, run `npx arksaw-docs check` and fix every diagnostic it prints, warnings included.

## Update or docs page?

- **An update** is news at a point in time: a milestone reached, a test flown, a decision made, a result. It is dated and is not rewritten later.
- **A docs page** describes how things are now and is rewritten in place as they change.

Often you need both: change the docs page so it describes the new state, then post an update that says what happened and links to it. Do not put reference material only in an update.

## The file

`updates/YYYY-MM-DD-<slug>.md` (the folder name comes from `arksaw.yaml`, default `updates/`):

- The date is the publication date, from the file name. Front matter `date:` overrides it only when the post must carry another date.
- The slug is lower-case words joined by hyphens; it becomes the post's address, so do not rename a published update.
- Files must sit directly in the updates folder.

```markdown
---
summary: The PC flew its first hands-off hover; the pilot took back control twice without a wobble.
tags: [flight-test, milestone]
---

# First hands-off hover

FT-005 flew on 30 November...

The handover is described in [Trainer handover](../docs/flight-tests/ft-005-trainer-handover-hover.md#procedure).
```

- `summary`: one sentence, the news itself. It is what readers see in the list of updates.
- `tags`: optional lower-case slugs. Run `npx arksaw-docs tags` first and use existing tags that fit. Add a new one only when none fits, it is no near-duplicate of one listed (`tools` beside `tooling`), and it could plausibly apply to more than this one update. No tag is fine.
- `draft: true` while it is not ready; drafts are not published.
- One `# Title`. Updates must have one.

## Updates are public

The same rule as docs pages: no secrets or `.env` values, no internal IP addresses, hostnames or infrastructure names, no names of or links to private repositories and internal tools, no real personal or customer data. See "Everything here is public" in the `arksaw-docs-write` skill.

## Links and media

- Link into the docs by relative path from the updates folder: `../docs/<section>/<page>.md#heading`. Link to the most specific heading.
- Images go in `updates/images/<slug>/`; follow the `arksaw-docs-media` skill (alt text, captions, `media push` for video).

## Reference

Documented at https://projects.arksaw.com/projects/arksaw-docs/docs/format/updates; the source is `docs/format/updates.md` in the `Arksaw/arksaw-docs` repository.
