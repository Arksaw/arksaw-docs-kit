// Format 2 (CONTRACT.md sections 2-4): asset slugs, diagrams as assets, Mermaid and OpenAPI.

import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { planBundle } from '../src/cli/bundle';
import { buildSite } from '../src/site/build-site';
import { assetSlug, clientAssets, compileProject, FORMAT_VERSION, renderHtml, sanitizeSvg } from '../src/index';
import type { AssetRef, Build, Diagnostic } from '../src/types';
import { makeProject, MANIFEST, PNG, POINTER, SVG } from './helpers';

const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const codes = (b: Build) => b.diagnostics.map((d) => d.code);
const find = (b: Build, code: string): Diagnostic[] => b.diagnostics.filter((d) => d.code === code);
const asset = (b: Build, kind: string, slug: string): AssetRef => {
  const found = b.assets.find((a) => a.kind === kind && a.slug === slug);
  if (!found) throw new Error(`no ${kind}/${slug} in ${b.assets.map((a) => `${a.kind}/${a.slug}`).join(', ')}`);
  return found;
};
const compile = async (files: Record<string, string | Buffer>) => compileProject(await makeProject({ 'arksaw.yaml': MANIFEST, ...files }));
const page = (b: Build, p = '') => b.pages.find((x) => x.path === p)!;
const fixture = (name: string) => readFile(path.join(__dirname, 'fixtures/openapi', name), 'utf8');

const MERMAID = 'flowchart LR\n  a --> b\n';

describe('asset slugs', () => {
  it('follow the contract: name without extension, lower case, runs of other characters to one hyphen', () => {
    // The contract's own examples.
    expect(assetSlug('Payoff Chart.png')).toBe('payoff-chart');
    expect(assetSlug('Résumé.png')).toBe('resume');
    expect(assetSlug('日本.png')).toBeNull();
    expect(assetSlug('straße.png')).toBeNull();
    expect(assetSlug('sync-flow')).toBe('sync-flow');
    // More.
    expect(assetSlug('docs/images/--Wing__v2.Final.JPG')).toBe('wing-v2-final');
    expect(assetSlug('flow.svg')).toBe('flow');
    expect(assetSlug('Übersicht.png')).toBe('ubersicht');
    expect(assetSlug('résumé.png')).toBe('resume');
    expect(assetSlug('ﬁle №1.png')).toBe('file-no1');
    expect(assetSlug('map-日本.png')).toBeNull();
    expect(assetSlug('___.png')).toBeNull();
    expect(assetSlug('.hidden')).toBe('hidden');
    expect(assetSlug('ft-001-video-lock.mp4')).toBe('ft-001-video-lock');
  });

  it('are set on every asset, pointers taking the name of the file they stand for', async () => {
    const b = await compile({
      'docs/index.md': '# Home\n\n![Shot](images/Payoff Chart.png)\n\n::video{src="media/Flight Test 1.mp4"}\n',
      'docs/images/Payoff Chart.png': PNG,
      'docs/media/Flight Test 1.mp4.ref': POINTER,
    });
    // CommonMark does not allow a space in a bare image destination (write it in <>); ::video does.
    expect(codes(b)).toEqual([]);
    expect(b.assets.map((a) => a.slug)).toEqual(['flight-test-1']);
    const ok = await compile({
      'docs/index.md': '# Home\n\n![Shot](<images/Payoff Chart.png>)\n\n::video{src="media/Flight Test 1.mp4"}\n',
      'docs/images/Payoff Chart.png': PNG,
      'docs/media/Flight Test 1.mp4.ref': POINTER,
    });
    expect(ok.ok).toBe(true);
    expect(ok.assets.map((a) => [a.kind, a.slug, a.sourcePath])).toEqual([
      ['image', 'payoff-chart', 'docs/images/Payoff Chart.png'],
      ['video', 'flight-test-1', 'docs/media/Flight Test 1.mp4'],
    ]);
    expect(page(ok).html).toContain('slug="payoff-chart"');
  });

  it('report two files of one kind with one slug on both files, and keep the first', async () => {
    const b = await compile({
      'docs/index.md': '# Home\n\n![A](a/logo.png)\n\n![B](b/Logo.png)\n\n![A again](a/logo.png)\n',
      'docs/a/logo.png': PNG,
      'docs/b/Logo.png': Buffer.concat([PNG, Buffer.from([1])]),
    });
    expect(b.ok).toBe(false);
    const dups = find(b, 'asset.slug.duplicate');
    expect(dups.map((d) => d.file).sort()).toEqual(['docs/a/logo.png', 'docs/b/Logo.png']);
    expect(dups[0]!.message).toContain('image slug "logo"');
    expect(b.assets).toHaveLength(1);
    expect(b.assets[0]!.sourcePath).toBe('docs/a/logo.png');
    expect(b.assets[0]!.usages.map((u) => u.alt)).toEqual(['A', 'A again']);
  });

  it('report identical copies under one name too: a slug is one item', async () => {
    const b = await compile({ 'docs/index.md': '# Home\n\n![A](a/p.png)\n\n![B](b/p.png)\n', 'docs/a/p.png': PNG, 'docs/b/p.png': PNG });
    expect(codes(b)).toEqual(['asset.slug.duplicate', 'asset.slug.duplicate']);
  });

  it('let an image and a diagram share a slug, and one file used twice stays one asset', async () => {
    const b = await compile({
      'docs/index.md': '# Home\n\n![Photo](flow.png)\n\n![Diagram](flow.svg)\n',
      'docs/other.md': '# Other\n\n![Diagram again](flow.svg "Again")\n',
      'docs/flow.png': PNG,
      'docs/flow.svg': SVG,
    });
    expect(b.ok).toBe(true);
    expect(asset(b, 'image', 'flow').usages).toHaveLength(1);
    expect(asset(b, 'diagram', 'flow').usages.map((u) => [u.path, u.alt, u.caption])).toEqual([
      ['', 'Diagram', ''],
      ['other', 'Diagram again', 'Again'],
    ]);
  });

  it('report a file name that gives an empty slug', async () => {
    const b = await compile({ 'docs/index.md': '# Home\n\n![X](images/___.png)\n', 'docs/images/___.png': PNG });
    expect(find(b, 'asset.slug.invalid')).toEqual([expect.objectContaining({ severity: 'error', file: 'docs/images/___.png' })]);
    expect(b.assets).toEqual([]);
    expect(page(b).html).not.toContain('arksaw-media');
  });
});

describe('diagrams', () => {
  it('are inlined, sanitised, and listed as diagram assets with their usages', async () => {
    const b = await compile({ 'docs/index.md': '# Home\n\n![Flow](d/flow.svg "The flow")\n\nInline ![tiny](d/flow.svg) too.\n', 'docs/d/flow.svg': SVG });
    expect(b.ok).toBe(true);
    expect(asset(b, 'diagram', 'flow')).toEqual({
      sha256: sha(SVG),
      kind: 'diagram',
      slug: 'flow',
      mimeType: 'image/svg+xml',
      bytes: Buffer.byteLength(SVG),
      sourcePath: 'docs/d/flow.svg',
      inBundle: true,
      usages: [
        { in: 'page', path: '', alt: 'Flow', caption: 'The flow', index: 0 },
        { in: 'page', path: '', alt: 'tiny', caption: '', index: 1 },
      ],
    });
    const html = page(b).html;
    expect(html).toContain('<figure class="ak-figure ak-diagram" data-ak-asset="diagram/flow"><svg ');
    expect(html).toContain('<span class="ak-diagram ak-diagram-inline" data-ak-asset="diagram/flow"><svg ');
    expect(html).not.toContain('data-ak-u');
  });

  it('are not assets when they fail to sanitise', async () => {
    const b = await compile({ 'docs/index.md': '# Home\n\n![X](x.svg)\n', 'docs/x.svg': '<html><body>no</body></html>' });
    expect(codes(b)).toEqual(['svg.invalid']);
    expect(b.assets).toEqual([]);
  });

  it('have a standalone safe form, sanitizeSvg', () => {
    const out = sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40px" viewBox="0 0 120 40" onload="alert(1)"><script>alert(1)</script><style>.a .b { fill: red } @import url(x.css);</style><a href="javascript:alert(1)"><rect class="b" width="1" height="1"/></a><image href="https://evil.example/x.png"/></svg>`);
    expect(out.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40px" viewBox="0 0 120 40" class="ak-svg-')).toBe(true);
    expect(out).not.toMatch(/script|onload|javascript|@import|<image|<a\b|aria-hidden/);
    // A complete document: well-formed XML.
    expect(() => new DOMParserLike(out)).not.toThrow();
    expect(() => sanitizeSvg('<p>not svg</p>')).toThrow(/not an SVG document/);
    expect(sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" width="100%;x" viewBox="0 0 1 1"/>`)).not.toContain('width');
  });
});

/** Minimal well-formedness check: every tag closes in order. */
class DOMParserLike {
  constructor(xml: string) {
    const stack: string[] = [];
    for (const m of xml.matchAll(/<(\/?)([a-zA-Z][\w:-]*)[^>]*?(\/?)>/g)) {
      if (m[3]) continue;
      if (m[1]) {
        if (stack.pop() !== m[2]) throw new Error(`unbalanced </${m[2]}>`);
      } else stack.push(m[2]!);
    }
    if (stack.length) throw new Error(`unclosed <${stack.pop()}>`);
  }
}

describe('Mermaid', () => {
  it('compiles .mmd files and fenced blocks to source figures, as assets with content', async () => {
    const fenced = 'sequenceDiagram\n  A->>B: hi\n';
    const b = await compile({
      'docs/index.md': `# Home\n\n![How it flows](diagrams/Sync Flow.mmd "The flow")\n\n\`\`\`mermaid {id="handshake" alt="The handshake" caption="Hello"}\n${fenced}\`\`\`\n`.replace('diagrams/Sync Flow.mmd', '<diagrams/Sync Flow.mmd>'),
      'docs/diagrams/Sync Flow.mmd': MERMAID,
      'updates/2026-11-30-news.md': `# News\n\n\`\`\`mermaid {id="news-chart" alt="Chart"}\npie\n  "a": 1\n\`\`\`\n`,
    });
    expect(b.diagnostics).toEqual([]);
    expect(asset(b, 'mermaid', 'sync-flow')).toEqual({
      sha256: sha(MERMAID),
      kind: 'mermaid',
      slug: 'sync-flow',
      mimeType: 'text/vnd.mermaid',
      bytes: Buffer.byteLength(MERMAID),
      sourcePath: 'docs/diagrams/Sync Flow.mmd',
      inBundle: true,
      content: MERMAID,
      usages: [{ in: 'page', path: '', alt: 'How it flows', caption: 'The flow', index: 0 }],
    });
    expect(asset(b, 'mermaid', 'handshake')).toEqual({
      sha256: sha(fenced),
      kind: 'mermaid',
      slug: 'handshake',
      mimeType: 'text/vnd.mermaid',
      bytes: Buffer.byteLength(fenced),
      sourcePath: 'docs/index.md',
      inBundle: false,
      content: fenced,
      usages: [{ in: 'page', path: '', alt: 'The handshake', caption: 'Hello', index: 1 }],
    });
    expect(asset(b, 'mermaid', 'news-chart').usages).toEqual([{ in: 'update', path: 'news', alt: 'Chart', caption: '', index: 0 }]);
    expect(page(b).features).toEqual(['mermaid']);
    expect(b.updates[0]!.features).toEqual(['mermaid']);
    expect(page(b).html).toContain(
      '<figure class="ak-figure ak-mermaid" data-ak-asset="mermaid/handshake" data-ak-alt="The handshake"><pre class="ak-mermaid-source">sequenceDiagram\n  A-&gt;&gt;B: hi</pre><figcaption>Hello</figcaption></figure>',
    );
    expect(page(b).html).not.toMatch(/<p>\s*<figure/);
  });

  it('lists no features on a page without Mermaid', async () => {
    const b = await compile({ 'docs/index.md': '# Home\n\n```js\nx\n```\n' });
    expect(page(b).features).toEqual([]);
  });

  it('escapes hostile sources, alt text and captions', async () => {
    const hostile = 'flowchart LR\n  a["</pre><script>alert(1)</script>"] --> b\n  click a "javascript:alert(1)"\n';
    const b = await compile({
      'docs/index.md': `# Home\n\n\`\`\`mermaid {id="x" alt="\\"><img src=x onerror=alert(1)>" caption="</figcaption><script>alert(2)</script>"}\n${hostile}\`\`\`\n\n![<b>alt</b>](h.mmd "<i>cap</i>")\n`,
      'docs/h.mmd': hostile,
    });
    expect(b.ok).toBe(true);
    const html = page(b).html;
    expect(html).not.toMatch(/<script|<img|<b>|<i>/);
    expect(html.match(/<\/pre>/g)).toHaveLength(2);
    expect(html).toContain('&lt;/pre&gt;&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('data-ak-alt="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;"');
    expect(asset(b, 'mermaid', 'x').content).toBe(hostile);
    expect(asset(b, 'mermaid', 'x').usages[0]!.caption).toBe('</figcaption><script>alert(2)</script>');
  });

  it('requires an id in slug form on fenced blocks, and unique ids', async () => {
    const b = await compile({
      'docs/index.md': [
        '# Home',
        '```mermaid\nflowchart LR\n```',
        '```mermaid {alt="no id"}\nflowchart LR\n```',
        '```mermaid {id="Not A Slug"}\nflowchart LR\n```',
        '```mermaid {id="ok" colour="red"}\nflowchart LR\n```',
        '```mermaid {id="twice"}\nflowchart LR\n```',
        '```mermaid id="twice"\nflowchart LR\n```',
      ].join('\n\n'),
      'docs/other.md': '# Other\n\n```mermaid {id="twice" alt="x"}\nflowchart TD\n```\n',
    });
    expect(codes(b).sort()).toEqual(['asset.slug.duplicate', 'asset.slug.duplicate', 'asset.slug.invalid', 'directive.attribute', 'directive.syntax', 'media.alt', 'media.alt', 'mermaid.id', 'mermaid.id']);
    const dups = find(b, 'asset.slug.duplicate');
    expect(dups.map((d) => `${d.file}:${d.line}`).sort()).toEqual(['docs/index.md:19', 'docs/other.md:3']);
    // Blocks that are not figures stay code.
    expect(page(b).html).toContain('<pre><code class="ak-lang-mermaid">flowchart LR');
  });

  it('reports a Mermaid source too long to draw, and a block whose attributes lack a space', async () => {
    const b = await compile({
      'docs/index.md': `# Home\n\n![big](big.mmd)\n\n\`\`\`mermaid{id="x"}\nflowchart LR\n\`\`\`\n`,
      'docs/big.mmd': `flowchart LR\n${'  a --> b\n'.repeat(6000)}`,
    });
    expect(codes(b).sort()).toEqual(['directive.syntax', 'mermaid.too_large']);
    expect(find(b, 'directive.syntax')[0]!.message).toMatch(/put a space/);
  });

  it('reports a Mermaid file inside a paragraph, a missing one, and a duplicate of a fenced id', async () => {
    const b = await compile({
      'docs/index.md': '# Home\n\nText ![a](a.mmd) text.\n\n![b](missing.mmd)\n\n![c](dup.mmd)\n\n```mermaid {id="dup" alt="d"}\npie\n```\n',
      'docs/a.mmd': MERMAID,
      'docs/dup.mmd': MERMAID,
    });
    expect(codes(b).sort()).toEqual(['asset.slug.duplicate', 'asset.slug.duplicate', 'media.missing', 'mermaid.inline']);
    expect(page(b).features).toEqual(['mermaid']);
  });
});

describe('OpenAPI', () => {
  const project = async (spec: string, file = 'api/openapi.yaml', extra: Record<string, string> = {}) =>
    compile({ 'docs/index.md': '# Home\n', 'docs/api.md': `# API\n\nIntro.\n\n## Before\n\n::openapi{src="${file}" caption="The API"}\n\n## After\n`, [`docs/${file}`]: spec, ...extra });

  it('renders the logbook fixture: tags as h2, operations as h3, schemas, examples', async () => {
    const spec = await fixture('logbook.yaml');
    const b = await project(spec, 'api/openapi.yaml', { 'docs/guide.md': '# Guide\n\nSee [creating flights](api.md#createflight) and [the Flight schema](api.md#schema-flight).\n' });
    expect(b.diagnostics).toEqual([]);
    const p = page(b, 'api');
    const headings = p.headings.map((h) => `${h.level} ${h.id} ${h.text}`);
    expect(headings.slice(0, 4)).toEqual(['2 before Before', '2 flights Flights', '3 listflights GET /flights – List flights', '3 createflight POST /flights – Log a flight']);
    expect(headings).toContain('2 telemetry Telemetry');
    expect(headings).toContain('2 other-operations Other operations');
    expect(headings).toContain('2 webhooks Webhooks');
    expect(headings).toContain('3 webhook-flightlogged-post POST flightLogged – A flight was logged');
    expect(headings).toContain('3 schema-payload Payload');
    expect(headings[headings.length - 1]).toBe('2 after After');
    const html = p.html;
    expect(html).toContain('<section class="ak-openapi" data-ak-asset="openapi/openapi"><p class="ak-openapi-caption">The API</p>');
    expect(html).toContain('<h3 id="listflights"><span class="ak-api-method ak-api-method-get">GET</span> <code class="ak-api-path">/flights</code>');
    expect(html).toContain('<th scope="col">Name</th>');
    expect(html).toContain('<code class="ak-api-name">flightId</code> <span class="ak-api-required">required</span>');
    expect(html).toContain('One of: <code>&quot;landed&quot;</code>, <code>&quot;crashed&quot;</code>');
    expect(html).toContain('<p class="ak-api-label">One of</p>');
    expect(html).toContain('<p class="ak-api-label">All of</p>');
    expect(html).toContain('<p class="ak-api-label">Any of</p>');
    expect(html).toContain('<a class="ak-api-ref" href="#schema-flight">Flight</a>');
    expect(html).toContain('<pre class="ak-api-example" tabindex="0"><code class="ak-lang-json">');
    expect(html).toContain('<caption class="ak-visually-hidden">Parameters of GET /flights</caption>');
    expect(html).toContain('Deprecated');
    expect(html).toContain('<a href="https://example.com/field-guide">the field guide</a>');
    expect(html).toContain('string | null');
    expect(html).not.toContain('data-ak-u');
    expect(page(b, 'guide').html).toContain('<a href="page:api#createflight">');
    expect(asset(b, 'openapi', 'openapi')).toEqual({
      sha256: sha(spec),
      kind: 'openapi',
      slug: 'openapi',
      mimeType: 'application/yaml',
      bytes: Buffer.byteLength(spec),
      sourcePath: 'docs/api/openapi.yaml',
      inBundle: true,
      usages: [{ in: 'page', path: 'api', alt: '', caption: 'The API', index: 0 }],
    });
  });

  it('reads JSON and OpenAPI 3.0, and keeps generated headings out of section schemas', async () => {
    const spec = JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Mini', version: '1' },
      paths: { '/ping': { get: { summary: 'Ping', responses: { 200: { description: 'pong', content: { 'application/json': { schema: { type: 'string', nullable: true } } } } } } } },
    });
    const b = await compile({
      'docs/index.md': '# Home\n',
      'docs/notes/_section.yaml': 'schema: arksaw/research-note\n',
      'docs/notes/api.md': '---\nsummary: x\n---\n# API\n\n## Question\n\nQ.\n\n::openapi{src="mini.json"}\n\n## Recommendation\n\nR.\n',
      'docs/notes/mini.json': spec,
    });
    expect(b.diagnostics).toEqual([]);
    expect(asset(b, 'openapi', 'mini').mimeType).toBe('application/json');
    expect(page(b, 'notes/api').headings.map((h) => h.id)).toEqual(['question', 'operations', 'get-ping', 'recommendation']);
    expect(page(b, 'notes/api').html).toContain('string | null');
  });

  it('gives operation ids that do not clash with the page', async () => {
    const spec = 'openapi: 3.1.0\ninfo: {title: T, version: "1"}\npaths:\n  /a:\n    get: {operationId: intro, tags: [Before], responses: {"200": {description: ok}}}\n';
    const b = await project(spec);
    expect(b.diagnostics).toEqual([]);
    expect(page(b, 'api').headings.map((h) => h.id)).toEqual(['before', 'before-1', 'intro', 'after']);
  });

  it('rejects Swagger 2.0, unsupported versions and documents that are not OpenAPI', async () => {
    const cases: [string, string][] = [
      ['swagger: "2.0"\ninfo: {title: T, version: "1"}\npaths: {}\n', 'openapi.version'],
      ['openapi: 2.0.0\ninfo: {title: T, version: "1"}\n', 'openapi.version'],
      ['openapi: 4.0.0\ninfo: {title: T, version: "1"}\n', 'openapi.version'],
      ['info: {title: T, version: "1"}\n', 'openapi.invalid'],
      ['openapi: 3.1.0\ninfo: {title: T}\n', 'openapi.invalid'],
      ['openapi: 3.1.0\ninfo: {title: T, version: "1"}\npaths: [1, 2]\n', 'openapi.invalid'],
      ['openapi: 3.1.0\ninfo: {title: T, version: "1"}\npaths:\n  /a:\n    get: 7\n', 'openapi.invalid'],
      ['openapi: 3.1.0\ninfo: {title: T, version: "1"}\npaths:\n  /a:\n    get:\n      parameters: {a: 1}\n', 'openapi.invalid'],
      ['- just\n- a list\n', 'openapi.invalid'],
      ['openapi: 3.1.0\n  bad: [indent\n', 'openapi.invalid'],
      ['key: 1\nkey: 2\n', 'openapi.invalid'],
    ];
    for (const [spec, code] of cases) {
      const b = await project(spec);
      expect(b.ok, spec).toBe(false);
      expect(codes(b), spec).toContain(code);
      expect(page(b, 'api').html, spec).not.toContain('ak-openapi');
      expect(b.assets, spec).toEqual([]);
    }
    const swagger = await project('swagger: "2.0"\ninfo: {title: T, version: "1"}\n');
    expect(find(swagger, 'openapi.version')[0]).toMatchObject({ file: 'docs/api/openapi.yaml', line: 1 });
    expect(find(swagger, 'openapi.version')[0]!.message).toMatch(/convert it to OpenAPI 3/);
  });

  it('follows only local references, and reports external and missing ones with their line', async () => {
    const base = 'openapi: 3.1.0\ninfo: {title: T, version: "1"}\npaths:\n  /a:\n    get:\n      responses:\n        "200":\n';
    const external = await project(`${base}          $ref: "other.yaml#/components/responses/Ok"\n`);
    expect(find(external, 'openapi.ref.unresolved')[0]).toMatchObject({ file: 'docs/api/openapi.yaml', line: 8 });
    expect(find(external, 'openapi.ref.unresolved')[0]!.message).toMatch(/outside this file/);
    const url = await project(`${base}          description: ok\n          content:\n            application/json:\n              schema: {$ref: "https://evil.example/s.json"}\n`);
    expect(codes(url)).toContain('openapi.ref.unresolved');
    const missing = await project(`${base}          $ref: "#/components/responses/Nope"\n`);
    expect(find(missing, 'openapi.ref.unresolved')[0]!.message).toMatch(/points to nothing/);
    // Inherited properties are not part of the document.
    for (const ref of ['#/components/schemas/constructor', '#/__proto__', '#/components/toString']) {
      const b = await project(`${base}          description: ok\n          content:\n            application/json:\n              schema: {$ref: "${ref}"}\ncomponents:\n  schemas: {}\n`);
      expect(codes(b), ref).toContain('openapi.ref.unresolved');
    }
    // A "$ref" inside an example is data, not a reference.
    const data = await project(`${base}          description: ok\n          content:\n            application/json:\n              example: {$ref: "elsewhere.yaml"}\n              schema:\n                type: object\n                properties:\n                  example: {type: string}\n                  value: {$ref: "#/components/schemas/V"}\ncomponents:\n  schemas:\n    V: {type: string, default: {$ref: "x.yaml"}, enum: [{$ref: "y"}]}\n`);
    expect(data.diagnostics).toEqual([]);
    expect(page(data, 'api').html).toContain('&quot;elsewhere.yaml&quot;');
  });

  it('draws recursive and deeply nested schemas in bounded space', async () => {
    const recursive = 'openapi: 3.1.0\ninfo: {title: T, version: "1"}\npaths:\n  /tree:\n    get:\n      responses:\n        "200":\n          description: ok\n          content:\n            application/json:\n              schema: {$ref: "#/components/schemas/Node"}\ncomponents:\n  schemas:\n    Node:\n      type: object\n      properties:\n        children: {type: array, items: {$ref: "#/components/schemas/Node"}}\n        inline: {$ref: "#/$defs/Loop"}\n$defs:\n  Loop: {type: object, properties: {again: {$ref: "#/$defs/Loop"}}}\n';
    const b = await project(recursive);
    expect(b.ok).toBe(true);
    expect(page(b, 'api').html.length).toBeLessThan(200_000);
    let deep = '{"type":"string"}';
    for (let i = 0; i < 400; i++) deep = `{"type":"object","properties":{"p":${deep}}}`;
    const nested = await project(`{"openapi":"3.1.0","info":{"title":"T","version":"1"},"components":{"schemas":{"Deep":${deep}}}}`, 'api/deep.json');
    expect(codes(nested)).toContain('openapi.invalid');
    let ok = '{"type":"string"}';
    for (let i = 0; i < 30; i++) ok = `{"type":"object","properties":{"p":${ok}}}`;
    const truncated = await project(`{"openapi":"3.1.0","info":{"title":"T","version":"1"},"components":{"schemas":{"Deep":${ok}}}}`, 'api/ok.json');
    expect(codes(truncated)).toEqual(['openapi.truncated']);
    expect(truncated.ok).toBe(true);
    // A YAML alias that contains itself, and an alias bomb.
    const cyclic = await project('openapi: 3.1.0\ninfo: {title: T, version: "1"}\ncomponents:\n  schemas:\n    A: &a\n      type: object\n      properties:\n        self: *a\n');
    expect(cyclic.ok === false || page(cyclic, 'api').html.length < 200_000).toBe(true);
    const bomb = await project(`openapi: 3.1.0\ninfo: {title: T, version: "1"}\nx-a: &a [1,1,1,1,1,1,1,1,1,1]\nx-b: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a,*a]\nx-c: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b,*b]\nx-d: &d [*c,*c,*c,*c,*c,*c,*c,*c,*c,*c]\nx-e: &e [*d,*d,*d,*d,*d,*d,*d,*d,*d,*d]\nx-f: [*e,*e,*e,*e,*e,*e,*e,*e,*e,*e]\n`);
    expect(codes(bomb)).toContain('openapi.invalid');
  });

  it('escapes everything that comes from the document', async () => {
    const x = '<script>alert(1)</script>';
    const spec = {
      openapi: '3.1.0',
      info: { title: x, version: `"><img src=x onerror=alert(1)>`, description: `${x}\n\n[click](javascript:alert(1)) [rel](other.md) [ok](https://example.com/a) ![img](https://evil.example/x.png)\n\n# Heading ${x}\n\n::video{src="x.mp4"}\n\n<iframe src="https://evil.example"></iframe>` },
      servers: [{ url: `javascript:alert(1)//${x}`, description: x }],
      tags: [{ name: x, description: x }],
      paths: {
        [`/a/{${x}}`]: {
          post: {
            tags: [x],
            operationId: `"><svg onload=alert(1)>`,
            summary: x,
            description: x,
            parameters: [{ name: x, in: 'query', description: x, schema: { type: x, format: x, enum: [x, { [x]: x }], pattern: x, default: x }, example: x }],
            requestBody: { content: { [x]: { schema: { type: 'object', required: [x], properties: { [x]: { type: 'string', description: x } } }, examples: { [x]: { summary: x, value: { [x]: x } } } } } },
            responses: { [x]: { description: x, headers: { [x]: { description: x, schema: { type: 'string' } } }, content: { 'text/html': { example: x } } } },
            security: [{ [x]: [] }],
          },
        },
      },
      components: { schemas: { [x]: { description: x, oneOf: [{ type: 'string', title: x }], discriminator: { propertyName: x } } }, securitySchemes: { [x]: { type: 'apiKey', in: x, name: x, description: x } } },
    };
    const b = await project(JSON.stringify(spec), 'api/evil.json');
    expect(codes(b).filter((c) => c !== 'openapi.path')).toEqual([]);
    const html = page(b, 'api').html;
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toMatch(/<script|<img|<svg|<iframe|href="javascript:/i);
    const tags = new Set([...html.matchAll(/<\/?([a-z][a-z0-9]*)/gi)].map((m) => m[1]!.toLowerCase()));
    expect([...tags].filter((t) => !['h1', 'h2', 'h3', 'h4', 'div', 'p', 'strong', 'span', 'ul', 'ol', 'li', 'code', 'a', 'section', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'caption', 'pre', 'em'].includes(t))).toEqual([]);
    expect(html).not.toMatch(/<[^>]*\son[a-z]+=/i);
    for (const [, href] of html.matchAll(/href="([^"]*)"/g)) expect(href).toMatch(/^(#|https:\/\/example\.com\/a$)/);
    expect(html).toContain('<p class="ak-api-md-heading">Heading &lt;script&gt;');
    for (const h of page(b, 'api').headings) expect(h.id).toMatch(/^[\p{L}\p{N}_-]+$/u);
  });

  it('reports ::openapi mistakes', async () => {
    const b = await compile({
      'docs/index.md': '# Home\n\n::openapi\n\n::openapi{src="a.yaml" alt="x"}\n\n::openapi{src="spec.txt"}\n\n::openapi{src="none.yaml"}\n\n![api](a.yaml)\n\n:::openapi{src="a.yaml"}\n:::\n',
      'docs/a.yaml': 'openapi: 3.1.0\ninfo: {title: T, version: "1"}\n',
      'docs/spec.txt': 'x',
    });
    expect(codes(b).sort()).toEqual(['directive.attribute', 'directive.attribute', 'directive.syntax', 'media.kind', 'media.kind', 'media.missing']);
  });

  it('shows what common documents use, and warns about what it cannot show', async () => {
    const spec = `openapi: 3.0.3
info:
  title: T
  version: 1.0
x-top: ignored
paths:
  x-internal: {note: not a path}
  /a:
    get:
      tags: [One, Two]
      operationId: getA
      parameters:
        - name: q
          in: query
          style: form
          explode: false
          schema: {type: integer, minimum: 0, exclusiveMinimum: true, maximum: 9, exclusiveMaximum: true}
          examples:
            small: {summary: Small, value: 1}
      callbacks:
        onDone:
          '{$request.query.cb}':
            post:
              summary: Called when done
              requestBody: {content: {application/json: {schema: {type: string}}}}
              responses: {'200': {description: ack}}
      responses:
        200:
          description: ok
          links:
            self: {operationId: getA, parameters: {q: $response.body#/q}, description: The same}
          content:
            application/json:
              encoding: {}
              schema:
                type: object
                additionalProperties: false
                properties:
                  base: &base {type: string, title: Base title}
                  merged: {<<: *base, description: merged}
                  maybe: {nullable: true, allOf: [{$ref: '#/components/schemas/B'}]}
                  tuple: {type: array, prefixItems: [{type: string}, {type: integer}]}
                  cond: {if: {type: string}, then: {minLength: 1}, else: {type: integer}}
                  pat: {type: object, patternProperties: {'^x-': {type: string}}}
                  odd: {type: object, propertyNames: {pattern: '^a'}, contains: {type: string}}
                  linked: {$ref: '#/components/schemas/B', description: Sibling words}
components:
  schemas:
    B: {type: string}
`;
    const b = await project(spec);
    expect(b.ok).toBe(true);
    const html = page(b, 'api').html;
    expect(html).toContain('<span class="ak-api-badge">1.0</span>');
    expect(html).toContain('greater than 0');
    expect(html).toContain('less than 9');
    expect(html).not.toContain('minimum 0');
    expect(html).toContain('style form; not exploded');
    expect(html).toContain('Example Small: <code>1</code>');
    expect(html).toContain('Callbacks');
    expect(html).toContain('Called when done');
    expect(html).toContain('Links</p>');
    expect(html).toContain('no other properties');
    expect(html).toContain('Base title');
    expect(html).toContain('<code class="ak-api-name">merged</code> <span class="ak-api-type">string</span>');
    expect(html).toMatch(/<code class="ak-api-name">maybe<\/code> <span class="ak-api-type">all of <a class="ak-api-ref" href="#schema-b">B<\/a> \| null<\/span>/);
    expect(html).toContain('Items, in order');
    expect(html).toContain('<p class="ak-api-label">If</p>');
    expect(html).toContain('names matching</em> <code>^x-</code>');
    expect(html).toContain('Sibling words');
    expect(html).not.toContain('x-internal');
    // Listed under each of its tags.
    expect(page(b, 'api').headings.filter((h) => h.text.startsWith('GET /a')).map((h) => h.id)).toEqual(['geta', 'geta-1']);
    const warnings = b.diagnostics.filter((d) => d.code === 'openapi.unsupported').map((d) => d.message);
    expect(warnings.some((m) => m.includes('"propertyNames"'))).toBe(true);
    expect(warnings.some((m) => m.includes('"contains"'))).toBe(true);
    expect(warnings.some((m) => m.includes('"encoding"'))).toBe(true);
  });

  it('reports reference cycles and numeric keys with their lines', async () => {
    const cycle = await project('openapi: 3.1.0\ninfo: {title: T, version: "1"}\npaths:\n  /a: {$ref: "#/paths/~1b"}\n  /b: {$ref: "#/paths/~1a"}\n');
    expect(cycle.diagnostics.find((d) => d.code === 'openapi.ref.unresolved')).toMatchObject({ line: 4 });
    expect(cycle.diagnostics.find((d) => d.code === 'openapi.ref.unresolved')!.message).toMatch(/cycle/);
    const b = await project('openapi: 3.1.0\ninfo: {title: T, version: "1"}\npaths:\n  /c:\n    get:\n      responses:\n        200:\n          $ref: "#/nope"\n');
    expect(b.diagnostics.find((d) => d.code === 'openapi.ref.unresolved')).toMatchObject({ line: 8 });
  });

  it('caps the number of references on one page', async () => {
    const b = await compile({ 'docs/index.md': `# Home\n\n${'::openapi{src="a.yaml"}\n\n'.repeat(7)}`, 'docs/a.yaml': 'openapi: 3.1.0\ninfo: {title: T, version: "1"}\n' });
    expect(b.diagnostics.map((d) => d.code)).toEqual(['openapi.too_many']);
    expect(page(b).html.match(/class="ak-openapi"/g)).toHaveLength(5);
  });

  it('renders a large generated document quickly', async () => {
    const paths: Record<string, unknown> = {};
    const schemas: Record<string, unknown> = {};
    for (let i = 0; i < 150; i++) {
      schemas[`Thing${i}`] = {
        type: 'object',
        required: ['id'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string', maxLength: 100 },
          status: { type: 'string', enum: ['a', 'b', 'c'] },
          parent: { $ref: `#/components/schemas/Thing${(i + 1) % 150}` },
          tags: { type: 'array', items: { type: 'string' } },
          meta: { type: 'object', properties: { created: { type: 'string', format: 'date-time' }, owner: { $ref: `#/components/schemas/Thing${(i + 7) % 150}` } } },
        },
      };
    }
    for (let i = 0; i < 200; i++) {
      const ref = { $ref: `#/components/schemas/Thing${i % 150}` };
      paths[`/things${i}/{id}`] = {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        get: { tags: [`Group ${i % 12}`], operationId: `get${i}`, summary: `Get thing ${i}`, responses: { 200: { description: 'ok', content: { 'application/json': { schema: ref, example: { id: 'x', name: `n${i}` } } } }, 404: { description: 'missing' } } },
        put: { tags: [`Group ${i % 12}`], operationId: `put${i}`, requestBody: { content: { 'application/json': { schema: ref } } }, responses: { 204: { description: 'done' } } },
      };
    }
    const spec = JSON.stringify({ openapi: '3.1.0', info: { title: 'Big', version: '1' }, paths, components: { schemas } }, null, 2);
    expect(spec.length).toBeGreaterThan(200_000);
    const started = Date.now();
    const b = await project(spec, 'api/big.json');
    const ms = Date.now() - started;
    expect(b.diagnostics).toEqual([]);
    expect(page(b, 'api').headings.filter((h) => h.level === 3)).toHaveLength(550);
    expect(ms).toBeLessThan(10_000);
  });
});

describe('format 2 output', () => {
  it('is FORMAT_VERSION 2 and renders data-ak-asset on image and video figures', async () => {
    expect(FORMAT_VERSION).toBe(2);
    const b = await compile({ 'docs/index.md': '# Home\n\n![Shot](shot.png "Cap")\n\n![bare](shot.png)\n\n::video{src="clip.mp4"}\n', 'docs/shot.png': PNG, 'docs/clip.mp4.ref': POINTER });
    expect(b.formatVersion).toBe(2);
    const out = renderHtml(page(b).html, { page: (p) => p, update: (s) => s, media: (r) => (r.kind === 'image' ? { src: '/x.png' } : null) });
    expect(out).toContain('<figure class="ak-figure ak-photo" data-ak-asset="image/shot"><img');
    expect(out).toContain('alt="bare" loading="lazy" decoding="async" data-ak-asset="image/shot">');
    expect(out).toContain('<figure class="ak-figure ak-video" data-ak-asset="video/clip"><span class="ak-missing"');
  });

  it('bundles diagrams, Mermaid files and OpenAPI documents', async () => {
    const root = await makeProject({
      'arksaw.yaml': MANIFEST,
      'docs/index.md': '# Home\n\n![d](d.svg)\n\n![m](m.mmd)\n\n::openapi{src="api.yaml"}\n',
      'docs/d.svg': SVG,
      'docs/m.mmd': MERMAID,
      'docs/api.yaml': 'openapi: 3.1.0\ninfo: {title: T, version: "1"}\n',
    });
    const b = await compileProject(root);
    expect(b.ok).toBe(true);
    const plan = await planBundle(root, b.manifest, b);
    expect(plan.files.map((f) => f.rel)).toEqual(expect.arrayContaining(['docs/d.svg', 'docs/m.mmd', 'docs/api.yaml']));
    for (const a of b.assets.filter((x) => x.inBundle)) expect(plan.files.map((f) => f.rel)).toContain(a.sourcePath);
  });

  it('gives the preview the Mermaid script only on pages that need it', async () => {
    const root = await makeProject({ 'arksaw.yaml': MANIFEST, 'docs/index.md': '# Home\n\n![m](m.mmd)\n', 'docs/plain.md': '# Plain\n', 'docs/m.mmd': MERMAID });
    const b = await compileProject(root);
    // A stand-in script: the real one is rebuilt by the package test while this runs.
    const script = path.join(root, 'stand-in.js');
    await writeFile(script, '/* mermaid */');
    const site = await buildSite(b, root, { mermaidScript: script });
    expect(path.isAbsolute(clientAssets.mermaid)).toBe(true);
    expect(clientAssets.mermaid.endsWith(path.join('dist', 'browser', 'mermaid.js'))).toBe(true);
    expect(site.files.get('_assets/mermaid.js')).toEqual({ kind: 'file', file: script, type: 'text/javascript; charset=utf-8' });
    const home = site.files.get('index.html') as { body: string };
    const plain = site.files.get('plain.html') as { body: string };
    expect(home.body).toContain('<script src="_assets/mermaid.js" defer></script>');
    expect(plain.body).not.toContain('mermaid.js');
    const none = await buildSite(await compileProject(await makeProject({ 'arksaw.yaml': MANIFEST, 'docs/index.md': '# Home\n' })), root, { mermaidScript: script });
    expect(none.files.has('_assets/mermaid.js')).toBe(false);
  });
});
