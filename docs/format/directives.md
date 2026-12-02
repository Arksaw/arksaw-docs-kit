---
nav_order: 3
summary: The three directives, ::toc, ::video and :::gallery, and their syntax.
---

# Directives

Directives add what plain Markdown cannot express. They use the generic directive syntax:

- A **leaf directive** is one line on its own: two colons, a name, and an optional attribute list in braces. `::name{key="value" other="value"}`
- A **container directive** opens with three colons and closes with a line holding only `:::`. Its content is Markdown.

Attribute values are quoted with `"` or `'`; inside them, `\"` is a quote. Values without spaces may go unquoted. An unknown directive, an unknown attribute or a missing closing line is an error.

On GitHub, directives show as plain lines of text, which keeps the source readable there.

## Section contents: ::toc

```markdown
# Research

::toc
```

`::toc` becomes the list of the section's pages and subsections, in sidebar order, each linked with its title and summary. It works only in a section's `index.md` (and in the docs home, where it lists the whole docs). It replaces the old `<!-- toc -->` comment. Never write that list by hand.

## Videos: ::video

```markdown
::video{src="media/ft-001-video-lock.mp4" caption="Video lock, 61 s." alt="Side-by-side capture and 3D view"}
```

| Attribute | Required | Meaning |
| --- | --- | --- |
| `src` | yes | The video, relative to the page: `.mp4`, `.m4v`, `.webm` or `.mov`. Usually a [pointer](media.md#pointer-files), since videos are too large for the repository. |
| `caption` | no | Text under the video. |
| `alt` | no | An accessible name for the video. |

## Galleries: :::gallery

```markdown
:::gallery{caption="The F411 quad from four sides"}
![Front, with the camera](images/f411/front.jpg "Front")
![From above](images/f411/top.jpg "Top")
![From behind](images/f411/rear.jpg)
:::
```

A gallery lays its images out in a grid. It holds only images, one per line, each with its own optional caption; `caption` on the directive goes under the whole gallery.

## Image syntax, not a directive

Images and SVG diagrams use ordinary Markdown image syntax, with the title as the caption. See [media](media.md).
