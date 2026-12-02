---
nav_order: 5
summary: "The library API arksaw-site uses: compileProject, renderHtml and contentCss; and the browser-safe read client."
---

# Library

`@arksaw/docs-kit` loads with `require` from CommonJS (including Jest with ts-jest) and with `import` from ES modules, and ships type declarations for both. Every dependency it loads is CommonJS, so no ES module support is needed in the host. The authoritative definition of this API is `CONTRACT.md` in this repository.

```ts
import { compileProject, renderHtml, contentCss, FORMAT_VERSION } from '@arksaw/docs-kit';

const build = await compileProject('/path/to/unpacked/bundle', { includeDrafts: false });
if (!build.ok) console.log(build.diagnostics);

const html = renderHtml(build.pages[0].html, {
  page: (path) => `/projects/${build.manifest.project.slug}/docs/${path}`,
  update: (slug) => `/notes/${slug}`,
  media: ({ sha256, kind }) => ({ src: `/media/${sha256}` }),
});
```

## compileProject

`compileProject(root, options)` reads `arksaw.yaml`, the docs folder and the updates folder under `root`, and returns a `Build`: the manifest, every page in reading order with its placeholder HTML, headings and front matter, the navigation tree, the updates newest first, every referenced media file as an `AssetRef`, and the diagnostics. `ok` is true when no diagnostic is an error.

### Assets and their usages

Each `AssetRef` is one media file, identified by its sha256: the same content referenced from two paths is one asset, whose `sourcePath` is a path in the bundle when there is one. Its `usages` list every place the asset is shown, in build order (pages in reading order, then updates newest first):

```ts
{ in: 'page', path: 'flight-tests/ft-001-passive-recording', alt: 'The goggles' black screen', caption: 'Raw capture at 28.0 s', index: 2 }
```

- `in` and `path`: the page (`DocPage.path`) or update (`Update.slug`) that shows it.
- `alt` and `caption`: plain text as the page gives it, `""` when there is none. They are the same values the page's media placeholder carries, unescaped. An image inside a paragraph is shown without a caption, so its usage has none. A gallery's own caption is not any image's caption.
- `index`: the position among the media placeholders in that page or update's HTML, counting from 0 in document order. Inlined SVG diagrams and references that failed to resolve are not media placeholders and are not counted.

An asset used twice has two usages, each with its own text. Drafts left out of the build contribute none.

It never throws for problems in the content; those are diagnostics. It throws only when it cannot read files, or when `arksaw.yaml` is missing.

## Placeholder HTML and renderHtml

Compiled HTML does not depend on where it is served. It holds two placeholders:

- Links to other pages, `<a href="page:research/x#heading">`, and to updates, `<a href="update:slug">`.
- Media, `<arksaw-media sha256="..." kind="image" alt="..." caption="..."></arksaw-media>`.

`renderHtml(html, resolver)` replaces them, using the resolver for URLs. It writes the final markup: an image with `srcset` when the resolver gives `sources`, a figure with a caption when there is one, a video with controls and its poster. When `media` returns `null`, it renders a visible "missing" marker instead.

Everything else in the HTML is final and safe to serve as it is: raw HTML in the source is escaped, links may only use `http`, `https` and `mailto`, code is highlighted into plain spans, and SVG diagrams are sanitised and scoped before they are inlined.

## contentCss

`contentCss` styles everything inside an element with class `ak-content`, the wrapper the host puts around page HTML. All its classes start with `ak-`. It reads these custom properties, which the host defines for light and dark: `--ak-fg`, `--ak-bg`, `--ak-muted`, `--ak-border`, `--ak-accent`, `--ak-code-bg`, `--ak-font-body`, `--ak-font-mono`. Other colours, such as callouts and code highlighting, are mixed from them, so they follow the host's theme.

Inlined diagrams switch on the system theme, and also on a `data-theme="light"` or `data-theme="dark"` attribute on the root element, so a host whose theme toggle sets that attribute gets diagrams that follow it.

## Read client

`@arksaw/docs-kit/client` is a second entry point, for the site's read API (`CONTRACT.md` section 9). It runs in a browser as well as in Node: it uses only `fetch`, imports nothing else, and is about 24 KB minified (9 KB gzipped).

```ts
import { createClient, runReadCommand, isReadCommand } from '@arksaw/docs-kit/client';

const client = createClient({ baseUrl: 'https://projects.arksaw.com' }); // token, signal: optional
const { results } = await client.search('battery sag');
const page = await client.page('docs-kit', 'format/media', { format: 'markdown' });

// A terminal: the same read commands as the arksaw-docs binary.
if (isReadCommand(argv)) {
  const code = await runReadCommand(argv, { client, stdout: write, stderr: write, columns: 80, color: true, signal });
}
```

The client has one method per read endpoint (`projects`, `project`, `docs`, `page`, `pageSource`, `updates`, `update`, `notes`, `note`, `tags`, `tag`, `search`, `media`, `mediaItem`, `mediaAsset`, `session`, `openapi`, `clientAssets`) and `get(path)` for any other; `get` and `apiUrl(baseUrl, path)` accept only paths that resolve below `/api/v1/`, and throw `InvalidRequestError` otherwise. `withSignal(signal)` returns the same client with its requests cancelled by an `AbortSignal`. A failed request rejects with an `ApiError` carrying `status` (0 when the site could not be reached or the request was cancelled), `code` (the API's `error`, or `network_error`, `aborted`, `invalid_response`) and the API's `message`.

`runReadCommand(argv, io)` parses the arguments itself (no commander), writes through `io.stdout` and `io.stderr`, and returns the exit code: 0, 1 for a failed request, 2 for bad usage, 130 when `io.signal` cancelled it. It removes control and bidi characters from everything the site sent before writing it (see the [CLI reference](cli.md#reading-published-docs)); `io.terminal` (default true) refuses `--raw`. `readCommands` describes every command, for completion or help. Other `arksaw-docs` commands, such as `check` or `publish`, print one line saying they need the installed CLI.
