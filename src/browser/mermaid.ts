// The browser script that draws Mermaid figures (CONTRACT.md section 4). Built by tsup into
// dist/browser/mermaid.js as one self-contained file with a pinned Mermaid inside, and exposed as
// clientAssets.mermaid and @arksaw/docs-kit/mermaid.js. The host serves it from its own origin on
// pages whose features include "mermaid".
//
// In the host page it finds each <pre class="ak-mermaid-source"> in a <figure class="ak-mermaid">,
// has it drawn in a hidden, sandboxed srcdoc frame (renderer.ts: Mermaid runs there, in strict
// mode, in an opaque origin, under a policy that blocks every load; source goes in and markup
// comes out over a MessageChannel), rebuilds the drawing from allowlists (sanitize.ts) and shows it
// in place of the source. The host page's own objects are never changed. On failure the source
// stays visible with a short error. Colours come from the --ak-* custom properties, and drawings
// are redrawn when the theme changes. Figures added later are drawn too; window.arksawMermaid.run()
// forces a pass.

import { INIT, startRenderer, type Renderer, type RenderReply } from './renderer';
import { cleanDrawing } from './sanitize';
import { themeFor } from './theme';

const LOADED = Symbol.for('arksaw.docs-kit.mermaid');

interface Entry {
  figure: HTMLElement;
  pre: HTMLElement;
  source: string;
  output: HTMLElement | null;
  error: HTMLElement | null;
  sheet: CSSStyleSheet | null;
}

function shortMessage(err: unknown): string {
  // Errors from the renderer frame are another realm's: not instanceof this realm's Error.
  const text = err && typeof err === 'object' && 'message' in err ? String((err as { message: unknown }).message) : String(err);
  const first = text.split('\n').find((l) => l.trim()) ?? 'unknown error';
  return first.length > 200 ? `${first.slice(0, 199)}…` : first;
}

/** A CSP source expression for the script itself, or 'self' when its URL cannot be one. */
function scriptSource(url: URL): string {
  const path = `${url.origin}${url.pathname}`;
  return /^https?:\/\/[A-Za-z0-9.:[\]-]+\/[A-Za-z0-9._~/%-]*$/.test(path) ? path : "'self'";
}

function startHost(scriptUrl: string): void {
  const entries: Entry[] = [];
  const seen = new WeakSet<Element>();
  const token = Math.random().toString(36).slice(2, 8);
  let counter = 0;
  let lastTheme = '';
  let queue: Promise<void> = Promise.resolve();
  let renderer: Promise<Renderer> | null = null;

  /** Longest drawing accepted back from the frame. */
  const MAX_MARKUP = 20_000_000;
  const getRenderer = (): Promise<Renderer> => {
    renderer ??= new Promise<Renderer>((resolve, reject) => {
      const url = new URL(scriptUrl, document.baseURI);
      const frame = document.createElement('iframe');
      // An opaque origin: scripts run, but nothing in the frame can reach this page.
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.setAttribute('aria-hidden', 'true');
      frame.setAttribute('tabindex', '-1');
      frame.title = 'Mermaid renderer';
      // Laid out (Mermaid measures text) but out of sight. CSSOM, so no inline-style policy applies.
      Object.assign(frame.style, { position: 'absolute', left: '-10000px', top: '0', width: '1200px', height: '900px', border: '0', visibility: 'hidden' });
      const policy = `default-src 'none'; script-src ${scriptSource(url)}; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'`;
      const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
      frame.srcdoc = `<!doctype html><html data-ak-mermaid-renderer><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${attr(policy)}"><script src="${attr(url.href)}"></script></head><body></body></html>`;
      frame.addEventListener('load', () => {
        const target = frame.contentWindow;
        if (!target) return reject(new Error('the Mermaid renderer did not start'));
        const channel = new MessageChannel();
        // The frame loads this script as a cross-origin, no-cors request (its origin is opaque).
        // If it never answers, say why instead of waiting forever.
        const timer = setTimeout(() => {
          reject(new Error(`the renderer could not load ${url.pathname}; it must be served without Cross-Origin-Resource-Policy: same-origin or same-site`));
        }, 15_000);
        const pending = new Map<number, { resolve: (r: { svg: string; css: string }) => void; reject: (e: Error) => void }>();
        let next = 0;
        // Everything that comes back is treated as hostile: checked here, rebuilt in sanitize.ts.
        channel.port1.onmessage = (event) => {
          if ((event.data as { ready?: unknown } | null)?.ready === true) {
            clearTimeout(timer);
            resolve(client);
            return;
          }
          const reply = event.data as Partial<RenderReply> | null;
          const waiting = reply && typeof reply.request === 'number' ? pending.get(reply.request) : undefined;
          if (!waiting) return;
          pending.delete(reply!.request!);
          if (reply!.ok === true && typeof reply!.svg === 'string' && typeof reply!.css === 'string' && reply!.svg.length + reply!.css.length <= MAX_MARKUP) {
            waiting.resolve({ svg: reply!.svg, css: reply!.css });
          } else {
            const message = reply!.ok === false && typeof reply!.message === 'string' ? reply!.message.slice(0, 500) : 'the renderer sent nothing usable';
            waiting.reject(new Error(message));
          }
        };
        const client: Renderer = {
          render: (id, source, themeVariables, font) =>
            new Promise((ok, fail) => {
              const request = ++next;
              pending.set(request, { resolve: ok, reject: fail });
              channel.port1.postMessage({ request, id, source, themeVariables, font });
            }),
        };
        target.postMessage({ type: INIT }, '*', [channel.port2]);
      }, { once: true });
      (document.body ?? document.documentElement).appendChild(frame);
    });
    return renderer;
  };

  const dropSheet = (sheet: CSSStyleSheet | null) => {
    if (sheet) document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
  };

  const draw = async (entry: Entry, theme: ReturnType<typeof themeFor>): Promise<void> => {
    const id = `ak-mermaid-${token}-${++counter}`;
    try {
      const r = await getRenderer();
      const { svg: markup, css } = await r.render(id, entry.source, theme.themeVariables, theme.font);
      const clean = cleanDrawing(markup, css, id);
      if (!clean) throw new Error('Mermaid returned no drawing');
      const label = entry.figure.getAttribute('data-ak-alt') || entry.figure.querySelector('figcaption')?.textContent?.trim() || 'Diagram';
      clean.svg.setAttribute('role', 'img');
      clean.svg.setAttribute('aria-label', label);
      clean.svg.removeAttribute('aria-labelledby');
      clean.svg.removeAttribute('aria-describedby');
      if (!entry.output) {
        entry.output = document.createElement('div');
        entry.output.className = 'ak-mermaid-diagram';
        entry.pre.after(entry.output);
      }
      dropSheet(entry.sheet);
      entry.sheet = new CSSStyleSheet();
      entry.sheet.replaceSync(clean.css);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, entry.sheet];
      entry.output.replaceChildren(clean.svg);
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
    }
  };

  const collect = (root: ParentNode): Entry[] => {
    const found: Entry[] = [];
    for (const pre of root.querySelectorAll<HTMLElement>('figure.ak-mermaid > pre.ak-mermaid-source')) {
      if (seen.has(pre)) continue;
      seen.add(pre);
      const entry: Entry = { figure: pre.parentElement!, pre, source: pre.textContent ?? '', output: null, error: null, sheet: null };
      entries.push(entry);
      found.push(entry);
    }
    return found;
  };

  const run = (root: ParentNode = document): Promise<void> => {
    queue = queue.then(async () => {
      for (let i = entries.length - 1; i >= 0; i--) {
        if (!entries[i]!.figure.isConnected) {
          dropSheet(entries[i]!.sheet);
          entries.splice(i, 1);
        }
      }
      const fresh = collect(root);
      if (!entries.length) return;
      const theme = themeFor(entries[0]!.figure);
      const key = JSON.stringify(theme);
      const changed = key !== lastTheme;
      lastTheme = key;
      for (const entry of changed ? entries : fresh) await draw(entry, theme);
    });
    return queue;
  };

  let pending = false;
  const later = () => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      void run();
    });
  };
  const start = () => {
    void run();
    window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', later);
    const attributes = new MutationObserver(later);
    attributes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
    if (document.body) attributes.observe(document.body, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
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
  };

  (window as unknown as { arksawMermaid: { run: typeof run } }).arksawMermaid = { run };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
}

if (document.documentElement.hasAttribute('data-ak-mermaid-renderer')) {
  startRenderer();
} else {
  const w = window as unknown as Record<symbol, boolean>;
  // Loaded twice (two script tags, a client-side navigation): the first copy does the work.
  if (!w[LOADED]) {
    w[LOADED] = true;
    const script = document.currentScript as HTMLScriptElement | null;
    const src = script?.src || [...document.querySelectorAll<HTMLScriptElement>('script[src]')].map((s) => s.src).find((s) => /mermaid[^/]*\.js(\?|#|$)/.test(s)) || '';
    if (src) startHost(src);
  }
}
