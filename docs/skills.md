---
nav_order: 3
summary: The Claude Code skills the kit ships for writing, reviewing and publishing docs, and how installed copies are tracked.
---

# Claude Code skills

The kit ships seven [Claude Code](https://code.claude.com/docs/en/skills) skills: short instructions an agent loads when its task matches. `npx arksaw-docs skills install` copies them into a project; commit them with the project.

| Skill | For |
| --- | --- |
| `arksaw-docs-write` | Adding or editing a docs page: where it goes, front matter, links, the check and preview loop. |
| `arksaw-docs-media` | Photos, video, galleries and SVG diagrams: alt text and captions, `media push`, themed diagrams. |
| `arksaw-docs-update` | Posting a dated update. |
| `arksaw-docs-read` | Finding and reading published docs across projects with the [read commands](cli.md#reading-published-docs). |
| `arksaw-docs-review` | Reviewing docs before a merge, with a checklist. |
| `arksaw-docs-ci` | The docs workflow, site registration, and what each publish error means. |
| `arksaw-docs-setup` | Starting docs in a project with `init`, choosing sections and schemas. |

Each skill defers to the project's own `AGENTS.md` or `CLAUDE.md`, and each tells the agent to finish with a clean `check`. The skills' sources are in the kit repository's `skills/` folder.

## How installed copies are tracked

An installed `SKILL.md` is the kit's file with two entries added to the `metadata` field of its front matter, a string map that skill clients carry without interpreting:

```yaml
metadata:
  arksaw-docs-version: "0.4.0"
  arksaw-docs-sha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
```

The hash is of the file as installed, without those lines. From it the CLI tells:

- **current**: the file is unchanged and matches the kit's version;
- **outdated**: unchanged, but the kit now ships different content (`check` prints a notice);
- **modified locally**: someone edited the file, so `install` and `remove` leave it alone unless given `--force`;
- **not from the kit**: no such entries; the CLI never removes it.

Nothing else is written into `.claude/skills/`.
