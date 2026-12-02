---
nav_order: 4
summary: Images, SVG diagrams and videos, and the pointer files that keep large media out of git.
---

# Media and pointer files

Pages show three kinds of media, all referenced by a path relative to the page. Media must be files inside the docs or updates folder: remote images (`media.external`), files elsewhere in the repository (`media.outside`), and files in a folder whose name starts with `.` or in `node_modules`, or whose own name starts with `.` (`path.unpublished`, since the bundle never carries them) are errors, as is a missing file (`media.missing`).

## Images

```markdown
![Alt text for screen readers](images/ft-001/path-floor-plan.jpg "Caption under the image")
```

An image alone in its paragraph with a title becomes a figure with that caption. Without a title, or in the middle of text, it is a plain image. Every image needs alt text; `check` warns when it is empty (`media.alt`). The site also keeps each image's alt text and caption from every page that shows it, for its media viewer.

Supported types are `.jpg`, `.jpeg`, `.png`, `.gif`, `.webp` and `.avif`. Anything else is an error (`media.unsupported`). Keep photos next to the page that shows them, in `images/<page>/`, downscaled to a few hundred kilobytes. The site makes the smaller renditions itself.

## SVG diagrams

```markdown
![Alt text](../diagrams/architecture.svg "System architecture")
```

An SVG referenced with image syntax is inlined into the page rather than linked, so it can follow the page's theme. To make a diagram follow light and dark, define its colours as CSS custom properties on its root class, with a `@media (prefers-color-scheme: dark)` block that redefines them:

```xml
<svg class="arch" viewBox="0 0 1200 600" xmlns="http://www.w3.org/2000/svg">
  <style>
    .arch { --text: #1c2330; --line: #4a5463; }
    @media (prefers-color-scheme: dark) {
      .arch { --text: #e6eaf0; --line: #a5afbd; }
    }
    .arch-label { fill: var(--text); }
  </style>
  ...
</svg>
```

The compiler copies each dark rule so it also applies under `:root[data-theme="dark"]`, and limits it to `:root:not([data-theme="light"])` inside the media query, so the diagram follows a theme toggle on the host page as well as the system setting.

Diagrams are sanitised strictly, because they are inlined into pages on the same origin as the site's admin area. Only drawing elements and attributes survive. Removed: scripts, `foreignObject`, animation elements, links, external images, event handlers, and every reference outside the file (`href` other than `#id`, `url()` other than `url(#id)`, `@import`, fonts). CSS values may only use a fixed set of functions (`var`, `calc`, colour functions, transforms, `url(#id)` and a few more). CSS that could move anything outside the figure is removed everywhere: positioning, offsets, margins, padding, overflow, `z-index`. The root `<svg>` keeps only its `viewBox`, `class`, `id` and paint and text attributes (no `style`, `width`, `height`, `overflow`, `transform`), and rules that can match it may set only custom properties and paint and text properties. Every selector in the diagram's `<style>` is scoped to the diagram (selectors that start with a combinator, nested rules, and rules inside `style` attributes are removed), and every id gets a unique prefix. Diagrams nested more than 200 elements deep or with more than 20,000 nodes are rejected (`svg.invalid`). As a second line of defence, `contentCss` makes the diagram's figure clip its content. When something is removed, `check` says what (`svg.sanitized`); a plain diagram from a drawing tool or a hand-written one loses nothing.

## Videos

Videos use the [::video directive](directives.md#videos-video). They are almost always too large for the repository, so they are stored on the site and committed as a pointer.

## Pointer files

`arksaw-docs media push <file>` uploads a file to the site and writes `<file>.ref` beside it:

```yaml
asset: 7c1e4b0a-0000-4000-8000-000000000000   # the site's media asset id
sha256: "2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae"
bytes: 48211034
kind: video                                    # video or image
filename: ft-001-video-lock.mp4
```

It also adds the original to `.gitignore`. Commit the pointer; pages keep referencing the plain path (`media/ft-001-video-lock.mp4`). When the compiler finds no file at a path but finds a `.ref` beside it, it uses the pointer. When both are there (on the machine that uploaded it), the pointer wins and the original stays out of the published bundle; the local preview plays the original. On a machine without the original, the preview shows a placeholder saying the file is stored on projects.arksaw.com.

A pointer whose fields are malformed, or whose `kind` does not match how a page uses it, is a `pointer.invalid` error reported against the `.ref` file.

## Size limits

No file in the published bundle may be larger than 25 MB, and the bundle as a whole no larger than 250 MB. A referenced media file over 25 MB is a `media.too_large` error; any other file over the limit is `bundle.file_too_large`. Both say to use `media push`.
