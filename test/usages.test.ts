// AssetRef.usages: where each media asset is shown, with its alt text and caption.

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { compileProject } from '../src/index';
import type { AssetRef, Build } from '../src/types';
import { makeProject, MANIFEST, PNG, POINTER, SVG } from './helpers';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
/** A second, different image. */
const PNG2 = Buffer.concat([PNG, Buffer.from([0])]);

const asset = (build: Build, sourcePath: string): AssetRef => {
  const found = build.assets.find((a) => a.sourcePath === sourcePath);
  if (!found) throw new Error(`no asset ${sourcePath}`);
  return found;
};

const compile = async (files: Record<string, string | Buffer>, includeDrafts = false) =>
  compileProject(await makeProject({ 'arksaw.yaml': MANIFEST, ...files }), { includeDrafts });

describe('asset usages', () => {
  it('records a single use', async () => {
    const build = await compile({ 'docs/index.md': '# Home\n\n![A photo](p.png "The caption")\n', 'docs/p.png': PNG });
    expect(build.ok).toBe(true);
    expect(asset(build, 'docs/p.png').usages).toEqual([{ in: 'page', path: '', alt: 'A photo', caption: 'The caption', index: 0 }]);
  });

  it('records the same image on two pages with their own text, in reading order', async () => {
    const build = await compile({
      'docs/index.md': '# Home\n',
      'docs/b.md': '---\nnav_order: 2\n---\n# B\n\n![On B](img/p.png "Caption B")\n',
      'docs/a.md': '---\nnav_order: 1\n---\n# A\n\n![On A](img/p.png "Caption A")\n',
      'docs/img/p.png': PNG,
    });
    expect(build.order).toEqual(['', 'a', 'b']);
    expect(build.assets).toHaveLength(1);
    expect(asset(build, 'docs/img/p.png').usages).toEqual([
      { in: 'page', path: 'a', alt: 'On A', caption: 'Caption A', index: 0 },
      { in: 'page', path: 'b', alt: 'On B', caption: 'Caption B', index: 0 },
    ]);
  });

  it('records two uses on one page, indexed among all the media in document order', async () => {
    const build = await compile({
      'docs/index.md': `# Home

![Diagram](d.svg "Not an asset")

![First](p.png "One")

![Missing](nope.png "Broken reference")

::video{src="v.mp4" caption="Clip" alt="Video alt"}

Inline ![second](q.png) image.

![Again](p.png "Two")
`,
      'docs/d.svg': SVG,
      'docs/p.png': PNG,
      'docs/q.png': PNG2,
      'docs/v.mp4.ref': POINTER,
    });
    // The missing image is an error and has no placeholder; the diagram is an asset too.
    expect(build.diagnostics.map((d) => d.code)).toEqual(['media.missing']);
    expect(asset(build, 'docs/d.svg').usages).toEqual([{ in: 'page', path: '', alt: 'Diagram', caption: 'Not an asset', index: 0 }]);
    expect(asset(build, 'docs/p.png').usages).toEqual([
      { in: 'page', path: '', alt: 'First', caption: 'One', index: 1 },
      { in: 'page', path: '', alt: 'Again', caption: 'Two', index: 4 },
    ]);
    expect(asset(build, 'docs/v.mp4').usages).toEqual([{ in: 'page', path: '', alt: 'Video alt', caption: 'Clip', index: 2 }]);
    // An image inside a paragraph is shown without its caption, and records none.
    expect(asset(build, 'docs/q.png').usages).toEqual([{ in: 'page', path: '', alt: 'second', caption: '', index: 3 }]);
  });

  it('records each gallery image with its own caption, not the gallery caption', async () => {
    const build = await compile({
      'docs/index.md': '# Home\n\n:::gallery{caption="The gallery"}\n![One](p.png "First")\n![Two](q.png)\n:::\n',
      'docs/p.png': PNG,
      'docs/q.png': PNG2,
    });
    expect(asset(build, 'docs/p.png').usages).toEqual([{ in: 'page', path: '', alt: 'One', caption: 'First', index: 0 }]);
    expect(asset(build, 'docs/q.png').usages).toEqual([{ in: 'page', path: '', alt: 'Two', caption: '', index: 1 }]);
  });

  it('records a pointer-only video and leaves missing alt and caption empty', async () => {
    const build = await compile({ 'docs/index.md': '# Home\n\n::video{src="media/clip.mp4"}\n', 'docs/media/clip.mp4.ref': POINTER });
    expect(build.assets).toEqual([
      expect.objectContaining({
        sourcePath: 'docs/media/clip.mp4',
        inBundle: false,
        assetId: '7c1e4b0a-0000-4000-8000-000000000000',
        usages: [{ in: 'page', path: '', alt: '', caption: '', index: 0 }],
      }),
    ]);
  });

  it('records uses in updates after pages, updates newest first, by slug', async () => {
    const build = await compile({
      'docs/index.md': '# Home\n\n![Docs](../updates/images/p.png "In the docs")\n',
      'updates/2026-01-01-older.md': '# Older\n\n![Old](images/p.png "Old caption")\n',
      'updates/2026-02-01-newer.md': '# Newer\n\nText.\n\n![New](images/p.png)\n',
      'updates/images/p.png': PNG,
    });
    expect(build.ok).toBe(true);
    expect(asset(build, 'updates/images/p.png').usages).toEqual([
      { in: 'page', path: '', alt: 'Docs', caption: 'In the docs', index: 0 },
      { in: 'update', path: 'newer', alt: 'New', caption: '', index: 0 },
      { in: 'update', path: 'older', alt: 'Old', caption: 'Old caption', index: 0 },
    ]);
  });

  it('leaves drafts out unless drafts are compiled', async () => {
    const files = {
      'docs/index.md': '# Home\n\n![Home](p.png "Home caption")\n',
      'docs/draft.md': '---\ndraft: true\n---\n# Draft\n\n![Draft](p.png "Draft caption")\n\n![Only here](q.png)\n',
      'docs/p.png': PNG,
      'docs/q.png': PNG2,
    };
    const build = await compile(files);
    expect(build.assets.map((a) => a.sourcePath)).toEqual(['docs/p.png']);
    expect(asset(build, 'docs/p.png').usages).toEqual([{ in: 'page', path: '', alt: 'Home', caption: 'Home caption', index: 0 }]);
    const withDrafts = await compile(files, true);
    expect(asset(withDrafts, 'docs/p.png').usages.map((u) => u.path)).toEqual(['', 'draft']);
  });

  it('gives usages plain text while the HTML stays escaped', async () => {
    const build = await compile({
      'docs/index.md': `# Home

![Tom & "Jerry" <b>](p.png "Caption with 'quotes', \\"doubles\\", & <tags> > here")

::video{src="v.mp4" caption="A \\"quoted\\" & <bracketed> caption" alt="It's <alt> & more"}
`,
      'docs/p.png': PNG,
      'docs/v.mp4.ref': POINTER,
    });
    expect(build.ok).toBe(true);
    expect(asset(build, 'docs/p.png').usages[0]).toMatchObject({
      alt: 'Tom & "Jerry" <b>',
      caption: `Caption with 'quotes', "doubles", & <tags> > here`,
    });
    expect(asset(build, 'docs/v.mp4').usages[0]).toMatchObject({ alt: "It's <alt> & more", caption: 'A "quoted" & <bracketed> caption' });
    const html = build.pages[0]!.html;
    expect(html).toContain(`alt="Tom &amp; &quot;Jerry&quot; &lt;b&gt;"`);
    expect(html).toContain('caption="Caption with &#39;quotes&#39;, &quot;doubles&quot;, &amp; &lt;tags&gt; &gt; here"');
    expect(html).not.toContain('<tags>');
    expect(html).not.toContain('<bracketed>');
  });

  it('keeps identical content under two names as two assets, one per slug', async () => {
    const build = await compile({
      'docs/index.md': '# Home\n\n![A](a/p.png "From a")\n\n![B](b/q.png "From b")\n',
      'docs/a/p.png': PNG,
      'docs/b/q.png': PNG,
    });
    expect(build.ok).toBe(true);
    expect(build.assets.map((a) => [a.slug, a.sha256, a.usages.map((u) => [u.caption, u.index])])).toEqual([
      ['p', sha(PNG), [['From a', 0]]],
      ['q', sha(PNG), [['From b', 1]]],
    ]);
  });
});
