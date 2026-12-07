// The Mermaid browser script (clientAssets.mermaid) in Chromium, served the way a host serves it:
// from the page's own origin, under the strictest content security policy, default-src 'self'.
// It must draw every figure with no policy violation, follow the theme both ways, survive
// hostile sources and leave a failed source readable.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { build as esbuild } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clientAssets, compileProject } from '../../src/index';
import { buildSite, type Site } from '../../src/site/build-site';
import { makeProject, MANIFEST } from '../helpers';

const CSP = "default-src 'self'";

/** Every way of making a request from a diagram the security review found, and more. */
const VECTORS = [
  '# Vectors',
  '```mermaid {id="labels" alt="Labels"}',
  'flowchart LR',
  `  a["<img src='/probe/img'>"] --> b["<img src='http://other.invalid/x'>"]`,
  `  c["<video poster='/probe/poster' src='/probe/video'></video><audio src='/probe/audio'></audio>"]`,
  `  d["<picture><source srcset='/probe/source'></picture><img srcset='/probe/srcset 1x'>"]`,
  `  e["<input type=image src='/probe/input'><table background='/probe/table'><tr><td background='/probe/td'>x</td></tr></table>"]`,
  `  f["<svg><image href='/probe/svgimage'/></svg>"]`,
  `  g["<span style='background-image:image-set(&quot;/probe/imageset&quot; 1x)'>s</span>"]`,
  `  h["<span style='background:u\\72l(/probe/escaped)'>t</span>"]`,
  `  i["<form action='/probe/form'><input type=password name=p><button>Go</button></form>"]`,
  `  j["<span id=CONFIG>clobber</span>"]`,
  `  k["<a href='/probe/link'>link</a>"]`,
  '  l["<b>bold</b> and <i>italic</i><br>second line"]',
  '  click a href "https://other.invalid/click"',
  '```',
  '```mermaid {id="state" alt="State"}',
  'stateDiagram-v2',
  "  classDef evil background-image:image-set('/probe/statedef' 1x)",
  '  S1 --> S2',
  '  class S1 evil',
  "  style S2 background-image:image-set('/probe/statestyle' 1x)",
  '```',
  '```mermaid {id="sequence" alt="Sequence"}',
  'sequenceDiagram',
  '  participant CONFIG',
  '  participant CONFIG2',
  '  link CONFIG: Dashboard @ https://other.invalid/dash',
  '  links CONFIG2: {"Repo": "https://other.invalid/repo"}',
  '  CONFIG->>CONFIG2: hi',
  '```',
  '```mermaid {id="directive" alt="Directive"}',
  '%%{init: {"securityLevel": "loose", "themeCSS": "body{background:url(/probe/themecss)}", "dompurifyConfig": {"ALLOWED_TAGS": ["img"]}}}%%',
  'flowchart LR',
  `  a["<img src='/probe/init'>"] --> b`,
  '```',
  '```mermaid {id="shape" alt="Image shape"}',
  'flowchart LR',
  '  a --> pic@{ img: "/probe/shape.png", label: "Pic", pos: "t", h: 40 }',
  '```',
  '',
].join('\n');

/** Every diagram type the kit supports, with text each drawing must show and a minimum of shapes. */
const TYPES = JSON.parse(readFileSync(path.join(__dirname, '../fixtures/mermaid-types.json'), 'utf8')) as Record<string, { source: string; text: string[]; shapes: number }>;
const TYPES_PAGE = `# Types\n\n${Object.entries(TYPES)
  .map(([name, t]) => `\`\`\`mermaid {id="type-${name}" alt="${name}"}\n${t.source}\n\`\`\``)
  .join('\n\n')}\n`;

/** CSS that indirects through custom properties and escapes (second security review, N1). */
const INDIRECT = [
  '# Indirect',
  '```mermaid {id="class-style" alt="x"}',
  'classDiagram',
  '  class A',
  '  style A fill:#f9f,--x:u\\72l(/probe/classvar),background-image:var(--x)',
  '```',
  '```mermaid {id="class-def" alt="x"}',
  'classDiagram',
  '  class A:::evil',
  '  classDef evil fill:#f9f,--x:u\\72l(/probe/classdef),background-image:var(--x)',
  '```',
  '```mermaid {id="state-def" alt="x"}',
  'stateDiagram-v2',
  '  classDef evil fill:#f9f,--x:u\\72l(/probe/statedef),background-image:var(--x)',
  '  S1 --> S2',
  '  class S1 evil',
  '```',
  '```mermaid {id="external" alt="x"}',
  'classDiagram',
  '  class A',
  '  style A fill:#f9f,--x:u\\72l(http\\3a //other.invalid\\3a 8080/x),background-image:var(--x)',
  '```',
  '',
].join('\n');

const FILES = {
  'arksaw.yaml': MANIFEST,
  'docs/index.md': `# Home

\`\`\`mermaid {id="flow" alt="How a sync runs" caption="One sync"}
flowchart LR
  bank[Bank] --> api{API}
  api -->|"<img src=x onerror=alert(1)>"| err["</pre><script>alert(2)</script>"]
  click bank "javascript:alert(3)"
  click api call alert(4)
\`\`\`

\`\`\`mermaid {id="pixel" alt="An image shape"}
flowchart LR
  a --> pic@{ img: "https://tracker.invalid/pixel.png", label: "Pic", pos: "t", h: 40 }
\`\`\`

![The handshake](hand.mmd "Handshake")

![Broken](broken.mmd)
`,
  'docs/plain.md': '# Plain\n\nNo diagrams.\n',
  'docs/vectors.md': VECTORS,
  'docs/types.md': TYPES_PAGE,
  'docs/indirect.md': INDIRECT,
  'docs/svg.md': '# Svg\n\n![Hostile](hostile.svg "Hostile")\n\nAfter the diagram.\n\n## Still here\n',
  'docs/hostile.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><title><g/></title><desc><path d="M0"/></desc><style>p { color: red }</style><rect width="10" height="10"/></svg>',
  'docs/hand.mmd': 'sequenceDiagram\n  A->>B: hello\n  B-->>A: hi\n',
  'docs/broken.mmd': 'flowchart LR\n  a --> --> b ((\n',
};

let browser: Browser | null = null;
let server: Server;
let base = '';
let skip = '';
/** Every request the server received, by path. */
const hits: string[] = [];
/** Pages under /open/ are served with no content security policy at all. */
const OPEN = 'open/';
/** Sec-Fetch-Site of each request for the Mermaid script. */
const scriptFetches: string[] = [];
/** While false, scripts under /corp/ are sent with Cross-Origin-Resource-Policy: same-origin. */
let corpFixed = false;
/**
 * Prepended to the script under /hang/: in the renderer frame, drawings are never answered (as if
 * Mermaid looped forever); in the host page, the per-drawing timeout is cut to 1.5 s.
 */
const HANG = `(() => {
  if (document.documentElement.hasAttribute('data-ak-mermaid-renderer')) {
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (m, ...rest) { if (m && m.ready === true) return post.call(this, m, ...rest); };
  } else window[Symbol.for('arksaw.docs-kit.mermaid.render-timeout')] = 1500;
})();\n`;

beforeAll(async () => {
  if (!existsSync(clientAssets.mermaid)) throw new Error(`${clientAssets.mermaid} is missing: run "npm run build" first`);
  try {
    browser = await chromium.launch();
  } catch (err) {
    // CI installs Chromium; a developer machine without it skips these tests.
    if (process.env.CI) throw err;
    skip = `Chromium is not installed (npx playwright install chromium): ${String(err).split('\n')[0]}`;
    return;
  }
  const root = await makeProject(FILES);
  const site: Site = await buildSite(await compileProject(root), root);
  server = createServer((req, res) => {
    void (async () => {
      let p = decodeURIComponent((req.url ?? '/').split('?')[0]!).replace(/^\/+/, '');
      hits.push(p);
      const open = p.startsWith(OPEN);
      if (open) p = p.slice(OPEN.length);
      // Pages under /corp/: scripts sent with Cross-Origin-Resource-Policy: same-origin.
      const corp = p.startsWith('corp/');
      if (corp) p = p.slice('corp/'.length);
      const hang = p.startsWith('hang/');
      if (hang) p = p.slice('hang/'.length);
      // Pages under /fm/: a Fetch-Metadata policy that refuses cross-site requests.
      const fm = p.startsWith('fm/');
      if (fm) p = p.slice('fm/'.length);
      const fetchSite = String(req.headers['sec-fetch-site'] ?? '');
      if (p.endsWith('mermaid.js')) scriptFetches.push(fetchSite);
      if (fm && fetchSite === 'cross-site') return res.writeHead(403).end();
      if (p === '') p = 'index.html';
      const entry = site.files.get(p);
      if (!entry) return res.writeHead(404).end();
      let body: string | Buffer = entry.kind === 'text' ? entry.body : await readFile(entry.file);
      // The preview's one inline script (theme boot) is the preview's, not the host's.
      if (p.endsWith('.html')) body = String(body).replace(/<script>[\s\S]*?<\/script>/g, '');
      if (hang && p.endsWith('mermaid.js')) body = HANG + String(body);
      res
        .writeHead(200, {
          'Content-Type': entry.type,
          'Cache-Control': 'no-store',
          ...(open ? {} : { 'Content-Security-Policy': CSP }),
          ...(corp && !corpFixed && p.endsWith('.js') ? { 'Cross-Origin-Resource-Policy': 'same-origin' } : {}),
        })
        .end(body);
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});

afterAll(async () => {
  await browser?.close();
  server?.close();
});

interface Opened {
  page: Page;
  violations: () => Promise<string[]>;
  dialogs: string[];
  errors: string[];
  /** Requests to anywhere but the page's origin. */
  outside: string[];
}

async function open(path: string, colorScheme: 'light' | 'dark' = 'light'): Promise<Opened> {
  const page = await browser!.newPage({ colorScheme });
  const dialogs: string[] = [];
  const errors: string[] = [];
  const outside: string[] = [];
  page.on('request', (r) => {
    if (!r.url().startsWith(base) && !r.url().startsWith('data:')) outside.push(r.url());
  });
  page.on('dialog', (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const w = window as unknown as { __violations: string[] };
    w.__violations = [];
    document.addEventListener('securitypolicyviolation', (e) => w.__violations.push(`${e.effectiveDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`));
  });
  await page.goto(base + path);
  return { page, dialogs, errors, outside, violations: () => page.evaluate(() => (window as unknown as { __violations: string[] }).__violations) };
}

const settled = (page: Page) =>
  page.waitForFunction(() => [...document.querySelectorAll('figure.ak-mermaid')].every((f) => f.hasAttribute('data-ak-mermaid')));

/** Fill of the first flowchart node, as the browser paints it. */
const nodeFill = (page: Page) =>
  page.evaluate(() => {
    const shape = document.querySelector('[data-ak-asset="mermaid/flow"] .ak-mermaid-diagram .akm-node rect, [data-ak-asset="mermaid/flow"] .ak-mermaid-diagram .akm-node polygon');
    return shape ? getComputedStyle(shape).fill : null;
  });

describe('the Mermaid script', () => {
  it('draws every figure under default-src \'self\' with no policy violation', async (ctx) => {
    if (skip) return ctx.skip(skip);
    const { page, violations, dialogs, errors, outside } = await open('index.html');
    await settled(page);
    const figures = await page.evaluate(() =>
      [...document.querySelectorAll('figure.ak-mermaid')].map((f) => {
        const svg = f.querySelector('.ak-mermaid-diagram > svg');
        return {
          asset: f.getAttribute('data-ak-asset'),
          state: f.getAttribute('data-ak-mermaid'),
          sourceHidden: (f.querySelector('pre.ak-mermaid-source') as HTMLElement).hidden,
          role: svg?.getAttribute('role') ?? null,
          label: svg?.getAttribute('aria-label') ?? null,
          width: svg ? Math.round(svg.getBoundingClientRect().width) : 0,
          error: f.querySelector('.ak-mermaid-error')?.textContent ?? null,
        };
      }),
    );
    expect(figures.map((f) => [f.asset, f.state])).toEqual([
      ['mermaid/flow', 'drawn'],
      ['mermaid/pixel', 'failed'],
      ['mermaid/hand', 'drawn'],
      ['mermaid/broken', 'failed'],
    ]);
    expect(figures[0]).toMatchObject({ sourceHidden: true, role: 'img', label: 'How a sync runs', error: null });
    expect(figures[0]!.width).toBeGreaterThan(100);
    // An image shape would load from elsewhere: refused, with a reason.
    expect(figures[1]!.error).toBe('This diagram could not be drawn: images in Mermaid diagrams are not supported; use a screenshot or an SVG diagram instead');
    expect(figures[2]).toMatchObject({ sourceHidden: true, label: 'The handshake' });
    // A failure leaves the source readable, with a short error.
    expect(figures[3]).toMatchObject({ sourceHidden: false, role: null });
    expect(figures[3]!.error).toMatch(/^This diagram could not be drawn: .{1,200}$/);
    // Styled: the node is filled from --ak-accent mixed into --ak-bg, not the default black.
    expect(await nodeFill(page)).not.toBe('rgb(0, 0, 0)');
    expect(await violations()).toEqual([]);
    // Strict mode: no script from the source, no javascript: link.
    expect(dialogs).toEqual([]);
    expect(errors).toEqual([]);
    // Nothing in a drawing loads from elsewhere.
    expect(outside).toEqual([]);
    expect(await page.evaluate(() => document.querySelector('[data-ak-asset="mermaid/flow"] .ak-mermaid-diagram')!.innerHTML)).not.toContain('tracker.invalid');
    expect(await page.evaluate(() => [...document.querySelectorAll('.ak-mermaid-diagram script, .ak-mermaid-diagram img, .ak-mermaid-diagram [onerror]')].map((e) => e.outerHTML))).toEqual([]);
    expect(await page.evaluate(() => [...document.querySelectorAll('.ak-mermaid-diagram a')].map((a) => a.getAttribute('href') ?? a.getAttribute('xlink:href')).filter((h) => h && /javascript/i.test(h)))).toEqual([]);
    await page.close();
  });

  it('follows prefers-color-scheme and the host\'s data-theme, redrawing on change', async (ctx) => {
    if (skip) return ctx.skip(skip);
    const light = await open('index.html', 'light');
    await settled(light.page);
    const lightFill = await nodeFill(light.page);

    const dark = await open('index.html', 'dark');
    await settled(dark.page);
    const darkFill = await nodeFill(dark.page);
    expect(darkFill).not.toBe(lightFill);

    // The host's toggle wins over the system setting, in both directions.
    await light.page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await light.page.waitForFunction((before) => {
      const s = document.querySelector('[data-ak-asset="mermaid/flow"] .akm-node rect, [data-ak-asset="mermaid/flow"] .akm-node polygon');
      return s && getComputedStyle(s).fill !== before;
    }, lightFill);
    expect(await nodeFill(light.page)).toBe(darkFill);
    await dark.page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
    await dark.page.waitForFunction((before) => {
      const s = document.querySelector('[data-ak-asset="mermaid/flow"] .akm-node rect, [data-ak-asset="mermaid/flow"] .akm-node polygon');
      return s && getComputedStyle(s).fill !== before;
    }, darkFill);
    expect(await nodeFill(dark.page)).toBe(lightFill);

    // The system setting changing while the page is open.
    await light.page.evaluate(() => document.documentElement.removeAttribute('data-theme'));
    await light.page.waitForFunction((want) => {
      const s = document.querySelector('[data-ak-asset="mermaid/flow"] .akm-node rect, [data-ak-asset="mermaid/flow"] .akm-node polygon');
      return s && getComputedStyle(s).fill === want;
    }, lightFill);
    await light.page.emulateMedia({ colorScheme: 'dark' });
    await light.page.waitForFunction((want) => {
      const s = document.querySelector('[data-ak-asset="mermaid/flow"] .akm-node rect, [data-ak-asset="mermaid/flow"] .akm-node polygon');
      return s && getComputedStyle(s).fill === want;
    }, darkFill);
    expect(await light.violations()).toEqual([]);
    expect(await dark.violations()).toEqual([]);
    await light.page.close();
    await dark.page.close();
  });

  it('draws figures a host adds later, and is not loaded on pages without Mermaid', async (ctx) => {
    if (skip) return ctx.skip(skip);
    const { page, violations } = await open('index.html');
    await settled(page);
    await page.evaluate(() => {
      const fig = document.createElement('figure');
      fig.className = 'ak-figure ak-mermaid';
      fig.setAttribute('data-ak-asset', 'mermaid/late');
      const pre = document.createElement('pre');
      pre.className = 'ak-mermaid-source';
      pre.textContent = 'pie\n  "a": 1\n  "b": 2';
      fig.append(pre);
      document.querySelector('.ak-content')!.append(fig);
    });
    await page.waitForSelector('[data-ak-asset="mermaid/late"][data-ak-mermaid="drawn"] svg');
    expect(await violations()).toEqual([]);
    await page.close();

    const plain = await open('plain.html');
    expect(await plain.page.locator('script[src*="mermaid"]').count()).toBe(0);
    await plain.page.close();
  });

  it('makes no request of any kind for a diagram, with no policy to stop it', async (ctx) => {
    if (skip) return ctx.skip(skip);
    hits.length = 0;
    const { page, outside, errors } = await open(`${OPEN}vectors.html`);
    const requests: string[] = [];
    page.on('request', (r) => requests.push(r.url()));
    await settled(page);
    await page.waitForTimeout(500);
    const state = await page.evaluate(() => ({
      figures: [...document.querySelectorAll('figure.ak-mermaid')].map((f) => `${f.getAttribute('data-ak-asset')} ${f.getAttribute('data-ak-mermaid')}`),
      config: typeof (window as unknown as { CONFIG?: unknown }).CONFIG,
      config2: typeof (window as unknown as { CONFIG2?: unknown }).CONFIG2,
      interactive: [...document.querySelectorAll('.ak-mermaid-diagram :is(a, form, input, button, img, image, video, audio, source, iframe, object, embed, use:not([href^="#"]))')].map((e) => e.outerHTML.slice(0, 80)),
      ids: [...document.querySelectorAll('.ak-mermaid-diagram [id]')].map((e) => e.id).filter((id) => !id.startsWith('ak-mermaid-')),
      text: [...document.querySelectorAll('.ak-mermaid-diagram')].map((d) => d.innerHTML).join(''),
      styles: [...document.adoptedStyleSheets].flatMap((sh) => [...sh.cssRules].map((r) => r.cssText)).join('\n'),
    }));
    expect(state.figures).toEqual(['mermaid/labels drawn', 'mermaid/state drawn', 'mermaid/sequence drawn', 'mermaid/directive drawn', 'mermaid/shape failed']);
    // The server saw the page and its three files (the script twice: page and renderer), nothing else.
    expect(hits.filter((h) => !/^open\/(vectors\.html|_assets\/(site\.css|site\.js|mermaid\.js|fonts\/[a-z0-9-]+\.woff2))$/.test(h))).toEqual([]);
    // The browser did not even attempt anything else (an attempt blocked by a policy counts).
    expect([...requests, ...outside].filter((u) => !/\/open\/(vectors\.html|_assets\/(site\.css|site\.js|mermaid\.js|fonts\/[a-z0-9-]+\.woff2))$/.test(u))).toEqual([]);
    expect(state.config).toBe('undefined');
    expect(state.config2).toBe('undefined');
    expect(state.interactive).toEqual([]);
    expect(state.ids).toEqual([]);
    expect(state.text).not.toMatch(/probe|other\.invalid|javascript|on[a-z]+=/i);
    // Text formatting in labels survives.
    expect(state.text).toContain('<b>bold</b> and <i>italic</i><br>second line');
    expect(state.text).toContain('link');
    expect(state.styles).not.toMatch(/url\(|image-set|probe|body\s*\{/i);
    // Every adopted rule is scoped to a drawing.
    for (const rule of state.styles.split('\n').filter((r) => r && !r.startsWith('@'))) expect(rule).toMatch(/^#ak-mermaid-/);
    expect(errors).toEqual([]);
    await page.close();
  });

  it('never changes what the host page sees, even when the script is loaded twice', async (ctx) => {
    if (skip) return ctx.skip(skip);
    const page = await browser!.newPage();
    await page.addInitScript(() => {
      const w = window as unknown as Record<string, unknown>;
      const snapshot = () => [
        Element.prototype.setAttribute,
        Node.prototype.appendChild,
        Node.prototype.insertBefore,
        Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')!.set,
        Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!.set,
        CSSStyleDeclaration.prototype.setProperty,
        Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, 'cssText')!.set,
      ];
      const original = snapshot();
      w.__changed = [];
      const check = () => {
        snapshot().forEach((f, i) => {
          if (f !== original[i]) (w.__changed as number[]).push(i);
        });
        try {
          new Image().src = 'data:,';
        } catch {
          (w.__changed as number[]).push(99);
        }
      };
      // The host's own code, running all through the renders.
      setInterval(check, 0);
      w.__check = check;
    });
    await page.goto(`${base}${OPEN}index.html`);
    await settled(page);
    // A second copy of the script, as a client-side navigation might add.
    await page.evaluate((src) => {
      const s = document.createElement('script');
      s.src = src;
      document.head.append(s);
    }, `${base}${OPEN}_assets/mermaid.js`);
    await page.evaluate(() => {
      const fig = document.createElement('figure');
      fig.className = 'ak-figure ak-mermaid';
      const pre = document.createElement('pre');
      pre.className = 'ak-mermaid-source';
      pre.textContent = 'flowchart LR\n  x --> y';
      fig.append(pre);
      document.querySelector('.ak-content')!.append(fig);
    });
    await page.waitForFunction(() => document.querySelectorAll('figure.ak-mermaid[data-ak-mermaid]').length === 5);
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await page.waitForTimeout(800);
    const result = await page.evaluate(() => {
      (window as unknown as { __check: () => void }).__check();
      return {
        changed: (window as unknown as { __changed: number[] }).__changed,
        frames: document.querySelectorAll('iframe').length,
        drawings: [...document.querySelectorAll('figure.ak-mermaid')].map((f) => f.querySelectorAll('.ak-mermaid-diagram').length),
      };
    });
    expect(result.changed).toEqual([]);
    expect(result.frames).toBe(1);
    expect(result.drawings).toEqual([1, 0, 1, 0, 1]);
    await page.close();
  });

  it('a hostile SVG diagram leaves the rest of the page in place', async (ctx) => {
    if (skip) return ctx.skip(skip);
    const page = await browser!.newPage();
    await page.goto(`${base}${OPEN}svg.html`);
    const after = await page.evaluate(() => {
      const p = [...document.querySelectorAll('p')].find((x) => x.textContent === 'After the diagram.');
      const h = document.querySelector('h2');
      return {
        found: Boolean(p),
        insideSvg: Boolean(p?.closest('svg')),
        height: p ? p.getBoundingClientRect().height : 0,
        colour: p ? getComputedStyle(p).color : '',
        heading: h ? h.getBoundingClientRect().height : 0,
        nav: document.querySelector('nav.docs-nav')?.closest('svg') ? 'swallowed' : 'ok',
      };
    });
    expect(after).toMatchObject({ found: true, insideSvg: false, nav: 'ok' });
    expect(after.height).toBeGreaterThan(0);
    expect(after.heading).toBeGreaterThan(0);
    expect(after.colour).not.toBe('rgb(255, 0, 0)');
    await page.close();
  });

  it('draws every supported diagram type with its text and shapes', async (ctx) => {
    if (skip) return ctx.skip(skip);
    const { page, violations, errors } = await open('types.html');
    await settled(page);
    const drawn = await page.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll('figure.ak-mermaid')].map((f) => {
          const svg = f.querySelector('.ak-mermaid-diagram svg');
          return [
            f.getAttribute('data-ak-asset')!.replace('mermaid/type-', ''),
            {
              state: f.getAttribute('data-ak-mermaid'),
              text: svg ? svg.textContent!.replace(/\s+/g, ' ') : '',
              shapes: svg ? svg.querySelectorAll('path, rect, circle, ellipse, polygon, line, polyline').length : 0,
            },
          ];
        }),
      ),
    );
    for (const [name, want] of Object.entries(TYPES)) {
      const got = drawn[name]!;
      expect(got.state, name).toBe('drawn');
      for (const text of want.text) expect(got.text, `${name}: "${text}"`).toContain(text);
      expect(got.shapes, name).toBeGreaterThanOrEqual(want.shapes);
    }
    expect(await violations()).toEqual([]);
    expect(errors).toEqual([]);
    await page.close();
  });

  it('refuses CSS that indirects through custom properties or escapes, with no policy to help', async (ctx) => {
    if (skip) return ctx.skip(skip);
    hits.length = 0;
    const { page, outside } = await open(`${OPEN}indirect.html`);
    const requests: string[] = [];
    page.on('request', (r) => requests.push(r.url()));
    await settled(page);
    await page.waitForTimeout(500);
    const states = await page.evaluate(() => [...document.querySelectorAll('figure.ak-mermaid')].map((f) => f.getAttribute('data-ak-mermaid')));
    expect(states.length).toBe(4);
    expect(hits.filter((h) => !/^open\/(indirect\.html|_assets\/(site\.css|site\.js|mermaid\.js|fonts\/[a-z0-9-]+\.woff2))$/.test(h))).toEqual([]);
    expect([...requests, ...outside].filter((u) => !/\/open\/(indirect\.html|_assets\/(site\.css|site\.js|mermaid\.js|fonts\/[a-z0-9-]+\.woff2))$/.test(u))).toEqual([]);
    const css = await page.evaluate(() => [...document.adoptedStyleSheets].flatMap((sh) => [...sh.cssRules].map((r) => r.cssText)).join('\n') + [...document.querySelectorAll('.ak-mermaid-diagram [style]')].map((e) => e.getAttribute('style')).join('\n'));
    expect(css).not.toMatch(/--x|var\(|url\(|probe|other\.invalid|\\/);
    await page.close();
  });

  it('rebuilds hostile markup and CSS from allowlists (the rebuild fed directly)', async (ctx) => {
    if (skip) return ctx.skip(skip);
    const bundle = await esbuild({ entryPoints: [path.join(__dirname, '../../src/browser/sanitize.ts')], bundle: true, write: false, format: 'iife', globalName: 'akSanitize', target: 'es2020' });
    hits.length = 0;
    const page = await browser!.newPage();
    const requests: string[] = [];
    page.on('request', (r) => requests.push(r.url()));
    await page.goto(`${base}${OPEN}plain.html`);
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
    const result = await page.evaluate(() => {
      const { cleanDrawing } = (window as unknown as { akSanitize: typeof import('../../src/browser/sanitize') }).akSanitize;
      const markup = `<svg id="root" style="transform:scale(30);outline:4000px solid red;overflow:visible;width:9000px;max-width:300px;fill:red">
        <g class="node btn js-delete" data-hx-get="/probe/hx" data-controller="x" data-look="classic" style="--x:u\\72l(/probe/attrvar);background-image:var(--x);fill:blue;position:fixed;z-index:9999">
          <rect width="10" height="10" style="stroke:url(/probe/stroke);fill:image-set('/probe/imgset' 1x);stroke-width:2"/>
          <text>label</text>
        </g>
        <foreignObject width="10" height="10"><div><math><annotation-xml encoding="text/html"><img src="/probe/axml"></annotation-xml><maction actiontype="toggle"><mi href="/probe/mhref">x</mi></maction><mglyph src="/probe/mglyph"/><mi href="/probe/mi">y</mi></math></div></foreignObject>
      </svg>`;
      const css = '#root{transform:scale(30);outline:4000px solid red;overflow:visible;width:9000px;fill:red;--y:1} #root .node{--x:u\\72l(/probe/cssvar);background-image:var(--x);fill:green;position:fixed;cursor:url(/probe/cursor),auto} #root .btn{color:red} body{display:none} #root ~ p{display:none}';
      const clean = cleanDrawing(markup, css, 'root')!;
      const holder = document.createElement('div');
      holder.className = 'ak-mermaid-diagram';
      holder.append(clean.svg);
      document.body.append(holder);
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(clean.css);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      return { html: holder.innerHTML, css: clean.css, rootStyle: clean.svg.getAttribute('style') };
    });
    await page.waitForTimeout(400);
    expect(hits.filter((h) => h.includes('probe'))).toEqual([]);
    expect(requests.filter((u) => u.includes('probe'))).toEqual([]);
    // The root keeps only its few properties.
    expect(result.rootStyle).toBe('max-width: 300px; fill: red;');
    expect(result.css).toMatch(/^#root\{fill:red;\}/m);
    expect(result.css).not.toMatch(/transform|outline|overflow|width:9000|--|var\(|url\(|cursor|position|body|~/);
    expect(result.css).toContain('#root .akm-node{fill:green;}');
    expect(result.css).toContain('#root .akm-btn{color:red;}');
    // Host classes and data attributes cannot reach the host's CSS or scripts.
    expect(result.html).toContain('class="akm-node akm-btn akm-js-delete"');
    expect(result.html).toContain('data-look="classic"');
    expect(result.html).not.toMatch(/data-hx-get|data-controller|position|z-index|image-set|url\(/);
    // Hostile MathML: no annotation-xml, maction or mglyph, no href.
    expect(result.html).not.toMatch(/annotation-xml|maction|mglyph|href|<img/);
    expect(result.html).toContain('<mi>y</mi>');
    await page.close();
  });

  it('fails visibly, with the reason, when the renderer cannot load the script', async (ctx) => {
    if (skip) return ctx.skip(skip);
    // The renderer frame has an opaque origin, so CORP same-origin on the script blocks it there.
    const { page } = await open('corp/index.html');
    await page.waitForFunction(() => [...document.querySelectorAll('figure.ak-mermaid')].every((f) => f.getAttribute('data-ak-mermaid') === 'failed'), null, { timeout: 30_000 });
    const errors = await page.evaluate(() => [...document.querySelectorAll('.ak-mermaid-error')].map((e) => e.textContent));
    expect(errors.length).toBeGreaterThan(0);
    for (const e of errors) expect(e).toMatch(/serve it without Cross-Origin-Resource-Policy: same-origin or same-site/);
    expect(await page.evaluate(() => [...document.querySelectorAll('pre.ak-mermaid-source')].every((p) => !(p as HTMLElement).hidden))).toBe(true);
    // The failed renderer's frame is gone, and a later run() starts a new one.
    expect(await page.evaluate(() => document.querySelectorAll('iframe').length)).toBe(0);
    corpFixed = true;
    try {
      await page.evaluate(() => (window as unknown as { arksawMermaid: { run: () => Promise<void> } }).arksawMermaid.run());
      const states = await page.evaluate(() => [...document.querySelectorAll('figure.ak-mermaid')].map((f) => [f.getAttribute('data-ak-asset'), f.getAttribute('data-ak-mermaid')]));
      expect(states).toContainEqual(['mermaid/flow', 'drawn']);
      expect(states).toContainEqual(['mermaid/hand', 'drawn']);
    } finally {
      corpFixed = false;
    }
    await page.close();
  });

  it('is fetched again by the frame, cross-site, so a Fetch-Metadata policy breaks it visibly', async (ctx) => {
    if (skip) return ctx.skip(skip);
    scriptFetches.length = 0;
    const drawn = await open('index.html');
    await settled(drawn.page);
    expect(scriptFetches).toEqual(['same-origin', 'cross-site']);
    await drawn.page.close();
    const { page } = await open('fm/index.html');
    await page.waitForFunction(() => [...document.querySelectorAll('figure.ak-mermaid')].every((f) => f.getAttribute('data-ak-mermaid') === 'failed'), null, { timeout: 30_000 });
    const errors = await page.evaluate(() => [...document.querySelectorAll('.ak-mermaid-error')].map((e) => e.textContent));
    for (const e of errors) expect(e).toMatch(/exempt it from Fetch-Metadata checks/);
    await page.close();
  });

  it('gives up on a drawing that never comes back, and restarts the renderer', async (ctx) => {
    if (skip) return ctx.skip(skip);
    const { page } = await open('hang/index.html');
    await page.waitForFunction(() => [...document.querySelectorAll('figure.ak-mermaid')].every((f) => f.getAttribute('data-ak-mermaid') === 'failed'), null, { timeout: 30_000 });
    const errors = await page.evaluate(() => [...document.querySelectorAll('.ak-mermaid-error')].map((e) => e.textContent));
    expect(errors).toContain('This diagram could not be drawn: drawing took longer than 1.5 s');
    // Each timed-out drawing took its frame with it; none is left behind.
    expect(await page.evaluate(() => document.querySelectorAll('iframe').length)).toBe(0);
    await page.close();
  });

  it('keeps only its box and label on the drawing\'s root, and contains its paint', async (ctx) => {
    if (skip) return ctx.skip(skip);
    const bundle = await esbuild({ entryPoints: [path.join(__dirname, '../../src/browser/sanitize.ts')], bundle: true, write: false, format: 'iife', globalName: 'akSanitize', target: 'es2020' });
    const page = await browser!.newPage();
    await page.goto(`${base}${OPEN}plain.html`);
    await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
    const root = await page.evaluate(() => {
      const { cleanDrawing } = (window as unknown as { akSanitize: typeof import('../../src/browser/sanitize') }).akSanitize;
      const markup = '<svg id="r" viewBox="0 0 10 10" width="10" height="10" role="img" aria-roledescription="flowchart" class="flowchart" preserveAspectRatio="none" transform="translate(-500 -500) scale(40)" filter="url(#f)" clip-path="url(#c)" mask="url(#m)" x="-900" y="-900" opacity="0.5" fill="red" data-look="classic"><filter id="f"/><rect width="1" height="1" transform="scale(2)"/></svg>';
      const clean = cleanDrawing(markup, '', 'r')!;
      return { attrs: [...clean.svg.attributes].map((a) => a.name).sort(), rect: clean.svg.querySelector('rect')!.getAttribute('transform') };
    });
    expect(root.attrs).toEqual(['aria-roledescription', 'class', 'height', 'id', 'preserveAspectRatio', 'role', 'viewBox', 'width']);
    // Inside the drawing, shapes keep their transforms.
    expect(root.rect).toBe('scale(2)');
    await page.close();
    const drawn = await open('index.html');
    await settled(drawn.page);
    expect(await drawn.page.evaluate(() => getComputedStyle(document.querySelector('.ak-mermaid-diagram')!).contain)).toBe('paint');
    await drawn.page.close();
  });
});
