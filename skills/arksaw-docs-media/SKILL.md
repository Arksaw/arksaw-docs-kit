---
name: arksaw-docs-media
description: Add photos, screenshots, videos, galleries, SVG or Mermaid diagrams and OpenAPI references to an Arksaw project's docs or updates, with alt text and captions, and keep large media out of git with arksaw-docs media push. Use when a docs page needs an image, a figure, a video, a diagram, an API reference, or when check reports media, svg, mermaid, openapi, asset slug or bundle size problems.
---

# Images, video, diagrams and API references in Arksaw docs

The project's own AGENTS.md or CLAUDE.md wins wherever it disagrees with this skill.

Before you finish, run `npx arksaw-docs check` and fix every diagnostic it prints, warnings included.

## Which kind of figure

| To show | Use | Why |
|---|---|---|
| What something looks like: a UI, a device, a result | **Screenshot or photo** (`.png`, `.jpg`) | Only pixels show the real thing. Goes stale when the UI changes, so script the capture. |
| A structure you design: architecture, layout, a custom chart | **SVG diagram** (`.svg`) | Full control over the drawing; inlined and themed. Costs time to draw and to edit. |
| Boxes and arrows that change with the code: a flow, a sequence, states, a timeline | **Mermaid** (`.mmd` or a fenced block) | Text, so it diffs and is edited in the same commit as the code. The layout is Mermaid's. |
| An HTTP API | **OpenAPI** (`::openapi`) | One generated reference: every operation, parameter, body, response and schema. Never hand-write endpoint tables. |
| Motion, a test flight | **Video** (`::video`, pushed with `media push`) | Too large for git. |

## Slugs: the name is the identity

Every image, video, diagram, Mermaid diagram and OpenAPI document has a **slug**, made from its file name: accents removed, lower case, each run of other characters replaced by one hyphen (`Payoff Chart.png` is `payoff-chart`, `Résumé.png` is `resume`). A fenced Mermaid block uses its `id`. The site keeps a history of each item by slug.

- Slugs must be **unique per kind** across the whole project, folders included: `a/logo.png` and `b/logo.png` are an error (`asset.slug.duplicate`, reported on both). An image and a diagram may share a slug.
- A name with no letters or digits, or with letters that have no a-z form (`日本.png`, `straße.png`), is an error (`asset.slug.invalid`): name media files with a-z, 0-9 and hyphens.
- **Changing a file and keeping its name** records a new version of the same item. **Moving** it to another folder keeps its history. **Renaming** it starts a new item with a fresh history, and the old one is shown as orphaned. Rename only when it really is a different figure.
- Name files for what they show (`transfers-matched-pair.png`, `sync-flow.mmd`), not `screenshot-3.png` or `diagram.svg`: those collide and say nothing.

## Alt text and captions

Write both for every image and video. The site keeps them for its asset viewer, where a reader sees the image on its own, away from the page:

- **Alt text** describes what the picture shows, for someone who cannot see it.
- **The caption** says why the picture is there: what to notice, what it shows about the subject.

```markdown
![The quad from above, nose up, with the antenna bent back over the battery](images/f411-quad/top.jpg "From above: the antenna clears the props")
```

The quoted title is the caption. An image alone in its paragraph with a caption becomes a figure. An image inside a sentence shows **no** caption, so put figures in their own paragraph.

## Photos and renders

- Put them beside the page that shows them: `docs/<section>/images/<page-slug>/<name>.jpg`.
- Downscale before committing: about 1600 px on the long side and a few hundred kilobytes (JPEG for photos, PNG for screenshots and line art). The site makes smaller renditions itself.
- Types: `.jpg`, `.jpeg`, `.png`, `.gif`, `.webp`, `.avif`. Remote images are errors; so are files outside the docs and updates folders, or in hidden folders.

## Screenshots

- **Demo data only.** The docs are public. Capture from a build running seeded or demo data; never show real personal, customer or financial data, account numbers, emails, tokens or internal hostnames. If the project has no demo data, make some before taking screenshots.
- **Script the capture** (for example with Playwright) and keep the script in the repository, so every screenshot can be regenerated when the UI changes. A screenshot that cannot be regenerated goes stale unnoticed.
- **Consistent frame:** one viewport for the whole doc set (1440 by 900 is a good desktop default; add a phone size only for pages about small screens), one theme, 2x pixel density, then downscale to about 1600 px wide. PNG.
- **Crop to the subject.** Show the panel, table or dialog the text is about, not the whole window, unless the page is an overview.
- **Name files for what they show:** `transfers-matched-pair.png`, not `screenshot-3.png`.
- **Do not draw on the pixels.** Say what to notice in the caption; if a callout is needed, crop tighter or follow the figure with a short numbered list.
- A sequence of states (before, during, after) is a gallery, one caption per step.

Several related images go in a gallery, one per line, each with its own alt and caption; the gallery's caption is for the set:

```markdown
:::gallery{caption="The F411 quad from four sides"}
![Front, camera tilted up about 20 degrees](images/f411/front.jpg "Front")
![Underside with the 1S battery strapped on](images/f411/under.jpg "Underside")
:::
```

## Video, and anything large

Videos (and any file over a few megabytes) do not go in git. Upload them to the site from a machine with a CLI login:

```sh
npx arksaw-docs login                                  # once a day
npx arksaw-docs media push docs/flight-tests/media/ft-007-hover.mp4
```

This uploads the file (resuming if interrupted), writes `ft-007-hover.mp4.ref` beside it, and adds the original to `.gitignore`. Commit the `.ref`, never the original. The page keeps the plain path:

```markdown
::video{src="media/ft-007-hover.mp4" caption="The handover: the PC holds the hover for 4 s" alt="Side view of the quad hovering at 1 m"}
```

A `.ref` file is a small YAML pointer (asset id, sha256, size, kind, file name). No file in a publish may exceed 25 MB; `check` reports any that does with the command to fix it.

## SVG diagrams

Reference an SVG with image syntax; it is inlined into the page, not linked. Write alt text and a caption as for images:

```markdown
![Data flow from the radio to the PC](../diagrams/architecture.svg "Sticks go out through the radio; video and telemetry come back")
```

To follow light and dark themes, define colours as CSS custom properties on the root class and redefine them in a dark media query:

```xml
<svg class="arch" viewBox="0 0 1200 600" xmlns="http://www.w3.org/2000/svg">
  <style>
    .arch { --text: #1c2330; --line: #4a5463; }
    @media (prefers-color-scheme: dark) { .arch { --text: #e6eaf0; --line: #a5afbd; } }
    .arch .label { fill: var(--text); }
    .arch > .links path { stroke: var(--line); }
  </style>
</svg>
```

Selectors may start with the root's class or `svg` followed by a space or `>` (`.arch .label`, `svg > g`); the compiler keeps them matching after inlining. A selector that starts with the root and continues with `+` or `~` would reach outside the diagram and is not applied there. Check a diagram in `npx arksaw-docs serve` in both themes (the moon button) before committing.

The sanitiser removes scripts, `foreignObject`, animation, links, external images and fonts, event handlers, any `href` or `url()` that is not `#id`, CSS that moves things (position, margins, offsets, overflow, z-index), sizing and styling on the root `<svg>` (`width`, `height`, `style`, `transform`), selectors starting with a combinator, and CSS functions outside a short allowlist. `check` names what it removed (`svg.sanitized`); a diagram drawn as plain shapes, text and markers loses nothing. Keep the `viewBox`; CSS sizes the diagram.

## Mermaid diagrams

For flows, sequences, state machines, entity relations, timelines and Gantt charts that are easier to keep as text. Put the source in a `.mmd` file and reference it like an image:

```markdown
![A sync, from the bank's webhook to the stored transactions](diagrams/sync-flow.mmd "One sync, start to finish")
```

or write it in the page, as a fenced block whose `id` is its slug (required: lower-case letters, digits and hyphens, unique among the project's Mermaid diagrams):

````markdown
```mermaid {id="sync-flow" alt="How a sync runs" caption="One sync, start to finish"}
flowchart LR
  bank --> api --> store
```
````

- Use a `.mmd` file when the diagram is shown on more than one page or is long; a fenced block when it belongs to one page.
- A Mermaid figure goes in its own paragraph; inside a sentence it is an error (`mermaid.inline`).
- The site draws it in the reader's browser, with the page's light or dark colours: do not set colours, themes or `%%{init}%%` in the source. Without scripts the reader sees the source, so keep node names readable.
- Supported types: flowchart, sequence, class, state, entity relationship, Gantt, pie, mindmap, git graph, user journey, timeline, architecture (built-in icons only), block, quadrant, XY chart, Sankey, requirement, C4, packet, kanban, radar, treemap, Venn, Ishikawa, and KaTeX maths in labels (`$$x^2$$`).
- Not supported, by design: links (`click`, `link`/`links` in sequence diagrams, links in labels are removed), images (image shapes `img@{...}` make the diagram fail; use a screenshot or an SVG), HTML in labels beyond bold, italic, line breaks and code, icon packs other than the built-in ones, animation (animated edges are drawn still), and `%%{init}%%` changes to the theme or security settings. Styling with `classDef` and `style` works for colours, strokes and text, not for images or CSS variables. Mermaid refuses sources over 50,000 characters (`mermaid.too_large`).
- `check` does not validate Mermaid syntax. Look at every diagram in `npx arksaw-docs serve`: a diagram that does not parse shows its source and an error there and on the site.

## OpenAPI references

Generate the API's OpenAPI 3.0 or 3.1 document (YAML or JSON) and show it on a page of its own:

```markdown
# API reference

::openapi{src="api/openapi.yaml" caption="The sync API, generated from the server"}
```

- The page gets one `##` section per tag and one `###` per operation (an operation with several tags appears under each); links like `[create a flight](api.md#createflight)` use the `operationId`, lower-cased. Do not repeat endpoint details elsewhere; link to them. At most five references per page.
- One file: `$ref`s must point inside the document (`#/components/...`). Bundle a split specification into one file first (`redocly bundle`, `swagger-cli bundle`). External references are `openapi.ref.unresolved`; Swagger 2.0 is `openapi.version` (convert it to OpenAPI 3).
- Generate it, do not hand-edit it: commit the generated file, or generate it in CI before `check` (see the `arksaw-docs-ci` skill). Keep its name stable (`openapi.yaml`): the name is its slug and its history.
- Descriptions in the document are CommonMark, more limited than pages: raw HTML shows as text, only absolute `https://`, `http://` and `mailto:` links work (relative links keep their text but lose the link), images and directives are dropped, and headings become bold paragraphs. Anything the reference cannot show (some schema keywords, `encoding`) is reported by `check` as `openapi.unsupported`.

## Reference

Documented in the docs-kit repository (`Arksaw/arksaw-docs-kit`) at `docs/format/media.md`, published at https://projects.arksaw.com/projects/docs-kit/docs/format/media once the kit's own docs are published. The repository copy always exists.
