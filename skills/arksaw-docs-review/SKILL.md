---
name: arksaw-docs-review
description: Review changes to an Arksaw project's docs or updates before they merge, against a checklist (clean check, summaries, alt text and captions, current-design-only writing, section templates, links, drafts, large media, terminology), and report findings. Use when asked to review a docs pull request, proofread or audit documentation, or check docs are ready to publish.
---

# Reviewing Arksaw docs before a merge

The project's own AGENTS.md or CLAUDE.md wins wherever it disagrees with this skill.

Before you finish, run `npx arksaw-docs check` and make sure every diagnostic is fixed or reported.

## Scope

Review the changed files (`git diff --name-only origin/main...HEAD -- arksaw.yaml docs updates`), and read enough of the pages they link to and from to judge them.

## Checklist

1. **`npx arksaw-docs check` is clean**: no errors and no warnings.
2. **Every page has a real summary**: front matter `summary`, one sentence that says what the page answers. Not a restatement of the title, not "This page describes...".
3. **Every image and video has alt text and a caption.** Alt describes the picture; the caption says why it is there. Both make sense to a reader who sees the image alone (the site shows them in its asset viewer). Figures sit in their own paragraph, so the caption shows.
4. **Pages describe the current design only.** Flag superseded designs, "previously", "we changed X to Y", version histories and dated asides in docs pages; the fix is to rewrite in place. (Updates are the exception: they are dated news.)
5. **Headings fit the section's template** (`_section.yaml` `schema:` or `page:`; `check` enforces required ones, you judge the content under them).
6. **Links go to the most specific heading** that answers the question, not just the top of a long page. Link text says where it goes.
7. **No draft left by accident**: any `draft: true` is intended.
8. **No large media committed**: videos and big files are `.ref` pointers made with `npx arksaw-docs media push`; photos are downscaled (a few hundred kilobytes). `git diff --stat` shows file sizes.
9. **Terms are defined once**, where first needed or on a terms page, and used consistently; acronyms are expanded once.
10. **New pages are in the right section** and have `nav_order` where the section is ordered.
11. **Explanations are shown, not only told.** A page on how something works or how to use it has a screenshot, a diagram or a worked example beside the text; calculations and rules have a worked example and their edge cases; command-line output is text, not an image.
12. **Screenshots are safe and repeatable**: demo data only (no real personal, customer or financial data, credentials or internal hostnames), captured by a script in the repository, one consistent viewport and theme.
13. **Diagrams and API references are the right kind and render.** Flows that change with the code are Mermaid, not screenshots of a whiteboard; API endpoints come from an `::openapi` reference, not hand-written tables. Open each changed Mermaid diagram in `npx arksaw-docs serve` in light and dark (`check` does not parse Mermaid). Media file names say what they show, and no file was renamed without need: a rename starts a new history on the site.
14. **Nothing internal is published.** Read the text, code blocks, pasted output, diagrams and screenshots for: secrets, tokens and `.env` values; private IP addresses, internal hostnames, cluster, node and registry names; names of or links to private repositories, internal wikis, tickets and chat; real emails, people and customer data. Any one of these is a blocking finding, even in a private repository, because the published site is public.

## Report

List findings by file and line, most important first, each with the fix:

```
docs/research/battery-sag.md:12  Caption repeats the alt text; say what the dip at 40 s shows.
docs/apps/dashboard.md:30        "Previously the panel showed..." describes an old design; rewrite as current.
```

Say "No findings" when there are none, and state that `check` was clean.

## Reference

The rules behind the checklist are in the docs-kit repository (`Arksaw/arksaw-docs-kit`) under `docs/format/`, published at https://projects.arksaw.com/projects/docs-kit/docs/format once the kit's own docs are published. The repository copy always exists.
