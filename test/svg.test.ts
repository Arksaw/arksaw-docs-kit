import { parseDocument } from 'htmlparser2';
import type { ChildNode, Element } from 'domhandler';
import { describe, expect, it } from 'vitest';
import { inlineSvg, sanitizeSvg, splitFirstCompound } from '../src/compiler/svg';

/** Everything a browser could execute or fetch, checked on the output parsed as HTML. */
function assertSafe(html: string): void {
  expect(html).not.toMatch(/<\s*(script|foreignObject|iframe|img|image|object|embed|animate|set|handler|feImage|link|meta|base)\b/i);
  expect(html).not.toMatch(/\son[a-z]+\s*=\s*["']/i);
  expect(html).not.toMatch(/javascript:|vbscript:|data:/i);
  expect(html).not.toMatch(/@import/i);
  expect(html).not.toMatch(/url\(\s*['"]?(?!#)/i);
  expect(html).not.toMatch(/\bhref="(?!#)/i);
  const doc = parseDocument(html, { xmlMode: false });
  const walk = (nodes: ChildNode[]): void => {
    for (const n of nodes) {
      if (n.type === 'tag' || n.type === 'script' || n.type === 'style') {
        const el = n as Element;
        expect(['script', 'iframe', 'img', 'foreignobject', 'object', 'embed']).not.toContain(el.name.toLowerCase());
        for (const [k, v] of Object.entries(el.attribs)) {
          expect(k.toLowerCase().startsWith('on')).toBe(false);
          if (k.endsWith('href')) expect(v.startsWith('#')).toBe(true);
        }
        if (el.name === 'style') {
          const text = el.children.map((c) => (c.type === 'text' ? c.data : '')).join('');
          expect(text).not.toContain('<');
          // every rule is scoped to the diagram
          for (const rule of text.replace(/@media[^{]*\{/g, '').split('}')) {
            const selector = rule.split('{')[0]!.trim();
            if (!selector) continue;
            for (const s of selector.split(',')) expect(s).toMatch(/:where\(\.ak-svg-[0-9a-f]{10}\)/);
          }
        }
        walk(el.children);
      }
    }
  };
  walk(doc.children);
}

const wrap = (inner: string, attrs = '') => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10"${attrs}>${inner}</svg>`;

const HOSTILE: Record<string, string> = {
  script: wrap('<script>alert(1)</script><script xlink:href="https://evil.example/x.js"/>'),
  'uppercase and namespaced script': wrap('<SCRIPT>alert(1)</SCRIPT><svg:script>alert(1)</svg:script><html:script xmlns:html="http://www.w3.org/1999/xhtml">alert(1)</html:script>'),
  'event handlers': wrap('<rect onclick="alert(1)" ONLOAD="alert(1)" onmouseover="x" width="5" height="5"/>', ' onload="alert(1)"'),
  foreignObject: wrap('<g><foreignObject width="10" height="10"><body xmlns="http://www.w3.org/1999/xhtml"><iframe src="javascript:alert(1)"/><img src="x" onerror="alert(1)"/></body></foreignObject></g>'),
  'javascript links': wrap('<a href="javascript:alert(1)"><text>click</text></a><a xlink:href="javascript:alert(1)"><rect/></a>'),
  'external use and image': wrap('<use href="https://evil.example/s.svg#a"/><use xlink:href="data:image/svg+xml,&lt;svg onload=alert(1)&gt;"/><image href="https://evil.example/x.png"/><feImage href="https://evil.example/x"/>'),
  animation: wrap('<a><animate attributeName="href" to="javascript:alert(1)"/><set attributeName="onmouseover" to="alert(1)"/><animateTransform/><text>x</text></a>'),
  'css imports and urls': wrap('<style>@import url(https://evil.example/x.css); @font-face { src: url(https://evil.example/f.woff) } .a { background: url(https://evil.example/t.png); fill: red } .b { background-image: url("javascript:alert(1)") } .c { behavior: url(x.htc); -moz-binding: url(x.xml#a) }</style>'),
  'css escapes': wrap('<style>.a { background: u\\72l(https://evil.example/x) } .b\\:hover { fill: red }</style>'),
  'css breaking out of style': wrap('<style>.a { fill: red } &lt;/style&gt;&lt;img src=x onerror=alert(1)&gt;</style>'),
  'css in cdata': wrap('<style><![CDATA[ .a { fill: red } </style><script>alert(1)</script> ]]></style>'),
  'global css': wrap('<style>body { display: none } :root { --ak-fg: red } * { position: fixed; z-index: 9999; top: 0 } html, .x { color: red !important }</style>'),
  'style attribute': wrap('<rect style="background:url(javascript:alert(1)); fill: red; position: fixed; behavior: url(x)"/>'),
  'presentation urls': wrap('<rect fill="url(https://evil.example/#a)" filter="url(data:x)" mask="url( javascript:alert(1) )"/>'),
  'attribute quoting': wrap(`<rect class='a" onclick="x' width="1"/><text>&lt;script&gt;alert(1)&lt;/script&gt;</text>`),
  'cdata text': wrap('<text><![CDATA[<script>alert(1)</script>]]></text>'),
  'processing instructions and entities': `<?xml-stylesheet href="https://evil.example/x.css"?><!DOCTYPE svg [<!ENTITY x "<script>alert(1)</script>">]>${wrap('<text>&x;</text>')}`,
  'xml:base and unknown attributes': wrap('<g xml:base="https://evil.example/" formaction="javascript:alert(1)" src="x"><rect/></g>'),
};

describe('inlineSvg sanitiser', () => {
  for (const [name, svg] of Object.entries(HOSTILE)) {
    it(`neutralises ${name}`, () => {
      const result = inlineSvg(svg, 'diagram');
      expect(result.error).toBeUndefined();
      assertSafe(result.html);
    });
  }

  it('reports what it removed', () => {
    const result = inlineSvg(HOSTILE.script!, 'x');
    expect(result.removed).toContain('<script>');
    expect(inlineSvg(HOSTILE['event handlers']!, 'x').removed).toContain('event handler onclick');
  });

  it('keeps text safe without losing it', () => {
    const result = inlineSvg(HOSTILE['attribute quoting']!, 'x');
    expect(result.html).toContain('class="a&quot; onclick=&quot;x"');
    expect(result.html).toContain('<text>&lt;script&gt;alert(1)&lt;/script&gt;</text>');
  });

  it('prefixes ids and rewrites references', () => {
    const result = inlineSvg(
      wrap('<style>#m { fill: red } .w { marker-end: url(#m) }</style><defs><marker id="m"/><linearGradient id="g"/></defs><g id="csrf-token" aria-labelledby="t"><title id="t">T</title><use href="#m"/><rect fill="url(\'#g\')"/></g>'),
      'x',
    );
    const scope = /class="(ak-svg-[0-9a-f]{10})"/.exec(result.html)![1];
    expect(result.html).toContain(`id="${scope}-csrf-token"`);
    expect(result.html).toContain(`href="#${scope}-m"`);
    expect(result.html).toContain(`fill="url(#${scope}-g)"`);
    expect(result.html).toContain(`marker-end: url(#${scope}-m)`);
    expect(result.html).toContain(`#${scope}-m`);
    expect(result.html).toContain(`aria-labelledby="${scope}-t"`);
    expect(result.html).not.toMatch(/id="(m|g|t|csrf-token)"/);
  });

  it('makes dark-mode rules follow the page toggle (theme_svg_css)', () => {
    const result = inlineSvg(wrap('<style>.r { --c: #000 } @media (prefers-color-scheme: dark) { .r { --c: #fff } .s, .t { fill: var(--c) } }</style>', ' class="r"'), 'x');
    expect(result.html).toContain(':root:not([data-theme="light"]) :where(.ak-svg-');
    expect(result.html).toMatch(/:root\[data-theme="dark"\] :where\(\.ak-svg-[0-9a-f]+\) \.r \{ --c: #fff \}/);
    expect(result.html).toMatch(/:root\[data-theme="dark"\] \.r:where\(\.ak-svg-[0-9a-f]+\) \{ --c: #fff \}/);
    expect(result.html).toMatch(/:root\[data-theme="dark"\] :where\(\.ak-svg-[0-9a-f]+\) \.s/);
  });

  it('drops fixed size and adds the accessible name', () => {
    const result = inlineSvg('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="600" viewBox="0 0 1200 600" role="presentation"/>', 'A "quoted" name');
    expect(result.html).toMatch(/^<svg viewBox="0 0 1200 600" class="ak-svg-[0-9a-f]{10}" role="img" aria-label="A &quot;quoted&quot; name"><\/svg>$/);
  });

  it('rejects documents that are not SVG', () => {
    expect(inlineSvg('<html><body/></html>', 'x').error).toMatch(/not an SVG/);
    expect(inlineSvg('x'.repeat(1_100_000), 'x').error).toMatch(/larger/);
  });

  // Regression tests for the review findings.

  it('never throws on deeply nested SVG (finding 5)', () => {
    const deep = `<svg xmlns="http://www.w3.org/2000/svg">${'<g>'.repeat(100_000)}${'</g>'.repeat(100_000)}</svg>`;
    const result = inlineSvg(deep, 'x');
    expect(result.error).toMatch(/nested more than 200 levels/);
    const wide = `<svg xmlns="http://www.w3.org/2000/svg">${'<rect/>'.repeat(30_000)}</svg>`;
    expect(inlineSvg(wide, 'x').error).toMatch(/more than 20000 nodes/);
    const css = wrap(`<style>${'@media screen {'.repeat(20_000)}${'}'.repeat(20_000)} .a { fill: red }</style><rect class="a"/>`);
    const r = inlineSvg(css, 'x');
    expect(r.error).toBeUndefined();
    expect(r.removed).toContain('<style> nested too deeply');
  });

  it('keeps the root svg inside its figure (finding 7)', () => {
    const result = inlineSvg(
      wrap(
        '<style>.r { transform: scale(40); margin: -500px; width: 100vw; height: 100vh; overflow: visible; translate: 10px; --ok: 1; fill: red } svg { rotate: 45deg; offset-path: path("M0 0") }</style><rect class="x"/>',
        ' class="r" style="transform: scale(40); margin:-500px; width:100vw; height:100vh" overflow="visible" transform="scale(40)" display="block"',
      ),
      'x',
    );
    const rootTag = /^<svg[^>]*>/.exec(result.html)![0];
    expect(rootTag).not.toMatch(/style=|overflow|transform|display/);
    const rootRules = [...result.html.matchAll(/([^{}]*:where\(\.ak-svg-[0-9a-f]+\)) \{([^}]*)\}/g)].filter(([, sel]) => !/:where\([^)]*\) /.test(sel!));
    expect(rootRules.length).toBeGreaterThan(0);
    for (const [, , body] of rootRules) {
      expect(body).not.toMatch(/transform|margin|width|height|overflow|translate|rotate|offset/);
    }
    expect(result.html).toContain('--ok: 1');
    expect(result.html).not.toMatch(/margin|overflow|offset-path/);
  });

  it('rejects selectors that start with a combinator or nest (finding 7)', () => {
    const result = inlineSvg(wrap('<style>~ *::before { content: "x" } + figcaption { color: red } > p { color: red } .a { & ~ * { color: red } } .b:has(~ .c) { fill: red }</style>'), 'x');
    const css = /<style>([\s\S]*)<\/style>/.exec(result.html)?.[1] ?? '';
    expect(css).not.toMatch(/:where\(\.ak-svg-[0-9a-f]+\) [>+~]/);
    expect(css).not.toContain('&');
    expect(css).not.toContain('figcaption');
    expect(result.removed.some((r) => r.startsWith('CSS selector'))).toBe(true);
  });

  it('keeps only declarations in style attributes (finding 7)', () => {
    const result = inlineSvg(wrap('<rect style="fill: red; .x { color: blue } @media print { fill: blue }"/><rect style="fill: blue; @import url(x)"/>'), 'x');
    expect(result.html).not.toMatch(/@media|@import|\.x/);
  });

  it('allows only listed CSS functions (finding 7)', () => {
    const result = inlineSvg(
      wrap('<style>.a { background: src("https://evil.example/x") } .b { background: paint(x) } .c { fill: image(x) } .d { fill: env(x) } .e { fill: attr(x) } .f { fill: color-mix(in srgb, red 50%, var(--c)); stroke-width: calc((1px + 2px) * 2) }</style><rect fill="paint(x)" stroke="rgb(1,2,3)"/>'),
      'x',
    );
    expect(result.html).not.toMatch(/src\(|paint\(|image\(|env\(|attr\(/);
    expect(result.html).toContain('color-mix(in srgb, red 50%, var(--c))');
    expect(result.html).toContain('calc((1px + 2px) * 2)');
    expect(result.html).toContain('stroke="rgb(1,2,3)"');
  });
  it('keeps descendant selectors that name the root svg working after inlining', () => {
    // The trap: ".diagram .label" became ":where(.scope) .diagram .label", which needs a
    // .diagram inside the root and so matched nothing, silently.
    const result = inlineSvg(
      `<svg class="diagram" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><style>.diagram .label { fill: red } svg > g { stroke: blue } .diagram + .x { fill: red } .diagram ~ * { fill: red } .diagram .a::before { fill: red }</style><g><text class="label">x</text></g></svg>`,
      'x',
    );
    const css = /<style>([\s\S]*)<\/style>/.exec(result.html)?.[1] ?? '';
    const scope = /class="(ak-svg-[0-9a-f]{10})/.exec(result.html)![1]!;
    expect(css).toContain(`:where(.${scope}) .diagram .label, .diagram:where(.${scope}) .label { fill: red }`);
    expect(css).toContain(`svg:where(.${scope}) &gt; g`);
    // Sibling combinators would reach outside the diagram: no root copy for them.
    expect(css).not.toContain(`.diagram:where(.${scope}) +`);
    expect(css).not.toContain(`.diagram:where(.${scope}) ~`);
    expect(css).toContain(`.diagram:where(.${scope}) .a::before { fill`);
    assertSafe(result.html);
  });

  it('splits a selector after its first compound only where that is safe', () => {
    expect(splitFirstCompound('.a .b')).toEqual({ first: '.a', rest: ' .b' });
    expect(splitFirstCompound('svg>g')).toEqual({ first: 'svg', rest: '>g' });
    expect(splitFirstCompound('.a[title="x y"] .b')).toEqual({ first: '.a[title="x y"]', rest: ' .b' });
    expect(splitFirstCompound('.a:not(.b .c) .d')).toEqual({ first: '.a:not(.b .c)', rest: ' .d' });
    expect(splitFirstCompound('.a')).toBeNull();
    expect(splitFirstCompound('.a + .b')).toBeNull();
    expect(splitFirstCompound('.a ~ .b')).toBeNull();
    expect(splitFirstCompound('.a ')).toBeNull();
    expect(splitFirstCompound(`${'('.repeat(5000)} .a`)).toBeNull();
  });
  it('keeps title and desc as text only, so they cannot swallow the host page', () => {
    for (const inner of ['<title><g/></title>', '<desc><path d="M0"/></desc>', '<title>a<![CDATA[<b>]]><g><text>t</text></g></title>']) {
      const result = inlineSvg(wrap(`${inner}<rect width="1" height="1"/>`), 'x');
      expect(result.html, inner).toMatch(/<(title|desc)>[^<]*<\/(title|desc)><rect/);
      expect(result.removed.some((r) => r.startsWith('markup inside')), inner).toBe(true);
      assertSafe(result.html);
    }
    expect(sanitizeSvg(wrap('<title><g/>x</title>'))).toContain('<title>x</title>');
  });
});
