# Contract between docs-kit and arksaw-site

This file is the interface between two codebases built in parallel:

- **docs-kit** (`Arksaw/arksaw-docs-kit`, package `@arksaw/docs-kit`, binary `arksaw-docs`): the
  compiler, CLI and shared GitHub action.
- **arksaw-site** (`Arksaw/arksaw-docs`): receives published bundles, compiles them with docs-kit
  as a library, stores builds, serves pages and media.

Anything not specified here is the owning side's decision. If something here turns out to be
wrong or unworkable, do not silently diverge: implement the closest workable thing and report
the exact difference.

## 1. Flow

1. A project repo holds `arksaw.yaml`, a docs folder and an updates folder.
2. `arksaw-docs check` validates it. `arksaw-docs publish` packs a bundle and uploads it to the
   site, from GitHub Actions (GitHub OIDC token) or from a developer machine (CLI login token).
3. The site authenticates the request, stores the bundle, compiles it with docs-kit, ingests the
   bundle's images into its media pipeline, waits until every asset is ready, then makes the
   build live. A failed build never replaces the live one.
4. Large media (video) is never in the repo or bundle. `arksaw-docs media push <file>` uploads it
   from a developer machine and writes a pointer file that is committed.
5. Every media item has a slug, unique per project and kind. The site keeps each item's versions
   as it changes from one live build to the next (section 8).

## 2. Project source layout

```
arksaw.yaml
docs/                     # folder name configurable in the manifest
  index.md                # project docs home
  _section.yaml           # optional at any folder level
  <section>/index.md, *.md, images/..., media/*.ref
  diagrams/*.svg, diagrams/*.mmd
  api/openapi.yaml
updates/                  # folder name configurable
  YYYY-MM-DD-<slug>.md
```

### Manifest: `arksaw.yaml`

```yaml
arksaw: 1                      # format version, required
project:
  slug: marionette-fpv         # required, ^[a-z0-9]+(-[a-z0-9]+)*$
  name: Marionette             # required
  description: One line.       # required, plain text
  started: 2026-11-22          # required, ISO date
  tags: [fpv, robotics]        # optional, lowercase slugs
docs: docs                     # optional, default "docs"
updates: updates               # optional, default "updates"
```

The manifest is authoritative for name, description, started and tags on the site.

`docs` and `updates` are relative folders inside the project, not hidden and not in
`node_modules`. Nothing is read through a symbolic link: a docs or updates folder that is one, or
is reached through one (`docs: a/guide` with `a` a link), is the error `bundle.link` and is not
compiled, previewed or published; a media, diagram, Mermaid, OpenAPI or pointer file that is one,
or is reached through one, is the error `media.link`. Besides, every folder read must resolve
(`realpath`) to a place inside the real project folder. This holds for `compileProject`, `check`,
`publish`, `build` and `serve` alike.

### Pages

CommonMark plus YAML front matter plus directives. Raw HTML is disabled. Front matter keys the
contract knows: `summary` (string), `nav_order` (number), `date` (ISO date), `draft` (boolean),
`tags` (string list, updates only). Section schemas may require more. The page title is the
first `# heading`. Pages with `draft: true` are left out of a compile unless drafts are asked for.

Updates are named `YYYY-MM-DD-<slug>.md`; the date comes from the filename unless front matter
`date` overrides it; the update slug is `<slug>`.

### Pointer files

`<file>.ref` next to where `<file>` would be, YAML:

```yaml
asset: 7c1e4b0a-0000-4000-8000-000000000000   # site media asset id (uuid)
sha256: <64 hex>                               # of the original file
bytes: 48211034
kind: video                                    # video | image
filename: ft-001-video-lock.mp4
```

Pages reference the plain path (`media/ft-001-video-lock.mp4`). The compiler resolves a path that
has no file but has a `.ref` to the pointer.

### Media kinds

| Kind | Source | Written in a page as | Rendered |
|---|---|---|---|
| `image` | `.jpg .jpeg .png .gif .webp .avif`, or a pointer | `![alt](path "caption")` | by the host, from its renditions |
| `video` | `.mp4 .m4v .webm .mov`, normally a pointer | `::video{src alt caption}` | by the host |
| `diagram` | `.svg` | `![alt](path.svg "caption")` | sanitised and inlined by the compiler |
| `mermaid` | `.mmd`, or a fenced block | `![alt](path.mmd "caption")`, or a fenced block (below) | in the browser, by the host |
| `openapi` | `.yaml .yml .json` holding an OpenAPI 3.0 or 3.1 document | `::openapi{src="api/openapi.yaml"}` | to static HTML by the compiler |

A Mermaid diagram written in the page is a fenced block whose info string carries its id:

````markdown
```mermaid {id="sync-flow" alt="How a sync runs" caption="One sync, start to finish"}
flowchart LR
  bank --> api
```
````

`id` is required on a fenced block, because the block has no file name to take a slug from
(`mermaid.id` when it is missing). `alt` and `caption` are optional, as for images. A Mermaid
image must be alone in its paragraph (`mermaid.inline` otherwise). A fenced `mermaid` block
without attributes, or with them but no space after `mermaid`, is an error (`mermaid.id`,
`directive.syntax`) and stays a code block. A source over 50,000 characters, which Mermaid
refuses to draw, is `mermaid.too_large`.

Diagrams carry no links and no images: in the browser, `click` links and callbacks, links in
labels, sequence-diagram `link`/`links` menus and image shapes are removed or refused (section 4).

`check` does not validate Mermaid syntax: Mermaid is ESM-only, needs a browser DOM and is several
megabytes, so it cannot run in the compiler (which loads from CommonJS and runs in the site's
server process) cheaply or reliably. A diagram that does not parse is reported where it is drawn:
the reader, and the author in `arksaw-docs serve`, see its source with a short error.

`::openapi` takes `src` (required) and `caption` (optional). The compiler reads only the one
file: `$ref`s inside the document (`#/…`) are followed, references to other files or URLs are
an error. Swagger 2.0 documents are an error that says to convert to OpenAPI 3. A `$ref` inside
data (`example`, `default`, `const`, `enum`, an Example Object's `value`) is data, not a
reference. A page shows at most five OpenAPI references (`openapi.too_many`).

Diagrams, Mermaid files and OpenAPI documents may be at most 5 MB (`media.too_large`); SVG
diagrams keep their own 1 MB limit (`svg.invalid`).

### Asset slugs

Every asset has a slug: the file name without its extension, with accents removed (Unicode NFKD,
combining marks dropped), lower-cased, with each run of characters outside `[a-z0-9]` replaced by
one hyphen and leading and trailing hyphens removed (`Payoff Chart.png` is `payoff-chart`,
`Résumé.png` is `resume`). A name with letters or digits that have no `a-z`/`0-9` form
(`日本.png`, `straße.png`) is `asset.slug.invalid`: the author renames the file. The library
exports this rule as `assetSlug` (section 3): folders in its argument are ignored, it returns
`null` where the compiler reports `asset.slug.invalid`, and an id passed to it is valid only if it
comes back unchanged. A pointer file uses the name of the file it stands for.
A fenced Mermaid block uses its `id`, which must already be in that form.

Within one project, a slug is unique per kind. Two different source files of the same kind with
the same slug are an error (`asset.slug.duplicate`, reported on both files), even when their
content is identical; so is a name that gives an empty slug, or a fenced block `id` that is not
in slug form (`asset.slug.invalid`). Two files with identical content and different slugs are two
assets with the same `sha256`. The same file referenced from several pages is one
asset with several usages. An image and a diagram may share a slug.

The slug is the item's identity over time: change the file's content and keep its name, and the
site records a new version of the same item. Moving a file to another folder keeps the slug;
renaming it makes a new item.

## 3. Library API (docs-kit exports, arksaw-site imports)

docs-kit must be loadable from a CommonJS NestJS app (`require('@arksaw/docs-kit')`) and from ESM,
with type declarations. The package has two more entry points: `@arksaw/docs-kit/mermaid.js` (the
browser script of section 4) and `@arksaw/docs-kit/client` (the browser-safe read client of
section 9, which imports nothing from this library).

```ts
export function compileProject(root: string, options?: CompileOptions): Promise<Build>;
export function renderHtml(html: string, resolver: Resolver): string;
export const contentCss: string;          // CSS for article content and components
export const FORMAT_VERSION: 2;           // of Build; the manifest's `arksaw: 1` is unchanged
export function assetSlug(fileNameOrId: string): string | null;   // section 2, "Asset slugs"; null
                                                       // when no slug can be made from it
export function sanitizeSvg(source: string): string;   // the standalone, safe form of a diagram;
                                                       // throws when the source is not a usable SVG
export const clientAssets: { mermaid: string };        // absolute path of a browser script, section 4:
                                                       // dist/browser/mermaid.js in the package, also
                                                       // exported as @arksaw/docs-kit/mermaid.js

export interface CompileOptions {
  includeDrafts?: boolean;                // default false
}

export interface Build {
  formatVersion: 2;
  ok: boolean;                            // true when there is no error-severity diagnostic
  manifest: Manifest;                     // parsed arksaw.yaml (see section 2)
  pages: DocPage[];
  nav: NavSection;                        // root section
  order: string[];                        // page paths in reading order (for previous/next)
  updates: Update[];                      // newest first
  assets: AssetRef[];                     // every media file any page or update references
  diagnostics: Diagnostic[];
}

export interface DocPage {
  path: string;                           // URL path below the docs root, "" for the docs home,
                                          // e.g. "research/vision-performance", "research" for
                                          // research/index.md. No extension, no leading slash.
  sourcePath: string;                     // relative to the project root, e.g. "docs/research/x.md"
  title: string;
  summary: string;
  html: string;                           // placeholder HTML, see section 4
  headings: Heading[];                    // h2-h4, for the on-page contents; an OpenAPI
                                          // reference adds its tags and operations
  frontMatter: Record<string, unknown>;
  features: PageFeature[];                // what the host must load for this page
}

export type PageFeature = 'mermaid';

export interface Heading { level: 2 | 3 | 4; id: string; text: string }

export interface NavSection {
  title: string;
  path: string | null;                    // path of the section's index page, if it has one
  children: NavNode[];                    // already in display order
}
export type NavNode =
  | { type: 'page'; title: string; path: string }
  | ({ type: 'section' } & NavSection);

export interface Update {
  slug: string;
  sourcePath: string;
  title: string;
  date: string;                           // ISO date
  summary: string;
  tags: string[];
  html: string;                           // placeholder HTML
  headings: Heading[];
  features: PageFeature[];
}

export type AssetKind = 'image' | 'video' | 'diagram' | 'mermaid' | 'openapi';

export interface AssetRef {
  sha256: string;                         // identity of this content everywhere in the contract:
                                          // of the original file, or of `content` as UTF-8
  kind: AssetKind;
  slug: string;                           // identity of the item over time, unique per kind
  mimeType: string;                       // image/svg+xml, text/vnd.mermaid, application/yaml,
                                          // application/json for the new kinds
  bytes: number;
  sourcePath: string;                     // path a page would reference, relative to project root;
                                          // for a fenced Mermaid block, the page's own sourcePath
  inBundle: boolean;                      // true: the file is at sourcePath. false: a pointer, or
                                          // a fenced block (then `content` is set)
  assetId?: string;                       // set for a pointer (from the .ref file)
  content?: string;                       // mermaid only: the diagram source
  usages: AssetUsage[];                   // every place the asset is shown, in build order
}

// One appearance of an asset in a page or an update. The same asset used twice
// (on two pages, or twice on one) has two usages, each with its own text.
export interface AssetUsage {
  in: 'page' | 'update';
  path: string;                           // DocPage.path when in is "page", Update.slug when "update"
  alt: string;                            // plain text, "" when the source gives none
                                          // (always "" for openapi)
  caption: string;                        // plain text, "" when the source gives none
  index: number;                          // 0-based position among the media in that page or update
}

export interface Diagnostic {
  severity: 'error' | 'warning';
  code: string;                           // stable, e.g. "link.broken", "schema.heading.missing"
  message: string;
  file: string;                           // relative to the project root
  line?: number;
}
```

`compileProject` never throws for content problems; it returns diagnostics. It throws only for
I/O failures or a missing manifest file.

## 4. Placeholder HTML and `renderHtml`

Compiled HTML is independent of where it is hosted. It contains two kinds of placeholder, both
resolved by `renderHtml(html, resolver)`:

- Links to other pages: `<a href="page:<path>#<fragment>">`. `<path>` is a `DocPage.path`; links
  to updates use `update:<slug>`.
- Media: `<arksaw-media sha256="…" kind="image|video" slug="…" alt="…" caption="…"></arksaw-media>`.
  `renderHtml` turns `slug` into the `data-ak-asset` attribute below.

```ts
export interface Resolver {
  page(path: string): string;             // URL of a docs page, without fragment
  update(slug: string): string;           // URL of an update
  media(ref: { sha256: string; kind: 'image' | 'video' }): ResolvedMedia | null;
}

export interface ResolvedMedia {
  src: string;                            // default rendition
  width?: number;
  height?: number;
  sources?: { src: string; width: number }[];   // images: becomes srcset
  poster?: string;                        // videos
}
```

`renderHtml` produces the final figure, image and video markup, so the site and the local preview
render identically. A `null` from `media` renders a visible "missing media" marker. Everything in
`html` other than the placeholders is final and already safe to serve: no scripts, no event
handlers, no raw HTML from the source.

The resolver is asked only about images and videos. The other three kinds are final in `html`:

- **Diagrams** are sanitised and inlined by the compiler, as before
  (`<figure class="ak-figure ak-diagram">`, or `<span class="ak-diagram ak-diagram-inline">`
  inside a paragraph). They are now also assets: the host stores the file and publishes
  `sanitizeSvg(original)` as its public form, never the original. `sanitizeSvg` returns a
  complete SVG document (namespace, and the original `width` and `height` when they are plain
  lengths).
- **Mermaid** is emitted as
  `<figure class="ak-figure ak-mermaid" data-ak-asset="mermaid/<slug>" data-ak-alt="…"><pre
  class="ak-mermaid-source">…escaped source…</pre><figcaption>…</figcaption></figure>`
  (`data-ak-alt` and the caption only when given). A page that has one lists `mermaid` in
  `features`. For such a page the host serves `clientAssets.mermaid` from its own origin and
  includes it as a script (`<script src="…" defer>`; it also works when loaded late). The script
  is self-contained (it carries Mermaid 12.3.0; licences in `THIRD_PARTY_NOTICES.txt` beside
  it), hides each source block and draws the diagram after it in
  `<div class="ak-mermaid-diagram">`, with `role="img"` and an `aria-label` of the alt text (else
  the caption, else "Diagram"). It takes its colours from the `--ak-*` properties where the
  figure is, and redraws when the theme changes (`prefers-color-scheme`, and `data-theme`,
  `class` or `style` changing on `<html>` or `<body>`). Figures added to the page later (a
  client-side navigation) are drawn automatically; `window.arksawMermaid.run()` forces a pass.
  Loading the script twice is harmless. On failure the source stays visible after a
  `<p class="ak-mermaid-error" role="status">` with a short message. Without scripts the reader
  sees the source.

  How it is kept safe: Mermaid runs only inside a hidden, sandboxed `srcdoc` frame the script
  adds to the page (`<iframe sandbox="allow-scripts" title="Mermaid renderer"
  aria-hidden="true">`: an opaque origin that cannot reach the page, its DOM or its cookies),
  which loads the same script, has a policy of its own (`default-src 'none'`), and exchanges
  source and drawings with the page only over a `MessageChannel` handed over once. Mermaid runs
  there in strict mode, its label sanitiser limited to text formatting, drawing SVG and MathML,
  and its security settings locked against `%%{init}%%` directives; the host page's own objects
  are never changed. The drawing comes back as markup and is rebuilt in the host page from
  allowlists: drawing elements and attributes only (SVG, text formatting in labels, MathML
  without `annotation-xml`, `maction` or `mglyph`; no links, forms, images, media or other
  loading elements; `title` and `desc` as text); every id prefixed with the drawing's own id
  (`ak-mermaid-<token>-<n>`) and every class with `akm-` (so `node` is `akm-node`), so neither
  the host's CSS nor its scripts can act on them; `data-*` attributes only `data-look`,
  `data-color-id`, `data-et` and `data-edge`; CSS only in rules scoped to the drawing's root,
  only from a list of properties (paint, text, and the box of HTML labels), with no custom
  properties and no value that holds a backslash, `var(`, `url(`, `image-set(`, `image(`,
  `cross-fade(`, `src(`, `element(`, `paint(` or `attr(`; the root itself takes only paint and
  text properties and `max-width`. The drawing's container has `contain: paint` and
  `isolation: isolate` (contentCss), so nothing in it paints outside its box. Animations
  (`@keyframes`, animated edges) are dropped: drawings are static. A diagram causes no request of
  any kind, same-origin included, with or without a content security policy.

  Supported diagram types, each checked in a browser test for its text and shapes: flowchart,
  sequence, class, state, entity relationship, Gantt, pie, mindmap, git graph, user journey,
  timeline, architecture (built-in icons), block, quadrant, XY chart, Sankey, requirement, C4,
  packet, kanban, radar, treemap, Venn, Ishikawa, and KaTeX maths in labels. A diagram Mermaid
  cannot draw (a syntax error, an unknown or plugin-only type, an image shape) fails visibly:
  the source with a short error.
- **OpenAPI** references are static HTML: one `h2` per tag, one `h3` per operation (method, path,
  summary), then parameters, request body, responses and schemas, with examples as code blocks.
  There is no request console. A document that does not parse or validate is an error
  (`openapi.invalid`, `openapi.version`, `openapi.ref.unresolved`).

- **OpenAPI** markup: `<section class="ak-openapi" data-ak-asset="openapi/<slug>">`, then the
  caption as `<p class="ak-openapi-caption">` when given, then the reference. Operations are
  listed under each of their tags, in the order of the document's `tags` list and then of first
  use; untagged operations go under "Operations" (or "Other operations" when there are tagged
  ones). After them come "Webhooks" (3.1 `webhooks`) and "Schemas" (an `h2`, with an `h3` per
  `components.schemas` entry, which references to it link to). Heading ids are made unique on the
  page; an operation's id comes from its `operationId` (lower-cased, as heading ids are) or else
  from its method and path. Headings from the reference are not checked against section schemas.
  Callbacks and response links are listed with the operation. Anything the reference does not
  show (an unsupported schema keyword such as `contains`, a media type's `encoding`) is the
  warning `openapi.unsupported`, naming it; `x-` extensions are ignored. A reference stops at
  about 4 MB of HTML or 40,000 schema nodes and is drawn in part, with the warning
  `openapi.truncated`; a path that does not start with "/" is the warning `openapi.path`.
  Parameter tables have a visually hidden caption (class `ak-visually-hidden`) and examples are
  focusable (`tabindex="0"`) so they scroll from the keyboard.

A page or update whose HTML would exceed 10 MB is the error `page.too_large`, and its HTML is
empty; once a project's pages add up to 64 MB (or its OpenAPI references to 32 MB), the rest are
`project.too_large`. Each OpenAPI file is rendered once and reused on every page that shows it.

`Build.diagnostics` holds at most 100 diagnostics per file and 2,000 in all; a file with more
gets one `diagnostics.truncated` diagnostic counting the rest, an error when any of them was.

Every figure the compiler emits for an asset carries `data-ak-asset="<kind>/<slug>"`, so the host
can link it to the item's history: the diagram figure or inline span, the Mermaid figure, the
OpenAPI section, and (through `renderHtml`) the image or video figure, or the bare `<img>` or
missing-media marker when there is no figure.

### Content security policy

Measured in Chromium (Playwright) with the preview's pages served under the policy as a header,
across sixteen Mermaid diagram types (flowchart, sequence, class, state, ER, Gantt, pie, mindmap,
git graph, journey, timeline, architecture, block, quadrant, XY, Sankey, with KaTeX maths):

- **Mermaid needs only `script-src 'self'`** (the script served from the host's origin; the
  renderer frame loads the same URL). It works under `default-src 'self'`, under
  `default-src 'none'; script-src 'self'`, under the site's policy (`default-src 'self';
  script-src 'self'; script-src-attr 'none'; style-src 'self'; style-src-elem 'self'
  'unsafe-inline'; style-src-attr 'unsafe-inline'; img-src 'self' data:; media-src 'self';
  font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self';
  frame-ancestors 'none'`), and with `frame-src 'none'` or `child-src 'none'` (a `srcdoc` frame
  is not subject to them), with no policy violation. The sandboxed frame inherits the page's
  policy, so `script-src 'self'` still allows the script there.
- **Response headers for the script.** The frame fetches the script a second time, after the
  page has. The frame's origin is opaque, so that is a cross-site, no-cors request
  (`Sec-Fetch-Site: cross-site`); the browser's usual cookie rules still apply,
  so cookies marked `SameSite=None` are sent with it. No CORS headers are needed, but the script
  must **not** be served with `Cross-Origin-Resource-Policy: same-origin` or `same-site`
  (Helmet's default is `same-origin`): send none, or `cross-origin`, for this one file. A
  Fetch-Metadata (resource isolation) policy that rejects cross-site requests breaks it the same
  way, so exempt this one path from it. A page with `Cross-Origin-Embedder-Policy: require-corp`
  needs `cross-origin` on it. If the frame cannot load the script, every Mermaid figure fails
  visibly after 15 seconds with a message naming these headers; a drawing that takes longer than
  30 seconds fails with its own message. Either way the frame is discarded and the next
  `window.arksawMermaid.run()` (or the next figure added) starts a new one. It needs nothing in
  `style-src`, `style-src-elem`, `style-src-attr`, `img-src`, `font-src` or `connect-src`, and
  no `'unsafe-eval'` or `'unsafe-inline'`: Mermaid's CSS goes through CSSOM (constructed style
  sheets and `element.style`), which content security policies do not govern.
- It does **not** work with Trusted Types (`require-trusted-types-for 'script'`): the script
  assigns `srcdoc` and Mermaid assigns `innerHTML`.
- **Inlined SVG diagrams** are a different case: a diagram whose source has a `<style>` element
  needs `style-src-elem 'unsafe-inline'` (or the hash of each block), and one with `style`
  attributes needs `style-src-attr 'unsafe-inline'`. Their CSS is sanitised and scoped to the
  diagram by the compiler. Without it they render unstyled.
- `contentCss` and the OpenAPI reference need no inline styles.

### Styling

`contentCss` styles everything inside an element with class `ak-content` (the host wraps page
HTML in it). All class names are prefixed `ak-`. It reads these custom properties, which the host
defines for light and dark: `--ak-fg`, `--ak-bg`, `--ak-muted`, `--ak-border`, `--ak-accent`,
`--ak-code-bg`, `--ak-font-body`, `--ak-font-mono`. The host owns everything outside `ak-content`
(header, sidebar, pager, on-page contents).

## 5. Bundle

A gzip-compressed tar (`application/gzip`) whose root contains `arksaw.yaml`, the docs folder and
the updates folder, with paths relative to the project root. It contains no file larger than
25 MB, no media originals that have a pointer file, and no page or update whose front matter
says `draft: true` (the CLI leaves drafts out, so a draft never leaves its author's machine; the
site compiles without drafts either way). Total size limit 250 MB. The site must
reject absolute paths, `..` segments, links and anything that is not a regular file or directory.

The CLI packs only regular files from real folders inside the real project folder (section 2): a
symbolic link anywhere from the project root down to a file, the manifest included, is the error
`bundle.link` and nothing is uploaded.

## 6. HTTP API (arksaw-site serves, docs-kit calls)

Base path `/api/v1`. JSON unless stated. Errors are `{ "error": "<code>", "message": "…" }`.

### Authentication

`Authorization: Bearer <token>`. Two token types:

1. **GitHub Actions OIDC token** (a JWT). The site verifies the signature against
   `https://token.actions.githubusercontent.com/.well-known/jwks`, issuer
   `https://token.actions.githubusercontent.com`, and audience equal to the site's public URL
   (`SITE_URL`, e.g. `https://projects.arksaw.com`). It then requires a registered repository whose
   `owner/name` matches the `repository` claim and whose branch matches `ref`
   (`refs/heads/<branch>`). The first accepted publish pins the numeric `repository_id` claim on
   the registration; afterwards the id must match. Grants: publish for that repository's project
   only.
2. **CLI token**: opaque, prefix `arksaw_cli_`, issued by the device login below to an allowed
   admin. Grants: publish for any registered project, and media upload. Default lifetime 24 hours.

### CLI device login (modelled on RFC 8628)

- `POST /api/v1/cli/device` → `200 { device_code, user_code, verification_uri,
  verification_uri_complete, expires_in, interval }`. `verification_uri` is `<site>/admin/cli`.
- The signed-in admin opens `verification_uri_complete`, sees the code and approves or denies.
- `POST /api/v1/cli/token` with `{ device_code }` → `200 { access_token, token_type: "Bearer",
  expires_in }`, or `400` with `error` one of `authorization_pending`, `slow_down`,
  `access_denied`, `expired_token`.

The CLI stores the token in `~/.config/arksaw/credentials.json`, mode 0600, keyed by site URL.

### Publish

- `POST /api/v1/publish`, body: the bundle, `Content-Type: application/gzip`. Headers:
  `X-Arksaw-Commit` (full sha, required), `X-Arksaw-Ref` (optional, informational for CLI tokens).
  → `202 { buildId, statusUrl }`. The manifest slug must equal the registered project's slug.
  Errors: `401 unauthenticated`, `403 not_registered | wrong_branch | slug_mismatch |
  untrusted_event`, `413 too_large`, `422 invalid_bundle`, `503 busy` (retry later).
  A GitHub token must come from a `push` or `workflow_dispatch` run, and its `sub` must be the
  branch subject, `repo:<owner>/<name>:ref:refs/heads/<branch>`, with or without GitHub's
  immutable ids (`repo:<owner>@<id>/<name>@<id>:ref:…`).
- `GET /api/v1/builds/:buildId` (same token) → `200 { buildId, status, commit, diagnostics,
  url }`, with `status` one of `queued`, `compiling`, `processing_media`, `live`, `failed`,
  `diagnostics` a `Diagnostic[]`, and `url` the project docs URL once live. Besides the compiler's own
  diagnostics, a failed build may carry `compile.timeout`, `compile.memory` or
  `compiler.unavailable`.

`arksaw-docs publish` polls the status URL until `live` or `failed` and exits non-zero on failure,
printing the diagnostics.

Tokens and sites in the CLI. `publish` and `media push` send `--token` to the site in use;
`$ARKSAW_TOKEN` only when that site is the selected one (`$ARKSAW_SITE`, else the default), the
rule of the read commands (section 9). With `$ARKSAW_TOKEN` set and a different `--site` they stop
with an error and send nothing, rather than fall back to another credential. In GitHub Actions the
shared action sets `$ARKSAW_SITE` (never `--site`) and the OIDC token's audience is that site.

What the CLI prints. Every string the site sends that a command prints (error codes and messages,
the device login's code and address, build ids, status and docs URLs, diagnostics) gets the
one-line treatment of section 9's output safety, and all output of the commands that are not read
commands passes a last filter that turns every control character except newline and tab into a
space and removes invisible ones. A diagnostic is always one line, `file[:line]: severity code
message`: control characters in a file name or a message (newline included) become spaces, and a
line that would start with `::` or `##[`, which GitHub Actions reads as a workflow command, gets
`./` in front. The CLI itself writes no workflow commands.

`arksaw-docs serve` answers only requests whose `Host` is `localhost`, `127.0.0.1` or `[::1]` with
the port it listens on, or the address given with `--host`; when that address is every address
(`0.0.0.0`, `::`), also any IP address with that port, never a name. Anything else gets `403`.

### Resumable media upload (CLI token only)

- `POST /api/v1/media/uploads` with `{ filename, bytes, sha256, mimeType, project }` (`project`
  is the project slug). → `200 { assetId }` when an asset with that sha256 already exists,
  otherwise `201 { uploadId, chunkSize, offset: 0 }`.
- `HEAD /api/v1/media/uploads/:uploadId` → `200` with header `Upload-Offset`.
- `PATCH /api/v1/media/uploads/:uploadId`, body raw bytes (`application/octet-stream`), header
  `Upload-Offset: <n>` equal to the server's current offset → `204` with the new `Upload-Offset`.
  `409 offset_mismatch` otherwise.
- `POST /api/v1/media/uploads/:uploadId/complete` → `200 { assetId }` after the server verifies
  the size and sha256. `422 checksum_mismatch` otherwise. `409 in_progress` while the server is
  still verifying a completed upload: the client waits and repeats the same request (it does not
  restart the upload).

Chunks are at most 8 MB so they pass through the ingress.

## 7. Site URLs

- Project docs: `/projects/<project-slug>/docs/<DocPage.path>`; the docs home is
  `/projects/<project-slug>/docs`.
- Updates are notes; the site decides their permalink and passes it through `Resolver.update`.
- A project's media: `/projects/<project-slug>/media`; one item and its history:
  `/projects/<project-slug>/media/<kind>/<asset-slug>`.

## 8. Media items and history (arksaw-site)

The site keeps one **item** per project, kind and slug, and a list of **versions** under it.

- When a build goes live, each of its assets is compared with the item's current version. A
  different `sha256` adds a version; the same one adds nothing. A new slug creates the item.
- A version records: `sha256`, the build and its commit, the time it went live, and the alt text
  and caption of its usages in that build.
- An item with no usage in the live build is **orphaned**. It is kept, with all its versions,
  and flagged. It stops being orphaned when a later build uses the slug again; that build's
  content becomes a new version if it differs.
- An orphaned item remembers its last usages: the pages and updates it was on in the last live
  build that used it, with their alt text and captions.
- Versions of images, diagrams, Mermaid sources and OpenAPI documents are kept indefinitely,
  with their renditions. For videos only the current version keeps its file; older versions keep
  their record and poster.
- History starts with the first build published after this ships. Assets from earlier builds
  become version 1 of their items.

Where orphaned items are shown. They are never in the body of a page.

- **On the page they were last on**, when that page (same `DocPage.path`, or the same update)
  still exists in the live build: a section at the end of the page, collapsed by default, listing
  them, each marked as orphaned and linking to its history.
- **On the project page**, when none of the pages it was last on exists any more: the same kind
  of collapsed section there.
- An item last used on several pages appears on each one that still exists, and on the project
  page only if none does.
- The project's media page lists orphaned items with the flag, after the current ones.

An item that is still used on some page is not orphaned, even if it was dropped from another.

Read API, live builds only, with the visibility rules of section 9 (a public project needs no
authentication). Optional fields are omitted when they do not apply, never `null` unless stated.
Every URL is absolute.

- `GET /api/v1/projects/:slug/media` → `{ project, items, truncated }`: `project` is the slug,
  `truncated` is true when the list was cut at 500 items. Each item has `kind`, `slug`, `id`
  (the current version's asset id), `url` (its history page, section 7), `versions` (a count),
  `orphaned`, `orphanedAt` and `lastUsages` (both only when orphaned), and the current version's
  fields: `sha256`, `commit`, `publishedAt`, `usages`, and the display fields below. An item's
  `usages` and `lastUsages` entries are `{ in, path, alt, caption, title, url }`: `title` is the
  page's or update's title in that build (`null` only for records older than titles whose page
  is gone), `url` its URL in the live build or `null` when it no longer exists.
  `?orphaned=only|exclude` filters; the default returns both. Project, page and update responses
  that carry `orphanedMedia` use this item shape.
- `GET /api/v1/projects/:slug/media/:kind/:assetSlug` → the item (as above) with `versions`, an
  array, newest first. A version is `{ number, current, purged: false, sha256, commit,
  publishedAt, usages, ...display fields }`, its `usages` being `{ in, path, alt, caption, title
  }`; `number` counts from 1 and `current` marks the version the live build shows. A version an
  admin purged is only `{ number, current, purged: true, purgedAt }`.
- Display fields: `mimeType`; `width` and `height` when known (images, diagrams); `src` and
  `sources` (`{ src, type, width }[]`, the renditions) for an image, `src` for a diagram (the
  sanitised SVG), `poster` and, when kept, `src` for a video, `content` (and `src`) for Mermaid,
  `src` for an OpenAPI document.
- `GET /api/v1/projects/:slug/media/:id` (by asset id) stays as it is.

## 9. Read API (arksaw-site serves; the site's own frontend and `arksaw-docs` read commands call)

Everything the site shows is available here; the site's frontend uses nothing else. All `GET`,
JSON, under `/api/v1`. Section 8's media endpoints are part of it.

### Who may read

Each project is `public` or `private` (set on the project in the site's admin; default `public`).

- A public project needs no authentication, from a browser or the CLI.
- A private project is readable with a signed-in admin session (cookie) or a CLI token
  (`Authorization: Bearer arksaw_cli_…`). To anyone else it does not exist: `404 not_found`, and
  it is absent from every list and search.
- A request that sends a token that is invalid or expired gets `401 unauthenticated`, even for a
  public resource, so a client learns its token is bad.

Responses that depend on nothing private send `Access-Control-Allow-Origin: *`.

### Endpoints

- `GET /session` → `{ user: null }` or `{ user: { name, admin: true } }`.
- `GET /projects?tag=` → `{ projects: ProjectSummary[] }`, newest activity first.
  `ProjectSummary`: `slug`, `name`, `description`, `started`, `tags`, `visibility`, `hasDocs`,
  `updatedAt`, `url`.
- `GET /projects/:slug` → `ProjectSummary` plus `docs` (`null`, or `{ pageCount, commit,
  publishedAt, url }`), `updates` (the five newest `UpdateSummary`), `related` (project
  summaries) and `orphanedMedia` (section 8: items whose last pages are all gone).
- `GET /projects/:slug/docs` → `{ nav: NavSection, order: string[], pages: { path, title,
  summary }[], commit, publishedAt }`. `404` when the project has no live build.
- `GET /projects/:slug/docs/page?path=<DocPage.path>` (`path` empty or absent for the docs home)
  → `{ path, title, summary, headings, features, html, markdown, sourcePath, previous, next,
  orphanedMedia, url }`. `html` is final (placeholders already resolved, safe to insert inside
  an `ak-content` element). `markdown` is the page's source file as written, front matter
  included, or `null` when the site has not stored it (builds that went live before sources
  were kept and whose bundle is gone). `previous` and `next` are `{ path, title }` or `null`. `?format=html|markdown` leaves
  the other one out. With `Accept: text/markdown` the response is the source alone.
- `GET /projects/:slug/updates?limit=&cursor=` → `{ updates: UpdateSummary[], nextCursor }`;
  `nextCursor` is an opaque string, or `null` after the last page.
  `UpdateSummary`: `slug`, `title`, `date`, `summary`, `tags`, `url`.
- `GET /projects/:slug/updates/:updateSlug` → `UpdateSummary` plus `headings`, `features`,
  `html`, `markdown` (or `null`, as for pages) and `orphanedMedia`.
- `GET /notes?limit=&cursor=` → `{ notes: NoteSummary[], nextCursor }` and `GET /notes/:slug`
  → the update detail shape, for every published note whether or not it came from a
  repository. `NoteSummary` is `UpdateSummary` plus `project` (slug or `null`); the detail also
  carries `project`.
- `GET /tags` → `{ tags: { tag, projects, notes }[] }`, where `projects` and `notes` are counts.
  `GET /tags/:tag` → `{ tag, projects: ProjectSummary[], notes: NoteSummary[] }`.
- `GET /search?q=&project=&limit=` → `{ query, results }`. A result is `{ project, type: "page" |
  "update", path, title, snippet, url }`; `project` is the slug; `path` is the `DocPage.path`
  (`""` for the docs home) of a page and the update slug of an update; `snippet` is plain text
  (it may contain line breaks) with the match marked by
  `**…**`. Searches titles, headings and body text of live builds. `limit` defaults to 20, at
  most 50. `400 invalid_query` when `q` is empty.
- `GET /openapi.json` → the OpenAPI 3.1 description of this API, generated from the code.
- `GET /client-assets` → `{ mermaid }`: the versioned URL of the kit's Mermaid script as the site
  serves it, or `null` when the site has none.
- Search may answer `503 busy` when it is overloaded, and `429` past its rate limit.

Lists that take `limit` default to 20 and accept at most 100. Unknown slugs and paths are
`404 not_found`. Every `url` is absolute.

### Client and read commands (docs-kit)

docs-kit has a second entry point, `@arksaw/docs-kit/client`, that runs in a browser as well as
in Node: no filesystem, no process, only `fetch`.

```ts
export function createClient(options: {
  baseUrl: string;                        // the site, e.g. https://projects.arksaw.com
  fetch?: typeof fetch;                   // defaults to the global one
  token?: string;                         // a CLI token; omit for public reading
  signal?: AbortSignal;                   // cancels every request
}): Client;                               // one typed method per endpoint above and in section 8

export interface Client {
  readonly baseUrl: string;               // normalised: no trailing slash
  readonly authenticated: boolean;        // true when requests carry a token
  withSignal(signal: AbortSignal | undefined): Client;
  get<T>(path: string, query?: Record<string, string | number | undefined>): Promise<T>;
  session(); projects({ tag? }); project(slug); docs(slug);
  page(slug, path?, { format? }); pageSource(slug, path?);   // pageSource: Accept: text/markdown
  updates(slug, { limit?, cursor? }); update(slug, updateSlug);
  notes({ limit?, cursor? }); note(slug); tags(); tag(tag);
  search(q, { project?, limit? }); media(slug, { orphaned? }); mediaItem(slug, kind, assetSlug);
  mediaAsset(slug, assetId); openapi(); clientAssets();
}

// The URL of a read endpoint; throws InvalidRequestError unless it resolves (as fetch resolves
// it) below the site's /api/v1/. Absolute URLs, "..", and encoded or double-encoded dot segments
// and slashes are refused. Every client method goes through it; a "." or ".." slug is refused.
export function apiUrl(baseUrl: string, path: string): string;
export class InvalidRequestError extends Error {}

// A failed request. status 0: the site could not be reached, or the request was cancelled.
// code: the API's `error`, else `network_error`, `aborted`, `invalid_response` (a 2xx that is
// not JSON) or `http_<status>`.
export class ApiError extends Error { status: number; code: string; url: string }

export interface CommandIo {
  client: Client;
  stdout(text: string): void;
  stderr(text: string): void;
  columns?: number;                       // for wrapping; no wrapping when absent
  color?: boolean;                        // bold and dim ANSI styling; default false
  terminal?: boolean;                     // stdout is a terminal (always in a browser);
                                          // default true; --raw is refused when true
  program?: string;                       // how suggested commands start; default "arksaw-docs",
                                          // "" for bare commands
  connect?(site: string): Client | Promise<Client>;   // the client for --site <url>; default:
                                          // createClient({ baseUrl: site }), with no token
  explain?(error: ApiError, client: Client): string | undefined;  // extra stderr line(s) after a
                                          // failed request, e.g. how to fix a bad token
  signal?: AbortSignal;                   // cancels the command's requests; exit code 130
}

export const readCommands: CommandSpec[]; // name, summary, usage, arguments and options
export function runReadCommand(argv: string[], io: CommandIo): Promise<number>;   // exit code
export function isReadCommand(argv: string[]): boolean;
```

The client sends only `Accept` and, with a token, `Authorization`, so a public request from
another origin is a CORS simple request. In a browser on the site it sends no token: `fetch`
sends the session cookie to the same origin by default.

The `arksaw-docs` binary and the site's browser terminal both call `runReadCommand`, so a
command behaves the same in both. The read commands:

| Command | Shows |
|---|---|
| `projects [--tag <tag>]` | every project |
| `project <slug>` | one project: description, docs, recent updates |
| `tags [<tag>]` | every tag with its project and update counts, most used first; or one tag's projects and updates |
| `docs ls <slug> [--long]` | the project's pages as a tree; `--long` adds summaries |
| `docs read <slug> [<path>]` | a page as Markdown (the docs home without a path) |
| `updates <slug> [--limit <n>] [--cursor <c>]` and `updates read <slug> <update>` | updates |
| `search <query> [--project <slug>] [--limit <n>]` | matches across projects |
| `media ls <slug> [--orphaned]` | media items |
| `media history <slug> <kind>/<asset-slug>` | one item's versions |
| `api <path>` | the raw JSON of any read endpoint |

Every read command takes `--json` (the API response, unformatted), `--site <url>` and `--help`;
`help` (or no arguments) and `<group> --help` (`docs`, `updates`, `media`) list the commands;
`isReadCommand(['help'])` is true (the binary keeps a bare `help` for its own help).
`--json` prints the response of the request the command makes: `docs read` asks for
`?format=markdown`, so its JSON has no `html`. Output without `--json` is plain text meant to be
read by a person or a language model: no colour unless the terminal supports it, no decoration
that wastes tokens, and every listing names the command that goes one level deeper. `docs read`
and `updates read` print the `markdown` field exactly, except that `updates read` without `--raw`
puts a `tags:` line above a source whose front matter does not show the update's tags (one written
on the site). `tags <tag>` suggests `updates read <project> <update>` for a note whose slug is
`<project>--<update>`, as a repository's updates have. A failed request prints the API's
`message` to stderr and exits 1 (after a `404`, also the command that lists what exists); bad
usage exits 2. `updates read` is always the subcommand, so a project whose slug is `read` lists
its updates with `api /projects/read/updates`.

Output safety. Everything the site returns is written by a project's authors and treated as
untrusted:

- In text output, C0 (newline and tab included), DEL, C1, U+2028/2029 and bidi controls
  (U+061C, U+200E, U+200F, U+202A-202E, U+2066-2069) in any value become a space; in page and
  update sources and Mermaid `content` newline and tab are kept and the rest removed. Error
  messages from the site get the same treatment. Invisible characters, which can carry hidden
  text, are removed: every format character (general category Cf: tag characters, zero-width
  space, non-joiner and joiner, word joiner, BOM, invisible operators, interlinear annotation...)
  and every default-ignorable code point (combining grapheme joiner, Hangul fillers...),
  everywhere, except that page and update sources and Mermaid `content` keep soft hyphens
  (U+00AD) and variation selectors (U+FE00-FE0F, U+E0100-E01EF), as they change how visible
  text renders. This holds for terminals and pipes; `docs read
  --raw` and `updates read --raw` print the source byte for byte and are refused when
  `io.terminal` is true.
- `--json` escapes C1, U+2028/2029, bidi controls and all the invisible characters above as
  `\uXXXX` (UTF-16 code units) as well as what JSON escapes.
- In suggested commands and in `docs ls` paths, a value from the site must read back as exactly
  itself in sh, bash, zsh, fish and PowerShell. It is printed bare when it is only letters,
  digits and `._/:=+-` and starts with none of `=` and `-`, else in single quotes. A value no
  single-quoting keeps literal in all five (one holding `'`, `\`, U+2018-201B, or `"`, which
  PowerShell before 7.3 passes on unescaped; or PowerShell's `--%`), or that holds a control or
  invisible character, is never put in a command: the command shows a placeholder such as
  `<path>`, and the value follows on its own line, labelled, as a JSON string (`docs ls` shows it
  as `[literally: "…"]`), with runs of white space shown as one and at most 100 characters, each
  said when it happens. A suggested
  command puts `--` before its positional arguments when one starts with `-`. cmd.exe is not
  supported: no quoting keeps every character literal there.
- `docs read` accepts a page URL in place of slug and path only on the selected site.
- A page or update whose `markdown` is `null` is reported as having no stored source (exit 1).

In the browser terminal every other `arksaw-docs` command (`check`, `publish`, `login` and the
rest) prints one line saying it needs the installed CLI, and exits 1; `runReadCommand` does this
itself for those names.

The binary resolves the site as its other commands do (`--site`, `$ARKSAW_SITE`, the default)
and sends a token only when it has one: `$ARKSAW_TOKEN`, only to the selected site
(`$ARKSAW_SITE`, else the default) and never to a different `--site`; else the stored login for
that exact site if it has not expired. Public reading never needs a login. An invalid or refused
`--site` (or `$ARKSAW_SITE`, for a command that needs it) exits 2; `--help` does not need a
valid site.
