// The browser script that draws Mermaid figures (CONTRACT.md section 4). Built by tsup into
// dist/client/mermaid.js as one self-contained file with a pinned Mermaid inside, and exposed as
// clientAssets.mermaid. The host serves it from its own origin on pages whose features include
// "mermaid".
//
// For each <pre class="ak-mermaid-source"> inside a <figure class="ak-mermaid">, it draws the
// diagram with Mermaid in strict security mode and hides the source; on failure the source stays
// visible with a short error. Colours come from the --ak-* custom properties, so the drawing
// follows the host's light and dark themes (prefers-color-scheme and :root[data-theme]), and the
// diagrams are drawn again when the theme changes. Figures added to the page later (a client-side
// navigation) are drawn too; window.arksawMermaid.run() forces a pass.

import mermaid from 'mermaid';

interface Entry {
  figure: HTMLElement;
  pre: HTMLElement;
  source: string;
  output: HTMLElement | null;
  error: HTMLElement | null;
  /** The drawing's own CSS, adopted by the document rather than written inline. */
  sheet: CSSStyleSheet | null;
}

const entries: Entry[] = [];
const seen = new WeakSet<Element>();
let counter = 0;
let lastTheme = '';
let queue: Promise<void> = Promise.resolve();

type Rgb = [number, number, number];

let canvasContext: CanvasRenderingContext2D | null | undefined;

/** Any CSS colour the browser understands, as [r, g, b]. */
function toRgb(cssColour: string): Rgb | null {
  if (canvasContext === undefined) {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    canvasContext = canvas.getContext('2d', { willReadFrequently: true });
  }
  const ctx = canvasContext;
  if (!ctx) return null;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = '#000';
  ctx.fillStyle = cssColour;
  ctx.fillRect(0, 0, 1, 1);
  const d = ctx.getImageData(0, 0, 1, 1).data;
  return [d[0]!, d[1]!, d[2]!];
}

function hex(c: Rgb): string {
  return `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}

/** `amount` of `a` mixed into `b`. */
function mix(a: Rgb, b: Rgb, amount: number): Rgb {
  return [0, 1, 2].map((i) => a[i]! * amount + b[i]! * (1 - amount)) as Rgb;
}

function luminance(c: Rgb): number {
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * The host's colours where the figure is, resolved through a probe element so inheritance,
 * var() fallbacks and any colour syntax work. Setting a style property from script is CSSOM,
 * which a content security policy does not block.
 */
function themeColours(at: Element): { colours: Record<string, Rgb>; font: string } {
  const probe = document.createElement('span');
  probe.style.display = 'none';
  at.appendChild(probe);
  const defaults: Record<string, string> = {
    fg: '#1c2330', bg: '#ffffff', muted: '#5a6474', border: '#dde2e8', accent: '#2f6fdb', 'code-bg': '#eef1f5',
  };
  const colours: Record<string, Rgb> = {};
  for (const [name, fallback] of Object.entries(defaults)) {
    probe.style.color = fallback;
    probe.style.color = `var(--ak-${name}, ${fallback})`;
    colours[name] = toRgb(getComputedStyle(probe).color) ?? toRgb(fallback) ?? [0, 0, 0];
  }
  const font = getComputedStyle(at).getPropertyValue('--ak-font-body').trim() || getComputedStyle(at).fontFamily;
  probe.remove();
  return { colours, font };
}

function mermaidConfig(at: Element): { key: string; config: Parameters<typeof mermaid.initialize>[0] } {
  const { colours: c, font } = themeColours(at);
  const fg = c.fg!;
  const bg = c.bg!;
  const accent = c.accent!;
  const muted = c.muted!;
  const border = c.border!;
  const codeBg = c['code-bg']!;
  const dark = luminance(bg) < luminance(fg);
  const node = mix(accent, bg, dark ? 0.22 : 0.12);
  const second = mix(fg, bg, dark ? 0.12 : 0.06);
  const themeVariables = {
    darkMode: dark,
    background: hex(bg),
    fontFamily: font,
    textColor: hex(fg),
    primaryColor: hex(node),
    primaryTextColor: hex(fg),
    primaryBorderColor: hex(accent),
    secondaryColor: hex(second),
    secondaryTextColor: hex(fg),
    secondaryBorderColor: hex(border),
    tertiaryColor: hex(codeBg),
    tertiaryTextColor: hex(fg),
    tertiaryBorderColor: hex(border),
    mainBkg: hex(node),
    nodeBorder: hex(accent),
    nodeTextColor: hex(fg),
    lineColor: hex(muted),
    clusterBkg: hex(codeBg),
    clusterBorder: hex(border),
    titleColor: hex(fg),
    edgeLabelBackground: hex(bg),
    noteBkgColor: hex(codeBg),
    noteTextColor: hex(fg),
    noteBorderColor: hex(border),
    actorBkg: hex(node),
    actorBorder: hex(accent),
    actorTextColor: hex(fg),
    actorLineColor: hex(muted),
    signalColor: hex(fg),
    signalTextColor: hex(fg),
    labelBoxBkgColor: hex(node),
    labelBoxBorderColor: hex(accent),
    labelTextColor: hex(fg),
    loopTextColor: hex(fg),
    activationBkgColor: hex(second),
    activationBorderColor: hex(border),
    sequenceNumberColor: hex(bg),
    errorBkgColor: hex(mix([208, 117, 28], bg, 0.2)),
    errorTextColor: hex(fg),
  };
  return {
    key: JSON.stringify(themeVariables),
    config: {
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'base',
      themeVariables,
      fontFamily: font,
      suppressErrorRendering: true,
    },
  };
}

function shortMessage(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  const first = text.split('\n').find((l) => l.trim()) ?? 'unknown error';
  return first.length > 200 ? `${first.slice(0, 199)}…` : first;
}

// Content security policy. Mermaid writes CSS as a <style> element and as style attributes, which
// a policy without 'unsafe-inline' in style-src blocks, leaving the drawing unstyled and its layout
// measured wrongly. While Mermaid draws, and when the drawing is put in the page, both are routed
// through CSSOM instead (constructed style sheets and element.style), which content security
// policies do not govern. Mermaid's CSS is scoped to the drawing's id, so adopting it is safe.

const adopted: CSSStyleSheet[] = [];

function adoptCss(css: string): CSSStyleSheet | null {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(localCss(css));
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    adopted.push(sheet);
    return sheet;
  } catch {
    return null;
  }
}

function dropSheet(sheet: CSSStyleSheet | null): void {
  if (!sheet) return;
  document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
  const i = adopted.indexOf(sheet);
  if (i >= 0) adopted.splice(i, 1);
}

function isStyleElement(node: unknown): node is Element {
  return node instanceof Element && node.localName === 'style';
}

/** Run Mermaid with style attributes and <style> elements turned into CSSOM. */
async function withCssom<T>(work: (sheets: CSSStyleSheet[], css: string[]) => Promise<T>): Promise<T> {
  const element = Element.prototype;
  const node = Node.prototype;
  const setAttribute = element.setAttribute;
  const insertBefore = node.insertBefore;
  const appendChild = node.appendChild;
  const innerHTML = Object.getOwnPropertyDescriptor(element, 'innerHTML')!;
  const imageSrc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!;
  const sheets: CSSStyleSheet[] = [];
  const css: string[] = [];
  const divert = (child: Node): Node => {
    if (isStyleElement(child)) {
      css.push(child.textContent ?? '');
      const sheet = adoptCss(child.textContent ?? '');
      if (sheet) sheets.push(sheet);
      child.textContent = '';
      // An empty, disconnected stand-in keeps Mermaid's references valid.
      return document.createComment('ak-mermaid-style');
    }
    return child;
  };
  element.setAttribute = function (this: Element, name: string, value: string) {
    if (name.toLowerCase() === 'style' && 'style' in this) {
      (this as unknown as ElementCSSInlineStyle).style.cssText = localCss(String(value));
      return;
    }
    setAttribute.call(this, name, value);
  };
  node.insertBefore = function <N extends Node>(this: Node, child: N, ref: Node | null): N {
    insertBefore.call(this, divert(child), ref);
    return child;
  };
  node.appendChild = function <N extends Node>(this: Node, child: N): N {
    appendChild.call(this, divert(child));
    return child;
  };
  // Image shapes: Mermaid loads the image to measure it. Nothing may load from a drawing.
  Object.defineProperty(HTMLImageElement.prototype, 'src', {
    ...imageSrc,
    set() {
      throw new Error('images in Mermaid diagrams are not supported; use a screenshot or an SVG diagram instead');
    },
  });
  // d3's .html(): markup with style attributes or <style> goes through an inert parse.
  Object.defineProperty(element, 'innerHTML', {
    ...innerHTML,
    set(this: Element, value: string) {
      const text = String(value);
      if (!/style/i.test(text)) {
        innerHTML.set!.call(this, text);
        return;
      }
      const svgContext = this.namespaceURI === 'http://www.w3.org/2000/svg' && this.localName !== 'foreignObject';
      const { nodes, css: found } = importMarkup(text, svgContext);
      if (found.trim()) {
        css.push(found);
        const sheet = adoptCss(found);
        if (sheet) sheets.push(sheet);
      }
      this.replaceChildren(...nodes);
    },
  });
  try {
    return await work(sheets, css);
  } finally {
    element.setAttribute = setAttribute;
    node.insertBefore = insertBefore;
    node.appendChild = appendChild;
    Object.defineProperty(element, 'innerHTML', innerHTML);
    Object.defineProperty(HTMLImageElement.prototype, 'src', imageSrc);
  }
}

// Nothing in a drawing may load from elsewhere: Mermaid's strict mode keeps <img> in labels and
// image shapes, and CSS may carry url(). Projects' media live in their repository, so a drawing
// that fetches from outside the page is dropped to what it can show without it.
const LOADING = 'img, image, picture, source, video, audio, iframe, frame, object, embed, script, link, meta, base, use[href]:not([href^="#"]), feImage';
const OUTSIDE_URL = /url\(\s*(?!['"]?#)[^)]*\)/gi;

/** CSS with every url() that leaves the page, and every @import, removed. */
function localCss(css: string): string {
  return css.replace(/@import[^;]*;?/gi, '').replace(OUTSIDE_URL, 'none');
}

/** Remove elements that load something, and links, from a parsed drawing. */
function stripLoading(holder: Element): void {
  for (const el of [...holder.querySelectorAll(LOADING)]) el.remove();
  for (const el of holder.querySelectorAll('[href], [xlink\\:href], [src], [srcset], [action], [formaction], [background], [poster], [data]')) {
    for (const name of ['href', 'xlink:href', 'src', 'srcset', 'action', 'formaction', 'background', 'poster', 'data']) {
      const value = el.getAttribute(name);
      if (value !== null && !value.trim().startsWith('#')) el.removeAttribute(name);
    }
  }
}

/**
 * Markup parsed inertly (a DOMParser document applies no styles and runs nothing) and brought into
 * this document: <style> contents are returned as CSS, style attributes are applied through
 * element.style. `svgContext` parses it as the content of an <svg> element.
 */
function importMarkup(markup: string, svgContext: boolean): { nodes: Node[]; css: string } {
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${svgContext ? `<svg>${markup}</svg>` : `<div>${markup}</div>`}`, 'text/html');
  const holder = doc.body.firstElementChild;
  if (!holder) return { nodes: [], css: '' };
  stripLoading(holder);
  let css = '';
  for (const style of [...holder.querySelectorAll('style')]) {
    css += `${style.textContent ?? ''}\n`;
    style.remove();
  }
  const styled = new Map<Element, string>();
  for (const el of holder.querySelectorAll('[style]')) {
    styled.set(el, el.getAttribute('style') ?? '');
    el.removeAttribute('style');
  }
  const originals = [...holder.querySelectorAll('*')];
  const nodes = [...holder.childNodes].map((n) => document.importNode(n, true));
  // importNode keeps document order, so the copies line up with the originals.
  const copies = nodes.flatMap((n) => (n instanceof Element ? [n, ...n.querySelectorAll('*')] : []));
  originals.forEach((el, i) => {
    const value = styled.get(el);
    const copy = copies[i];
    if (value !== undefined && copy && 'style' in copy) (copy as unknown as ElementCSSInlineStyle).style.cssText = localCss(value);
  });
  return { nodes, css: localCss(css) };
}

/** The SVG markup Mermaid returns, as a node for this document, and its CSS. */
function importSvg(markup: string): { svg: Element | null; css: string } {
  const { nodes, css } = importMarkup(markup, false);
  const svg = nodes.find((n): n is Element => n instanceof Element && n.localName === 'svg') ?? null;
  return { svg, css };
}

async function draw(entry: Entry): Promise<void> {
  const id = `ak-mermaid-${++counter}`;
  let scratch: CSSStyleSheet[] = [];
  let diverted: string[] = [];
  try {
    const { svg: markup } = await withCssom((sheets, css) => {
      scratch = sheets;
      diverted = css;
      return mermaid.render(id, entry.source);
    });
    const imported = importSvg(markup);
    const drawn = imported.svg;
    const css = `${diverted.join('\n')}\n${imported.css}`;
    if (!drawn) throw new Error('Mermaid returned no drawing');
    if (!entry.output) {
      entry.output = document.createElement('div');
      entry.output.className = 'ak-mermaid-diagram';
      entry.pre.after(entry.output);
    }
    dropSheet(entry.sheet);
    entry.sheet = adoptCss(css);
    entry.output.replaceChildren(drawn);
    const alt = entry.figure.getAttribute('data-ak-alt');
    if (drawn) {
      drawn.setAttribute('role', 'img');
      if (alt) drawn.setAttribute('aria-label', alt);
    }
    entry.pre.hidden = true;
    entry.error?.remove();
    entry.error = null;
    entry.figure.setAttribute('data-ak-mermaid', 'drawn');
  } catch (err) {
    entry.output?.remove();
    entry.output = null;
    dropSheet(entry.sheet);
    entry.sheet = null;
    entry.pre.hidden = false;
    if (!entry.error) {
      entry.error = document.createElement('p');
      entry.error.className = 'ak-mermaid-error';
      entry.error.setAttribute('role', 'status');
      entry.pre.before(entry.error);
    }
    entry.error.textContent = `This diagram could not be drawn: ${shortMessage(err)}`;
    entry.figure.setAttribute('data-ak-mermaid', 'failed');
    // Mermaid may leave its scratch element behind after an error.
    document.getElementById(id)?.remove();
    document.getElementById(`d${id}`)?.remove();
  } finally {
    // The sheets adopted while drawing styled Mermaid's scratch copy, which is gone.
    for (const sheet of scratch) dropSheet(sheet);
  }
}

/** Configure Mermaid for the current theme; true when the theme changed since the last call. */
function configure(): boolean {
  const at = entries[0]?.figure ?? document.documentElement;
  const { key, config } = mermaidConfig(at);
  if (key === lastTheme) return false;
  lastTheme = key;
  mermaid.initialize(config);
  return true;
}

function collect(root: ParentNode): Entry[] {
  const found: Entry[] = [];
  for (const pre of root.querySelectorAll<HTMLElement>('figure.ak-mermaid > pre.ak-mermaid-source')) {
    if (seen.has(pre)) continue;
    seen.add(pre);
    const entry: Entry = { figure: pre.parentElement!, pre, source: pre.textContent ?? '', output: null, error: null, sheet: null };
    entries.push(entry);
    found.push(entry);
  }
  return found;
}

/** Draw new figures under `root`; redraw everything when the theme changed. */
function run(root: ParentNode = document): Promise<void> {
  queue = queue.then(async () => {
    for (let i = entries.length - 1; i >= 0; i--) {
      if (!entries[i]!.figure.isConnected) {
        dropSheet(entries[i]!.sheet);
        entries.splice(i, 1);
      }
    }
    const fresh = collect(root);
    if (!entries.length) return;
    const changed = configure();
    for (const entry of changed ? entries : fresh) await draw(entry);
  });
  return queue;
}

function start(): void {
  void run();
  let pending = false;
  const later = () => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      void run();
    });
  };
  // The theme: the system setting, and attributes the host toggles on <html> or <body>.
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', later);
  const attributes = new MutationObserver(later);
  attributes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
  if (document.body) attributes.observe(document.body, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
  // New figures, from a client-side navigation.
  new MutationObserver((records) => {
    for (const r of records) {
      for (const n of r.addedNodes) {
        if (n.nodeType === 1 && ((n as Element).matches('figure.ak-mermaid, pre.ak-mermaid-source') || (n as Element).querySelector('pre.ak-mermaid-source'))) {
          later();
          return;
        }
      }
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
}

(window as unknown as { arksawMermaid: { run: typeof run } }).arksawMermaid = { run };
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
