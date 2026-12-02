---
name: arksaw-docs-media
description: Add photos, renders, videos, galleries or SVG diagrams to an Arksaw project's docs or updates, with alt text and captions, and keep large media out of git with arksaw-docs media push. Use when a docs page needs an image, a figure, a video, a diagram that follows light and dark themes, or when check reports media, svg or bundle size problems.
---

# Images, video and diagrams in Arksaw docs

The project's own AGENTS.md or CLAUDE.md wins wherever it disagrees with this skill.

Before you finish, run `npx arksaw-docs check` and fix every diagnostic it prints, warnings included.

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

Reference an SVG with image syntax; it is inlined into the page, not linked:

```markdown
![Data flow from the radio to the PC](../diagrams/architecture.svg "Sticks go out through the radio; video and telemetry come back")
```

To follow light and dark themes, define colours as CSS custom properties on the root class and redefine them in a dark media query:

```xml
<svg class="arch" viewBox="0 0 1200 600" xmlns="http://www.w3.org/2000/svg">
  <style>
    .arch { --text: #1c2330; --line: #4a5463; }
    @media (prefers-color-scheme: dark) { .arch { --text: #e6eaf0; --line: #a5afbd; } }
    .arch-label { fill: var(--text); }
  </style>
</svg>
```

The sanitiser removes scripts, `foreignObject`, animation, links, external images and fonts, event handlers, any `href` or `url()` that is not `#id`, CSS that moves things (position, margins, offsets, overflow, z-index), sizing and styling on the root `<svg>` (`width`, `height`, `style`, `transform`), selectors starting with a combinator, and CSS functions outside a short allowlist. `check` names what it removed (`svg.sanitized`); a diagram drawn as plain shapes, text and markers loses nothing. Keep the `viewBox`; CSS sizes the diagram.

## Reference

Documented in the docs-kit repository (`Arksaw/arksaw-docs-kit`) at `docs/format/media.md`, published at https://projects.arksaw.com/projects/docs-kit/docs/format/media once the kit's own docs are published. The repository copy always exists.
