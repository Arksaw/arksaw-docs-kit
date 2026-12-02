import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { compileProject, renderHtml } from '../src/index';
import type { Build, Diagnostic } from '../src/types';
import { makeProject, MANIFEST, PNG, POINTER, SVG } from './helpers';

const find = (b: Build, code: string): Diagnostic[] => b.diagnostics.filter((d) => d.code === code);

const basic = {
  'arksaw.yaml': MANIFEST,
  'docs/index.md': `---
nav_order: 0
---
# Demo home

Nov 22, 2026 · Project home

This is the home page of the demo project, long enough to be its summary line here.

- [Guide](guide.md#getting-started)
- [Alpha](research/alpha-note.md)
- [First light](../updates/2026-11-30-first-light.md)
`,
  'docs/guide.md': `---
nav_order: 2
summary: How to use the demo.
---
# Guide

## Getting started

> **Note:** read this first.

> [!WARNING]
> Hot surface.

\`\`\`python
def f(x):
    return "<b>"
\`\`\`

| A | B |
| --- | --- |
| 1 | 2 |

- [ ] todo
- [x] done

## Getting started

![A diagram](diagrams/flow.svg "The flow")

![Photo](research/images/photo.png "A photo")

Inline ![tiny](research/images/photo.png) image.

::video{src="media/clip.mp4" caption="A clip"}

:::gallery{caption="Two photos"}
![One](research/images/photo.png "First")
![Two](research/images/photo.png)
:::
`,
  'docs/about.md': `# About\n\nAbout page.\n`,
  'docs/diagrams/flow.svg': SVG,
  'docs/media/clip.mp4.ref': POINTER,
  'docs/research/_section.yaml': 'title: Research\nnav_order: 2\nschema: arksaw/research-note\n',
  'docs/research/index.md': `---\nsummary: Notes that answer one question each.\n---\n# Research\n\n::toc\n`,
  'docs/research/alpha-note.md': `---
summary: The first note.
nav_order: 2
---
# Alpha note

## Question

Why?

## Recommendation

Do it.
`,
  'docs/research/beta-note.md': `---
summary: The second note.
nav_order: 1
---
# Beta note

## Question

Why not?

## Recommendation

Do not.
`,
  'docs/research/images/photo.png': PNG,
  'docs/hardware/index.md': '# Hardware\n\n::toc\n',
  'docs/hardware/radio.md': '---\nnav_order: 1\n---\n# Radio\n\nThe radio is a small box with buttons that sends sticks to the quad.\n',
  'docs/hardware/sub/deep.md': '# Deep\n\nDeep page.\n',
  'docs/apps/_section.yaml': 'title: Apps & services\nnav_order: 1\n',
  'docs/apps/zed.md': '---\nnav_order: 1\n---\n# Zed\n\nZed app.\n',
  'updates/2026-11-30-first-light.md': `---\ntags: [milestone]\n---\n# First light\n\nIt flew. See the [guide](../docs/guide.md).\n`,
  'updates/2026-12-01-second.md': `---\ndraft: true\n---\n# Second\n\nDraft.\n`,
};

describe('compileProject on a valid project', async () => {
  const root = await makeProject(basic);
  const build = await compileProject(root);

  it('has no diagnostics', () => {
    expect(build.diagnostics).toEqual([]);
    expect(build.ok).toBe(true);
    expect(build.formatVersion).toBe(2);
  });

  it('parses the manifest', () => {
    expect(build.manifest).toEqual({
      arksaw: 1,
      project: { slug: 'demo-project', name: 'Demo', description: 'A demo project.', started: '2026-11-22', tags: ['demo'] },
      docs: 'docs',
      updates: 'updates',
    });
  });

  it('orders the nav like the Python builder', () => {
    expect(build.nav.title).toBe('Demo');
    expect(build.nav.path).toBe('');
    const shape = (n: Build['nav']): unknown =>
      n.children.map((c) => (c.type === 'page' ? c.path : { [c.title]: [c.path, shape(c)] }));
    expect(shape(build.nav)).toEqual([
      'guide',
      'about',
      { 'Apps & services': [null, ['apps/zed']] },
      { Research: ['research', ['research/beta-note', 'research/alpha-note']] },
      { Hardware: ['hardware', ['hardware/radio', { Sub: [null, ['hardware/sub/deep']] }]] },
    ]);
    expect(build.order).toEqual([
      '',
      'guide',
      'about',
      'apps/zed',
      'research',
      'research/beta-note',
      'research/alpha-note',
      'hardware',
      'hardware/radio',
      'hardware/sub/deep',
    ]);
  });

  it('takes summaries from front matter or the first long paragraph', () => {
    const page = (p: string) => build.pages.find((x) => x.path === p)!;
    expect(page('').summary).toBe('This is the home page of the demo project, long enough to be its summary line here.');
    expect(page('guide').summary).toBe('How to use the demo.');
    expect(page('about').summary).toBe('About page.');
    expect(page('').title).toBe('Demo home');
  });

  it('renders links as placeholders', () => {
    const home = build.pages.find((p) => p.path === '')!.html;
    expect(home).toContain('<a href="page:guide#getting-started">Guide</a>');
    expect(home).toContain('<a href="page:research/alpha-note">Alpha</a>');
    expect(home).toContain('<a href="update:first-light">First light</a>');
  });

  it('gives headings GitHub ids with repeats numbered', () => {
    const guide = build.pages.find((p) => p.path === 'guide')!;
    expect(guide.headings).toEqual([
      { level: 2, id: 'getting-started', text: 'Getting started' },
      { level: 2, id: 'getting-started-1', text: 'Getting started' },
    ]);
    expect(guide.html).toContain('<h2 id="getting-started">Getting started<a class="ak-anchor" href="#getting-started"');
  });

  it('renders callouts, code, tables and task lists', () => {
    const html = build.pages.find((p) => p.path === 'guide')!.html;
    expect(html).toContain('<blockquote class="ak-callout ak-callout-note" data-kind="note">');
    expect(html).toContain('<blockquote class="ak-callout ak-callout-warning" data-kind="warning">\n<p><strong>Warning:</strong> Hot surface.</p>');
    expect(html).toContain('<span class="ak-hl-keyword">def</span>');
    expect(html).toContain('ak-hl-title ak-hl-function_');
    expect(html).toContain('&quot;&lt;b&gt;&quot;');
    expect(html).toContain('<div class="ak-table-wrap"><table>');
    expect(html).toContain('<li class="ak-task"><input type="checkbox" disabled> todo</li>');
    expect(html).toContain('<input type="checkbox" checked disabled> done');
    expect(html.replace(/<svg[\s\S]*?<\/svg>/g, '')).not.toMatch(/class="(?!ak-)/);
  });

  it('inlines diagrams and emits media placeholders', () => {
    const html = build.pages.find((p) => p.path === 'guide')!.html;
    expect(html).toMatch(/<figure class="ak-figure ak-diagram" data-ak-asset="diagram\/flow"><svg viewBox="0 0 100 50" class="ak-svg-[0-9a-f]{10} fl-root" role="img" aria-label="A diagram">/);
    expect(html).toContain('<figcaption>The flow</figcaption></figure>');
    expect(html).not.toContain('<?xml');
    expect(html).not.toMatch(/<p><figure/);
    const sha = createHash('sha256').update(PNG).digest('hex');
    expect(html).toContain(`<arksaw-media sha256="${sha}" kind="image" slug="photo" alt="Photo" caption="A photo"></arksaw-media>`);
    expect(html).toContain(`<p>Inline <arksaw-media sha256="${sha}" kind="image" slug="photo" alt="tiny"></arksaw-media> image.</p>`);
    expect(html).toContain(`<arksaw-media sha256="${'ab'.repeat(32)}" kind="video" slug="clip" alt="" caption="A clip"></arksaw-media>`);
    expect(html).not.toContain('data-ak-u');
    expect(html).toContain('<figure class="ak-gallery"><div class="ak-gallery-items">');
    expect(html).toContain('<figcaption>Two photos</figcaption></figure>');
  });

  it('lists assets, with pointers resolved', () => {
    expect(build.assets).toEqual([
      {
        sha256: createHash('sha256').update(SVG).digest('hex'),
        kind: 'diagram',
        slug: 'flow',
        mimeType: 'image/svg+xml',
        bytes: Buffer.byteLength(SVG),
        sourcePath: 'docs/diagrams/flow.svg',
        inBundle: true,
        usages: [{ in: 'page', path: 'guide', alt: 'A diagram', caption: 'The flow', index: 0 }],
      },
      {
        sha256: 'ab'.repeat(32),
        kind: 'video',
        slug: 'clip',
        mimeType: 'video/mp4',
        bytes: 48211034,
        sourcePath: 'docs/media/clip.mp4',
        inBundle: false,
        assetId: '7c1e4b0a-0000-4000-8000-000000000000',
        usages: [{ in: 'page', path: 'guide', alt: '', caption: 'A clip', index: 3 }],
      },
      {
        sha256: createHash('sha256').update(PNG).digest('hex'),
        kind: 'image',
        slug: 'photo',
        mimeType: 'image/png',
        bytes: PNG.length,
        sourcePath: 'docs/research/images/photo.png',
        inBundle: true,
        usages: [
          { in: 'page', path: 'guide', alt: 'Photo', caption: 'A photo', index: 1 },
          { in: 'page', path: 'guide', alt: 'tiny', caption: '', index: 2 },
          { in: 'page', path: 'guide', alt: 'One', caption: 'First', index: 4 },
          { in: 'page', path: 'guide', alt: 'Two', caption: '', index: 5 },
        ],
      },
    ]);
  });

  it('renders the section contents for ::toc', () => {
    const html = build.pages.find((p) => p.path === 'hardware')!.html;
    expect(html).toContain('<ul class="ak-section-contents">');
    expect(html).toContain('<li><a href="page:hardware/radio">Radio</a>: The radio is a small box with buttons that sends sticks to the quad.</li>');
    expect(html).toContain('<li>Sub\n<ul class="ak-section-contents">\n<li><a href="page:hardware/sub/deep">Deep</a>: Deep page.</li>');
  });

  it('compiles updates newest first and leaves drafts out', () => {
    expect(build.updates.map((u) => [u.slug, u.date, u.tags])).toEqual([['first-light', '2026-11-30', ['milestone']]]);
    expect(build.updates[0]!.html).toContain('<a href="page:guide">guide</a>');
  });

  it('includes drafts when asked', async () => {
    const withDrafts = await compileProject(root, { includeDrafts: true });
    expect(withDrafts.updates.map((u) => u.slug)).toEqual(['second', 'first-light']);
  });

  it('renders placeholders with a resolver', () => {
    const html = build.pages.find((p) => p.path === 'guide')!.html;
    const out = renderHtml(html, {
      page: (p) => `/projects/demo/docs/${p}`,
      update: (s) => `/notes/${s}`,
      media: (ref) => (ref.kind === 'image' ? { src: `/m/${ref.sha256}.jpg`, width: 640, height: 480, sources: [{ src: '/m/a-320.jpg', width: 320 }] } : null),
    });
    expect(out).not.toContain('arksaw-media');
    expect(out).toContain('<figure class="ak-figure ak-photo" data-ak-asset="image/photo"><img class="ak-image" src="/m/');
    expect(out).toContain('srcset="/m/a-320.jpg 320w"');
    expect(out).toContain('<span class="ak-missing" role="img" aria-label="Missing video"');
    const home = renderHtml(build.pages.find((p) => p.path === '')!.html, {
      page: (p) => `/docs/${p}`,
      update: (s) => `/notes/${s}`,
      media: () => null,
    });
    expect(home).toContain('<a href="/docs/guide#getting-started">Guide</a>');
    expect(home).toContain('<a href="/notes/first-light">First light</a>');
  });
});

describe('compileProject diagnostics', () => {
  it('reports broken links, fragments, media and directives with lines', async () => {
    const root = await makeProject({
      'arksaw.yaml': MANIFEST,
      'docs/index.md': `# Home

[nowhere](missing.md) and [bad anchor](other.md#nope) and [self](#nope)

[js](javascript:alert(1)) [ftp](ftp://x) [abs](/x) [file](data.csv) [out](../README.md)

![ext](https://example.com/x.png)
![none](images/none.png)
![bmp](images/x.bmp)

::video{src="images/pic.png"}
::nope
::video{src="a.mp4" bad}

<div onclick="x">raw</div>

<!-- nav_order: 3 -->
`,
      'docs/other.md': '::toc\n# Other\n\n## Real\n',
      'docs/data.csv': 'a,b\n',
      'docs/images/pic.png': PNG,
      'docs/images/x.bmp': 'BM',
      'README.md': '# readme\n',
    });
    const build = await compileProject(root);
    expect(build.ok).toBe(false);
    const lines = build.diagnostics.map((d) => `${d.line} ${d.severity} ${d.code}`);
    expect(lines).toEqual(
      expect.arrayContaining([
        '3 error link.broken',
        '3 error link.fragment',
        '5 error link.scheme',
        '5 error link.absolute',
        '5 error link.file',
        '5 error link.outside',
        '7 error media.external',
        '8 error media.missing',
        '9 error media.unsupported',
        '11 error media.kind',
        '12 error directive.unknown',
        '13 error directive.syntax',
        '15 warning markdown.raw_html',
        '17 warning markdown.raw_html',
        '1 error directive.toc.placement',
      ]),
    );
    expect(build.pages[0]!.html).not.toContain('<div onclick');
    expect(build.pages[0]!.html).toContain('&lt;div onclick=&quot;x&quot;&gt;raw&lt;/div&gt;');
    expect(build.pages[0]!.html).not.toContain('href="javascript:');
    expect(find(build, 'markdown.raw_html')[1]!.message).toContain('arksaw-docs migrate');
  });

  it('validates the manifest', async () => {
    const root = await makeProject({
      'arksaw.yaml': 'arksaw: 2\nproject:\n  slug: Bad Slug\n  name: ""\n  started: 2026-13-01\n  tags: [Fine]\nextra: 1\n',
      'docs/index.md': '# Home\n',
    });
    const build = await compileProject(root);
    expect(build.diagnostics.map((d) => `${d.file}:${d.line} ${d.code}`)).toEqual([
      'arksaw.yaml:1 manifest.version',
      'arksaw.yaml:3 manifest.slug',
      'arksaw.yaml:4 manifest.name',
      'arksaw.yaml:5 manifest.started',
      'arksaw.yaml:6 manifest.tags',
      'arksaw.yaml:7 manifest.unknown_key',
      'arksaw.yaml:2 manifest.description',
    ].sort((a, b) => Number(a.split(':')[1]!.split(' ')[0]) - Number(b.split(':')[1]!.split(' ')[0])));
  });

  it('throws when the manifest is missing', async () => {
    const root = await makeProject({ 'docs/index.md': '# Home\n' });
    await expect(compileProject(root)).rejects.toThrow();
  });

  it('checks front matter and update names', async () => {
    const root = await makeProject({
      'arksaw.yaml': MANIFEST,
      'docs/index.md': '---\nnav_order: first\ndate: yesterday\ntags: [x]\n---\n# Home\n',
      'docs/bad.md': '---\n: [\n---\n# Bad\n',
      'updates/not-dated.md': '# Nope\n',
      'updates/2026-02-30-bad-date.md': '# Nope\n',
      'updates/2026-01-02-ok.md': '---\ndate: 2026-01-05\n---\nNo title.\n',
    });
    const build = await compileProject(root);
    expect(build.diagnostics.map((d) => `${d.file}:${d.line ?? ''} ${d.code}`)).toEqual([
      'docs/bad.md:3 frontmatter.yaml',
      'docs/index.md:2 frontmatter.type',
      'docs/index.md:3 frontmatter.type',
      'docs/index.md:4 frontmatter.tags',
      'updates/2026-01-02-ok.md:4 page.title.missing',
      'updates/2026-02-30-bad-date.md:1 update.filename',
      'updates/not-dated.md:1 update.filename',
    ]);
    expect(build.updates[0]!.date).toBe('2026-01-05');
  });

  it('enforces section schemas', async () => {
    const root = await makeProject({
      'arksaw.yaml': MANIFEST,
      'docs/index.md': '# Home\n',
      'docs/tests/_section.yaml': `title: Tests
schema: arksaw/flight-test
page:
  fields:
    pilot:
      type: string
      required: true
  exclude: [template.md, notes.md]
`,
      'docs/tests/index.md': '# Tests\n',
      'docs/tests/template.md': '# Template\n',
      'docs/tests/ft-001-first.md': `---
summary: First.
nav_order: 1
status: done
pilot: 3
---
# FT-001: First

## Objective
## Success criteria
## What we want to learn
## Prerequisites
## Setup
## Safety
## Procedure
## Data to record
## Results
## Analysis
## Extra
`,
      'docs/tests/Bad Name.md': '---\nsummary: x\nnav_order: 2\npilot: Al\n---\n# Bad\n',
    });
    const build = await compileProject(root);
    expect(build.diagnostics.map((d) => `${d.file}:${d.line} ${d.code}`)).toEqual([
      'docs/tests/Bad Name.md:1 page.filename',
      'docs/tests/Bad Name.md:1 schema.filename',
      ...[
        'Objective', 'What we want to learn', 'Success criteria', 'Prerequisites', 'Setup', 'Safety',
        'Procedure', 'Data to record', 'Results', 'Analysis', 'Follow-ups',
      ].map(() => 'docs/tests/Bad Name.md:6 schema.heading.missing'),
      'docs/tests/ft-001-first.md:4 schema.field.enum',
      'docs/tests/ft-001-first.md:5 schema.field.type',
      'docs/tests/ft-001-first.md:11 schema.heading.order',
      'docs/tests/ft-001-first.md:19 schema.heading.missing',
      'docs/tests/ft-001-first.md:19 schema.heading.unexpected',
    ]);
  });

  it('reports invalid schemas and pointers', async () => {
    const root = await makeProject({
      'arksaw.yaml': MANIFEST,
      'docs/index.md': '# Home\n\n::video{src="v.mp4"}\n',
      'docs/v.mp4.ref': 'asset: nope\nsha256: 12\nbytes: 1\nkind: video\nfilename: v.mp4\n',
      'docs/s/_section.yaml': 'schema: arksaw/nope\npage:\n  filename: "("\n  fields:\n    x: { type: text }\n',
      'docs/s/a.md': '# A\n',
    });
    const build = await compileProject(root);
    expect(build.diagnostics.map((d) => `${d.file}:${d.line} ${d.code}`)).toEqual([
      'docs/s/_section.yaml:1 schema.preset.unknown',
      'docs/s/_section.yaml:3 schema.invalid',
      'docs/s/_section.yaml:5 schema.invalid',
      'docs/v.mp4.ref:1 pointer.invalid',
    ]);
  });
});
