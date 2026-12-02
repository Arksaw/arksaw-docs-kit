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

## 2. Project source layout

```
arksaw.yaml
docs/                     # folder name configurable in the manifest
  index.md                # project docs home
  _section.yaml           # optional at any folder level
  <section>/index.md, *.md, images/..., media/*.ref
  diagrams/*.svg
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

## 3. Library API (docs-kit exports, arksaw-site imports)

docs-kit must be loadable from a CommonJS NestJS app (`require('@arksaw/docs-kit')`) and from ESM,
with type declarations.

```ts
export function compileProject(root: string, options?: CompileOptions): Promise<Build>;
export function renderHtml(html: string, resolver: Resolver): string;
export const contentCss: string;          // CSS for article content and components
export const FORMAT_VERSION: 1;

export interface CompileOptions {
  includeDrafts?: boolean;                // default false
}

export interface Build {
  formatVersion: 1;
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
  headings: Heading[];                    // h2-h4, for the on-page contents
  frontMatter: Record<string, unknown>;
}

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
}

export interface AssetRef {
  sha256: string;                         // identity of the asset everywhere in the contract
  kind: 'image' | 'video';
  mimeType: string;
  bytes: number;
  sourcePath: string;                     // path a page would reference, relative to project root
  inBundle: boolean;                      // true: the file is at sourcePath. false: pointer only
  assetId?: string;                       // set when inBundle is false (from the .ref file)
  usages: AssetUsage[];                   // every place the asset is shown, in build order
}

// One appearance of an asset in a page or an update. The same asset used twice
// (on two pages, or twice on one) has two usages, each with its own text.
export interface AssetUsage {
  in: 'page' | 'update';
  path: string;                           // DocPage.path when in is "page", Update.slug when "update"
  alt: string;                            // plain text, "" when the source gives none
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
- Media: `<arksaw-media sha256="…" kind="image|video" alt="…" caption="…"></arksaw-media>`.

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
render identically. A `null` from `media` renders a visible "missing media" marker. SVG diagrams
are sanitised and inlined by the compiler and are not assets. Everything in `html` other than the
placeholders is final and already safe to serve: no scripts, no event handlers, no raw HTML from
the source.

### Styling

`contentCss` styles everything inside an element with class `ak-content` (the host wraps page
HTML in it). All class names are prefixed `ak-`. It reads these custom properties, which the host
defines for light and dark: `--ak-fg`, `--ak-bg`, `--ak-muted`, `--ak-border`, `--ak-accent`,
`--ak-code-bg`, `--ak-font-body`, `--ak-font-mono`. The host owns everything outside `ak-content`
(header, sidebar, pager, on-page contents).

## 5. Bundle

A gzip-compressed tar (`application/gzip`) whose root contains `arksaw.yaml`, the docs folder and
the updates folder, with paths relative to the project root. It contains no file larger than
25 MB and no media originals that have a pointer file. Total size limit 250 MB. The site must
reject absolute paths, `..` segments, links and anything that is not a regular file or directory.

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
