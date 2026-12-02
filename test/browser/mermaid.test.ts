// The Mermaid browser script (clientAssets.mermaid) in Chromium, served the way a host serves it:
// from the page's own origin, under the strictest content security policy, default-src 'self'.
// It must draw every figure with no policy violation, follow the theme both ways, survive
// hostile sources and leave a failed source readable.

import { existsSync } from 'node:fs';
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
      if (p === '') p = 'index.html';
      const entry = site.files.get(p);
      if (!entry) return res.writeHead(404).end();
      let body: string | Buffer = entry.kind === 'text' ? entry.body : await readFile(entry.file);
      // The preview's one inline script (theme boot) is the preview's, not the host's.
      if (p.endsWith('.html')) body = String(body).replace(/<script>[\s\S]*?<\/script>/g, '');
      res.writeHead(200, { 'Content-Type': entry.type, ...(open ? {} : { 'Content-Security-Policy': CSP }) }).end(body);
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
    const shape = document.querySelector('[data-ak-asset="mermaid/flow"] .ak-mermaid-diagram .node rect, [data-ak-asset="mermaid/flow"] .ak-mermaid-diagram .node polygon');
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
      const s = document.querySelector('[data-ak-asset="mermaid/flow"] .node rect, [data-ak-asset="mermaid/flow"] .node polygon');
      return s && getComputedStyle(s).fill !== before;
    }, lightFill);
    expect(await nodeFill(light.page)).toBe(darkFill);
    await dark.page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
    await dark.page.waitForFunction((before) => {
      const s = document.querySelector('[data-ak-asset="mermaid/flow"] .node rect, [data-ak-asset="mermaid/flow"] .node polygon');
      return s && getComputedStyle(s).fill !== before;
    }, darkFill);
    expect(await nodeFill(dark.page)).toBe(lightFill);

    // The system setting changing while the page is open.
    await light.page.evaluate(() => document.documentElement.removeAttribute('data-theme'));
    await light.page.waitForFunction((want) => {
      const s = document.querySelector('[data-ak-asset="mermaid/flow"] .node rect, [data-ak-asset="mermaid/flow"] .node polygon');
      return s && getComputedStyle(s).fill === want;
    }, lightFill);
    await light.page.emulateMedia({ colorScheme: 'dark' });
    await light.page.waitForFunction((want) => {
      const s = document.querySelector('[data-ak-asset="mermaid/flow"] .node rect, [data-ak-asset="mermaid/flow"] .node polygon');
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
    expect(hits.filter((h) => !/^open\/(vectors\.html|_assets\/(site\.css|site\.js|mermaid\.js))$/.test(h))).toEqual([]);
    // The browser did not even attempt anything else (an attempt blocked by a policy counts).
    expect([...requests, ...outside].filter((u) => !/\/open\/(vectors\.html|_assets\/(site\.css|site\.js|mermaid\.js))$/.test(u))).toEqual([]);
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
        nav: document.querySelector('nav.site-nav')?.closest('svg') ? 'swallowed' : 'ok',
      };
    });
    expect(after).toMatchObject({ found: true, insideSvg: false, nav: 'ok' });
    expect(after.height).toBeGreaterThan(0);
    expect(after.heading).toBeGreaterThan(0);
    expect(after.colour).not.toBe('rgb(255, 0, 0)');
    await page.close();
  });
});
